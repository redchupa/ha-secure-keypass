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
import { readTotp, type TotpSettings } from '../totp/index';
import { findEntryById } from './entries';
import {
  customValue,
  entryFlag,
  groupOption,
  OPTION_HIDE_ENTRY,
  OPTION_NOT_HTTP_AUTH,
  OPTION_OMIT_WWW,
  OPTION_ONLY_HTTP_AUTH,
  OPTION_SKIP_AUTO_SUBMIT,
  resolvedFlag,
  visibleToBrowser,
} from './browser-options';
import { addCustomIcon } from './settings';
import type { ItemType } from './item-types';
import { entrySubtitle, entryType, typedValues, type TypedValue } from './item-values';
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
/**
 * KeePassXC BrowserEntryConfig in entry custom data: compact JSON
 * `{"Allow":[hosts],"Deny":[hosts],"Realm":""}`, hosts without port.
 */
export const BROWSER_SETTINGS_KEY = 'KeePassXC-Browser Settings';
/** KeePassXC-Browser "string fields": attributes named `KPH: …`. */
export const KPH_PREFIX = 'KPH: ';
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
  /** The entry has TOTP settings. */
  hasTotp: boolean;
  /** Item type (M10); pages only ever get logins. */
  type: ItemType;
  /** A typed item's list line (card network and last digits, a name, a network name). */
  subtitle: string;
}

export interface LoginDetail extends LoginSummary {
  notes: string;
  hasPassword: boolean;
  additionalUrls: string[];
  created: number;
  modified: number;
  /** A typed item's fields that hold a value; concealed ones without their value. */
  fields: TypedValue[];
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

export interface EntryAccess {
  allow: string[];
  deny: string[];
  realm: string;
}

/** BrowserEntryConfig::load; unreadable JSON counts as no settings. */
export function entryAccess(entry: KdbxEntry): EntryAccess {
  const raw = customValue(entry.customData, BROWSER_SETTINGS_KEY);
  const empty: EntryAccess = { allow: [], deny: [], realm: '' };
  if (!raw) return empty;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const hosts = (value: unknown) =>
      Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
    return {
      allow: hosts(parsed.Allow),
      deny: hosts(parsed.Deny),
      realm: typeof parsed.Realm === 'string' ? parsed.Realm : '',
    };
  } catch {
    return empty;
  }
}

export type AccessDecision = 'allowed' | 'denied' | 'unknown';

/** BrowserService::checkAccess for a page (and form) URL. */
export function checkAccess(entry: KdbxEntry, siteUrl: string, formUrl = siteUrl): AccessDecision {
  const raw = customValue(entry.customData, BROWSER_SETTINGS_KEY);
  if (!raw) return 'unknown';
  const access = entryAccess(entry);
  const site = hostOf(siteUrl);
  const form = hostOf(formUrl);
  if (access.allow.includes(site) && (!form || access.allow.includes(form))) return 'allowed';
  if (access.deny.includes(site) || (form !== '' && access.deny.includes(form))) return 'denied';
  return 'unknown';
}

/**
 * BrowserEntryConfig::allow / deny + save: remembers the decision for the
 * page's host in the entry (KeePassXC reads the same JSON). The entry's
 * modification time moves so a merge carries the change; no history item,
 * like KeePassXC.
 */
export function rememberAccess(
  db: Kdbx,
  entryId: string,
  pageUrl: string,
  allow: boolean,
): boolean {
  const entry = findEntryById(db, entryId);
  const host = hostOf(pageUrl);
  if (!entry || !host) return false;
  const access = entryAccess(entry);
  const allowSet = new Set(access.allow);
  const denySet = new Set(access.deny);
  if (allow) {
    allowSet.add(host);
    denySet.delete(host);
  } else {
    denySet.add(host);
    allowSet.delete(host);
  }
  const json = JSON.stringify({ Allow: [...allowSet], Deny: [...denySet], Realm: access.realm });
  entry.customData ??= new Map();
  entry.customData.set(BROWSER_SETTINGS_KEY, { value: json, lastModified: new Date() });
  entry.times.update();
  return true;
}

