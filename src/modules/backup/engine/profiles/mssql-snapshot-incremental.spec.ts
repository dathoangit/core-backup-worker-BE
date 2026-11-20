import { describe, expect, it } from '@jest/globals';

import { isLisArchiveTable } from './lis-table-classify';

function sqlLiteral(value: unknown): string {
  if (typeof value === 'number' || typeof value === 'bigint') {
    return String(value);
  }

  const text = String(value).replaceAll("'", "''");

  return `N'${text}'`;
}

/** Mirrors keyset lower-bound used by the snapshot profile. */
function keysetWhereClause(
  keyColumn: string,
  lastValue: unknown,
  formatLiteral: (value: unknown) => string,
): string {
  if (lastValue === undefined || lastValue === 'full') {
    return '';
  }

  return ` WHERE [${keyColumn}] > ${formatLiteral(lastValue)}`;
}

describe('mssql snapshot incremental bounds', () => {
  it('omits WHERE on full / first chunk', () => {
    expect(keysetWhereClause('Id', undefined, sqlLiteral)).toBe('');
    expect(keysetWhereClause('Id', 'full', sqlLiteral)).toBe('');
  });

  it('bounds incremental keyset above the stored watermark', () => {
    expect(keysetWhereClause('Id', 1000, sqlLiteral)).toBe(
      ' WHERE [Id] > 1000',
    );
    expect(keysetWhereClause('Code', 'ABC', sqlLiteral)).toBe(
      " WHERE [Code] > N'ABC'",
    );
  });

  it('skips archive partitions on incremental classification', () => {
    const tables = [
      'tbl_Result',
      'tbl_result_2015',
      'tbl_Result_Attribute_2025',
      'tbl_Patient_His',
    ];
    const forIncr = tables.filter((name) => !isLisArchiveTable(name, 2026));

    // 2025 suffix is archive when nowYear=2026; current hot tables stay.
    expect(forIncr).toEqual(['tbl_Result', 'tbl_Patient_His']);
  });
});
