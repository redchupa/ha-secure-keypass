/**
 * "Exclude from reports" (KeePassXC Entry::excludeFromReports, ported from
 * src/core/Entry.cpp; Copyright (C) KeePassXC Team, GPL-2.0-or-later or
 * GPL-3.0; this port is part of a GPL-3.0-or-later work).
 *
 * KDBX 4.1 stores the flag as `<QualityCheck>False</QualityCheck>`. Older
 * files (new vaults here are KDBX 4.0, PLAN.md M3) use the custom data
 * `KnownBad = "true"`, which KeePassXC still reads and moves to QualityCheck
 * itself. Either form counts when reading.
 */
import type { Kdbx, KdbxEntry } from '../vault/kdbx';

/** CustomData::ExcludeFromReportsLegacy. */
export const KNOWN_BAD_KEY = 'KnownBad';

export function isExcludedFromReports(entry: KdbxEntry): boolean {
  return entry.qualityCheck === false || entry.customData?.get(KNOWN_BAD_KEY)?.value === 'true';
}

function supportsQualityCheck(db: Kdbx): boolean {
  return db.versionMajor > 4 || (db.versionMajor === 4 && db.versionMinor >= 1);
}

/**
 * Sets or clears the flag; returns whether anything changed. The entry's
 * modification time moves so a merge carries the change, without a history
 * item (KeePassXC's reports change the entry the same way).
 */
export function setExcludedFromReports(db: Kdbx, entry: KdbxEntry, excluded: boolean): boolean {
  if (isExcludedFromReports(entry) === excluded) return false;
  entry.customData?.delete(KNOWN_BAD_KEY);
  entry.qualityCheck = undefined;
  if (excluded) {
    if (supportsQualityCheck(db)) {
      entry.qualityCheck = false;
    } else {
      entry.customData ??= new Map();
      entry.customData.set(KNOWN_BAD_KEY, { value: 'true', lastModified: new Date() });
    }
  }
  entry.times.update();
  return true;
}
