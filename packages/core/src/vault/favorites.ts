/**
 * Favourites and recent use (M11).
 *
 * A favourite is the entry custom data `HASKP_FAVORITE` = `1`: KeePassXC
 * keeps custom data it does not know, so the mark survives a round trip.
 *
 * Recent use is KeePass's own access time and usage count
 * (`Times.LastAccessTime`, `Times.UsageCount`), updated when a value is
 * copied, filled or shown. Like KeePassXC this is not an edit: the vault is
 * not marked changed for it, and the times go up with the next real change.
 * No new data leaves the browser, and uploads do not get more frequent.
 */
import type { KdbxEntry } from './kdbx';

export const FAVORITE_KEY = 'HASKP_FAVORITE';

export function isFavorite(entry: KdbxEntry): boolean {
  return entry.customData?.get(FAVORITE_KEY)?.value === '1';
}

/** Marks or unmarks a favourite; returns whether anything changed. */
export function setFavorite(entry: KdbxEntry, favorite: boolean): boolean {
  if (isFavorite(entry) === favorite) return false;
  if (favorite) {
    entry.customData ??= new Map();
    entry.customData.set(FAVORITE_KEY, { value: '1', lastModified: new Date() });
  } else {
    entry.customData?.delete(FAVORITE_KEY);
  }
  return true;
}

/** Records a use of the entry (KeePass `Times.touch()` without modification). */
export function touchEntry(entry: KdbxEntry, now = new Date()): void {
  entry.times.lastAccessTime = now;
  entry.times.usageCount = (entry.times.usageCount ?? 0) + 1;
}
