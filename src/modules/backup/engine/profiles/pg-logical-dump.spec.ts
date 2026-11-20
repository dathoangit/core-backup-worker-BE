import { describe, expect, it } from '@jest/globals';

import { formatPgDumpFilterLines } from '../pg-filter';
import { buildLogicalDumpArgs } from './pg-logical-dump.profile';

describe('buildLogicalDumpArgs', () => {
  it('uses --filter and does not pass per-table excludes on argv', () => {
    const args = buildLogicalDumpArgs({
      host: '10.0.0.1',
      port: 5432,
      user: 'emr_stpaul',
      database: 'signer',
      jobs: 4,
      outputDir: '/tmp/signer.partial',
      filterFile: '/tmp/signer.dump.filter',
    });

    expect(args).toContain('--filter=/tmp/signer.dump.filter');
    expect(args).not.toContain('--exclude-table');
    expect(args).not.toContain('--exclude-table-data');
    expect(args.filter((a) => a === '-n')).toEqual(['-n']);
  });
});

describe('formatPgDumpFilterLines', () => {
  it('quotes mixed-case identifiers for exclude table', () => {
    const lines = formatPgDumpFilterLines({
      includeSchemas: ['adempiere'],
      excludeTables: [
        { schema: 'signer', table: 'nguoi_than' },
        { schema: 'adempiere', table: 'HEN_KHAM_LAI1111_SEQ' },
      ],
      excludeTableData: ['adempiere.ad_changelog'],
    });

    expect(lines).toContain('include schema "adempiere"');
    expect(lines).toContain('exclude table "signer"."nguoi_than"');
    expect(lines).toContain('exclude table "adempiere"."HEN_KHAM_LAI1111_SEQ"');
    expect(lines).toContain('exclude table data "adempiere"."ad_changelog"');
  });

  it('handles 10k relations without throwing (E2BIG regression guard)', () => {
    const excludeTables = Array.from({ length: 10_000 }, (_, i) => ({
      schema: 'adempiere',
      table: `rel_${i}`,
    }));

    const lines = formatPgDumpFilterLines({
      includeSchemas: ['adempiere'],
      excludeTables,
    });

    expect(lines).toHaveLength(10_001);
    expect(lines[0]).toBe('include schema "adempiere"');
    expect(lines.at(-1)).toBe('exclude table "adempiere"."rel_9999"');

    const body = `${lines.join('\n')}\n`;
    // ARG_MAX on the worker is 131072; filter body may be larger and is fine.
    expect(body.length).toBeGreaterThan(131_072);
  });
});
