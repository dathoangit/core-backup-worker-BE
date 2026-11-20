import { spawn } from 'node:child_process';
import fs, { createReadStream } from 'node:fs';
import path from 'node:path';
import { type Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';

import {
  Injectable,
  Logger,
  NotFoundException,
  RequestTimeoutException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Client } from 'pg';
import { type Repository } from 'typeorm';

import { BackupConfigService } from '../backup-config.service';
import { BackupRunEntity } from '../entities/backup-run.entity';
import {
  RestorePlanService,
  type RestorePlanStep,
} from '../zones/restore-plan.service';
import {
  type BackupLookupMatchedBy,
  type BackupLookupResponse,
  PATIENT_HISTORY_FIELD_WHITELIST,
} from './backup-lookup.types';
import {
  buildFieldDiff,
  formatHoChiMinh,
  isPatientHistoryArtifact,
  matchPatientHistoryRow,
  nullIfEmpty,
  pickWhitelistedFields,
} from './backup-lookup.util';
import { iterateCsvRecords } from './csv-record-stream';

const DATABASE = 'produce';
const LOOKUP_TIMEOUT_MS = 60_000;
const MAX_FILES_TO_SCAN = 80;

@Injectable()
export class BackupLookupService {
  private readonly logger = new Logger(BackupLookupService.name);

  constructor(
    private readonly restorePlan: RestorePlanService,
    private readonly backupConfig: BackupConfigService,
    @InjectRepository(BackupRunEntity)
    private readonly backupRunRepo: Repository<BackupRunEntity>,
  ) {}

  async lookupPatientHistory(
    query: string,
    compareLive = true,
  ): Promise<BackupLookupResponse> {
    const q = query.trim();

    if (!q) {
      throw new NotFoundException('Query is empty');
    }

    const started = Date.now();
    const plan = await this.restorePlan.buildPlan(DATABASE);
    const steps = plan.steps
      .filter((step) => isPatientHistoryArtifact(step.absolutePath))
      .toReversed();

    if (steps.length === 0) {
      throw new NotFoundException(
        'No his_patienthistory backup artifacts found for produce',
      );
    }

    let scanned = 0;

    for (const step of steps.slice(0, MAX_FILES_TO_SCAN)) {
      if (Date.now() - started > LOOKUP_TIMEOUT_MS) {
        throw new RequestTimeoutException(
          `Lookup timed out after ${LOOKUP_TIMEOUT_MS}ms while scanning backup artifacts`,
        );
      }

      scanned += 1;
      const hit = await this.findInFile(step.absolutePath, q);

      if (!hit) {
        continue;
      }

      const fields = pickWhitelistedFields(hit.row);
      const savedAt = await this.resolveSavedAt(step);
      const backup = {
        runId: step.runId,
        relativePath: step.relativePath,
        kind: step.kind,
        savedAt,
        rowCreatedAt: nullIfEmpty(fields.created),
        rowUpdatedAt: nullIfEmpty(fields.updated),
        fields,
      };

      let live: BackupLookupResponse['live'] = null;
      let diff: BackupLookupResponse['diff'] = [];

      if (compareLive) {
        try {
          live = await this.fetchLive(hit.matchedBy, q);

          if (live) {
            diff = buildFieldDiff(fields, live.fields);
          }
        } catch (error) {
          this.logger.warn(
            `Live compare failed for q=${q}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          live = null;
          diff = [];
        }
      }

      this.logger.log(
        `lookup q=${q} matchedBy=${hit.matchedBy} run=${step.runId} file=${step.relativePath} scanned=${scanned}`,
      );

      return {
        query: q,
        matchedBy: hit.matchedBy,
        backup,
        live,
        diff,
      };
    }

    throw new NotFoundException(
      `No his_patienthistory row matching "${q}" in the latest backup chain (scanned ${scanned} files)`,
    );
  }

  private async resolveSavedAt(step: RestorePlanStep): Promise<string> {
    if (step.runId && step.runId !== 'snapshots') {
      const run = await this.backupRunRepo.findOne({
        where: { runId: step.runId },
      });

      if (run?.finishedAt) {
        return formatHoChiMinh(run.finishedAt);
      }

      if (run?.startedAt) {
        return formatHoChiMinh(run.startedAt);
      }
    }

    const stat = await fs.promises.stat(step.absolutePath);

    return formatHoChiMinh(stat.mtime);
  }

  private async findInFile(
    absolutePath: string,
    query: string,
  ): Promise<{
    matchedBy: BackupLookupMatchedBy;
    row: Record<string, string>;
  } | null> {
    if (!fs.existsSync(absolutePath)) {
      return null;
    }

    const input = this.openDecompressedStream(absolutePath);

    try {
      for await (const row of iterateCsvRecords(input)) {
        const matchedBy = matchPatientHistoryRow(row, query);

        if (matchedBy) {
          input.destroy();

          return { matchedBy, row };
        }
      }
    } catch (error) {
      input.destroy();

      throw error;
    }

    return null;
  }

  private openDecompressedStream(absolutePath: string): Readable {
    const lower = absolutePath.toLowerCase();

    if (lower.endsWith('.csv.zst')) {
      const child = spawn('zstd', ['-dc', absolutePath], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        this.logger.debug(`zstd: ${chunk.toString('utf8').trim()}`);
      });

      if (!child.stdout) {
        throw new Error(`Failed to spawn zstd for ${absolutePath}`);
      }

      const out = child.stdout;

      const killChild = () => {
        if (child.killed) {
          return;
        }

        child.kill('SIGTERM');
      };

      out.on('close', killChild);
      out.on('error', killChild);

      return out;
    }

    if (lower.endsWith('.csv.gz')) {
      return createReadStream(absolutePath).pipe(createGunzip());
    }

    if (lower.endsWith('.csv')) {
      return createReadStream(absolutePath);
    }

    throw new Error(
      `Unsupported backup artifact: ${path.basename(absolutePath)}`,
    );
  }

  private async fetchLive(
    matchedBy: BackupLookupMatchedBy,
    query: string,
  ): Promise<BackupLookupResponse['live']> {
    const his = await this.backupConfig.loadSource('HIS', 'HIS');

    if (!his || his.reachability !== 'ready') {
      return null;
    }

    const client = new Client({
      host: his.host,
      port: his.port,
      user: his.user,
      password: his.password,
      database: DATABASE,
      connectionTimeoutMillis: 10_000,
    });

    await client.connect();

    try {
      await client.query(`SET TIME ZONE 'Asia/Ho_Chi_Minh'`);
      await client.query(`SET statement_timeout = 15000`);
      const columns = PATIENT_HISTORY_FIELD_WHITELIST.join(', ');
      let sql: string;
      let params: string[];

      if (matchedBy === 'his_patientdocument') {
        sql = `SELECT ${columns} FROM adempiere.his_patienthistory WHERE his_patientdocument = $1 LIMIT 1`;
        params = [query];
      } else if (matchedBy === 'value') {
        sql = `SELECT ${columns} FROM adempiere.his_patienthistory WHERE value = $1 LIMIT 1`;
        params = [query];
      } else {
        sql = `SELECT ${columns} FROM adempiere.his_patienthistory WHERE his_patienthistory_id::text = $1 LIMIT 1`;
        params = [query];
      }

      const result = await client.query(sql, params);

      if (result.rowCount === 0) {
        return null;
      }

      const raw = result.rows[0] as Record<string, unknown>;
      const normalized: Record<string, string | null> = {};

      for (const key of PATIENT_HISTORY_FIELD_WHITELIST) {
        normalized[key] = this.stringifyPgValue(raw[key]);
      }

      const fields = pickWhitelistedFields(normalized);

      return {
        rowCreatedAt: nullIfEmpty(fields.created),
        rowUpdatedAt: nullIfEmpty(fields.updated),
        fields,
      };
    } finally {
      await client.end().catch(() => {
        /* ignore close errors */
      });
    }
  }

  private stringifyPgValue(value: unknown): string | null {
    if (value === null || value === undefined) {
      return null;
    }

    if (value instanceof Date) {
      return formatHoChiMinh(value);
    }

    return String(value);
  }
}
