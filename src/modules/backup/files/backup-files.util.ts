export type BackupFileKind = 'full' | 'append' | 'cdc' | 'snapshot' | 'logical';

export interface BackupFolderChunkInput {
  runId: string;
  startedAt: string;
  finishedAt?: string | null;
  sourceGroup: string;
  database: string;
  kind: BackupFileKind;
  /** Relative folder path under a volume root (forward slashes). */
  folder: string;
  chunkKey: string;
  sizeBytes: number;
  rowCount: number;
}

export interface BackupFolderEntry {
  folder: string;
  runId: string;
  sourceGroup: string;
  database: string;
  kind: BackupFileKind;
  startedAt: string;
  finishedAt: string | null;
  tables: string[];
  fileCount: number;
  rowCount: number;
  sizeBytes: number;
}

export function kindFromPath(filePath: string): BackupFileKind {
  const normalized = filePath.replaceAll('\\', '/');

  if (normalized.includes('/snapshots/')) {
    return 'snapshot';
  }

  if (normalized.includes('/logical/')) {
    return 'logical';
  }

  if (normalized.includes('/append/')) {
    return 'append';
  }

  if (normalized.includes('/cdc/')) {
    return 'cdc';
  }

  return 'full';
}

/**
 * Extract a human-readable table label from a chunk key.
 * Returns null for logical dumps (full database, no per-table keys).
 */
export function tableLabelFromChunkKey(key: string): string | null {
  const trimmed = key.trim();

  if (!trimmed || trimmed.startsWith('logical:')) {
    return null;
  }

  if (trimmed.startsWith('cdc.deletes:')) {
    return 'deletes';
  }

  const cdcPatch = trimmed.match(/^cdc\.patch\.([^:]+):/);

  if (cdcPatch?.[1]) {
    return cdcPatch[1];
  }

  const envers = trimmed.match(/^envers\.(?:patch|deletes)\.([^.]+\.[^:]+):/);

  if (envers?.[1]) {
    return envers[1];
  }

  // schema.table:from:to
  const colon = trimmed.indexOf(':');
  const head = colon >= 0 ? trimmed.slice(0, colon) : trimmed;

  if (head.includes('.')) {
    return head;
  }

  return head || null;
}

export function aggregateBackupFolders(
  chunks: BackupFolderChunkInput[],
): BackupFolderEntry[] {
  interface Acc {
    folder: string;
    runId: string;
    sourceGroup: string;
    database: string;
    kind: BackupFileKind;
    startedAt: string;
    finishedAt: string | null;
    tables: Set<string>;
    fileCount: number;
    rowCount: number;
    sizeBytes: number;
  }

  const byKey = new Map<string, Acc>();

  for (const chunk of chunks) {
    const key = `${chunk.runId}\0${chunk.database}\0${chunk.kind}`;
    let acc = byKey.get(key);

    if (!acc) {
      acc = {
        folder: chunk.folder,
        runId: chunk.runId,
        sourceGroup: chunk.sourceGroup,
        database: chunk.database,
        kind: chunk.kind,
        startedAt: chunk.startedAt,
        finishedAt: chunk.finishedAt ?? null,
        tables: new Set(),
        fileCount: 0,
        rowCount: 0,
        sizeBytes: 0,
      };
      byKey.set(key, acc);
    }

    acc.fileCount += 1;
    acc.rowCount += Math.max(chunk.rowCount, 0);
    acc.sizeBytes += Math.max(chunk.sizeBytes, 0);

    const table = tableLabelFromChunkKey(chunk.chunkKey);

    if (table) {
      acc.tables.add(table);
    }
  }

  return [...byKey.values()]
    .map((acc) => ({
      folder: acc.folder,
      runId: acc.runId,
      sourceGroup: acc.sourceGroup,
      database: acc.database,
      kind: acc.kind,
      startedAt: acc.startedAt,
      finishedAt: acc.finishedAt,
      tables: [...acc.tables].sort((a, b) => a.localeCompare(b)),
      fileCount: acc.fileCount,
      rowCount: acc.rowCount,
      sizeBytes: acc.sizeBytes,
    }))
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
