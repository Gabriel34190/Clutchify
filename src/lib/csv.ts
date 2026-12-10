/**
 * Minimal RFC 4180 CSV reader/writer (no dependency).
 * Reading accepts `,` or `;` (detected from the header line), quoted fields, CRLF and a BOM.
 * Writing uses `;` and a BOM so that Excel (French locale included) opens files directly.
 */

export type CsvRow = Record<string, string>;

export const CSV_DELIMITER = ';';

function detectDelimiter(text: string): string {
  const firstLine = text.slice(0, text.search(/\r?\n|$/));
  const count = (candidate: string) => firstLine.split(candidate).length - 1;
  return count(';') > count(',') ? ';' : ',';
}

/** Parses CSV text into rows keyed by the (trimmed, lower-cased) header names. */
export function parseCsv(input: string): CsvRow[] {
  const text = input.replace(/^﻿/, '');
  const delimiter = detectDelimiter(text);
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index++;
        } else quoted = false;
      } else field += char;
      continue;
    }
    if (char === '"' && field === '') quoted = true;
    else if (char === delimiter) {
      record.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else field += char;
  }
  if (field !== '' || record.length) {
    record.push(field);
    records.push(record);
  }
  const nonEmpty = records.filter((row) => row.some((value) => value.trim() !== ''));
  if (nonEmpty.length === 0) return [];
  const header = nonEmpty[0]!.map((name) => name.trim().toLowerCase());
  return nonEmpty.slice(1).map((row) => Object.fromEntries(header.map((column, index) => [column, (row[index] ?? '').trim()])));
}

function escape(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = value instanceof Date ? value.toISOString() : String(value);
  return /[";\n\r,]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Serializes rows; columns follow `columns` order. */
export function toCsv(columns: string[], rows: Record<string, unknown>[]): string {
  const lines = [columns.join(CSV_DELIMITER), ...rows.map((row) => columns.map((column) => escape(row[column])).join(CSV_DELIMITER))];
  return `﻿${lines.join('\r\n')}\r\n`;
}
