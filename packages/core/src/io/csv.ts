/**
 * CSV reading and writing (RFC 4180 plus what spreadsheet exports produce):
 * quoted fields with doubled quotes, line breaks inside quotes, CRLF or LF,
 * an optional UTF-8 byte order mark, and a configurable separator.
 */

/** U+FEFF byte order mark (written without an escape on purpose). */
export const BOM = String.fromCharCode(0xfeff);

export const CSV_SEPARATORS = [',', ';', '\t', ':', '-', '.'] as const;

/** Parses CSV text into rows of fields. Quotes may appear anywhere (lenient). */
export function parseCsv(text: string, separator = ','): string[][] {
  const input = text.startsWith(BOM) ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let fieldStarted = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    if (quoted) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
      fieldStarted = true;
    } else if (char === separator) {
      row.push(field);
      field = '';
      fieldStarted = false;
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      fieldStarted = false;
    } else {
      field += char;
      fieldStarted = true;
    }
  }
  if (fieldStarted || field || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // Blank lines carry no data.
  return rows.filter((cells) => cells.some((cell) => cell !== ''));
}

/** Guesses the separator from the first line (the one that splits it most). */
export function detectSeparator(text: string): string {
  const firstLine = (text.startsWith(BOM) ? text.slice(1) : text).split(/\r?\n/, 1)[0] ?? '';
  let best = ',';
  let bestCount = 0;
  for (const separator of [',', ';', '\t']) {
    const count = parseCsv(firstLine, separator)[0]?.length ?? 0;
    if (count > bestCount) {
      best = separator;
      bestCount = count;
    }
  }
  return best;
}

/** Quotes every field like KeePassXC CsvExporter::addColumn. */
export function csvRow(fields: string[]): string {
  return fields.map((field) => `"${field.replace(/"/g, '""')}"`).join(',');
}

/** Decodes file bytes; UTF-8 unless told otherwise (TextDecoder labels). */
export function decodeText(bytes: Uint8Array, encoding = 'utf-8'): string {
  if (encoding === 'utf-8' && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  return new TextDecoder(encoding).decode(bytes);
}
