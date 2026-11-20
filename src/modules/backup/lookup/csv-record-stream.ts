import { type Readable } from 'node:stream';

/**
 * Minimal RFC4180 CSV parser for backup artifacts (supports quoted multiline).
 * Yields row objects keyed by header names from the first record.
 */
export async function* iterateCsvRecords(
  stream: Readable,
): AsyncGenerator<Record<string, string>> {
  let headers: string[] | null = null;
  let field = '';
  let row: string[] = [];
  let inQuotes = false;
  let prevWasQuote = false;

  const flushField = () => {
    row.push(field);
    field = '';
  };

  const flushRow = (): Record<string, string> | null => {
    flushField();
    const cells = row;
    row = [];
    prevWasQuote = false;

    if (cells.length === 1 && cells[0] === '' && headers !== null) {
      return null;
    }

    if (headers === null) {
      headers = cells.map((h) => h.trim());

      return null;
    }

    const record: Record<string, string> = {};

    for (const [i, header] of headers.entries()) {
      record[header] = cells[i] ?? '';
    }

    return record;
  };

  for await (const chunk of stream) {
    const text =
      typeof chunk === 'string'
        ? chunk
        : (chunk as Buffer | Uint8Array).toString();

    for (const element of text) {
      const ch = element;

      if (inQuotes) {
        if (ch === '"') {
          // Lookahead handled via prevWasQuote on next char, or end of quoted field
          prevWasQuote = true;
          inQuotes = false;
          continue;
        }

        field += ch;
        continue;
      }

      if (prevWasQuote && ch === '"') {
        // Escaped quote ""
        field += '"';
        inQuotes = true;
        prevWasQuote = false;
        continue;
      }

      prevWasQuote = false;

      if (ch === '"') {
        inQuotes = true;
        continue;
      }

      if (ch === ',') {
        flushField();
        continue;
      }

      if (ch === '\n') {
        const record = flushRow();

        if (record) {
          yield record;
        }

        continue;
      }

      if (ch === '\r') {
        continue;
      }

      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    const record = flushRow();

    if (record) {
      yield record;
    }
  }
}
