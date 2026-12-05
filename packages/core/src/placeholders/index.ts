/**
 * Placeholders and field references, ported from KeePassXC
 * src/core/Entry.cpp (resolveMultiplePlaceholdersRecursive and friends) and
 * src/core/EntryPlaceholders.cpp. Copyright (C) KeePassXC Team, GPL-2.0-or-later
 * or GPL-3.0; this port is part of a GPL-3.0-or-later work.
 *
 *   {TITLE} {USERNAME} {PASSWORD} {URL} {NOTES} {UUID} {TOTP}
 *   {URL:RMVSCM|WITHOUTSCHEME|SCM|SCHEME|HOST|PORT|PATH|QUERY|FRAGMENT|USERINFO|USERNAME|PASSWORD}
 *   {S:<attribute>}  {REF:<T|U|P|A|N|I>@<T|U|P|A|N|I|O>:<text>}
 *   {DT_SIMPLE} {DT_YEAR} … {DT_UTC_SECOND}
 *   {T-CONV:/<text>/<upper|lower|base64|hex|uri|uri-dec>/}
 *   {T-REPLACE-RX:/<text>/<regex>/<replacement>/}
 *
 * `{DB_DIR}` has no meaning here (the vault is not a local file) and stays as
 * text. Unknown placeholders stay as they are.
 */
import { fieldValue, uuidHex } from '../vault/entry-data';
import type { Kdbx, KdbxEntry } from '../vault/kdbx';

/** EntryPlaceholders::ResolveMaximumDepth. */
export const MAX_DEPTH = 10;

export interface PlaceholderOptions {
  /** Current TOTP code of an entry, if the caller computed it ({TOTP}). */
  totp?: (entry: KdbxEntry) => string | undefined;
  now?: Date;
}

const STANDARD: Record<string, string> = {
  '{TITLE}': 'Title',
  '{USERNAME}': 'UserName',
  '{PASSWORD}': 'Password',
  '{NOTES}': 'Notes',
  '{URL}': 'URL',
};

const URL_PARTS = new Set([
  '{URL:RMVSCM}',
  '{URL:WITHOUTSCHEME}',
  '{URL:SCM}',
  '{URL:SCHEME}',
  '{URL:HOST}',
  '{URL:PORT}',
  '{URL:PATH}',
  '{URL:QUERY}',
  '{URL:FRAGMENT}',
  '{URL:USERINFO}',
  '{URL:USERNAME}',
  '{URL:PASSWORD}',
]);

const DATE_TIME = new Set([
  '{DT_SIMPLE}',
  '{DT_YEAR}',
  '{DT_MONTH}',
  '{DT_DAY}',
  '{DT_HOUR}',
  '{DT_MINUTE}',
  '{DT_SECOND}',
  '{DT_UTC_SIMPLE}',
  '{DT_UTC_YEAR}',
  '{DT_UTC_MONTH}',
  '{DT_UTC_DAY}',
  '{DT_UTC_HOUR}',
  '{DT_UTC_MINUTE}',
  '{DT_UTC_SECOND}',
]);

/** Top-level `{…}` tokens with balanced braces and non-empty content. */
function* placeholderMatches(text: string): Generator<[start: number, end: number]> {
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    for (let index = start; index < text.length; index++) {
      const char = text[index];
      if (char === '{') depth++;
      else if (char === '}' && --depth === 0) {
        if (index > start + 1) {
          yield [start, index + 1];
          start = index;
        }
        break;
      }
    }
  }
}

/** EntryPlaceholders::placeholderType: `{{TITLE}}` counts as `{TITLE}`. */
function knownPlaceholder(upper: string): string | undefined {
  for (let current = upper; current.startsWith('{') && current.endsWith('}');) {
    if (
      current in STANDARD ||
      URL_PARTS.has(current) ||
      DATE_TIME.has(current) ||
      ['{UUID}', '{TOTP}', '{TIMEOTP}', '{DB_DIR}'].includes(current)
    ) {
      return current;
    }
    current = current.slice(1, -1);
  }
  return undefined;
}

