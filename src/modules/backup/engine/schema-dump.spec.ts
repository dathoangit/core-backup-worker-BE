import { describe, expect, it } from '@jest/globals';

import { buildSchemaDumpArgs } from './schema-dump';

describe('buildSchemaDumpArgs', () => {
  it('uses --filter when filterFile is provided', () => {
    const args = buildSchemaDumpArgs({
      host: '10.0.0.1',
      port: 5432,
      user: 'emr_stpaul',
      database: 'signer',
      filterFile: '/tmp/schema.filter',
    });

    expect(args).toContain('--schema-only');
    expect(args).toContain('--filter=/tmp/schema.filter');
    expect(args).not.toContain('--exclude-table');
  });

  it('keeps legacy exclude-table argv when no filterFile', () => {
    const args = buildSchemaDumpArgs({
      host: '10.0.0.1',
      port: 5432,
      user: 'emr_stpaul',
      database: 'signer',
      excludeTables: [{ schema: 'signer', table: 'nguoi_than' }],
    });

    expect(args).toContain('--schema-only');
    expect(args).toContain('--exclude-table');
    expect(args).toContain('"signer"."nguoi_than"');
  });
});