/** Forgets every remembered decision of the vault (KeePassXC "Forget all site-specific settings"). */
export function forgetAllAccess(db: Kdbx): number {
  let count = 0;
  visitLiveEntries(db, (entry) => {
    if (entry.customData?.delete(BROWSER_SETTINGS_KEY)) {
      entry.times.update();
      count++;
    }
  });
  return count;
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

/**
 * Every entry outside the recycle bin. With `browserKey`, groups restricted
 * to another browser connection are left out (BrowserService::searchEntries,
 * OPTION_RESTRICT_KEY); without it, only unrestricted groups count.
 */
function visitLiveEntries(
  db: Kdbx,
  callback: (entry: KdbxEntry, group: KdbxGroup) => void,
  browserKey?: string,
): void {
  const walk = (group: KdbxGroup): void => {
    if (inRecycleBin(db, group)) return;
    if (visibleToBrowser(group, browserKey))
      for (const entry of group.entries) callback(entry, group);
    group.groups.forEach(walk);
  };
  db.groups.forEach(walk);
}

/** An entry this browser may use: outside the recycle bin and not restricted to another browser. */
export function browserEntry(
  db: Kdbx,
  entryId: string,
  browserKey?: string,
): KdbxEntry | undefined {
  const entry = findEntryById(db, entryId);
  return entry && visibleToBrowser(entry.parentGroup, browserKey) ? entry : undefined;
}

/**
 * Matcher input for every entry outside the recycle bin (ref = entry id).
 * For HTTP authentication (`httpAuth`) the "only HTTP auth" entries count and
 * the "not HTTP auth" ones are left out (BrowserService::searchEntries).
 */
export function loginCandidates(
  db: Kdbx,
  now = Date.now(),
  httpAuth = false,
  browserKey?: string,
): MatchCandidate<string>[] {
  const out: MatchCandidate<string>[] = [];
  visitLiveEntries(
    db,
    (entry, group) => {
      // Cards, identities, notes and Wi-Fi networks are never offered as page logins (M10).
      if (entryType(entry) !== 'login') return;
      const onlyHttpGroup = groupOption(group, OPTION_ONLY_HTTP_AUTH);
      if (httpAuth && resolvedFlag(entry, group, OPTION_NOT_HTTP_AUTH)) return;
      out.push({
        ref: entry.uuid.id,
        url: fieldText(entry, 'URL'),
        additionalUrls: additionalUrls(entry),
        omitWww: groupOption(group, OPTION_OMIT_WWW) === 'enable',
        hidden: resolvedFlag(entry, group, OPTION_HIDE_ENTRY),
        onlyHttpAuth:
          !httpAuth && (onlyHttpGroup === 'enable' || entryFlag(entry, OPTION_ONLY_HTTP_AUTH)),
        expired: isExpired(entry, now),
      });
    },
    browserKey,
  );
  return out;
}

/** The entry's TOTP settings, if any (KeePassXC attribute formats). */
export function entryTotp(entry: KdbxEntry): TotpSettings | null {
  return readTotp((name) => (entry.fields.has(name) ? fieldText(entry, name) : undefined));
}

/** Skip auto-submit for this entry (its own option or a group's). */
export function skipsAutoSubmit(db: Kdbx, entryId: string): boolean {
  const entry = findEntryById(db, entryId);
  return entry ? resolvedFlag(entry, entry.parentGroup, OPTION_SKIP_AUTO_SUBMIT) : false;
}

function groupNameOf(db: Kdbx, entry: KdbxEntry): string {
  const group = entry.parentGroup;
  return !group || group === db.getDefaultGroup() ? '' : (group.name ?? '');
}

function summary(db: Kdbx, entry: KdbxEntry, priority = 0, insecure = false): LoginSummary {
  const type = entryType(entry);
  return {
    id: entry.uuid.id,
    title: fieldText(entry, 'Title'),
    userName: fieldText(entry, 'UserName'),
    url: fieldText(entry, 'URL'),
    groupName: groupNameOf(db, entry),
    priority,
    insecure,
    hasTotp: entryTotp(entry) !== null,
    type,
    subtitle: type === 'login' ? '' : entrySubtitle(entry, type),
  };
}

export interface PageMatchOptions {
  /** HTTP authentication instead of a page form. */
  httpAuth?: boolean;
  /** URL of the frame holding the form when it is not the page (cross-origin iframe). */
  formUrl?: string;
  /** This browser connection's id, for groups restricted to one browser. */
  browserKey?: string;
}

/** An open vault to search, named by its id (M9). */
export interface OpenVault {
  vaultId: string;
  db: Kdbx;
}

/** A login and the open vault it is in. */
export interface VaultLogin {
  vaultId: string;
  login: LoginSummary;
}

/**
 * Logins for a page from every open vault, best match first (KeePassXC
 * rules). With several vaults this is KeePassXC's
 * Browser_SearchInAllDatabases: one list sorted together, so "best match
 * only" keeps the best matches across all of them. Entries the user denied
 * for this host (KeePassXC "Deny", also from KeePassXC itself) are left out.
 */
export function loginsForPages(
  vaults: readonly OpenVault[],
  pageUrl: string,
  settings: MatchSettings = DEFAULT_MATCH_SETTINGS,
  options: PageMatchOptions = {},
): VaultLogin[] {
  const formUrl = options.formUrl ?? pageUrl;
  const now = Date.now();
  const candidates = vaults.flatMap((vault) =>
    loginCandidates(vault.db, now, options.httpAuth ?? false, options.browserKey).map(
      (candidate) => ({ ...candidate, ref: { vault, entryId: candidate.ref } }),
    ),
  );
  return findMatches(candidates, pageUrl, formUrl, settings).flatMap((match) => {
    const { vault, entryId } = match.ref;
    const entry = findEntryById(vault.db, entryId);
    if (!entry || checkAccess(entry, pageUrl, formUrl) === 'denied') return [];
    return [
      { vaultId: vault.vaultId, login: summary(vault.db, entry, match.priority, match.insecure) },
    ];
  });
}

/** Logins of one vault for a page (see `loginsForPages`). */
export function loginsForPage(
  db: Kdbx,
  pageUrl: string,
  settings: MatchSettings = DEFAULT_MATCH_SETTINGS,
  options: PageMatchOptions = {},
): LoginSummary[] {
  return loginsForPages([{ vaultId: '', db }], pageUrl, settings, options).map(
    (item) => item.login,
  );
}

/** Does this entry apply to the page? Checked again right before filling (I3, I4). */
export function entryMatchesPage(
  db: Kdbx,
  entryId: string,
  pageUrl: string,
  settings: MatchSettings = DEFAULT_MATCH_SETTINGS,
  options: PageMatchOptions = {},
): boolean {
  return loginsForPage(db, pageUrl, settings, options).some((login) => login.id === entryId);
}

/** Whether filling this entry on the page needs the user's confirmation first (access check on). */
export function needsAccessConfirmation(
  db: Kdbx,
  entryId: string,
  pageUrl: string,
  formUrl = pageUrl,
): boolean {
  const entry = findEntryById(db, entryId);
  return entry ? checkAccess(entry, pageUrl, formUrl) !== 'allowed' : false;
}

/**
 * Case-insensitive search over title, username, URL and notes, and a typed
 * item's list line (card network and last digits, a name), never secrets.
 * With a type only items of that type come back (M10: the popup's type
 * filter); an empty query then lists them all.
 */
export function searchLogins(
  db: Kdbx,
  query: string,
  limit = 50,
  browserKey?: string,
  type?: ItemType,
): LoginSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rows: LoginSummary[] = [];
  visitLiveEntries(
    db,
    (entry) => {
      if (rows.length >= limit) return;
      const entryKind = entryType(entry);
      if (type !== undefined && entryKind !== type) return;
      const haystack = ['Title', 'UserName', 'URL', 'Notes']
        .map((name) => fieldText(entry, name))
        .concat(additionalUrls(entry))
        .concat(entryKind === 'login' ? [] : [entrySubtitle(entry, entryKind)])
        .join('\n')
        .toLowerCase();
      if (words.every((word) => haystack.includes(word))) rows.push(summary(db, entry));
    },
    browserKey,
  );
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
    fields: typedValues(entry),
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
export function findSameLogin(
  db: Kdbx,
  url: string,
  userName: string,
  browserKey?: string,
): string | null {
  let found: string | null = null;
  visitLiveEntries(
    db,
    (entry) => {
      if (found || entryType(entry) !== 'login') return;
      if (fieldText(entry, 'UserName') !== userName) return;
      const urls = [fieldText(entry, 'URL'), ...additionalUrls(entry)];
      if (urls.some((candidate) => isUrlIdentical(candidate, url))) found = entry.uuid.id;
    },
    browserKey,
  );
  return found;
}

/**
 * Adds a login to `group` (default: the extension group); returns its id.
 * `icon` (PNG) becomes the entry's custom icon, shared with equal icons.
 */
export function addLogin(
  db: Kdbx,
  fields: EntryFields,
  group?: KdbxGroup,
  icon?: Uint8Array,
): string {
  const entry = db.createEntry(group ?? ensureExtensionGroup(db));
  editEntryFields(entry, fields);
  if (icon && icon.length > 0) entry.customIcon = new kdbxweb.KdbxUuid(addCustomIcon(db, icon));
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

export interface FillValues {
  userName: string;
  password: string;
  /** `KPH: …` attribute values in name order (KeePassXC-Browser string fields). */
  stringFields: string[];
}

/**
 * Values to type into a page; only the engine calls this, right before
 * filling. Placeholders and references are resolved (a clone made "with
 * references" stores `{REF:P@I:…}`), like KeePassXC-Browser get-logins.
 */
export function fillValues(db: Kdbx, entryId: string): FillValues | null {
  const entry = findEntryById(db, entryId);
  if (!entry) return null;
  const stringFields = [...entry.fields.keys()]
    .filter((name) => name.startsWith(KPH_PREFIX))
    .sort()
    .map((name) => resolvePlaceholders(db, entry, fieldText(entry, name)));
  return {
    userName: resolvePlaceholders(db, entry, fieldText(entry, 'UserName')),
    password: resolvePlaceholders(db, entry, fieldText(entry, 'Password')),
    stringFields,
  };
}
