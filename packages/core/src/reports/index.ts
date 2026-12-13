/**
 * Reports (PLAN.md M6, KeePassXC "Database Reports"): health check, HIBP,
 * statistics and browser statistics, plus the "exclude from reports" flag
 * and the entry actions the report pages offer.
 */
import { findAnyEntry } from '../vault/entry-data';
import type { Kdbx } from '../vault/kdbx';
import { setExcludedFromReports } from './flags';

export * from './browser';
export * from './flags';
export * from './health';
export * from './hibp';
export * from './passkeys';
export * from './score';
export * from './stats';
export { hierarchy, liveEntries, liveGroups } from './walk';

/** Sets the flag on several entries; returns the ids that changed. */
export function excludeFromReports(db: Kdbx, ids: Iterable<string>, excluded: boolean): string[] {
  const changed: string[] = [];
  for (const id of ids) {
    const entry = findAnyEntry(db, id);
    if (entry && setExcludedFromReports(db, entry, excluded)) changed.push(id);
  }
  return changed;
}

/**
 * GuiTools::expireEntries: the entries expire now. No history item, like
 * KeePassXC; the modification time moves so a merge carries the change.
 */
export function expireEntries(db: Kdbx, ids: Iterable<string>, now = Date.now()): string[] {
  const changed: string[] = [];
  for (const id of ids) {
    const entry = findAnyEntry(db, id);
    if (!entry) continue;
    entry.times.expiryTime = new Date(now);
    entry.times.expires = true;
    entry.times.update();
    changed.push(id);
  }
  return changed;
}