class Resolver {
  constructor(
    private readonly db: Kdbx,
    private readonly options: PlaceholderOptions,
  ) {}

  /** Entry::resolveMultiplePlaceholdersRecursive */
  multiple(entry: KdbxEntry, text: string, depth: number): string {
    if (--depth < 0) return text;
    if (text.startsWith('\\{') && text.endsWith('\\}') && text.length >= 4) {
      return `{${text.slice(2, -2)}}`;
    }
    let result = '';
    let last = 0;
    for (const [start, end] of placeholderMatches(text)) {
      result += text.slice(last, start) + this.one(entry, text.slice(start, end), depth);
      last = end;
    }
    return result + text.slice(last);
  }

  /** Entry::resolvePlaceholderRecursive */
  one(entry: KdbxEntry, placeholder: string, depth: number): string {
    if (--depth < 0) return placeholder;
    if (placeholder.startsWith('{S:')) {
      const name = placeholder.slice(3, -1);
      return entry.fields.has(name) ? this.multiple(entry, fieldValue(entry, name), depth) : '';
    }
    if (placeholder.startsWith('{REF:')) return this.reference(entry, placeholder, depth + 1);
    const upper = placeholder.toUpperCase();
    if (upper.startsWith('{T-CONV:'))
      return this.multiple(entry, this.conversion(entry, placeholder), depth);
    if (upper.startsWith('{T-REPLACE-RX:'))
      return this.multiple(entry, this.regex(entry, placeholder), depth);

    const known = knownPlaceholder(upper);
    if (known === undefined) return placeholder;
    if (known in STANDARD) return this.multiple(entry, fieldValue(entry, STANDARD[known]!), depth);
    if (known === '{UUID}') return uuidHex(entry.uuid).toLowerCase();
    if (known === '{TOTP}' || known === '{TIMEOTP}') return this.options.totp?.(entry) ?? '';
    if (URL_PARTS.has(known))
      return urlPart(this.multiple(entry, fieldValue(entry, 'URL'), depth), known);
    if (DATE_TIME.has(known)) return dateTime(known, this.options.now ?? new Date());
    return placeholder; // {DB_DIR}
  }

  /** {REF:<wanted>@<search in>:<text>} — Entry::resolveReferencePlaceholderRecursive */
  private reference(entry: KdbxEntry, placeholder: string, depth: number): string {
    if (--depth < 0) return placeholder;
    const match = /\{REF:([TUPANI])@([TUPANIO]):((?:[^{}]|\{[^}]*\})+)\}/i.exec(placeholder);
    if (!match) return placeholder;
    const [, wanted, searchIn, rawText] = match as unknown as [string, string, string, string];
    const searchText = this.multiple(entry, rawText, MAX_DEPTH);
    const target = findReferenced(this.db, searchIn.toUpperCase(), searchText);
    if (!target) return '';
    return this.multiple(target, referenceField(target, wanted.toUpperCase()), depth);
  }

  /** Entry::resolveConversionPlaceholder */
  private conversion(entry: KdbxEntry, placeholder: string): string {
    const inner = /^\{?t-conv:(.*)\}?$/is.exec(placeholder)?.[1];
    if (!inner) return '';
    const parts = inner.split(inner[0]!);
    if (parts.length < 4) return '';
    const text = this.multiple(entry, parts[1]!, MAX_DEPTH);
    const type = parts[2]!.toLowerCase();
    const bytes = new TextEncoder().encode(text);
    if (type === 'base64') return btoa(String.fromCharCode(...bytes));
    if (type === 'hex') return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    if (type === 'uri') return percentEncode(text);
    if (type === 'uri-dec') return percentDecode(text);
    if (type.startsWith('u')) return text.toUpperCase();
    if (type.startsWith('l')) return text.toLowerCase();
    return '';
  }

  /** Entry::resolveRegexPlaceholder */
  private regex(entry: KdbxEntry, placeholder: string): string {
    const inner = /^\{?t-replace-rx:(.*)\}?$/is.exec(placeholder)?.[1];
    if (!inner) return '';
    const parts = inner.split(inner[0]!);
    if (parts.length < 5) return '';
    const text = this.multiple(entry, parts[1]!, MAX_DEPTH);
    const search = this.multiple(entry, parts[2]!, MAX_DEPTH);
    const replace = this.multiple(entry, parts[3]!, MAX_DEPTH);
    try {
      return text.replace(compileRegex(search, 'g'), replace);
    } catch {
      return '';
    }
  }
}

