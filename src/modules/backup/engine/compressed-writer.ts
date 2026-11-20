import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { type Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

export type CompressionCodec = 'zstd' | 'gzip';

export interface CompressionSettings {
  codec: CompressionCodec;
  level: number;
  threads: number;
  verify: boolean;
}

const DEFAULT_SETTINGS: CompressionSettings = {
  codec: 'zstd',
  level: 3,
  threads: 4,
  verify: true,
};

let defaultSettings: CompressionSettings = { ...DEFAULT_SETTINGS };

const activeChildren = new Set<ChildProcess>();
const activePartialFiles = new Set<string>();

export function setDefaultCompressionSettings(
  settings: Partial<CompressionSettings>,
): void {
  defaultSettings = {
    ...defaultSettings,
    ...settings,
  };
}

export function getDefaultCompressionSettings(): CompressionSettings {
  return { ...defaultSettings };
}

export function compressedCsvExt(
  codec: CompressionCodec = defaultSettings.codec,
): string {
  return codec === 'gzip' ? '.csv.gz' : '.csv.zst';
}

export function compressedSqlExt(
  codec: CompressionCodec = defaultSettings.codec,
): string {
  return codec === 'gzip' ? '.sql.gz' : '.sql.zst';
}

export function isCompressedCsvName(name: string): boolean {
  return name.endsWith('.csv.zst') || name.endsWith('.csv.gz');
}

export function compressedCsvSuffixPattern(): RegExp {
  return /\.csv\.(zst|gz)$/;
}

/** Kill in-flight zstd/pg children and remove .partial files (SIGTERM/shutdown). */
export function killActiveCompressionChildren(): void {
  for (const proc of activeChildren) {
    if (proc.exitCode === null && !proc.killed) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }

  for (const partial of activePartialFiles) {
    try {
      fs.unlinkSync(partial);
    } catch {
      // ignore
    }
  }

  activePartialFiles.clear();
}

function minimalEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    PATH:
      process.env.PATH ||
      '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: process.env.HOME || '/tmp',
    LANG: process.env.LANG || 'C.UTF-8',
    ...extra,
  };
}

export type SpawnStdoutMode = 'consume' | 'ignore';

export interface SpawnIsolatedOptions {
  /**
   * `consume` — caller reads stdout (pipe).
   * `ignore` — discard stdout so a large listing cannot fill the pipe and hang.
   */
  stdout?: SpawnStdoutMode;
  /** Close stdin immediately when the child does not need it. */
  closeStdin?: boolean;
}

export function spawnIsolated(
  command: string,
  args: string[],
  extraEnv: Record<string, string> = {},
  options?: SpawnIsolatedOptions,
): ChildProcess {
  const stdoutMode = options?.stdout ?? 'consume';
  const closeStdin =
    options?.closeStdin ?? (stdoutMode === 'ignore' ? true : false);

  const proc = spawn(command, args, {
    stdio: ['pipe', stdoutMode === 'ignore' ? 'ignore' : 'pipe', 'pipe'],
    shell: false,
    env: minimalEnv(extraEnv),
  });

  if (closeStdin) {
    try {
      proc.stdin?.end();
    } catch {
      // ignore
    }
  }

  activeChildren.add(proc);
  proc.once('close', () => {
    activeChildren.delete(proc);
  });

  return proc;
}

export interface WaitForProcessOptions {
  /** Kill if no stderr / watchPath growth for this long. */
  idleTimeoutMs?: number;
  /** Kill if the process exceeds this wall time. */
  absoluteTimeoutMs?: number;
  /** Directory or file whose size growth resets the idle timer. */
  watchPath?: string;
}

function pathFootprint(target: string): number {
  try {
    const stat = fs.statSync(target);

    if (!stat.isDirectory()) {
      return stat.size;
    }

    let total = 0;
    const stack = [target];

    while (stack.length > 0) {
      const current = stack.pop()!;
      let entries: fs.Dirent[];

      try {
        entries = fs.readdirSync(current, { withFileTypes: true });
      } catch {
        continue;
      }

      for (const entry of entries) {
        const full = path.join(current, entry.name);

        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile()) {
          try {
            total += fs.statSync(full).size;
          } catch {
            // ignore
          }
        }
      }
    }

    return total;
  } catch {
    return -1;
  }
}

