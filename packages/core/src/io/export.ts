/**
 * Plaintext exports (PLAN.md §6 M3): CSV with KeePassXC's columns
 * (src/format/CsvExporter.cpp), KeePass XML (kdbxweb), and a printable HTML
 * page laid out like src/format/HtmlExporter.cpp. The recycle bin is left
 * out of every export.
 *
 * The HTML page escapes every vault string, links only http(s) addresses and
 * carries a CSP that forbids scripts, so a hostile entry cannot turn the
 * printout into a page that runs code (invariant I9 applies to files too).
 */
import { resolvedField } from '../placeholders/index';
import { readTotp, writeTotpSettings } from '../totp/index';
import { fieldValue, isStandardField } from '../vault/entry-data';
import { recycleBin, rootGroup } from '../vault/groups';
import type { Kdbx, KdbxEntry, KdbxGroup } from '../vault/kdbx';
import { csvRow } from './csv';

/** Groups depth-first with their path, skipping the recycle bin. */
function* walk(db: Kdbx, group: KdbxGroup, path: string[]): Generator<[KdbxGroup, string[]]> {
  if (group === recycleBin(db)) return;
  const here = [...path, group.name ?? ''];
  yield [group, here];
  for (const child of group.groups) yield* walk(db, child, here);
}

function isoSeconds(date: Date | undefined): string {
  return date ? date.toISOString().replace(/\.\d{3}Z$/, 'Z') : '';
}

/**
 * Entry::totpSettingsString: an otpauth URI whatever the stored format, with
 * title and username placeholders resolved (a clone's `{REF:U@I:…}` becomes
 * the original's username, as in KeePassXC).
 */
export function totpUri(db: Kdbx, entry: KdbxEntry): string {
  const settings = readTotp((name) =>
    entry.fields.has(name) ? fieldValue(entry, name) : undefined,
  );
  return settings
    ? writeTotpSettings(
        settings,
        resolvedField(db, entry, 'Title'),
        resolvedField(db, entry, 'UserName'),
        true,
      )
    : '';
}

export const CSV_EXPORT_HEADER = [
  'Group',
  'Title',
  'Username',
  'Password',
  'URL',
  'Notes',
  'TOTP',
  'Icon',
  'Last Modified',
  'Created',
];

/** CsvExporter::exportDatabase */
export function exportCsv(db: Kdbx): string {
  const lines = [csvRow(CSV_EXPORT_HEADER)];
  for (const [group, path] of walk(db, rootGroup(db), [])) {
    for (const entry of group.entries) {
      lines.push(
        csvRow([
          path.join('/'),
          fieldValue(entry, 'Title'),
          fieldValue(entry, 'UserName'),
          fieldValue(entry, 'Password'),
          fieldValue(entry, 'URL'),
          fieldValue(entry, 'Notes'),
          totpUri(db, entry),
          String(entry.icon ?? 0),
          isoSeconds(entry.times.lastModTime),
          isoSeconds(entry.times.creationTime),
        ]),
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

/** KeePass 2 XML with every value in plaintext (KdbxXmlWriter). */
export async function exportXml(db: Kdbx): Promise<string> {
  return db.saveXml(true);
}

// --------------------------------------------------------------------- HTML

export interface HtmlLabels {
  userName: string;
  password: string;
  url: string;
  notes: string;
}

export const DEFAULT_HTML_LABELS: HtmlLabels = {
  userName: 'User name',
  password: 'Password',
  url: 'URL',
  notes: 'Notes',
};

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isHttp(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

function multiline(value: string): string {
  return escapeHtml(value).replace(/\r?\n/g, '<br>');
}

function entryRows(entry: KdbxEntry, labels: HtmlLabels): string {
  let rows = '';
  const row = (label: string, cls: string, html: string) =>
    `<tr><th>${escapeHtml(label)}</th><td class="${cls}">${html}</td></tr>`;
  const user = fieldValue(entry, 'UserName');
  if (user) rows += row(labels.userName, 'username', escapeHtml(user));
  const password = fieldValue(entry, 'Password');
  if (password) rows += row(labels.password, 'password', escapeHtml(password));
  const url = fieldValue(entry, 'URL');
  if (url) {
    const shown = url.length <= 100 ? escapeHtml(url) : `${escapeHtml(url.slice(0, 100))}&hellip;`;
    rows += row(
      labels.url,
      'url',
      isHttp(url) ? `<a href="${escapeHtml(url.trim())}" rel="noreferrer">${shown}</a>` : shown,
    );
  }
  for (const name of entry.fields.keys()) {
    if (isStandardField(name)) continue;
    rows += `<tr><th>${escapeHtml(name)}</th><td class="attr">${multiline(fieldValue(entry, name))}</td></tr>`;
  }
  const notes = fieldValue(entry, 'Notes');
  if (notes) rows += row(labels.notes, 'notes', multiline(notes));
  return rows;
}

/** HtmlExporter::exportDatabase (sorted by title within each group). */
export function exportHtml(db: Kdbx, labels: HtmlLabels = DEFAULT_HTML_LABELS): string {
  const name = escapeHtml(db.meta.name ?? '');
  let body = `<h1>${name}</h1>`;
  if (db.meta.desc) body += `<p>${multiline(db.meta.desc)}</p>`;
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  for (const [group, path] of walk(db, rootGroup(db), [])) {
    const notes = group.notes ?? '';
    if (group.entries.length > 0 || notes) {
      body += `<hr><h2>${path.map(escapeHtml).join(' &rarr; ')}</h2>\n`;
      if (notes) body += `<p>${multiline(notes)}</p>`;
    }
    const entries = [...group.entries].sort((a, b) =>
      collator.compare(fieldValue(a, 'Title'), fieldValue(b, 'Title')),
    );
    let table = '';
    for (const entry of entries) {
      const rows = entryRows(entry, labels);
      if (!rows) continue;
      table +=
        `<tr><td style="padding-bottom: 0.5em;"><table width="100%">` +
        `<caption>${escapeHtml(fieldValue(entry, 'Title'))}</caption>${rows}</table></td></tr>`;
    }
    if (table) body += `<table width="95%">${table}</table>\n`;
  }
  return (
    '<!doctype html><html><head><meta charset="UTF-8">' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
    `<meta name="referrer" content="no-referrer"><title>${name}</title><style>` +
    'body { font-family: "Open Sans", Helvetica, Arial, sans-serif; } ' +
    'caption { text-align: left; font-weight: bold; font-size: 150%; border-bottom: .15em solid #4ca; margin-bottom: .5em; } ' +
    'th, td { text-align: left; vertical-align: top; padding: 1px; } ' +
    'th { min-width: 7em; width: 15%; } ' +
    '.username, .password, .url, .attr { font-size: larger; font-family: monospace; overflow-wrap: anywhere; } ' +
    '.notes { font-size: small; }' +
    `</style></head>\n<body>${body}</body></html>`
  );
}
