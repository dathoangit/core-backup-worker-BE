/**
 * Heuristics for LIS (MSSQL snapshot) table classification.
 * Archive yearly partitions are skipped on incremental; weekly full re-dumps them.
 */

const YEAR_SUFFIX = /(?:^|[._-])(20\d{2})$/i;

/** True when table name ends with a calendar year before `nowYear` (e.g. tbl_result_2017). */
export function isLisArchiveTable(
  tableName: string,
  nowYear: number = new Date().getFullYear(),
): boolean {
  const match = YEAR_SUFFIX.exec(tableName.trim());

  if (!match) {
    return false;
  }

  const year = Number.parseInt(match[1], 10);

  return Number.isFinite(year) && year >= 2000 && year < nowYear;
}

export function isMssqlPermissionError(message: string): boolean {
  return /permission|denied|not authorized|cannot find the object|invalid object name|select permission/i.test(
    message,
  );
}

export function qualifiedTableName(schema: string, table: string): string {
  return `${schema}.${table}`;
}
