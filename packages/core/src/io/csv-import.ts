/**
 * CSV import with column mapping (KeePassXC src/gui/csvImport/CsvImportWidget.cpp)
 * plus presets for browser exports: Chrome and Edge (`name,url,username,
 * password,note`) and Firefox (`url,username,password,httpRealm,
 * formActionOrigin,guid,timeCreated,timeLastUsed,timePasswordChanged`).
 */
import { ImportBuilder } from './build';
import type { Kdbx } from '../vault/kdbx';

export const CSV_FIELDS = [
  'group',
  'title',
  'username',
  'password',
  'url',
  'tags',
  'notes',
  'totp',
  'icon',
  'modified',
  'created',
] as const;
export type CsvField = (typeof CSV_FIELDS)[number];

/** Column index per field; missing = not present. */
export type CsvMapping = Partial<Record<CsvField, number>>;

export type CsvPreset = 'keepassxc' | 'chrome' | 'firefox' | 'custom';

/** Header names per field, canonical English first (CsvExporter) then aliases. */
const HEADER_NAMES: Record<CsvField, string[]> = {
  group: ['group', 'folder', 'grouping'],
  title: ['title', 'name'],
  username: ['username', 'user name', 'login', 'login_username', 'email'],
  password: ['password', 'login_password'],
  url: ['url', 'website', 'login_uri', 'uri'],
  tags: ['tags', 'tag'],
  notes: ['notes', 'note', 'extra', 'comments'],
  totp: ['totp', 'otp', 'login_totp', 'otpauth'],
  icon: ['icon'],
  modified: ['last modified', 'modified', 'timepasswordchanged', 'revisiondate'],
  created: ['created', 'timecreated', 'creationdate'],
};

/** Maps a header row to fields by name (any language-independent alias). */
export function guessMapping(header: string[]): CsvMapping {
  const mapping: CsvMapping = {};
  const lower = header.map((cell) => cell.trim().toLowerCase());
  for (const field of CSV_FIELDS) {
    for (const name of HEADER_NAMES[field]) {
      const index = lower.indexOf(name);
      if (index !== -1 && !Object.values(mapping).includes(index)) {
        mapping[field] = index;
        break;
      }
    }
  }
  return mapping;
}

/** Which preset a header row looks like (for the wizard's preset picker). */
export function detectPreset(header: string[]): CsvPreset {
  const lower = header.map((cell) => cell.trim().toLowerCase()).join(',');
  if (lower.startsWith('group,title,username,password,url')) return 'keepassxc';
  if (lower.startsWith('name,url,username,password')) return 'chrome';
  if (lower.startsWith('url,username,password,httprealm')) return 'firefox';
  return 'custom';
}

/** KeePassXC: digits are Unix seconds (≤ INT32_MAX) or milliseconds, else ISO 8601. */
export function parseCsvTime(value: string | undefined): Date | null {
  const text = value?.trim();
  if (!text) return null;
  if (/^\d+$/.test(text)) {
    let time = Number(text);
    if (time <= 2_147_483_647) time *= 1000;
    return new Date(time);
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function hostTitle(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export interface CsvImportOptions {
  hasHeader: boolean;
  /** Name of the import root group (KeePassXC uses the common first path segment). */
  rootName: string;
  /** Title from the URL host when the title column is empty (Firefox). */
  titleFromUrl?: boolean;
}

/** CsvImportWidget::buildDatabase */
export function importCsv(rows: string[][], mapping: CsvMapping, options: CsvImportOptions): Kdbx {
  const data = options.hasHeader ? rows.slice(1) : rows;
  const cell = (row: string[], field: CsvField): string => {
    const index = mapping[field];
    return index === undefined ? '' : (row[index] ?? '');
  };

  // A first path segment shared by every row becomes the import root's name.
  let commonRoot: string | null = null;
  if (mapping.group !== undefined) {
    for (const row of data) {
      const first = cell(row, 'group').split('/')[0] ?? '';
      if (commonRoot !== null && commonRoot !== first) {
        commonRoot = '';
        break;
      }
      commonRoot = first;
    }
  }
  const builder = new ImportBuilder(commonRoot || options.rootName);

  for (const row of data) {
    let path = cell(row, 'group');
    if (commonRoot) path = path.slice(commonRoot.length);
    const group = builder.groupByPath(path);
    const url = cell(row, 'url');
    let title = cell(row, 'title');
    if (!title && options.titleFromUrl && url) title = hostTitle(url);
    const entry = builder.entry(group, {
      title,
      userName: cell(row, 'username'),
      password: cell(row, 'password'),
      url,
      notes: cell(row, 'notes'),
    });
    const tags = cell(row, 'tags');
    if (tags) builder.tag(entry, tags);
    const totp = cell(row, 'totp');
    if (totp) builder.totp(entry, totp);
    const icon = cell(row, 'icon');
    if (/^\d+$/.test(icon.trim())) entry.icon = Number(icon.trim());
    builder.times(entry, parseCsvTime(cell(row, 'created')), parseCsvTime(cell(row, 'modified')));
  }
  return builder.db;
}