/**
 * A PCRE pattern as a JavaScript RegExp. A leading inline flag group such as
 * `(?i)` (common in KeePass placeholders) becomes a RegExp flag.
 */
export function compileRegex(pattern: string, flags = ''): RegExp {
  let body = pattern;
  let all = flags;
  const inline = /^\(\?([ims]+)\)/.exec(body);
  if (inline) {
    for (const flag of inline[1]!) if (!all.includes(flag)) all += flag;
    body = body.slice(inline[0].length);
  }
  return new RegExp(body, all);
}

function referenceField(entry: KdbxEntry, wanted: string): string {
  switch (wanted) {
    case 'T':
      return fieldValue(entry, 'Title');
    case 'U':
      return fieldValue(entry, 'UserName');
    case 'P':
      return fieldValue(entry, 'Password');
    case 'A':
      return fieldValue(entry, 'URL');
    case 'N':
      return fieldValue(entry, 'Notes');
    case 'I':
      return uuidHex(entry.uuid).toLowerCase();
    default:
      return '';
  }
}

/** Group::findEntryBySearchTerm over the whole file (root first, depth first). */
function findReferenced(db: Kdbx, searchIn: string, text: string): KdbxEntry | undefined {
  const field: Record<string, string> = {
    T: 'Title',
    U: 'UserName',
    P: 'Password',
    A: 'URL',
    N: 'Notes',
  };
  for (const group of db.getDefaultGroup().allGroups()) {
    for (const entry of group.entries) {
      if (searchIn === 'I') {
        if (uuidHex(entry.uuid) === text.toUpperCase()) return entry;
      } else if (searchIn === 'O') {
        for (const name of entry.fields.keys()) {
          if (fieldValue(entry, name) === text) return entry;
        }
      } else if (fieldValue(entry, field[searchIn]!) === text) {
        return entry;
      }
    }
  }
  return undefined;
}

