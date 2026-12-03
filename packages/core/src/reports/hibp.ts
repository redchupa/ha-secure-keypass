/**
 * "Have I Been Pwned" password check with k-anonymity, after KeePassXC
 * src/networking/HibpDownloader.cpp and src/gui/reports/ReportsWidgetHibp.cpp
 * (Copyright (C) KeePassXC Team, GPL-2.0-or-later or GPL-3.0; this port is
 * part of a GPL-3.0-or-later work).
 *
 * Each password is hashed with SHA-1 in the frame. Only the first five hex
 * digits of a hash ever leave it (`hibp_range`); the shell asks
 * `https://api.pwnedpasswords.com/range/<prefix>` with `Add-Padding: true`
 * and returns the public list of suffixes, which the frame searches for the
 * rest of the hash. The full hash and the password stay in the frame.
 */
import { fieldValue } from '../vault/entry-data';
import type { Kdbx } from '../vault/kdbx';
import { isExcludedFromReports } from './flags';
import { HIBP_PREFIX_LENGTH } from './hibp-range';
import { hierarchy, liveEntries } from './walk';

export * from './hibp-range';

/** SHA-1 of the UTF-8 text as upper-case hex (HibpDownloader's sha1Hex). */
export async function sha1Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

/**
 * The hashes to check: one per distinct non-empty password outside the
 * recycle bin, grouped by prefix so each range is asked for once.
 */
export async function hibpHashes(db: Kdbx): Promise<Map<string, Set<string>>> {
  const passwords = new Set<string>();
  for (const [entry] of liveEntries(db)) {
    const password = fieldValue(entry, 'Password');
    if (password) passwords.add(password);
  }
  const byPrefix = new Map<string, Set<string>>();
  for (const password of passwords) {
    const hash = await sha1Hex(password);
    const prefix = hash.slice(0, HIBP_PREFIX_LENGTH);
    const hashes = byPrefix.get(prefix) ?? new Set<string>();
    hashes.add(hash);
    byPrefix.set(prefix, hashes);
  }
  return byPrefix;
}

export interface HibpItem {
  id: string;
  title: string;
  path: string;
  groupId: string;
  count: number;
  excluded: boolean;
}

/**
 * The report rows for the hashes found so far (full hash → count): entries
 * outside the recycle bin whose password was found, most exposed first.
 * Rebuilt from the vault each time, so edits made meanwhile show up.
 */
export async function hibpItems(db: Kdbx, found: Map<string, number>): Promise<HibpItem[]> {
  const items: HibpItem[] = [];
  if (found.size === 0) return items;
  const hashes = new Map<string, string>();
  for (const [entry, group] of liveEntries(db)) {
    const password = fieldValue(entry, 'Password');
    if (!password) continue;
    let hash = hashes.get(password);
    if (hash === undefined) {
      hash = await sha1Hex(password);
      hashes.set(password, hash);
    }
    const count = found.get(hash);
    if (!count) continue;
    items.push({
      id: entry.uuid.id,
      title: fieldValue(entry, 'Title'),
      path: hierarchy(group),
      groupId: group.uuid.id,
      count,
      excluded: isExcludedFromReports(entry),
    });
  }
  items.sort((a, b) => b.count - a.count);
  return items;
}
