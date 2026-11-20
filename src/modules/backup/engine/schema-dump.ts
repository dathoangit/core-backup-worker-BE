import fs from 'node:fs';
import path from 'node:path';

import { type TableRef } from '../types';
import {
  spawnIsolated,
  waitForProcess,
  writeStreamToCompressedFile,
} from './compressed-writer';
import { qualifyTable } from './copy-writer';
import { writePgDumpFilterFile } from './pg-filter';

export function buildSchemaDumpArgs(options: {
  host: string;
  port: number;
  user: string;
  database: string;
  filterFile?: string;
  /** @deprecated Prefer filterFile; kept for tests that assert legacy shape. */
  schemas?: string[];
  /** @deprecated Prefer filterFile. */
  excludeTables?: TableRef[];
}): string[] {
  const args = [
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
    '--schema-only',
    '--no-owner',
    '--no-privileges',
  ];

  if (options.filterFile) {
    args.push(`--filter=${options.filterFile}`);

    return args;
  }

  if (options.schemas && options.schemas.length > 0) {
    for (const schema of options.schemas) {
      args.push('-n', schema);
    }
  }

  for (const table of options.excludeTables ?? []) {
    args.push('--exclude-table', qualifyTable(table.schema, table.table));
  }

  return args;
}

export async function dumpPostgresSchema(options: {
  host: string;
  port: number;
  user: string;
  password?: string;
  database: string;
  schemas?: string[];
  excludeTables?: TableRef[];
  includeTables?: TableRef[];
  filterFile?: string;
  outputPath: string;
  signal?: AbortSignal;
}): Promise<string> {
  const {
    host,
    port,
    user,
    password,
    database,
    schemas,
    excludeTables,
    includeTables,
    outputPath,
    signal,
  } = options;

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  let filterFile = options.filterFile;

  if (
    !filterFile &&
    ((schemas && schemas.length > 0) ||
      (excludeTables && excludeTables.length > 0) ||
      (includeTables && includeTables.length > 0))
  ) {
    filterFile = path.join(
      path.dirname(outputPath),
      `${path.basename(outputPath)}.filter`,
    );
    await writePgDumpFilterFile(filterFile, {
      includeSchemas:
        includeTables && includeTables.length > 0 ? undefined : schemas,
      excludeTables,
      includeTables,
    });
  }

  const args = buildSchemaDumpArgs({
    host,
    port,
    user,
    database,
    filterFile,
    schemas: filterFile ? undefined : schemas,
    excludeTables: filterFile ? undefined : excludeTables,
  });

  const dumpProc = spawnIsolated(
    'nice',
    args,
    {
      PGPASSWORD: password ?? '',
    },
    { stdout: 'consume', closeStdin: true },
  );

  const abortHandler = (): void => {
    if (dumpProc.exitCode === null && !dumpProc.killed) {
      dumpProc.kill('SIGKILL');
    }
  };

  signal?.addEventListener('abort', abortHandler, { once: true });

  try {
    await Promise.all([
      writeStreamToCompressedFile(dumpProc.stdout!, outputPath, {
        signal,
      }),
      waitForProcess(dumpProc, 'pg_dump-schema', [0], {
        absoluteTimeoutMs: 6 * 60 * 60 * 1000,
      }),
    ]);
  } finally {
    signal?.removeEventListener('abort', abortHandler);
  }

  return outputPath;
}
