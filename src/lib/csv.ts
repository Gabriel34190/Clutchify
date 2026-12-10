/**
 * Minimal RFC 4180 CSV reader/writer (no dependency).
 * Reading accepts `,` or `;` (detected from the header line), quoted fields, CRLF and a BOM.
 * Writing uses `;` and a BOM so that Excel (French locale included) opens files directly.
 */

export type CsvRow = Record<string, string>;

export const CSV_DELIMITER = ';';

function detectDelimiter(text: string): string {
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const count = (c: string) => firstLine.split(c).length - 1;
  return count(';') > count(',') ? ';' : ',';
}

/** Parses CSV text into rows keyed by the (trimmed, lower-cased) header names. */
export function parseCsv(input: string): CsvRow[] {
  const text = input.replace(/^﻿/, '');
  const d = detectDelimiter(text);
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === '') quoted = true;
    else if (c === d) {
      record.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || record.length) {
    record.push(field);
    records.push(record);
  }
  const nonEmpty = records.filter((r) => r.some((v) => v.trim() !== ''));
  if (nonEmpty.length === 0) return [];
  const header = nonEmpty[0]!.map((h) => h.trim().toLowerCase());
  return nonEmpty.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? '').trim()])));
}

function escape(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = value instanceof Date ? value.toISOString() : String(value);
  return /[";\n\r,]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Serializes rows; columns follow `columns` order. */
export function toCsv(columns: string[], rows: Record<string, unknown>[]): string {
  const lines = [columns.join(CSV_DELIMITER), ...rows.map((r) => columns.map((c) => escape(r[c])).join(CSV_DELIMITER))];
  return `﻿${lines.join('\r\n')}\r\n`;
}
