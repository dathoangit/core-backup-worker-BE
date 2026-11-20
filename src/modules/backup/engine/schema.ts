import { type Client } from 'pg';

import { type SkippedTable, type TableRef } from '../types';
import { quoteIdent } from './copy-writer';

export interface ReadableTable extends TableRef {
  estimatedBytes: number;
}

export async function listReadableTables(
  client: Client,
  preferredSchemas: string[],
): Promise<{ tables: ReadableTable[]; skipped: SkippedTable[] }> {
  const result = await client.query<{
    schema: string;
    table: string;
    can_select: boolean;
    relpages: string;
  }>(
    `
    SELECT
      n.nspname AS schema,
      c.relname AS table,
      has_table_privilege(c.oid, 'SELECT') AS can_select,
      c.relpages::text AS relpages
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r'
      AND n.nspname = ANY($1::text[])
    ORDER BY n.nspname, c.relname
    `,
    [preferredSchemas],
  );

  const tables: ReadableTable[] = [];
  const skipped: SkippedTable[] = [];

  for (const row of result.rows) {
    if (!row.can_select) {
      skipped.push({
        schema: row.schema,
        table: row.table,
        reason: 'no SELECT privilege',
      });
      continue;
    }

    tables.push({
      schema: row.schema,
      table: row.table,
      estimatedBytes: Number(row.relpages) * 8192,
    });
  }

  return { tables, skipped };
}

/**
 * Privilege check only on known sequence oids (never toast/table/index).
 * Passing mixed relkinds into has_sequence_privilege throws.
 */
export async function listUnreadableSequenceOids(
  client: Client,
  sequenceOids: string[],
): Promise<string[]> {
  if (sequenceOids.length === 0) {
    return [];
  }

  const result = await client.query<{ oid: string }>(
    `
    SELECT s.oid::text AS oid
    FROM unnest($1::oid[]) AS s(oid)
    WHERE NOT has_sequence_privilege(s.oid, 'SELECT')
    `,
    [sequenceOids],
  );

  return result.rows.map((row) => row.oid);
}

/**
 * Tables and sequences the connected role cannot read.
 * pg_dump must exclude these or one missing GRANT fails the whole dump.
 * Sequences need SELECT to read last_value; table privilege does not cover them.
 * When `schemas` is set, only those namespaces are scanned (avoids ARG_MAX /
 * huge filters for HIS adempiere-only dumps).
 */
export async function listRelationsWithoutDumpAccess(
  client: Client,
  schemas?: string[],
): Promise<TableRef[]> {
  const schemaFilter =
    schemas && schemas.length > 0
      ? 'AND n.nspname = ANY($1::text[])'
      : `AND n.nspname <> 'pg_catalog'
      AND n.nspname <> 'information_schema'
      AND n.nspname NOT LIKE 'pg_toast%'
      AND n.nspname NOT LIKE 'pg_temp%'`;

  const params = schemas && schemas.length > 0 ? [schemas] : [];

  const [tables, sequences] = await Promise.all([
    client.query<{ schema: string; name: string }>(
      `
      SELECT n.nspname AS schema, c.relname AS name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p', 'f', 'm')
        AND NOT has_table_privilege(c.oid, 'SELECT')
        ${schemaFilter}
      ORDER BY n.nspname, c.relname
      `,
      params,
    ),
    client.query<{ schema: string; name: string; oid: string }>(
      `
      SELECT n.nspname AS schema, c.relname AS name, c.oid::text AS oid
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'S'
        ${schemaFilter}
      ORDER BY n.nspname, c.relname
      `,
      params,
    ),
  ]);

  const unreadableSeqOids = await listUnreadableSequenceOids(
    client,
    sequences.rows.map((row) => row.oid),
  );
  const unreadableSeqSet = new Set(unreadableSeqOids);

  return [
    ...tables.rows.map((row) => ({
      schema: row.schema,
      table: row.name,
    })),
    ...sequences.rows
      .filter((row) => unreadableSeqSet.has(row.oid))
      .map((row) => ({
        schema: row.schema,
        table: row.name,
      })),
  ];
}

