/**
 * Browser-facing view of a vault: which entries apply to a page, the details
 * the extension popup shows, and saving logins from the extension. Field and
 * option names follow KeePassXC so the same file behaves the same there
 * (PLAN.md §4.4).
 */
import * as kdbxweb from 'kdbxweb';
import {
  DEFAULT_MATCH_SETTINGS,
  findMatches,
  isUrlIdentical,
  type MatchCandidate,
  type MatchSettings,
} from '../urlmatch/index';
import { resolvePlaceholders } from '../placeholders/index';
import { findEntryById } from './entries';
import {
  editEntry,
  fieldText,
  type EntryFields,
  type Kdbx,
  type KdbxEntry,
  type KdbxGroup,
} from './kdbx';

/** Additional URLs: `KP2A_URL`, `KP2A_URL_1`, … (KeePassXC, Keepass2Android). */
export const ADDITIONAL_URL_PREFIX = 'KP2A_URL';
export const OPTION_HIDE_ENTRY = 'BrowserHideEntry';
export const OPTION_OMIT_WWW = 'BrowserOmitWww';
export const OPTION_ONLY_HTTP_AUTH = 'BrowserOnlyHttpAuth';
/** Default group for logins saved from the extension (PLAN.md §4.4). */
export const EXTENSION_GROUP_NAME = 'HA Secure KeyPass';

/** A login row in the extension popup (no password). */
export interface LoginSummary {
  id: string;
  title: string;
  userName: string;
  url: string;
  groupName: string;
  /** Match priority for the current page (0 in search results). */
  priority: number;
  /** Entry URL is https but the page is plain http. */
  insecure: boolean;
}

export interface LoginDetail extends LoginSummary {
  notes: string;
  hasPassword: boolean;
  additionalUrls: string[];
  created: number;
  modified: number;
}

type TriState = 'inherit' | 'enable' | 'disable';

function customValue(map: kdbxweb.KdbxCustomDataMap | undefined, key: string): string | undefined {
  return map?.get(key)?.value;
}

/** Group::resolveCustomDataTriState: the nearest group that sets the option wins. */
export function groupOption(group: KdbxGroup | undefined, key: string): TriState {
  for (let current = group; current; current = current.parentGroup) {
    const value = customValue(current.customData, key);
    if (value !== undefined) return value === 'true' ? 'enable' : 'disable';
  }
  return 'inherit';
}

function entryFlag(entry: KdbxEntry, key: string): boolean {
  return customValue(entry.customData, key) === 'true';
}

function inRecycleBin(db: Kdbx, group: KdbxGroup | undefined): boolean {
  const binId = db.meta.recycleBinUuid?.id;
  if (!binId) return false;
  for (let current = group; current; current = current.parentGroup) {
    if (current.uuid.id === binId) return true;
  }
  return false;
}

export function additionalUrls(entry: KdbxEntry): string[] {
  const urls: string[] = [];
  for (const [name, value] of entry.fields) {
    if (!name.startsWith(ADDITIONAL_URL_PREFIX)) continue;
    const text = typeof value === 'string' ? value : value.getText();
    if (text) urls.push(text);
  }
  return urls;
}

export function isExpired(entry: KdbxEntry, now = Date.now()): boolean {
  const expiry = entry.times.expiryTime?.getTime();
  return Boolean(entry.times.expires) && expiry !== undefined && expiry <= now;
}

function visitLiveEntries(db: Kdbx, callback: (entry: KdbxEntry, group: KdbxGroup) => void): void {
  const walk = (group: KdbxGroup): void => {
    if (inRecycleBin(db, group)) return;
    for (const entry of group.entries) callback(entry, group);
    group.groups.forEach(walk);
  };
  db.groups.forEach(walk);
}

/** Matcher input for every entry outside the recycle bin (ref = entry id). */
export function loginCandidates(db: Kdbx, now = Date.now()): MatchCandidate<string>[] {
  const out: MatchCandidate<string>[] = [];
  visitLiveEntries(db, (entry, group) => {
    const hideGroup = groupOption(group, OPTION_HIDE_ENTRY);
    const onlyHttpGroup = groupOption(group, OPTION_ONLY_HTTP_AUTH);
    out.push({
      ref: entry.uuid.id,
      url: fieldText(entry, 'URL'),
      additionalUrls: additionalUrls(entry),
      omitWww: groupOption(group, OPTION_OMIT_WWW) === 'enable',
      hidden:
        hideGroup === 'enable' || (hideGroup === 'inherit' && entryFlag(entry, OPTION_HIDE_ENTRY)),
      onlyHttpAuth: onlyHttpGroup === 'enable' || entryFlag(entry, OPTION_ONLY_HTTP_AUTH),
      expired: isExpired(entry, now),
    });
  });
  return out;
}

function groupNameOf(db: Kdbx, entry: KdbxEntry): string {
  const group = entry.parentGroup;
  return !group || group === db.getDefaultGroup() ? '' : (group.name ?? '');
}

