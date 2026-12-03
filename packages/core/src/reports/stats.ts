/**
 * Vault statistics, ported from KeePassXC src/core/DatabaseStats.cpp and
 * src/gui/reports/ReportsWidgetStatistics.cpp (Copyright (C) KeePassXC Team,
 * GPL-2.0-or-later or GPL-3.0; this port is part of a GPL-3.0-or-later work).
 *
 * Counts never include the recycle bin. `summaryOf` is the subset the panel
 * may publish to Home Assistant when the owner turns it on: numbers and the
 * next expiry, nothing that names an entry (invariant I6).
 */
import { hasTotpFields } from '../totp/index';
import { fieldValue, isEntryExpired } from '../vault/entry-data';
import type { Kdbx, KdbxEntry } from '../vault/kdbx';
import { isExcludedFromReports } from './flags';
import { HealthChecker, type HealthOptions } from './health';
import { liveEntries, liveGroups } from './walk';

/** PasswordHealth::Length */
export const SHORT_PASSWORD = 8;
export const LONG_PASSWORD = 25;
/** Passkey attributes (EntryAttributes::isPasskeyAttribute). */
const PASSKEY_PREFIX = 'KPEX_PASSKEY_';

export interface VaultStats {
  groupCount: number;
  entryCount: number;
  expiredEntries: number;
  excludedEntries: number;
  totpEntries: number;
  passkeys: number;
  /** Passwords seen for the first time (empty ones not counted). */
  uniquePasswords: number;
  /** Later uses of a password already seen. */
  reusedPasswords: number;
  /** The most entries sharing one password. */
  maxPasswordReuse: number;
  shortPasswords: number;
  /** Shorter than 25 characters and "weak" or worse in the health check. */
  weakPasswords: number;
  /** Rounded average length of the non-empty passwords. */
  averagePasswordLength: number;
  /** Soonest expiry of an entry that has not expired yet (ms), or null. */
  nextExpiry: number | null;
}

/** The warnings the statistics page shows next to its numbers. */
export interface StatsWarnings {
  anyExpired: boolean;
  /** More reused passwords than a tenth of the unique ones. */
  tooManyReused: boolean;
  /** A password is used more than three times. */
  reusedTooOften: boolean;
  anyShort: boolean;
  anyWeak: boolean;
  anyExcluded: boolean;
  /** Average password length below 10. */
  averageTooShort: boolean;
}

function hasPasskey(entry: KdbxEntry): boolean {
  for (const name of entry.fields.keys()) if (name.startsWith(PASSKEY_PREFIX)) return true;
  return false;
}

/** DatabaseStats::gatherStats */
export function vaultStats(db: Kdbx, options: HealthOptions = {}): VaultStats {
  const now = options.now ?? Date.now();
  const checker = new HealthChecker(db, options);
  const seen = new Map<string, number>();
  const stats: VaultStats = {
    groupCount: 0,
    entryCount: 0,
    expiredEntries: 0,
    excludedEntries: 0,
    totpEntries: 0,
    passkeys: 0,
    uniquePasswords: 0,
    reusedPasswords: 0,
    maxPasswordReuse: 0,
    shortPasswords: 0,
    weakPasswords: 0,
    averagePasswordLength: 0,
    nextExpiry: null,
  };
  let totalLength = 0;
  stats.groupCount = [...liveGroups(db)].length;
  for (const [entry] of liveEntries(db)) {
    stats.entryCount++;
    const expiry = entry.times.expiryTime?.getTime();
    if (isEntryExpired(entry, now)) {
      stats.expiredEntries++;
    } else if (entry.times.expires && expiry !== undefined) {
      stats.nextExpiry = stats.nextExpiry === null ? expiry : Math.min(stats.nextExpiry, expiry);
    }
    const password = fieldValue(entry, 'Password');
    if (password) {
      if (seen.has(password)) stats.reusedPasswords++;
      else stats.uniquePasswords++;
      if (password.length < SHORT_PASSWORD) stats.shortPasswords++;
      // Like KeePassXC, long passwords and most passphrases skip zxcvbn.
      if (password.length < LONG_PASSWORD) {
        const quality = checker.evaluate(entry).quality;
        if (quality === 'bad' || quality === 'poor' || quality === 'weak') stats.weakPasswords++;
      }
      if (isExcludedFromReports(entry)) stats.excludedEntries++;
      totalLength += password.length;
      seen.set(password, (seen.get(password) ?? 0) + 1);
    }
    if (hasPasskey(entry)) stats.passkeys++;
    if (hasTotpFields(entry.fields.keys())) stats.totpEntries++;
  }
  for (const count of seen.values())
    stats.maxPasswordReuse = Math.max(stats.maxPasswordReuse, count);
  const passwords = stats.uniquePasswords + stats.reusedPasswords;
  stats.averagePasswordLength = passwords === 0 ? 0 : Math.round(totalLength / passwords);
  return stats;
}

export function statsWarnings(stats: VaultStats): StatsWarnings {
  return {
    anyExpired: stats.expiredEntries > 0,
    // Integer division, as in DatabaseStats::areTooManyPwdsReused.
    tooManyReused: stats.reusedPasswords > Math.floor(stats.uniquePasswords / 10),
    reusedTooOften: stats.maxPasswordReuse > 3,
    anyShort: stats.shortPasswords > 0,
    anyWeak: stats.weakPasswords > 0,
    anyExcluded: stats.excludedEntries > 0,
    averageTooShort: stats.averagePasswordLength < 10,
  };
}

/**
 * What `stats/report` sends to Home Assistant when the owner publishes the
 * vault's statistics: counts and the next expiry, never titles or values.
 */
export interface StatsSummary {
  entries: number;
  weak: number;
  reused: number;
  expired: number;
  /** ISO 8601 (UTC) or null. */
  next_expiry: string | null;
}

export function summaryOf(stats: VaultStats): StatsSummary {
  return {
    entries: stats.entryCount,
    weak: stats.weakPasswords,
    reused: stats.reusedPasswords,
    expired: stats.expiredEntries,
    next_expiry: stats.nextExpiry === null ? null : new Date(stats.nextExpiry).toISOString(),
  };
}