export interface TableWithUnreadableOwnedSequence extends TableRef {
  sequenceSchema: string;
  sequenceName: string;
  /** All unreadable sequences for this table (owned + nextval defaults). */
  sequenceLabels: string[];
}

/**
 * SQL that finds readable tables whose sequences the role cannot SELECT.
 * Covers serial/identity OWNED BY (deptype a/i) and column defaults that
 * call nextval() without OWNED BY (pg_attrdef → pg_depend deptype n).
 * Exported for unit tests that assert both discovery paths stay present.
 */
export function buildUnreadableSequenceTablesSql(schemaFilter: string): string {
  // Candidates only — no has_sequence_privilege here. Privilege filtering is
  // done in JS via listUnreadableSequenceOids(unnest of sequence oids).
  return `
    SELECT DISTINCT
      schema,
      "table",
      sequence_schema,
      sequence_name,
      sequence_oid
    FROM (
      SELECT
        n.nspname AS schema,
        c.relname AS "table",
        ns.nspname AS sequence_schema,
        s.relname AS sequence_name,
        s.oid::text AS sequence_oid
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_depend d
        ON d.refobjid = c.oid
       AND d.refclassid = 'pg_class'::regclass
       AND d.classid = 'pg_class'::regclass
       AND d.deptype IN ('a', 'i')
      JOIN pg_class s ON s.oid = d.objid
      JOIN pg_namespace ns ON ns.oid = s.relnamespace
      WHERE c.relkind IN ('r', 'p')
        AND s.relkind = 'S'
        AND has_table_privilege(c.oid, 'SELECT')
        ${schemaFilter}

      UNION

      SELECT
        n.nspname AS schema,
        c.relname AS "table",
        ns.nspname AS sequence_schema,
        s.relname AS sequence_name,
        s.oid::text AS sequence_oid
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a
        ON a.attrelid = c.oid
       AND a.attnum > 0
       AND NOT a.attisdropped
      JOIN pg_attrdef ad
        ON ad.adrelid = a.attrelid
       AND ad.adnum = a.attnum
      JOIN pg_depend d
        ON d.classid = 'pg_attrdef'::regclass
       AND d.objid = ad.oid
       AND d.refclassid = 'pg_class'::regclass
       AND d.deptype = 'n'
      JOIN pg_class s ON s.oid = d.refobjid
      JOIN pg_namespace ns ON ns.oid = s.relnamespace
      WHERE c.relkind IN ('r', 'p')
        AND s.relkind = 'S'
        AND has_table_privilege(c.oid, 'SELECT')
        ${schemaFilter}
    ) AS hits
    ORDER BY schema, "table", sequence_schema, sequence_name
  `;
}

/**
 * One row per table: merge multiple unreadable sequences into sequenceLabels.
 * COPY fallback runs once per table.
 */
export function dedupeTablesWithUnreadableSequences(
  rows: Array<{
    schema: string;
    table: string;
    sequenceSchema: string;
    sequenceName: string;
  }>,
): TableWithUnreadableOwnedSequence[] {
  const byTable = new Map<string, TableWithUnreadableOwnedSequence>();

  for (const row of rows) {
    const key = `${row.schema}.${row.table}`;
    const label = `${row.sequenceSchema}.${row.sequenceName}`;
    const existing = byTable.get(key);

    if (!existing) {
      byTable.set(key, {
        schema: row.schema,
        table: row.table,
        sequenceSchema: row.sequenceSchema,
        sequenceName: row.sequenceName,
        sequenceLabels: [label],
      });
      continue;
    }

    if (!existing.sequenceLabels.includes(label)) {
      existing.sequenceLabels.push(label);
    }
  }

  return [...byTable.values()].sort((a, b) => {
    const schemaCmp = a.schema.localeCompare(b.schema);

    return schemaCmp === 0 ? a.table.localeCompare(b.table) : schemaCmp;
  });
}

/**
 * Readable tables whose sequence the role cannot SELECT (owned serial/identity
 * or nextval() default without OWNED BY). pg_dump still tries to dump sequence
 * data for these; exclude the table from the main dump and capture data via
 * logical-fallback instead.
 */
