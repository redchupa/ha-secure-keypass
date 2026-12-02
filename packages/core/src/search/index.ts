/**
 * Entry search with KeePassXC's syntax, ported from src/core/EntrySearcher.cpp
 * and Tools::convertToRegex (Copyright (C) KeePassXC Team, GPL-2.0-or-later or
 * GPL-3.0; this port is part of a GPL-3.0-or-later work).
 *
 *   word            title, username, URL, notes (substring) or a tag (whole)
 *   field:word      t[itle] u[sername] p[w|assword] url n[otes] attr[ibute]
 *                   a[ttachment] g[roup] tag[s] is: has: uuid:
 *   _name:word      value of the custom attribute "name"
 *   "two words"     quoted (\" for a quote)
 *   -word !word     exclude
 *   +word           exact and case sensitive
 *   *regex          raw regular expression
 *   a*b  a?b  a|b   wildcards (any run, one character, either)
 *   is:expired  is:expired-7  is:weak  has:totp
 *
 * Title, username, password and URL are matched after placeholders and
 * references are resolved, like KeePassXC.
 */
import { compileRegex, resolvePlaceholders } from '../placeholders/index';
import { passwordStrength } from '../strength/index';
import { hasTotpFields } from '../totp/index';
import { fieldValue, isEntryExpired, isStandardField, uuidHex } from '../vault/entry-data';
import { findGroup, groupPath, isInRecycleBin, rootGroup, searchingEnabled } from '../vault/groups';
import * as kdbxweb from 'kdbxweb';
import type { Kdbx, KdbxEntry, KdbxGroup } from '../vault/kdbx';

export type SearchField =
  | 'undefined'
  | 'title'
  | 'username'
  | 'password'
  | 'url'
  | 'notes'
  | 'attribute'
  | 'attachment'
  | 'attributeValue'
  | 'group'
  | 'tag'
  | 'is'
  | 'has'
  | 'uuid';

export interface SearchTerm {
  field: SearchField;
  /** The search text, or the attribute name for `attributeValue`. */
  word: string;
  /** `null` when the term is an invalid raw regular expression (matches nothing). */
  regex: RegExp | null;
  exclude: boolean;
}

export interface SearchOptions {
  caseSensitive?: boolean;
  /** Search only this group and its children (KeePassXC "search in current group"). */
  groupId?: string | null;
  /** Ignore groups that turned searching off (the recycle bin does by default). */
  forceSearch?: boolean;
  /** Never look at protected values (the browser path). */
  skipProtected?: boolean;
  now?: number;
}

const FIELD_NAMES: [string, SearchField][] = [
  ['attachment', 'attachment'],
  ['attribute', 'attribute'],
  ['notes', 'notes'],
  ['pw', 'password'],
  ['password', 'password'],
  ['title', 'title'], // title before tags, so "t:" is title
  ['username', 'username'], // username before url, so "u:" is username
  ['url', 'url'],
  ['group', 'group'],
  ['tags', 'tag'],
  ['is', 'is'],
  ['has', 'has'],
  ['uuid', 'uuid'],
];

