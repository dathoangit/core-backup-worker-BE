import { describe, expect, it } from '@jest/globals';

import {
  aggregateBackupFolders,
  kindFromPath,
  tableLabelFromChunkKey,
} from './backup-files.util';

describe('kindFromPath', () => {
  it('detects kind from path segments', () => {
    expect(kindFromPath('/vol/runs/r1/db/cdc/x.csv.zst')).toBe('cdc');
    expect(kindFromPath('/vol/runs/r1/db/append/x.csv.gz')).toBe('append');
    expect(kindFromPath('/vol/runs/r1/db/logical/dump.sql.zst')).toBe(
      'logical',
    );
    expect(kindFromPath('/vol/snapshots/produce/t.csv.gz')).toBe('snapshot');
    expect(kindFromPath('/vol/runs/r1/db/full/t.csv.gz')).toBe('full');
  });
});

describe('tableLabelFromChunkKey', () => {
  it('parses schema.table keyset keys', () => {
    expect(tableLabelFromChunkKey('public.orders:10:20')).toBe('public.orders');
  });

  it('parses envers keys', () => {
    expect(tableLabelFromChunkKey('envers.patch.emr.note:1:9')).toBe(
      'emr.note',
    );
    expect(tableLabelFromChunkKey('envers.deletes.emr.note:1:9')).toBe(
      'emr.note',
    );
  });

  it('parses cdc keys', () => {
    expect(tableLabelFromChunkKey('cdc.patch.ad_user:1:2:0')).toBe('ad_user');
    expect(tableLabelFromChunkKey('cdc.deletes:1:2')).toBe('deletes');
  });

  it('returns null for logical dumps', () => {
    expect(tableLabelFromChunkKey('logical:produce')).toBeNull();
  });
});

describe('aggregateBackupFolders', () => {
  it('groups chunks by run, database, and kind', () => {
    const folders = aggregateBackupFolders([
      {
        runId: 'run-2',
        startedAt: '2026-11-20T01:00:00.000Z',
        finishedAt: '2026-11-20T01:10:00.000Z',
        sourceGroup: 'HIS',
        database: 'produce',
        kind: 'cdc',
        folder: 'runs/run-2/produce/cdc',
        chunkKey: 'cdc.patch.ad_user:1:2:0',
        sizeBytes: 100,
        rowCount: 10,
      },
      {
        runId: 'run-2',
        startedAt: '2026-11-20T01:00:00.000Z',
        finishedAt: '2026-11-20T01:10:00.000Z',
        sourceGroup: 'HIS',
        database: 'produce',
        kind: 'cdc',
        folder: 'runs/run-2/produce/cdc',
        chunkKey: 'cdc.patch.ad_role:1:2:0',
        sizeBytes: 50,
        rowCount: 5,
      },
      {
        runId: 'run-1',
        startedAt: '2026-11-19T02:00:00.000Z',
        finishedAt: null,
        sourceGroup: 'EMR',
        database: 'emr',
        kind: 'logical',
        folder: 'runs/run-1/emr/logical',
        chunkKey: 'logical:emr',
        sizeBytes: 1000,
        rowCount: 0,
      },
    ]);

    expect(folders).toHaveLength(2);
    expect(folders[0]?.runId).toBe('run-2');
    expect(folders[0]?.tables).toEqual(['ad_role', 'ad_user']);
    expect(folders[0]?.fileCount).toBe(2);
    expect(folders[0]?.sizeBytes).toBe(150);
    expect(folders[0]?.rowCount).toBe(15);

    expect(folders[1]?.runId).toBe('run-1');
    expect(folders[1]?.kind).toBe('logical');
    expect(folders[1]?.tables).toEqual([]);
    expect(folders[1]?.sizeBytes).toBe(1000);
  });
});
