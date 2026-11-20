import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from '@jest/globals';

import {
  formatPgDumpFilterLines,
  writePgDumpFilterFile,
  writeSkippedTablesFile,
} from './pg-filter';

describe('pg-filter', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('writes a filter file with quoted identifiers', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'pg-filter-'));
    dirs.push(dir);
    const filePath = path.join(dir, 'dump.filter');

    await writePgDumpFilterFile(filePath, {
      includeSchemas: ['adempiere'],
      excludeSchemas: ['secret'],
      excludeTables: [{ schema: 'adempiere', table: 'HEN_KHAM_LAI1111_SEQ' }],
      includeTables: [{ schema: 'medical_incident', table: 'bao_cao' }],
      excludeTableData: ['adempiere.ad_changelog'],
    });

    const body = readFileSync(filePath, 'utf8');
    expect(body).toContain('include schema "adempiere"\n');
    expect(body).toContain('exclude schema "secret"\n');
    expect(body).toContain(
      'exclude table "adempiere"."HEN_KHAM_LAI1111_SEQ"\n',
    );
    expect(body).toContain('include table "medical_incident"."bao_cao"\n');
    expect(body).toContain('exclude table data "adempiere"."ad_changelog"\n');
  });

  it('writes skipped-tables.json', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'skipped-'));
    dirs.push(dir);

    await writeSkippedTablesFile(dir, [
      {
        schema: 'signer',
        table: 'nguoi_than',
        reason: 'no SELECT privilege',
      },
    ]);

    const parsed = JSON.parse(
      readFileSync(path.join(dir, 'skipped-tables.json'), 'utf8'),
    ) as Array<{ schema: string; table: string; reason: string }>;

    expect(parsed).toEqual([
      {
        schema: 'signer',
        table: 'nguoi_than',
        reason: 'no SELECT privilege',
      },
    ]);
  });

  it('ignores malformed excludeTableData entries', () => {
    expect(
      formatPgDumpFilterLines({
        excludeTableData: ['', 'noscale', 'ok.table'],
      }),
    ).toEqual(['exclude table data "ok"."table"']);
  });
});