function summary(db: Kdbx, entry: KdbxEntry, priority = 0, insecure = false): LoginSummary {
  return {
    id: entry.uuid.id,
    title: fieldText(entry, 'Title'),
    userName: fieldText(entry, 'UserName'),
    url: fieldText(entry, 'URL'),
    groupName: groupNameOf(db, entry),
    priority,
    insecure,
  };
}

/** Logins for a page, best match first (KeePassXC rules). */
export function loginsForPage(
  db: Kdbx,
  pageUrl: string,
  settings: MatchSettings = DEFAULT_MATCH_SETTINGS,
): LoginSummary[] {
  return findMatches(loginCandidates(db), pageUrl, pageUrl, settings).flatMap((match) => {
    const entry = findEntryById(db, match.ref);
    return entry ? [summary(db, entry, match.priority, match.insecure)] : [];
  });
}

/** Does this entry apply to the page? Checked again right before filling (I3, I4). */
export function entryMatchesPage(
  db: Kdbx,
  entryId: string,
  pageUrl: string,
  settings: MatchSettings = DEFAULT_MATCH_SETTINGS,
): boolean {
  return loginsForPage(db, pageUrl, settings).some((login) => login.id === entryId);
}

/** Case-insensitive search over title, username, URL and notes (no secrets). */
export function searchLogins(db: Kdbx, query: string, limit = 50): LoginSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rows: LoginSummary[] = [];
  visitLiveEntries(db, (entry) => {
    if (rows.length >= limit) return;
    const haystack = ['Title', 'UserName', 'URL', 'Notes']
      .map((name) => fieldText(entry, name))
      .concat(additionalUrls(entry))
      .join('\n')
      .toLowerCase();
    if (words.every((word) => haystack.includes(word))) rows.push(summary(db, entry));
  });
  return rows.sort((a, b) => a.title.localeCompare(b.title));
}

export function loginDetail(db: Kdbx, entryId: string): LoginDetail | null {
  const entry = findEntryById(db, entryId);
  if (!entry) return null;
  return {
    ...summary(db, entry),
    notes: fieldText(entry, 'Notes'),
    hasPassword: fieldText(entry, 'Password').length > 0,
    additionalUrls: additionalUrls(entry),
    created: entry.times.creationTime?.getTime() ?? 0,
    modified: entry.times.lastModTime?.getTime() ?? 0,
  };
}

/** The extension's save group under the root, created on first use. */
export function ensureExtensionGroup(db: Kdbx, name = EXTENSION_GROUP_NAME): KdbxGroup {
  const root = db.getDefaultGroup();
  return root.groups.find((group) => group.name === name) ?? db.createGroup(root, name);
}

/**
 * An existing login with the same URL and username, so saving from a page
 * updates it instead of creating a duplicate (KeePassXC-Browser set-login).
 */
export function findSameLogin(db: Kdbx, url: string, userName: string): string | null {
  let found: string | null = null;
  visitLiveEntries(db, (entry) => {
    if (found) return;
    if (fieldText(entry, 'UserName') !== userName) return;
    const urls = [fieldText(entry, 'URL'), ...additionalUrls(entry)];
    if (urls.some((candidate) => isUrlIdentical(candidate, url))) found = entry.uuid.id;
  });
  return found;
}

/** Adds a login to the extension group; returns its id. */
export function addLogin(db: Kdbx, fields: EntryFields): string {
  const group = ensureExtensionGroup(db);
  const entry = db.createEntry(group);
  editEntryFields(entry, fields);
  return entry.uuid.id;
}

function editEntryFields(entry: KdbxEntry, fields: Partial<EntryFields>): void {
  if (fields.title !== undefined) entry.fields.set('Title', fields.title);
  if (fields.userName !== undefined) entry.fields.set('UserName', fields.userName);
  if (fields.password !== undefined) {
    entry.fields.set('Password', kdbxweb.ProtectedValue.fromString(fields.password));
  }
  if (fields.url !== undefined) entry.fields.set('URL', fields.url);
  if (fields.notes !== undefined) entry.fields.set('Notes', fields.notes);
  entry.times.update();
}

/** Updates a login and keeps the previous state in its history. */
export function updateLogin(db: Kdbx, entryId: string, fields: Partial<EntryFields>): boolean {
  const entry = findEntryById(db, entryId);
  if (!entry) return false;
  editEntry(entry, fields);
  return true;
}

/**
 * Values to type into a page; only the engine calls this, right before
 * filling. Placeholders and references are resolved (a clone made "with
 * references" stores `{REF:P@I:…}`), like KeePassXC-Browser get-logins.
 */
export function fillValues(
  db: Kdbx,
  entryId: string,
): { userName: string; password: string } | null {
  const entry = findEntryById(db, entryId);
  if (!entry) return null;
  return {
    userName: resolvePlaceholders(db, entry, fieldText(entry, 'UserName')),
    password: resolvePlaceholders(db, entry, fieldText(entry, 'Password')),
  };
}
