/**
 * Browser statistics, ported from KeePassXC
 * src/gui/reports/ReportsWidgetBrowserStatistics.cpp (Copyright (C) KeePassXC
 * Team, GPL-2.0-or-later or GPL-3.0; this port is part of a GPL-3.0-or-later
 * work): every entry's URLs and the sites the browser extension remembered
 * as allowed or denied (`KeePassXC-Browser Settings`).
 */
import { resolvePlaceholders } from '../placeholders/index';
import { fieldValue, findAnyEntry, isEntryExpired } from '../vault/entry-data';
import type { Kdbx } from '../vault/kdbx';
import { additionalUrls, BROWSER_SETTINGS_KEY, entryAccess } from '../vault/logins';
import { isExcludedFromReports } from './flags';
import { hierarchy, liveEntries } from './walk';

export interface BrowserStatsItem {
  id: string;
  title: string;
  path: string;
  groupId: string;
  /** The URL and the additional URLs (`KP2A_URL*`), placeholders resolved. */
  urls: string[];
  allowed: string[];
  denied: string[];
  hasSettings: boolean;
  excluded: boolean;
  expired: boolean;
}

export interface BrowserStatsOptions {
  /** Only entries with a URL (on by default). */
  onlyWithUrls: boolean;
  /** Only entries with remembered allow or deny decisions. */
  onlyWithSettings: boolean;
  showExpired: boolean;
}

export const DEFAULT_BROWSER_STATS_OPTIONS: Readonly<BrowserStatsOptions> = Object.freeze({
  onlyWithUrls: true,
  onlyWithSettings: false,
  showExpired: false,
});

/** Every entry outside the recycle bin (the view filters). */
export function browserStatistics(db: Kdbx, now = Date.now()): BrowserStatsItem[] {
  const items: BrowserStatsItem[] = [];
  for (const [entry, group] of liveEntries(db)) {
    const resolve = (text: string) => resolvePlaceholders(db, entry, text);
    const url = resolve(fieldValue(entry, 'URL'));
    const urls = [
      ...(url ? [url] : []),
      ...additionalUrls(entry)
        .map(resolve)
        .filter((value) => value !== ''),
    ];
    const hasSettings = entry.customData?.has(BROWSER_SETTINGS_KEY) ?? false;
    const access = entryAccess(entry);
    items.push({
      id: entry.uuid.id,
      title: fieldValue(entry, 'Title'),
      path: hierarchy(group),
      groupId: group.uuid.id,
      urls,
      allowed: access.allow,
      denied: access.deny,
      hasSettings,
      excluded: isExcludedFromReports(entry),
      expired: isEntryExpired(entry, now),
    });
  }
  return items;
}

export function visibleBrowserItems(
  items: BrowserStatsItem[],
  options: BrowserStatsOptions,
): BrowserStatsItem[] {
  return items.filter(
    (item) =>
      (options.showExpired || !item.expired) &&
      (!options.onlyWithUrls || item.urls.length > 0) &&
      (!options.onlyWithSettings || item.hasSettings),
  );
}

/**
 * "Delete plugin data from entries": forgets the remembered allow/deny
 * decisions of the given entries. Returns the ids that changed.
 */
export function removeBrowserSettings(db: Kdbx, ids: Iterable<string>): string[] {
  const changed: string[] = [];
  for (const id of ids) {
    const entry = findAnyEntry(db, id);
    if (entry?.customData?.delete(BROWSER_SETTINGS_KEY)) {
      entry.times.update();
      changed.push(id);
    }
  }
  return changed;
}