export function waitForProcess(
  proc: ChildProcess,
  name: string,
  allowedExitCodes: number[] = [0],
  options?: WaitForProcessOptions,
): Promise<void> {
  const maxStderrBytes = 16 * 1024;
  const idleTimeoutMs = options?.idleTimeoutMs;
  const absoluteTimeoutMs = options?.absoluteTimeoutMs;
  const watchPath = options?.watchPath;

  return new Promise((resolve, reject) => {
    let stderrText = '';
    let settled = false;
    let lastActivityAt = Date.now();
    let lastFootprint = watchPath ? pathFootprint(watchPath) : -1;
    let idleTimer: NodeJS.Timeout | null = null;
    let absoluteTimer: NodeJS.Timeout | null = null;
    let watchTimer: NodeJS.Timeout | null = null;

    const touchActivity = (): void => {
      lastActivityAt = Date.now();
    };

    const cleanupTimers = (): void => {
      if (idleTimer) {
        clearInterval(idleTimer);
        idleTimer = null;
      }

      if (absoluteTimer) {
        clearTimeout(absoluteTimer);
        absoluteTimer = null;
      }

      if (watchTimer) {
        clearInterval(watchTimer);
        watchTimer = null;
      }
    };

    const fail = (error: Error): void => {
      if (settled) {
        return;
      }

      settled = true;
      cleanupTimers();

      if (proc.exitCode === null && !proc.killed) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }

      reject(error);
    };

    const succeed = (): void => {
      if (settled) {
        return;
      }

      settled = true;
      cleanupTimers();
      resolve();
    };

    proc.stderr?.on('data', (chunk: Buffer | string) => {
      touchActivity();
      stderrText += typeof chunk === 'string' ? chunk : chunk.toString('utf8');

      if (stderrText.length > maxStderrBytes) {
        stderrText = stderrText.slice(-maxStderrBytes);
      }
    });

    proc.once('error', (err) => {
      fail(new Error(`Cannot start process [${name}]: ${err.message}`));
    });

    proc.once('close', (code, signal) => {
      if (settled) {
        return;
      }

      const trimmed = stderrText.trim();

      if (code !== null && allowedExitCodes.includes(code)) {
        succeed();

        return;
      }

      fail(
        new Error(
          `Process [${name}] failed (exit code: ${code}, signal: ${signal}). ${trimmed}`,
        ),
      );
    });

    if (watchPath && idleTimeoutMs && idleTimeoutMs > 0) {
      watchTimer = setInterval(() => {
        const footprint = pathFootprint(watchPath);

        if (footprint > lastFootprint) {
          lastFootprint = footprint;
          touchActivity();
        }
      }, 30_000);
      watchTimer.unref?.();
    }

    if (idleTimeoutMs && idleTimeoutMs > 0) {
      idleTimer = setInterval(
        () => {
          if (Date.now() - lastActivityAt >= idleTimeoutMs) {
            fail(
              new Error(
                `Process [${name}] idle for ${idleTimeoutMs}ms (no stderr/output growth); killed`,
              ),
            );
          }
        },
        Math.min(30_000, Math.max(5000, Math.floor(idleTimeoutMs / 6))),
      );
      idleTimer.unref?.();
    }

    if (absoluteTimeoutMs && absoluteTimeoutMs > 0) {
      absoluteTimer = setTimeout(() => {
        fail(
          new Error(
            `Process [${name}] exceeded absolute timeout ${absoluteTimeoutMs}ms; killed`,
          ),
        );
      }, absoluteTimeoutMs);
      absoluteTimer.unref?.();
    }
  });
}

/** Floor/ceiling for per-archive `zstd -t` wall time on cold storage. */
const ZSTD_VERIFY_MIN_MS = 30 * 60 * 1000;
const ZSTD_VERIFY_MAX_MS = 6 * 60 * 60 * 1000;
/** Conservative sustained throughput assumption for `zstd -t` on large dumps. */
const ZSTD_VERIFY_BYTES_PER_SEC = 5 * 1024 * 1024;

/**
 * Absolute timeout for verifying one zstd archive, scaled by on-disk size.
 * Fixed 15m caps kill large HIS dumps mid-verify after multi-hour pg_dump.
 */
export function zstdVerifyAbsoluteTimeoutMs(sizeBytes: number): number {
  const safeSize = Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : 0;
  const sizedMs = Math.ceil(safeSize / ZSTD_VERIFY_BYTES_PER_SEC) * 1000;

  return Math.min(ZSTD_VERIFY_MAX_MS, Math.max(ZSTD_VERIFY_MIN_MS, sizedMs));
}

