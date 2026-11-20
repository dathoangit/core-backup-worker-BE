import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import { Client } from 'pg';

import { BackupCancelledError } from '../../errors/backup-cancelled.error';
import { type BackupProgressSink } from '../../progress/backup-progress.types';
import {
  type DatabaseRunResult,
  type SkippedTable,
  type SourceConfig,
  type TableRef,
} from '../../types';
import {
  spawnIsolated,
  verifyZstdTree,
  waitForProcess,
} from '../compressed-writer';
import { copyFullTable } from '../copy-writer';
import { writePgDumpFilterFile, writeSkippedTablesFile } from '../pg-filter';
import {
  listRelationsWithoutDumpAccess,
  listTablesWithUnreadableOwnedSequence,
  schemasWithoutUsage,
  type TableWithUnreadableOwnedSequence,
} from '../schema';
import { dumpPostgresSchema } from '../schema-dump';

function hashFileSync(filePath: string): string {
  const hash = createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buf = new Uint8Array(64 * 1024);

  try {
    let bytes = 0;

    while ((bytes = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytes));
    }
  } finally {
    fs.closeSync(fd);
  }

  return hash.digest('hex');
}

async function hashTree(dir: string, base: string): Promise<string[]> {
  const lines: string[] = [];
  const entries = await fsp.readdir(dir, { withFileTypes: true });

  for (const entry of [...entries].sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).replaceAll('\\', '/');

    if (entry.isDirectory()) {
      lines.push(...(await hashTree(full, base)));
    } else if (entry.isFile()) {
      lines.push(`${hashFileSync(full)}  ${rel}`);
    }
  }

  return lines;
}

function relationKey(ref: TableRef): string {
  return `${ref.schema}.${ref.table}`;
}

/**
 * pg_dump arguments for a directory-format dump.
 * Exclusions go through --filter=FILE to avoid ARG_MAX (spawn E2BIG).
 */
export function buildLogicalDumpArgs(options: {
  host: string;
  port: number;
  user: string;
  database: string;
  jobs: number;
  outputDir: string;
  filterFile: string;
}): string[] {
  return [
    '-n',
    '19',
    'pg_dump',
    '-h',
    options.host,
    '-p',
    String(options.port),
    '-U',
    options.user,
    '-d',
    options.database,
    '-Fd',
    '-j',
    String(Math.max(1, options.jobs)),
    '--compress=zstd:3',
    '--no-owner',
    '--no-privileges',
    `--filter=${options.filterFile}`,
    '-f',
    options.outputDir,
  ];
}

async function scanDumpExclusions(
  source: SourceConfig,
  database: string,
  preferredSchemas?: string[],
): Promise<{
  excludeRelations: TableRef[];
  fallbackTables: TableWithUnreadableOwnedSequence[];
  excludeSchemas: string[];
  skippedTables: SkippedTable[];
}> {
  const client = new Client({
    host: source.host,
    port: source.port,
    user: source.user,
    password: source.password,
    database,
    connectionTimeoutMillis: 15_000,
  });

  await client.connect();

  try {
    const schemas = preferredSchemas?.length ? preferredSchemas : undefined;
    const [noAccess, fallbackTables, unusedSchemas] = await Promise.all([
      listRelationsWithoutDumpAccess(client, schemas),
      listTablesWithUnreadableOwnedSequence(client, schemas),
      schemas ? Promise.resolve([] as string[]) : schemasWithoutUsage(client),
    ]);

    const fallbackKeys = new Set(
      fallbackTables.map((table) => relationKey(table)),
    );
    const excludeMap = new Map<string, TableRef>();

    for (const relation of noAccess) {
      excludeMap.set(relationKey(relation), relation);
    }

    for (const table of fallbackTables) {
      excludeMap.set(relationKey(table), {
        schema: table.schema,
        table: table.table,
      });
    }

    const skippedTables: SkippedTable[] = [
      ...noAccess
        .filter((relation) => !fallbackKeys.has(relationKey(relation)))
        .map((relation) => ({
          schema: relation.schema,
          table: relation.table,
          reason: 'no SELECT privilege',
        })),
      ...fallbackTables.map((table) => ({
        schema: table.schema,
        table: table.table,
        reason: `sequence(s) ${table.sequenceLabels.join(
          ', ',
        )} not readable; data in logical-fallback`,
      })),
    ];

    return {
      excludeRelations: [...excludeMap.values()],
      fallbackTables,
      excludeSchemas: unusedSchemas,
      skippedTables,
    };
  } finally {
    await client.end();
  }
}

