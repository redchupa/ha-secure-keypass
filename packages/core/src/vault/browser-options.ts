/**
 * KeePassXC's browser integration options in KDBX custom data (PLAN.md §4.4,
 * PARITY B "그룹 브라우저 옵션", G-1 "항목별 설정"): the same keys and values
 * as KeePassXC (BrowserService OPTION_*), so a vault behaves the same there.
 * Entries store "true"/"false"; groups store the same or nothing (inherit,
 * Group::resolveCustomDataTriState).
 */
import type * as kdbxweb from 'kdbxweb';
import type { KdbxEntry, KdbxGroup } from './kdbx';

export const OPTION_HIDE_ENTRY = 'BrowserHideEntry';
export const OPTION_OMIT_WWW = 'BrowserOmitWww';
export const OPTION_ONLY_HTTP_AUTH = 'BrowserOnlyHttpAuth';
export const OPTION_NOT_HTTP_AUTH = 'BrowserNotHttpAuth';
export const OPTION_SKIP_AUTO_SUBMIT = 'BrowserSkipAutoSubmit';
/**
 * A group shown to one browser connection only (BrowserService
 * OPTION_RESTRICT_KEY). KeePassXC stores a KeePassXC-Browser key name; this
 * project stores the connected browser's id (`devices/list`), which other
 * connections, KeePassXC-Browser included, never match.
 */
export const OPTION_RESTRICT_KEY = 'BrowserRestrictKey';

export type TriState = 'inherit' | 'enable' | 'disable';

export function customValue(
  map: kdbxweb.KdbxCustomDataMap | undefined,
  key: string,
): string | undefined {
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

export function entryFlag(entry: KdbxEntry, key: string): boolean {
  return customValue(entry.customData, key) === 'true';
}

/** An entry option set on the entry, or switched on (not off) by its groups. */
export function resolvedFlag(entry: KdbxEntry, group: KdbxGroup | undefined, key: string): boolean {
  const fromGroup = groupOption(group, key);
  return fromGroup === 'enable' || (fromGroup === 'inherit' && entryFlag(entry, key));
}

export interface EntryBrowserOptions {
  hide: boolean;
  skipAutoSubmit: boolean;
  onlyHttpAuth: boolean;
  notHttpAuth: boolean;
}

const ENTRY_OPTION_KEYS: Record<keyof EntryBrowserOptions, string> = {
  hide: OPTION_HIDE_ENTRY,
  skipAutoSubmit: OPTION_SKIP_AUTO_SUBMIT,
  onlyHttpAuth: OPTION_ONLY_HTTP_AUTH,
  notHttpAuth: OPTION_NOT_HTTP_AUTH,
};

/** The entry's own browser options (EditEntryWidget "Browser Integration"). */
export function entryBrowserOptions(entry: KdbxEntry): EntryBrowserOptions {
  return {
    hide: entryFlag(entry, OPTION_HIDE_ENTRY),
    skipAutoSubmit: entryFlag(entry, OPTION_SKIP_AUTO_SUBMIT),
    onlyHttpAuth: entryFlag(entry, OPTION_ONLY_HTTP_AUTH),
    notHttpAuth: entryFlag(entry, OPTION_NOT_HTTP_AUTH),
  };
}

/** Writes "true"/"false" like KeePassXC; an unset option stays absent. Returns whether anything changed. */
export function applyEntryBrowserOptions(
  entry: KdbxEntry,
  options: Partial<EntryBrowserOptions>,
): boolean {
  let changed = false;
  for (const [name, key] of Object.entries(ENTRY_OPTION_KEYS) as [
    keyof EntryBrowserOptions,
    string,
  ][]) {
    const wanted = options[name];
    if (wanted === undefined || entryFlag(entry, key) === wanted) continue;
    if (!wanted && !entry.customData?.has(key)) continue;
    entry.customData ??= new Map();
    entry.customData.set(key, { value: wanted ? 'true' : 'false', lastModified: new Date() });
    changed = true;
  }
  return changed;
}

export interface GroupBrowserOptions {
  hide: TriState;
  skipAutoSubmit: TriState;
  onlyHttpAuth: TriState;
  notHttpAuth: TriState;
  omitWww: TriState;
}

const GROUP_OPTION_KEYS: Record<keyof GroupBrowserOptions, string> = {
  ...ENTRY_OPTION_KEYS,
  omitWww: OPTION_OMIT_WWW,
};

/** The group's own settings (EditGroupWidget "Browser Integration"); `inherit` when unset. */
export function groupBrowserOptions(group: KdbxGroup): GroupBrowserOptions {
  const own = (key: string): TriState => {
    const value = customValue(group.customData, key);
    return value === undefined ? 'inherit' : value === 'true' ? 'enable' : 'disable';
  };
  return {
    hide: own(OPTION_HIDE_ENTRY),
    skipAutoSubmit: own(OPTION_SKIP_AUTO_SUBMIT),
    onlyHttpAuth: own(OPTION_ONLY_HTTP_AUTH),
    notHttpAuth: own(OPTION_NOT_HTTP_AUTH),
    omitWww: own(OPTION_OMIT_WWW),
  };
}

export function applyGroupBrowserOptions(
  group: KdbxGroup,
  options: Partial<GroupBrowserOptions>,
): boolean {
  const current = groupBrowserOptions(group);
  let changed = false;
  for (const [name, key] of Object.entries(GROUP_OPTION_KEYS) as [
    keyof GroupBrowserOptions,
    string,
  ][]) {
    const wanted = options[name];
    if (wanted === undefined || wanted === current[name]) continue;
    if (wanted === 'inherit') group.customData?.delete(key);
    else {
      group.customData ??= new Map();
      group.customData.set(key, {
        value: wanted === 'enable' ? 'true' : 'false',
        lastModified: new Date(),
      });
    }
    changed = true;
  }
  return changed;
}

/**
 * The browser a group is restricted to, from the nearest group that sets it
 * (Group::resolveCustomDataString); '' for none. KeePassXC's explicit
 * "Disable" (an empty value) cannot be kept: kdbxweb drops empty custom data
 * when saving, so it reads as "inherit".
 */
export function groupRestrictKey(group: KdbxGroup | undefined): string {
  for (let current = group; current; current = current.parentGroup) {
    const value = customValue(current.customData, OPTION_RESTRICT_KEY);
    if (value !== undefined) return value;
  }
  return '';
}

/** The group's own restriction ('' = inherit from the parent). */
export function ownRestrictKey(group: KdbxGroup): string {
  return customValue(group.customData, OPTION_RESTRICT_KEY) ?? '';
}

/** Restricts a group to one browser, or back to inherit (`''`). Returns whether it changed. */
export function setGroupRestrictKey(group: KdbxGroup, browserKey: string): boolean {
  if (ownRestrictKey(group) === browserKey) return false;
  if (!browserKey) group.customData?.delete(OPTION_RESTRICT_KEY);
  else {
    group.customData ??= new Map();
    group.customData.set(OPTION_RESTRICT_KEY, { value: browserKey, lastModified: new Date() });
  }
  return true;
}

/** Whether a browser with this key may see entries of the group (no key: unrestricted only). */
export function visibleToBrowser(
  group: KdbxGroup | undefined,
  browserKey: string | undefined,
): boolean {
  const restriction = groupRestrictKey(group);
  return restriction === '' || restriction === browserKey;
}
