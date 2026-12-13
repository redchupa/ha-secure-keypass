/**
 * Pure table logic of the vault view (filter, sort, group by site), kept
 * apart from Lit so it can be unit tested.
 */
import { displayHost } from '@haskp/core/urlmatch/idn';
import type { EntrySummary } from '@haskp/core/vault';

export type SortKey = 'created' | 'title' | 'url' | 'userName';

export function filterEntries(entries: EntrySummary[], query: string): EntrySummary[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return entries;
  return entries.filter((entry) =>
    [entry.title, entry.url, entry.userName, entry.notes].some((value) =>
      value.toLocaleLowerCase().includes(needle),
    ),
  );
}

export function sortEntries(
  entries: EntrySummary[],
  key: SortKey,
  ascending: boolean,
): EntrySummary[] {
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  const sorted = [...entries].sort((a, b) =>
    key === 'created' ? a.created - b.created : collator.compare(a[key], b[key]),
  );
  return ascending ? sorted : sorted.reverse();
}

/** Key of the "group by site" view: the address host without "www.". */
export function siteKey(entry: EntrySummary): string {
  if (entry.url) {
    try {
      const host = new URL(entry.url).hostname.toLowerCase();
      if (host) return host.replace(/^www\./, '');
    } catch {
      // Not a URL: fall through to the title.
    }
  }
  return entry.title.trim().toLowerCase();
}

/** Groups already sorted rows by site; groups are ordered by their key. */
export function groupBySite(entries: EntrySummary[]): [string, EntrySummary[]][] {
  const groups = new Map<string, EntrySummary[]>();
  for (const entry of entries) {
    const key = siteKey(entry);
    const list = groups.get(key) ?? [];
    list.push(entry);
    groups.set(key, list);
  }
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  return [...groups.entries()].sort(([a], [b]) => collator.compare(a, b));
}

/** Host of an entry URL for display; an IDN in Unicode only when safe to show (M7). */
export function hostOf(url: string): string {
  try {
    const host = new URL(url).host;
    return host ? displayHost(host) : url;
  } catch {
    return url;
  }
}

/** How many entries "Recent" lists (M11). */
export const RECENT_LIMIT = 20;

/**
 * Entries used last (copied, revealed, filled, edited: KeePass's access
 * time), newest first; never-used ones are left out.
 */
export function recentEntries<T extends { accessed: number; usageCount: number }>(rows: T[]): T[] {
  return rows
    .filter((entry) => entry.usageCount > 0 && entry.accessed > 0)
    .sort((a, b) => b.accessed - a.accessed)
    .slice(0, RECENT_LIMIT);
}
