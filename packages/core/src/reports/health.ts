/**
 * Password health check, ported from KeePassXC src/core/PasswordHealth.cpp
 * (PasswordHealth, HealthChecker) and src/gui/reports/ReportsWidgetHealthcheck.cpp
 * (Copyright (C) KeePassXC Team, GPL-2.0-or-later or GPL-3.0; this port is
 * part of a GPL-3.0-or-later work). The scoring rules are the same:
 *
 * - The score starts as the password's entropy in bits (zxcvbn), truncated
 *   to a whole number.
 * - A password used by n > 1 entries loses 15 × (n − 1) points and is capped
 *   at 74, so a reused password is never "good".
 * - An expired entry scores 0. One that expires within 30 days is capped at
 *   70 and loses 2 points for every day closer to the expiry.
 * - Quality: ≤ 0 bad, < 40 poor, < 75 weak, < 100 good, else excellent.
 *
 * Reasons and details are data, not text, so the UI can translate them.
 */
import { qualityOf, type Quality } from '../generator/password';
import { entropyBits } from '../strength/index';
import { fieldValue, isEntryExpired } from '../vault/entry-data';
import type { Kdbx, KdbxEntry, KdbxGroup } from '../vault/kdbx';
import { isExcludedFromReports } from './flags';
import { hierarchy, liveEntries } from './walk';

export type { Quality };

export const REUSE_PENALTY = 15;
export const REUSE_SCORE_CAP = 74;
export const EXPIRY_WINDOW_DAYS = 30;
export const EXPIRY_SCORE_CAP = 70;
export const EXPIRY_DAILY_PENALTY = 2;
/** At most this many "used in" lines, then "…". */
export const MAX_REUSE_DETAILS = 20;

export type HealthReason =
  | { kind: 'very_weak' }
  | { kind: 'weak' }
  | { kind: 'reused'; count: number }
  | { kind: 'expired' }
  | { kind: 'about_to_expire' }
  | { kind: 'expires_in'; days: number }
  | { kind: 'expires_soon' };

export type HealthDetail =
  | { kind: 'entropy'; bits: number }
  | { kind: 'used_in'; path: string; title: string }
  | { kind: 'more' }
  | { kind: 'expired_on'; time: number }
  | { kind: 'expires_on'; time: number };

export interface PasswordHealth {
  /** zxcvbn entropy in bits. */
  entropy: number;
  /** Whole-number score after the reuse and expiry rules. */
  score: number;
  quality: Quality;
  reasons: HealthReason[];
  details: HealthDetail[];
}

/** PasswordHealth(entropy): no reuse or expiry rules yet. */
export function healthFromEntropy(entropy: number): PasswordHealth {
  // KeePassXC keeps the score in an int: the entropy is truncated.
  const score = Math.trunc(entropy);
  const quality = qualityOf(score);
  const health: PasswordHealth = { entropy, score, quality, reasons: [], details: [] };
  if (quality === 'bad' || quality === 'poor') {
    health.reasons.push({ kind: 'very_weak' });
    health.details.push({ kind: 'entropy', bits: entropy });
  } else if (quality === 'weak') {
    health.reasons.push({ kind: 'weak' });
    health.details.push({ kind: 'entropy', bits: entropy });
  }
  return health;
}

/** PasswordHealth(password): the password on its own. */
export function passwordHealth(password: string): PasswordHealth {
  return healthFromEntropy(entropyBits(password));
}

/** Midnights between two moments in local time (QDateTime::daysTo). */
export function daysTo(from: number, to: number): number {
  const day = (time: number) => {
    const date = new Date(time);
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
  };
  return day(to) - day(from);
}

/** A password that is a reference to another entry (EntryAttributes::isReference). */
export function hasReference(text: string): boolean {
  return /\{REF:[TUPANI]@[TUPANIO]:[^}]+\}/i.test(text);
}

export interface HealthOptions {
  now?: number;
  /**
   * Entropy of an entry's password. The panel passes a cache keyed by entry
   * id and modification time; the default runs zxcvbn.
   */
  entropy?: (entry: KdbxEntry, password: string) => number;
}

/** HealthChecker: knows which passwords are used more than once. */
export class HealthChecker {
  readonly #reuse = new Map<string, { path: string; title: string }[]>();
  readonly #now: number;
  readonly #entropy: (entry: KdbxEntry, password: string) => number;