function percentEncode(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function percentDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** EntryPlaceholders::resolveUrlPlaceholder (QUrl semantics). */
function urlPart(text: string, part: string): string {
  if (!text) return '';
  const match = /^([a-z][a-z0-9+.-]*):(\/\/([^/?#]*))?([^?#]*)(\?[^#]*)?(#.*)?$/i.exec(text);
  if (!match) return part === '{URL:RMVSCM}' || part === '{URL:WITHOUTSCHEME}' ? text : '';
  const [, scheme = '', , authority = '', path = '', query = '', fragment = ''] = match;
  const at = authority.lastIndexOf('@');
  const userInfo = at >= 0 ? authority.slice(0, at) : '';
  const hostPort = at >= 0 ? authority.slice(at + 1) : authority;
  const portMatch = /:(\d*)$/.exec(hostPort);
  const host = (portMatch ? hostPort.slice(0, portMatch.index) : hostPort).toLowerCase();
  const colon = userInfo.indexOf(':');
  switch (part) {
    case '{URL:RMVSCM}':
    case '{URL:WITHOUTSCHEME}':
      return percentDecode(text.slice(scheme.length + 1));
    case '{URL:SCM}':
    case '{URL:SCHEME}':
      return scheme.toLowerCase();
    case '{URL:HOST}':
      return host.replace(/^\[|\]$/g, '');
    case '{URL:PORT}':
      return portMatch?.[1] ? String(Number(portMatch[1])) : '-1';
    case '{URL:PATH}':
      return percentDecode(path);
    case '{URL:QUERY}':
      return percentDecode(query.slice(1));
    case '{URL:FRAGMENT}':
      return percentDecode(fragment.slice(1));
    case '{URL:USERINFO}':
      return percentDecode(userInfo);
    case '{URL:USERNAME}':
      return percentDecode(colon >= 0 ? userInfo.slice(0, colon) : userInfo);
    case '{URL:PASSWORD}':
      return colon >= 0 ? percentDecode(userInfo.slice(colon + 1)) : '';
    default:
      return '';
  }
}

function two(value: number): string {
  return String(value).padStart(2, '0');
}

function dateTime(kind: string, now: Date): string {
  const utc = kind.startsWith('{DT_UTC_');
  const year = utc ? now.getUTCFullYear() : now.getFullYear();
  const month = two((utc ? now.getUTCMonth() : now.getMonth()) + 1);
  const day = two(utc ? now.getUTCDate() : now.getDate());
  const hour = two(utc ? now.getUTCHours() : now.getHours());
  const minute = two(utc ? now.getUTCMinutes() : now.getMinutes());
  const second = two(utc ? now.getUTCSeconds() : now.getSeconds());
  switch (kind.replace('UTC_', '')) {
    case '{DT_SIMPLE}':
      return `${year}${month}${day}${hour}${minute}${second}`;
    case '{DT_YEAR}':
      return String(year);
    case '{DT_MONTH}':
      return month;
    case '{DT_DAY}':
      return day;
    case '{DT_HOUR}':
      return hour;
    case '{DT_MINUTE}':
      return minute;
    default:
      return second;
  }
}

/** Resolves every placeholder in `text` as seen from `entry` (Entry::resolveMultiplePlaceholders). */
export function resolvePlaceholders(
  db: Kdbx,
  entry: KdbxEntry,
  text: string,
  options: PlaceholderOptions = {},
): string {
  if (!text.includes('{')) return text;
  return new Resolver(db, options).multiple(entry, text, MAX_DEPTH);
}

/** The value of a field with placeholders and references resolved. */
export function resolvedField(
  db: Kdbx,
  entry: KdbxEntry,
  name: string,
  options: PlaceholderOptions = {},
): string {
  return resolvePlaceholders(db, entry, fieldValue(entry, name), options);
}

/**
 * The entry a whole-value reference points to in `db`, or `undefined`
 * (Entry::resolveReference; KeeShare export uses it to tell references
 * inside the shared group from those that leave it).
 */
export function referencedEntry(db: Kdbx, entry: KdbxEntry, text: string): KdbxEntry | undefined {
  const match = /^\{REF:([TUPANI])@([TUPANIO]):((?:[^{}]|\{[^}]*\})+)\}$/i.exec(text);
  if (!match) return undefined;
  const searchText = new Resolver(db, {}).multiple(entry, match[3]!, MAX_DEPTH);
  return findReferenced(db, match[2]!.toUpperCase(), searchText);
}

/** Does the text contain a placeholder or reference (EntryPlaceholders::containsPlaceholder)? */
export function containsPlaceholder(text: string): boolean {
  for (const [start, end] of placeholderMatches(text)) {
    const token = text.slice(start, end);
    const upper = token.toUpperCase();
    if (
      token.startsWith('{S:') ||
      /\{REF:[TUPANI]@[TUPANIO]:/i.test(token) ||
      upper.startsWith('{T-CONV:') ||
      upper.startsWith('{T-REPLACE-RX:')
    ) {
      return true;
    }
    if (knownPlaceholder(upper) !== undefined) return true;
  }
  return false;
}

/** Is the whole value a reference to another entry (shown as "reference" in the UI)? */
export function isReference(text: string): boolean {
  return /^\{REF:[TUPANI]@[TUPANIO]:(?:[^{}]|\{[^}]*\})+\}$/i.test(text);
}
