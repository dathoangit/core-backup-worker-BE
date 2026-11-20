import fsp from 'node:fs/promises';
import path from 'node:path';

import { type TableRef } from '../types';
import { qualifyTable, quoteIdent } from './copy-writer';

export interface PgDumpFilterOptions {
  includeSchemas?: string[];
  excludeSchemas?: string[];
  excludeTables?: TableRef[];
  includeTables?: TableRef[];
  /** Entries like `schema.table` (unquoted) from settings. */
  excludeTableData?: string[];
}

function parseSchemaTable(raw: string): TableRef | null {
  const trimmed = raw.trim();

  if (!trimmed) {
    return null;
  }

  const dot = trimmed.indexOf('.');

  if (dot <= 0 || dot === trimmed.length - 1) {
    return null;
  }

  return {
    schema: trimmed.slice(0, dot),
    table: trimmed.slice(dot + 1),
  };
}

/** Pure filter-line formatter (unit-testable, no I/O). */
export function formatPgDumpFilterLines(
  options: PgDumpFilterOptions,
): string[] {
  const lines: string[] = [];

  for (const schema of options.includeSchemas ?? []) {
    lines.push(`include schema ${quoteIdent(schema)}`);
  }

  for (const schema of options.excludeSchemas ?? []) {
    lines.push(`exclude schema ${quoteIdent(schema)}`);
  }

  for (const table of options.excludeTables ?? []) {
    lines.push(`exclude table ${qualifyTable(table.schema, table.table)}`);
  }

  for (const table of options.includeTables ?? []) {
    lines.push(`include table ${qualifyTable(table.schema, table.table)}`);
  }

  for (const raw of options.excludeTableData ?? []) {
    const parsed = parseSchemaTable(raw);

    if (!parsed) {
      continue;
    }

    lines.push(
      `exclude table data ${qualifyTable(parsed.schema, parsed.table)}`,
    );
  }

  return lines;
}

export async function writePgDumpFilterFile(
  filePath: string,
  options: PgDumpFilterOptions,
): Promise<void> {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const body = `${formatPgDumpFilterLines(options).join('\n')}\n`;
  await fsp.writeFile(filePath, body, { mode: 0o600 });
}

export async function writeSkippedTablesFile(
  dbRunDir: string,
  skippedTables: Array<{ schema: string; table: string; reason: string }>,
): Promise<void> {
  await fsp.mkdir(dbRunDir, { recursive: true });
  await fsp.writeFile(
    path.join(dbRunDir, 'skipped-tables.json'),
    `${JSON.stringify(skippedTables, null, 2)}\n`,
    { mode: 0o600 },
  );
}