async function verifyZstdArchive(filePath: string): Promise<void> {
  let sizeBytes = 0;

  try {
    sizeBytes = fs.statSync(filePath).size;
  } catch {
    sizeBytes = 0;
  }

  const verifyProc = spawnIsolated(
    'zstd',
    ['-t', '-q', filePath],
    {},
    { stdout: 'ignore' },
  );
  await waitForProcess(verifyProc, 'zstd-verify', [0], {
    absoluteTimeoutMs: zstdVerifyAbsoluteTimeoutMs(sizeBytes),
  });
}

/** Verify every `*.dat.zst` (and plain `*.zst`) under a pg_dump -Fd directory. */
export async function verifyZstdTree(dir: string): Promise<void> {
  const stack = [dir];

  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];

    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const full = path.join(current, entry.name);

      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name.endsWith('.zst')) {
        await verifyZstdArchive(full);
      }
    }
  }
}

export interface WriteCompressedOptions {
  codec?: CompressionCodec;
  level?: number;
  threads?: number;
  verify?: boolean;
  signal?: AbortSignal;
  onBytes?: (delta: number) => void;
}

/**
 * Compress a readable stream to outputPath via zstd (or gzip fallback).
 * Writes to .partial, fsyncs, optionally runs zstd -t, then atomic rename.
 */
export async function writeStreamToCompressedFile(
  source: Readable,
  outputPath: string,
  options?: WriteCompressedOptions,
): Promise<{ bytes: number; sha256: string; md5: string }> {
  const codec = options?.codec ?? defaultSettings.codec;
  const level =
    options?.level ?? (codec === 'gzip' ? 6 : defaultSettings.level);
  const threads = options?.threads ?? defaultSettings.threads;
  const verify = options?.verify ?? defaultSettings.verify;
  const signal = options?.signal;

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  const tmpPath = `${outputPath}.partial`;

  if (fs.existsSync(tmpPath)) {
    fs.unlinkSync(tmpPath);
  }

  if (signal?.aborted) {
    throw new Error('Compression aborted before start');
  }

  activePartialFiles.add(tmpPath);

  const sha256 = createHash('sha256');
  const md5 = createHash('md5');
  const hasher = new Transform({
    transform(chunk, _encoding, callback) {
      sha256.update(chunk);
      md5.update(chunk);
      const size = Buffer.isBuffer(chunk)
        ? chunk.byteLength
        : Buffer.byteLength(chunk as string);

      if (size > 0) {
        options?.onBytes?.(size);
      }

      callback(null, chunk);
    },
  });

  let zstdProc: ChildProcess | null = null;

  const abortHandler = (): void => {
    try {
      source.destroy();
    } catch {
      // ignore
    }

    if (zstdProc && zstdProc.exitCode === null && !zstdProc.killed) {
      try {
        zstdProc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  };

  signal?.addEventListener('abort', abortHandler, { once: true });

  try {
    const writeStream = fs.createWriteStream(tmpPath, { mode: 0o600 });

    if (codec === 'gzip') {
      const gzip = createGzip({ level });
      await pipeline(source, gzip, hasher, writeStream);
    } else {
      zstdProc = spawnIsolated('nice', [
        '-n',
        '19',
        'zstd',
        `-${level}`,
        `-T${threads}`,
        '--check',
        '-q',
      ]);

      await Promise.all([
        pipeline(source, zstdProc.stdin!),
        pipeline(zstdProc.stdout!, hasher, writeStream),
        waitForProcess(zstdProc, 'zstd', [0]),
      ]);
    }

    const synced = await fsp.open(tmpPath, 'r+');

    try {
      await synced.sync();
    } finally {
      await synced.close();
    }

    if (codec === 'zstd' && verify) {
      await verifyZstdArchive(tmpPath);
    }

    await fsp.rename(tmpPath, outputPath);
    activePartialFiles.delete(tmpPath);

    const bytes = fs.statSync(outputPath).size;

    return {
      bytes,
      sha256: sha256.digest('hex'),
      md5: md5.digest('hex'),
    };
  } catch (error) {
    if (zstdProc && zstdProc.exitCode === null && !zstdProc.killed) {
      try {
        zstdProc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }

    await fsp.unlink(tmpPath).catch(() => null);
    activePartialFiles.delete(tmpPath);

    if (signal?.aborted) {
      throw new Error('Compression aborted');
    }

    throw error;
  } finally {
    signal?.removeEventListener('abort', abortHandler);
  }
}