async function writeLogicalFallback(options: {
  source: SourceConfig;
  database: string;
  runId: string;
  fallbackDir: string;
  tables: TableWithUnreadableOwnedSequence[];
  signal?: AbortSignal;
  progress?: BackupProgressSink | null;
}): Promise<void> {
  const { source, database, runId, fallbackDir, tables, signal, progress } =
    options;

  if (tables.length === 0) {
    return;
  }

  if (fs.existsSync(fallbackDir)) {
    fs.rmSync(fallbackDir, { recursive: true, force: true });
  }

  fs.mkdirSync(fallbackDir, { recursive: true });

  progress?.onLog(
    `logical-fallback capturing ${tables.length} table(s) with unreadable owned sequences`,
    'warn',
  );

  const schemaPath = path.join(fallbackDir, 'schema.sql.zst');
  await dumpPostgresSchema({
    host: source.host,
    port: source.port,
    user: source.user,
    password: source.password,
    database,
    includeTables: tables.map((table) => ({
      schema: table.schema,
      table: table.table,
    })),
    outputPath: schemaPath,
    signal,
  });

  const client = new Client({
    host: source.host,
    port: source.port,
    user: source.user,
    password: source.password,
    database,
    connectionTimeoutMillis: 15_000,
  });

  await client.connect();

  try {
    for (const table of tables) {
      if (signal?.aborted) {
        throw new BackupCancelledError(runId);
      }

      const fileName = `${table.schema}.${table.table}.csv.zst`;
      const outputPath = path.join(fallbackDir, fileName);
      progress?.onLog(`logical-fallback COPY ${table.schema}.${table.table}`);
      await copyFullTable({
        client,
        schema: table.schema,
        table: table.table,
        outputPath,
        signal,
      });
    }
  } finally {
    await client.end();
  }

  const readme = [
    'Logical fallback for tables whose owned sequences the backup role cannot SELECT.',
    'Main pg_dump -Fd archive excludes these tables; restore them separately:',
    '',
    '1. zstd -dc schema.sql.zst | psql -d <target_db>',
    "2. For each *.csv.zst:  \\copy schema.table FROM PROGRAM 'zstd -dc file.csv.zst' CSV HEADER",
    '3. Reset sequences from max(id), e.g.:',
    "   SELECT setval(pg_get_serial_sequence('schema.table','id'), COALESCE((SELECT MAX(id) FROM schema.table), 1));",
    '',
    'Tables:',
    ...tables.map(
      (table) =>
        `- ${table.schema}.${table.table} (sequence ${table.sequenceLabels.join(
          ', ',
        )})`,
    ),
    '',
  ].join('\n');

  await fsp.writeFile(path.join(fallbackDir, 'README.txt'), readme, {
    mode: 0o600,
  });
}

/**
 * Weekly logical dump via pg_dump -Fd --compress=zstd for fast parallel restore.
 * Only objects the backup role can already SELECT are included.
 */