export async function listTablesWithUnreadableOwnedSequence(
  client: Client,
  schemas?: string[],
): Promise<TableWithUnreadableOwnedSequence[]> {
  const schemaFilter =
    schemas && schemas.length > 0
      ? 'AND n.nspname = ANY($1::text[])'
      : `AND n.nspname <> 'pg_catalog'
      AND n.nspname <> 'information_schema'
      AND n.nspname NOT LIKE 'pg_toast%'
      AND n.nspname NOT LIKE 'pg_temp%'`;

  const result = await client.query<{
    schema: string;
    table: string;
    sequence_schema: string;
    sequence_name: string;
    sequence_oid: string;
  }>(
    buildUnreadableSequenceTablesSql(schemaFilter),
    schemas && schemas.length > 0 ? [schemas] : [],
  );

  const unreadableSeqOids = new Set(
    await listUnreadableSequenceOids(
      client,
      result.rows.map((row) => row.sequence_oid),
    ),
  );

  return dedupeTablesWithUnreadableSequences(
    result.rows
      .filter((row) => unreadableSeqOids.has(row.sequence_oid))
      .map((row) => ({
        schema: row.schema,
        table: row.table,
        sequenceSchema: row.sequence_schema,
        sequenceName: row.sequence_name,
      })),
  );
}

/** Schemas the role cannot USAGE — one filter line instead of N table excludes. */
export async function schemasWithoutUsage(client: Client): Promise<string[]> {
  const result = await client.query<{ nspname: string }>(
    `
    SELECT nspname
    FROM pg_namespace
    WHERE nspname <> 'pg_catalog'
      AND nspname <> 'information_schema'
      AND nspname NOT LIKE 'pg_toast%'
      AND nspname NOT LIKE 'pg_temp%'
      AND NOT has_schema_privilege(nspname, 'USAGE')
    ORDER BY nspname
    `,
  );

  return result.rows.map((row) => row.nspname);
}

export async function findSchemas(
  client: Client,
  candidates: string[],
): Promise<string[]> {
  const result = await client.query<{ nspname: string }>(
    `
    SELECT nspname
    FROM pg_namespace
    WHERE nspname = ANY($1::text[])
      AND has_schema_privilege(nspname, 'USAGE')
    ORDER BY nspname
    `,
    [candidates],
  );

  return result.rows.map((r) => r.nspname);
}

export async function tableHasColumn(
  client: Client,
  schema: string,
  table: string,
  column: string,
): Promise<boolean> {
  const result = await client.query(
    `
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = $1
      AND table_name = $2
      AND column_name = $3
    LIMIT 1
    `,
    [schema, table, column],
  );

  return result.rowCount !== null && result.rowCount > 0;
}

export async function getPrimaryKeyColumns(
  client: Client,
  schema: string,
  table: string,
): Promise<string[]> {
  const result = await client.query<{ column_name: string }>(
    `
    SELECT a.attname AS column_name
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(i.indkey)
    WHERE i.indisprimary
      AND n.nspname = $1
      AND c.relname = $2
    ORDER BY array_position(i.indkey, a.attnum)
    `,
    [schema, table],
  );

  return result.rows.map((r) => r.column_name);
}

export async function captureMaxId(
  client: Client,
  schema: string,
  table: string,
  idColumn: string,
): Promise<bigint> {
  const result = await client.query<{ max: string | null }>(
    `
    SELECT max(${quoteIdent(idColumn)})::text AS max
    FROM ${quoteIdent(schema)}.${quoteIdent(table)}
    `,
  );
  const max = result.rows[0]?.max;

  return max ? BigInt(max) : 0n;
}

export async function captureTipByOrder(
  client: Client,
  schema: string,
  table: string,
  idColumn: string,
): Promise<bigint> {
  const result = await client.query<{ id: string | null }>(
    `
    SELECT ${quoteIdent(idColumn)}::text AS id
    FROM ${quoteIdent(schema)}.${quoteIdent(table)}
    ORDER BY ${quoteIdent(idColumn)} DESC
    LIMIT 1
    `,
  );
  const id = result.rows[0]?.id;

  return id ? BigInt(id) : 0n;
}
