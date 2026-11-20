import { describe, expect, it } from '@jest/globals';

import {
  buildUnreadableSequenceTablesSql,
  dedupeTablesWithUnreadableSequences,
} from './schema';

describe('buildUnreadableSequenceTablesSql', () => {
  it('keeps OWNED BY / identity path and nextval via pg_attrdef', () => {
    const sql = buildUnreadableSequenceTablesSql(
      'AND n.nspname = ANY($1::text[])',
    );

    expect(sql).toContain("d.deptype IN ('a', 'i')");
    expect(sql).toContain('pg_attrdef');
    expect(sql).toContain("d.classid = 'pg_attrdef'::regclass");
    expect(sql).toContain("d.deptype = 'n'");
    expect(sql).toContain('UNION');
    expect(sql).toContain('AND n.nspname = ANY($1::text[])');
    expect(sql).toContain("s.relkind = 'S'");
    expect(sql).toContain('sequence_oid');
    expect(sql).not.toContain('has_sequence_privilege');
  });
});

describe('dedupeTablesWithUnreadableSequences', () => {
  it('merges multiple sequences for the same table into one COPY target', () => {
    const deduped = dedupeTablesWithUnreadableSequences([
      {
        schema: 'medical_incident',
        table: 'thanh_vien_cham_diem_tieu_muc',
        sequenceSchema: 'medical_incident',
        sequenceName: 'thanh_vien_cham_diem_tieu_muc_id_seq',
      },
      {
        schema: 'medical_incident',
        table: 'thanh_vien_cham_diem_tieu_muc',
        sequenceSchema: 'medical_incident',
        sequenceName: 'other_sq',
      },
      {
        schema: 'signer',
        table: 'dm_bieu_mau',
        sequenceSchema: 'signer',
        sequenceName: 'dm_bieu_mau_sq',
      },
    ]);

    expect(deduped).toHaveLength(2);
    expect(deduped[0]).toMatchObject({
      schema: 'medical_incident',
      table: 'thanh_vien_cham_diem_tieu_muc',
      sequenceLabels: [
        'medical_incident.thanh_vien_cham_diem_tieu_muc_id_seq',
        'medical_incident.other_sq',
      ],
    });
    expect(deduped[1]).toMatchObject({
      schema: 'signer',
      table: 'dm_bieu_mau',
      sequenceLabels: ['signer.dm_bieu_mau_sq'],
    });
  });

  it('ignores duplicate sequence labels for the same table', () => {
    const deduped = dedupeTablesWithUnreadableSequences([
      {
        schema: 's',
        table: 't',
        sequenceSchema: 's',
        sequenceName: 't_id_seq',
      },
      {
        schema: 's',
        table: 't',
        sequenceSchema: 's',
        sequenceName: 't_id_seq',
      },
    ]);

    expect(deduped).toEqual([
      {
        schema: 's',
        table: 't',
        sequenceSchema: 's',
        sequenceName: 't_id_seq',
        sequenceLabels: ['s.t_id_seq'],
      },
    ]);
  });
});
