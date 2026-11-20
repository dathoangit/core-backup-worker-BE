import {
  buildFieldDiff,
  isPatientHistoryArtifact,
  matchPatientHistoryRow,
  pickAllFields,
  pickWhitelistedFields,
} from './backup-lookup.util';

describe('backup-lookup.util', () => {
  describe('isPatientHistoryArtifact', () => {
    it('accepts his_patienthistory patch files', () => {
      expect(
        isPatientHistoryArtifact(
          'cdc/patch_his_patienthistory_1210229435_1211553106_5000.csv.zst',
        ),
      ).toBe(true);
    });

    it('rejects contract patienthistory files', () => {
      expect(
        isPatientHistoryArtifact(
          'cdc/patch_his_contract_patienthistory_1210229435_1211553106_0.csv.zst',
        ),
      ).toBe(false);
    });

    it('accepts full dump naming', () => {
      expect(
        isPatientHistoryArtifact(
          'full/adempiere.his_patienthistory.0_1000.000001.csv.zst',
        ),
      ).toBe(true);
    });
  });

  describe('matchPatientHistoryRow', () => {
    const row = {
      his_patienthistory_id: '5019493',
      value: '2611085723',
      his_patientdocument: '2611196106',
      name: 'TEST',
    };

    it('matches by document', () => {
      expect(matchPatientHistoryRow(row, '2611196106')).toBe(
        'his_patientdocument',
      );
    });

    it('matches by value', () => {
      expect(matchPatientHistoryRow(row, '2611085723')).toBe('value');
    });

    it('matches by id', () => {
      expect(matchPatientHistoryRow(row, '5019493')).toBe(
        'his_patienthistory_id',
      );
    });

    it('returns null when no match', () => {
      expect(matchPatientHistoryRow(row, 'nope')).toBeNull();
    });
  });

  describe('pickWhitelistedFields + buildFieldDiff', () => {
    it('keeps whitelist only and diffs changed fields', () => {
      const backup = pickWhitelistedFields({
        his_patienthistory_id: '1',
        value: 'A',
        name: 'Old',
        patientstate: 'InHospital',
        updated: '2026-11-19 21:52:47',
        combineinfo: 'SHOULD_NOT_APPEAR',
      });
      const live = pickWhitelistedFields({
        his_patienthistory_id: '1',
        value: 'A',
        name: 'Old',
        patientstate: 'WaitAccept',
        updated: '2026-11-19 23:47:31',
      });

      expect(backup.combineinfo).toBeUndefined();
      expect(backup.name).toBe('Old');

      const diff = buildFieldDiff(backup, live);
      const fields = diff.map((d) => d.field);

      expect(fields).toEqual(
        expect.arrayContaining(['patientstate', 'updated']),
      );
      expect(fields).not.toContain('name');
    });
  });

  describe('pickAllFields', () => {
    it('keeps every column on the backup row, including ones outside the short list', () => {
      const fields = pickAllFields({
        his_patienthistory_id: '1',
        name: 'Old',
        combineinfo: 'FULL_TEXT',
        empty_col: '',
        missing: null,
      });

      expect(fields).toEqual({
        his_patienthistory_id: '1',
        name: 'Old',
        combineinfo: 'FULL_TEXT',
        empty_col: null,
        missing: null,
      });
    });
  });

  describe('newest-first semantics', () => {
    it('first match in reversed restore order wins', () => {
      const steps = [
        { file: 'full/adempiere.his_patienthistory.csv.zst', era: 'old' },
        {
          file: 'cdc/patch_his_patienthistory_1_2_0.csv.zst',
          era: 'new',
        },
        {
          file: 'cdc/patch_his_contract_patienthistory_1_2_0.csv.zst',
          era: 'noise',
        },
      ];

      const ordered = steps
        .filter((s) => isPatientHistoryArtifact(s.file))
        .reverse();

      expect(ordered.map((s) => s.era)).toEqual(['new', 'old']);
    });
  });
});