const TERM = /([-!*+]+)?(?:(\w*):)?(?:(?=")"((?:[^"\\]|\\.)*)"|([^ ]*))( |$)/g;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
}

/** Tools::convertToRegex with WILDCARD_ALL (unless raw), EXACT_MATCH, CASE_SENSITIVE. */
function toRegex(
  word: string,
  raw: boolean,
  exact: boolean,
  caseSensitive: boolean,
): RegExp | null {
  let pattern = word;
  if (!raw) {
    pattern = escapeRegex(pattern)
      .replace(/\\\*/g, '.*')
      .replace(/\\\?/g, '.')
      .replace(/\\\|/g, '|');
  }
  if (exact) pattern = `^(?:${pattern})$`;
  try {
    return compileRegex(pattern, caseSensitive || exact ? '' : 'i');
  } catch {
    return null;
  }
}

/** EntrySearcher::parseSearchTerms */
export function parseSearch(query: string, caseSensitive = false): SearchTerm[] {
  const terms: SearchTerm[] = [];
  for (const match of query.matchAll(TERM)) {
    const [, mods = '', field = '', quoted, unquoted = ''] = match;
    let word = quoted !== undefined ? quoted.replace(/\\"/g, '"') : '';
    if (!word) word = unquoted;
    if (!word) continue;
    const regex = toRegex(word, mods.includes('*'), mods.includes('+'), caseSensitive);
    let kind: SearchField = 'undefined';
    if (field.startsWith('_')) {
      kind = 'attributeValue';
      word = field.slice(1);
    } else if (field) {
      const lower = field.toLowerCase();
      kind = FIELD_NAMES.find(([name]) => name.startsWith(lower))?.[1] ?? 'undefined';
    }
    terms.push({ field: kind, word, regex, exclude: mods.includes('-') || mods.includes('!') });
  }
  return terms;
}

/** KeePassXC PasswordHealth quality: entropy below 75 bits is weak or worse. */
const WEAK_ENTROPY_BITS = 75;
const LOG2_10 = Math.log2(10);

function test(regex: RegExp | null, text: string): boolean {
  return regex !== null && regex.test(text);
}

/** QStringList::indexOf(QRegularExpression): the whole string must match. */
function testWhole(regex: RegExp | null, text: string): boolean {
  if (!regex) return false;
  const match = regex.exec(text);
  return match !== null && match.index === 0 && match[0].length === text.length;
}

class Matcher {
  readonly #weak = new Map<string, boolean>();

  constructor(
    private readonly db: Kdbx,
    private readonly options: SearchOptions,
  ) {}

  #resolved(entry: KdbxEntry, name: string): string {
    return resolvePlaceholders(this.db, entry, fieldValue(entry, name));
  }

  #isWeak(entry: KdbxEntry, now: number): boolean {
    if (entry.qualityCheck === false || entry.customData?.get('KnownBad')?.value === 'true') {
      return false;
    }
    const password = fieldValue(entry, 'Password');
    if (!password || isEntryExpired(entry, now)) return false;
    let weak = this.#weak.get(password);
    if (weak === undefined) {
      weak = passwordStrength(password).guessesLog10 * LOG2_10 < WEAK_ENTROPY_BITS;
      this.#weak.set(password, weak);
    }
    return weak;
  }

  /** EntrySearcher::searchEntryImpl */
  matches(entry: KdbxEntry, terms: SearchTerm[]): boolean {
    const { skipProtected = false } = this.options;
    const now = this.options.now ?? Date.now();
    let found = !skipProtected;
    for (const term of terms) {
      switch (term.field) {
        case 'title':
          found = test(term.regex, this.#resolved(entry, 'Title'));
          break;
        case 'username':
          found = test(term.regex, this.#resolved(entry, 'UserName'));
          break;
        case 'password':
          if (skipProtected) continue;
          found = test(term.regex, this.#resolved(entry, 'Password'));
          break;
        case 'url':
          found = test(term.regex, this.#resolved(entry, 'URL'));
          break;
        case 'notes':
          found = test(term.regex, fieldValue(entry, 'Notes'));
          break;
        case 'attribute': {
          const custom = [...entry.fields.keys()].filter((name) => !isStandardField(name));
          found = [...custom, ...custom.map((name) => fieldValue(entry, name))].some((text) =>
            test(term.regex, text),
          );
          break;
        }
        case 'attachment':
          found = [...entry.binaries.keys()].some((name) => test(term.regex, name));
          break;
        case 'attributeValue': {
          const value = entry.fields.get(term.word);
          if (skipProtected && value instanceof kdbxweb.ProtectedValue) continue;
          found = value !== undefined && test(term.regex, fieldValue(entry, term.word));
          break;
        }
        case 'group': {
          const group = entry.parentGroup;
          if (term.word.includes('/')) {
            const hierarchy = `/${[rootGroup(this.db).name ?? '', ...groupPath(this.db, group)].join('/')}`;
            found = test(term.regex, hierarchy);
          } else {
            found = group !== undefined && test(term.regex, group.name ?? '');
          }
          break;
        }
        case 'tag':
          found = entry.tags.some((tag) => testWhole(term.regex, tag));
          break;
        case 'is': {
          const word = term.word.toLowerCase();
          if (word.startsWith('expired')) {
            const days = Number.parseInt(word.split('-').filter(Boolean)[1] ?? '0', 10) || 0;
            found = isEntryExpired(entry, now, days) && !isInRecycleBin(this.db, entry);
          } else {
            found = word === 'weak' && this.#isWeak(entry, now);
          }
          break;
        }
        case 'has':
          found = term.word.toLowerCase() === 'totp' && hasTotpFields(entry.fields.keys());
          break;
        case 'uuid':
          found = test(term.regex, uuidHex(entry.uuid).toLowerCase());
          break;
        default:
          found =
            test(term.regex, this.#resolved(entry, 'Title')) ||
            test(term.regex, this.#resolved(entry, 'UserName')) ||
            test(term.regex, this.#resolved(entry, 'URL')) ||
            entry.tags.some((tag) => testWhole(term.regex, tag)) ||
            test(term.regex, fieldValue(entry, 'Notes'));
      }
      found = found !== term.exclude;
      if (!found) return false;
    }
    return found;
  }
}

/** Groups to search: the base group and every child whose searching is on. */
function searchableEntries(db: Kdbx, base: KdbxGroup, force: boolean): KdbxEntry[] {
  const out: KdbxEntry[] = [];
  for (const group of base.allGroups()) {
    if (force || searchingEnabled(group)) out.push(...group.entries);
  }
  return out;
}

/** Entries matching `query` (EntrySearcher::search). An empty query matches everything. */
export function searchEntries(db: Kdbx, query: string, options: SearchOptions = {}): KdbxEntry[] {
  const terms = parseSearch(query, options.caseSensitive ?? false);
  const base = (options.groupId && findGroup(db, options.groupId)) || rootGroup(db);
  const matcher = new Matcher(db, options);
  return searchableEntries(db, base, options.forceSearch ?? false).filter((entry) =>
    matcher.matches(entry, terms),
  );
}

/** Ids of the entries matching `query`. */
export function searchEntryIds(db: Kdbx, query: string, options: SearchOptions = {}): Set<string> {
  return new Set(searchEntries(db, query, options).map((entry) => entry.uuid.id));
}

/** Matches an explicit list of entries (EntrySearcher::searchEntries). */
export function matchEntries(
  db: Kdbx,
  entries: KdbxEntry[],
  query: string,
  options: SearchOptions = {},
): KdbxEntry[] {
  const terms = parseSearch(query, options.caseSensitive ?? false);
  const matcher = new Matcher(db, options);
  return entries.filter((entry) => matcher.matches(entry, terms));
}
