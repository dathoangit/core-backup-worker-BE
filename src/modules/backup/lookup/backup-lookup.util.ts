import {
  type BackupLookupDiff,
  type BackupLookupFields,
  type BackupLookupMatchedBy,
  PATIENT_HISTORY_FIELD_WHITELIST,
} from './backup-lookup.types';

const TZ = 'Asia/Ho_Chi_Minh';

/** True for HIS patient-history CSV artifacts; excludes contract table. */
export function isPatientHistoryArtifact(fileNameOrPath: string): boolean {
  const base = fileNameOrPath.split(/[/\\]/).pop() ?? fileNameOrPath;
  const lower = base.toLowerCase();

  if (lower.includes('contract_patienthistory')) {
    return false;
  }

  return (
    lower.includes('his_patienthistory') ||
    lower.includes('adempiere.his_patienthistory')
  );
}

export function matchPatientHistoryRow(
  row: Record<string, string | undefined | null>,
  query: string,
): BackupLookupMatchedBy | null {
  const q = query.trim();

  if (!q) {
    return null;
  }

  const document = String(row.his_patientdocument ?? '').trim();
  const value = String(row.value ?? '').trim();
  const id = String(row.his_patienthistory_id ?? '').trim();

  if (document === q) {
    return 'his_patientdocument';
  }

  if (value === q) {
    return 'value';
  }

  if (id === q) {
    return 'his_patienthistory_id';
  }

  return null;
}

function cellValue(raw: string | undefined | null): string | null {
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }

  return String(raw);
}

export function pickWhitelistedFields(
  row: Record<string, string | undefined | null>,
): BackupLookupFields {
  const out: BackupLookupFields = {};

  for (const key of PATIENT_HISTORY_FIELD_WHITELIST) {
    out[key] = cellValue(row[key]);
  }

  return out;
}

/** Every column present on the backup row. Empty cells become null. */
export function pickAllFields(
  row: Record<string, string | undefined | null>,
): BackupLookupFields {
  const out: BackupLookupFields = {};

  for (const key of Object.keys(row)) {
    if (!key) {
      continue;
    }

    out[key] = cellValue(row[key]);
  }

  return out;
}

function normalizeComparable(value: string | null): string {
  if (value === null) {
    return '';
  }

  return value
    .trim()
    .replace('T', ' ')
    .replace(/Z$/, '')
    .replace(/\.\d+$/, '');
}

export function buildFieldDiff(
  backup: BackupLookupFields,
  live: BackupLookupFields,
): BackupLookupDiff[] {
  const keys = new Set([...Object.keys(backup), ...Object.keys(live)]);
  const diffs: BackupLookupDiff[] = [];

  for (const field of [...keys].sort((a, b) => a.localeCompare(b))) {
    const b = normalizeComparable(backup[field] ?? null);
    const l = normalizeComparable(live[field] ?? null);

    if (b !== l) {
      diffs.push({
        field,
        backup: backup[field] ?? null,
        live: live[field] ?? null,
      });
    }
  }

  return diffs;
}

/** Format a Date as local wall time in Asia/Ho_Chi_Minh (no Z suffix). */
export function formatHoChiMinh(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? '00';

  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get(
    'minute',
  )}:${get('second')}`;
}

export function nullIfEmpty(value: string | null | undefined): string | null {
  if (value === undefined || value === null) {
    return null;
  }

  const trimmed = String(value).trim();

  return trimmed === '' ? null : trimmed;
}
