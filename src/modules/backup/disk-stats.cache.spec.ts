import { execFile } from 'node:child_process';
import fs from 'node:fs';

jest.mock('node:child_process', () => ({
  execFile: jest.fn(),
}));

jest.mock('node:fs', () => ({
  existsSync: jest.fn(),
  statfsSync: jest.fn(),
}));

import {
  collectBackupDiskUsage,
  readBackupDiskCapacity,
  resetBackupDiskUsageCache,
} from './disk-stats.util';

const mockedExecFile = execFile as unknown as jest.MockedFunction<
  typeof execFile
>;
const mockedExistsSync = fs.existsSync as unknown as jest.MockedFunction<
  typeof fs.existsSync
>;
const mockedStatfsSync = fs.statfsSync as unknown as jest.MockedFunction<
  typeof fs.statfsSync
>;

describe('collectBackupDiskUsage cache', () => {
  const input = {
    diskPath: '/backup',
    metaPath: '/backup',
    volumePaths: ['/backup/his', '/backup/emr', '/backup/lis'],
  };

  beforeEach(() => {
    resetBackupDiskUsageCache();
    delete process.env.BACKUP_DISK_DEMO_USED_PERCENT;
    jest.clearAllMocks();
    jest.useRealTimers();

    mockedExistsSync.mockReturnValue(true);
    mockedStatfsSync.mockReturnValue({
      type: 0,
      bsize: 1024,
      blocks: 1000,
      bfree: 400,
      bavail: 400,
      files: 0,
      ffree: 0,
    } as fs.StatsFs);

    mockedExecFile.mockImplementation((...callArgs: unknown[]) => {
      const args = callArgs[1] as string[] | undefined;
      const optionsOrCallback = callArgs[2];
      const maybeCallback = callArgs[3];
      const target = args?.[args.length - 1] ?? '/backup';
      const cb =
        typeof optionsOrCallback === 'function'
          ? (optionsOrCallback as (
              error: Error | null,
              stdout: string,
              stderr: string,
            ) => void)
          : (maybeCallback as
              | ((error: Error | null, stdout: string, stderr: string) => void)
              | undefined);

      setTimeout(() => {
        cb?.(null, `10\t${target}\n`, '');
      }, 40);

      return {} as ReturnType<typeof execFile>;
    });
  });

  afterEach(() => {
    resetBackupDiskUsageCache();
  });

  it('shares one in-flight scan across concurrent callers', async () => {
    const [first, second] = await Promise.all([
      collectBackupDiskUsage(input),
      collectBackupDiskUsage(input),
    ]);

    expect(first).toEqual(second);
    expect(mockedExecFile).toHaveBeenCalledTimes(3);
    expect(first.exists).toBe(true);
    expect(first.totalBytes).toBe(1000 * 1024);
  });

  it('serves cached results within TTL without spawning du again', async () => {
    await collectBackupDiskUsage(input);
    expect(mockedExecFile).toHaveBeenCalledTimes(3);

    mockedExecFile.mockClear();
    const cached = await collectBackupDiskUsage(input);

    expect(mockedExecFile).not.toHaveBeenCalled();
    expect(cached.exists).toBe(true);
    expect(cached.usedPercent).toBe(60);
  });

  it('readBackupDiskCapacity uses statfs only', () => {
    const disk = readBackupDiskCapacity(input);

    expect(mockedExecFile).not.toHaveBeenCalled();
    expect(disk.exists).toBe(true);
    expect(disk.totalBytes).toBe(1000 * 1024);
    expect(disk.freeBytes).toBe(400 * 1024);
    expect(disk.usedPercent).toBe(60);
    expect(disk.folders.map((folder) => folder.id)).toEqual(['other', 'free']);
  });
});