  constructor(db: Kdbx, options: HealthOptions = {}) {
    this.#now = options.now ?? Date.now();
    this.#entropy = options.entropy ?? ((_entry, password) => entropyBits(password));
    for (const [entry, group] of liveEntries(db)) {
      const password = fieldValue(entry, 'Password');
      if (hasReference(password)) continue;
      const uses = this.#reuse.get(password) ?? [];
      uses.push({ path: hierarchy(group), title: fieldValue(entry, 'Title') });
      this.#reuse.set(password, uses);
    }
  }

  /** How many live entries use this exact password (references not counted). */
  uses(password: string): number {
    return this.#reuse.get(password)?.length ?? 0;
  }

  evaluate(entry: KdbxEntry): PasswordHealth {
    const password = fieldValue(entry, 'Password');
    const health = healthFromEntropy(this.#entropy(entry, password));

    const used = this.#reuse.get(password) ?? [];
    if (used.length > 1) {
      health.score -= REUSE_PENALTY * (used.length - 1);
      health.reasons.push({ kind: 'reused', count: used.length });
      for (const [index, use] of used.entries()) {
        if (index === MAX_REUSE_DETAILS) {
          health.details.push({ kind: 'more' });
          break;
        }
        health.details.push({ kind: 'used_in', ...use });
      }
      health.score = Math.min(health.score, REUSE_SCORE_CAP);
    }

    const expiry = entry.times.expiryTime?.getTime();
    if (isEntryExpired(entry, this.#now)) {
      health.score = 0;
      health.reasons.push({ kind: 'expired' });
      if (expiry !== undefined) health.details.push({ kind: 'expired_on', time: expiry });
    } else if (entry.times.expires && expiry !== undefined) {
      const days = daysTo(this.#now, expiry);
      if (days <= EXPIRY_WINDOW_DAYS) {
        health.score = Math.min(health.score, EXPIRY_SCORE_CAP);
        health.score -= (EXPIRY_WINDOW_DAYS - days) * EXPIRY_DAILY_PENALTY;
        health.details.push({ kind: 'expires_on', time: expiry });
        if (days <= 2) health.reasons.push({ kind: 'about_to_expire' });
        else if (days <= 10) health.reasons.push({ kind: 'expires_in', days });
        else health.reasons.push({ kind: 'expires_soon' });
      }
    }

    health.quality = qualityOf(health.score);
    return health;
  }
}

export interface HealthItem {
  id: string;
  title: string;
  /** Group hierarchy from the root, joined with "/". */
  path: string;
  groupId: string;
  health: PasswordHealth;
  excluded: boolean;
  expired: boolean;
}

export interface HealthReport {
  /** Entries whose password is below "good", worst first. */
  items: HealthItem[];
  /** Whether any checked entry is excluded from reports. */
  anyExcluded: boolean;
}

/**
 * ReportsWidgetHealthcheck's Health: every entry outside the recycle bin
 * with a password, keeping the ones below "good". Excluded and expired
 * entries are included and flagged; the view hides them unless asked.
 */
export function healthReport(db: Kdbx, options: HealthOptions = {}): HealthReport {
  const now = options.now ?? Date.now();
  const checker = new HealthChecker(db, options);
  const items: HealthItem[] = [];
  let anyExcluded = false;
  for (const [entry, group] of liveEntries(db)) {
    if (!fieldValue(entry, 'Password')) continue;
    const excluded = isExcludedFromReports(entry);
    if (excluded) anyExcluded = true;
    const health = checker.evaluate(entry);
    if (health.quality === 'good' || health.quality === 'excellent') continue;
    items.push(itemOf(entry, group, health, excluded, isEntryExpired(entry, now)));
  }
  // Worst first; a stable sort keeps file order among equal scores.
  items.sort((a, b) => a.health.score - b.health.score);
  return { items, anyExcluded };
}

function itemOf(
  entry: KdbxEntry,
  group: KdbxGroup,
  health: PasswordHealth,
  excluded: boolean,
  expired: boolean,
): HealthItem {
  return {
    id: entry.uuid.id,
    title: fieldValue(entry, 'Title'),
    path: hierarchy(group),
    groupId: group.uuid.id,
    health,
    excluded,
    expired,
  };
}

/** The rows the view shows for its two options (both off by default). */
export function visibleHealthItems(
  report: HealthReport,
  options: { showExcluded: boolean; showExpired: boolean },
): HealthItem[] {
  return report.items.filter(
    (item) => (options.showExcluded || !item.excluded) && (options.showExpired || !item.expired),
  );
}