export async function backupPgLogicalDump(options: {
  source: SourceConfig;
  database: string;
  backupDir: string;
  runId: string;
  jobs: number;
  excludeTableData: string[];
  preferredSchemas?: string[];
  verifyArchive?: boolean;
  signal?: AbortSignal;
  progress?: BackupProgressSink | null;
}): Promise<DatabaseRunResult> {
  const {
    source,
    database,
    backupDir,
    runId,
    jobs,
    excludeTableData,
    preferredSchemas,
    verifyArchive = true,
    signal,
    progress,
  } = options;

  const dbRunDir = path.join(backupDir, 'runs', runId, database);
  const finalDir = path.join(dbRunDir, 'logical');
  const partialDir = `${finalDir}.partial`;
  const filterPath = path.join(dbRunDir, 'dump.filter');
  const tocPath = path.join(dbRunDir, 'logical.toc');
  const fallbackDir = path.join(dbRunDir, 'logical-fallback');

  if (fs.existsSync(partialDir)) {
    fs.rmSync(partialDir, { recursive: true, force: true });
  }

  fs.mkdirSync(dbRunDir, { recursive: true });

  const { excludeRelations, fallbackTables, excludeSchemas, skippedTables } =
    await scanDumpExclusions(source, database, preferredSchemas);

  if (skippedTables.length > 0) {
    const preview = skippedTables
      .slice(0, 20)
      .map((relation) => `${relation.schema}.${relation.table}`)
      .join(', ');
    const suffix =
      skippedTables.length > 20 ? ` (+${skippedTables.length - 20} more)` : '';
    progress?.onLog(
      `logical dump skipping/fallback ${skippedTables.length} relation(s): ${preview}${suffix}`,
      'warn',
    );
  }

  await writePgDumpFilterFile(filterPath, {
    includeSchemas: preferredSchemas,
    excludeSchemas,
    excludeTables: excludeRelations,
    excludeTableData,
  });

  progress?.onLog(`logical dump starting ${database}`);

  const args = buildLogicalDumpArgs({
    host: source.host,
    port: source.port,
    user: source.user,
    database,
    jobs,
    outputDir: partialDir,
    filterFile: filterPath,
  });

  const dumpProc = spawnIsolated(
    'nice',
    args,
    {
      PGPASSWORD: source.password ?? '',
    },
    { stdout: 'ignore' },
  );

  const abortHandler = (): void => {
    if (dumpProc.exitCode === null && !dumpProc.killed) {
      dumpProc.kill('SIGKILL');
    }
  };

  signal?.addEventListener('abort', abortHandler, { once: true });

  try {
    if (signal?.aborted) {
      throw new BackupCancelledError(runId);
    }

    await waitForProcess(dumpProc, 'pg_dump-logical', [0], {
      idleTimeoutMs: 2 * 60 * 60 * 1000,
      watchPath: partialDir,
      absoluteTimeoutMs: 24 * 60 * 60 * 1000,
    });

    // Write TOC to a file (not a pipe) so large dumps cannot hang on stdout.
    const listProc = spawnIsolated(
      'pg_restore',
      ['--list', '-f', tocPath, partialDir],
      {},
      { stdout: 'ignore' },
    );
    await waitForProcess(listProc, 'pg_restore-list', [0], {
      absoluteTimeoutMs: 15 * 60 * 1000,
    });

    if (verifyArchive) {
      progress?.onLog(`logical dump verifying zstd archives for ${database}`);
      await verifyZstdTree(partialDir);
    }

    const sums = await hashTree(partialDir, partialDir);
    await fsp.writeFile(
      path.join(partialDir, 'SHA256SUMS'),
      `${sums.join('\n')}\n`,
      { mode: 0o600 },
    );

    if (fs.existsSync(finalDir)) {
      fs.rmSync(finalDir, { recursive: true, force: true });
    }

    await fsp.rename(partialDir, finalDir);

    await writeLogicalFallback({
      source,
      database,
      runId,
      fallbackDir,
      tables: fallbackTables,
      signal,
      progress,
    });

    await writeSkippedTablesFile(dbRunDir, skippedTables);

    progress?.onLog(`logical dump complete ${database} -> ${finalDir}`);

    return {
      database,
      group: source.group,
      profile: source.group === 'HIS' ? 'adempiere' : 'envers',
      status: 'ok',
      watermarkBefore: null,
      captured: null,
      watermarkAfter: null,
      chunks: [
        {
          key: `logical:${database}`,
          file: finalDir,
          rowCount: -1,
          bytes: sums.length,
          sha256: createHash('sha256').update(sums.join('\\n')).digest('hex'),
          fromExclusive: '0',
          toInclusive: '0',
        },
      ],
      skippedTables,
    };
  } catch (error) {
    const cancelled =
      Boolean(signal?.aborted) ||
      (error instanceof Error &&
        /cancel|abort|terminat|query_canceled|57014/i.test(error.message));

    // On cancel, free space. On post-dump failures (verify/hash/rename), keep
    // logical.partial — next run already wipes leftover .partial at start.
    if (cancelled && fs.existsSync(partialDir)) {
      fs.rmSync(partialDir, { recursive: true, force: true });
    }

    if (cancelled) {
      throw new BackupCancelledError(runId);
    }

    try {
      await writeSkippedTablesFile(dbRunDir, skippedTables);
    } catch {
      // ignore
    }

    const baseMessage = error instanceof Error ? error.message : String(error);
    const preservedHint = fs.existsSync(partialDir)
      ? ` (preserved ${partialDir})`
      : '';

    return {
      database,
      group: source.group,
      profile: source.group === 'HIS' ? 'adempiere' : 'envers',
      status: 'error',
      watermarkBefore: null,
      captured: null,
      watermarkAfter: null,
      chunks: [],
      skippedTables,
      error: `${baseMessage}${preservedHint}`,
    };
  } finally {
    signal?.removeEventListener('abort', abortHandler);
  }
}
