import { describe, expect, it } from '@jest/globals';

import {
  isLisArchiveTable,
  isMssqlPermissionError,
  qualifiedTableName,
} from './lis-table-classify';

describe('lis-table-classify', () => {
  it('flags yearly archive tables before the current year', () => {
    expect(isLisArchiveTable('tbl_result_2017', 2026)).toBe(true);
    expect(isLisArchiveTable('dbo_tbl_result_2018', 2026)).toBe(true);
    expect(isLisArchiveTable('deliverysampletypedetail_2020', 2026)).toBe(true);
    expect(isLisArchiveTable('tbl_Result_Attribute_2025', 2026)).toBe(true);
  });

  it('keeps current-year and non-year tables for incremental', () => {
    expect(isLisArchiveTable('tbl_result_2026', 2026)).toBe(false);
    expect(isLisArchiveTable('tbl_Result', 2026)).toBe(false);
    expect(isLisArchiveTable('tbl_Patient_His', 2026)).toBe(false);
    expect(isLisArchiveTable('Config_Header', 2026)).toBe(false);
  });

  it('detects MSSQL permission errors without treating timeout as cancel-only', () => {
    expect(
      isMssqlPermissionError(
        "The SELECT permission was denied on the object 'Secret'",
      ),
    ).toBe(true);
    expect(isMssqlPermissionError('Login failed for user')).toBe(false);
    expect(isMssqlPermissionError('Timeout: Request failed to complete')).toBe(
      false,
    );
  });

  it('builds qualified names', () => {
    expect(qualifiedTableName('dbo', 'tbl_Result')).toBe('dbo.tbl_Result');
  });
});
