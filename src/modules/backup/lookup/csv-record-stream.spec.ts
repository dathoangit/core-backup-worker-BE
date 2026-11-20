import { Readable } from 'node:stream';

import { iterateCsvRecords } from './csv-record-stream';

async function collect(csv: string): Promise<Array<Record<string, string>>> {
  const stream = Readable.from([csv]);
  const rows: Array<Record<string, string>> = [];

  for await (const row of iterateCsvRecords(stream)) {
    rows.push(row);
  }

  return rows;
}

describe('iterateCsvRecords', () => {
  it('parses simple rows', async () => {
    const rows = await collect(
      'his_patienthistory_id,value,name\n1,A,Alice\n2,B,Bob\n',
    );

    expect(rows).toEqual([
      { his_patienthistory_id: '1', value: 'A', name: 'Alice' },
      { his_patienthistory_id: '2', value: 'B', name: 'Bob' },
    ]);
  });

  it('parses quoted multiline fields', async () => {
    const rows = await collect('id,note\n1,"line1\nline2"\n2,ok\n');

    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ id: '1', note: 'line1\nline2' });
    expect(rows[1]).toEqual({ id: '2', note: 'ok' });
  });

  it('parses escaped quotes', async () => {
    const rows = await collect('id,name\n1,"A ""quoted"" name"\n');

    expect(rows[0]).toEqual({ id: '1', name: 'A "quoted" name' });
  });
});
