export type BackupLookupMatchedBy =
  | 'his_patientdocument'
  | 'value'
  | 'his_patienthistory_id';

export type BackupLookupFields = Record<string, string | null>;

export interface BackupLookupSource {
  runId: string;
  relativePath: string;
  kind: string;
  /** When the backup artifact was written to disk (ISO, Asia/Ho_Chi_Minh wall). */
  savedAt: string;
  rowCreatedAt: string | null;
  rowUpdatedAt: string | null;
  fields: BackupLookupFields;
}

export interface BackupLookupLive {
  rowCreatedAt: string | null;
  rowUpdatedAt: string | null;
  fields: BackupLookupFields;
}

export interface BackupLookupDiff {
  field: string;
  backup: string | null;
  live: string | null;
}

export interface BackupLookupResponse {
  query: string;
  matchedBy: BackupLookupMatchedBy;
  backup: BackupLookupSource;
  live: BackupLookupLive | null;
  diff: BackupLookupDiff[];
}

export const PATIENT_HISTORY_FIELD_WHITELIST = [
  'his_patienthistory_id',
  'value',
  'name',
  'his_patientdocument',
  'his_patienttracking',
  'id_no',
  'birthday',
  'his_gender',
  'age',
  'his_patienttype',
  'isinpatient',
  'patientstate',
  'medicalrecordtype',
  'his_medicalrecordtype_id',
  'his_department_id',
  'regdate',
  'accepteddate',
  'timegoin',
  'created',
  'updated',
  'isactive',
  'first_diagnostic',
  'inhospital_diagdisease',
  'inhospital_diagdiseasetext',
  'outpatientdiagnostic',
  'assurancenumber',
  'assurancepercent',
  'tel_no',
  'address1',
  'address2',
  'guardianname',
  'weight',
  'height',
  'pulse',
  'temperature',
  'bloodpressure',
] as const;
