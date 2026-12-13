/**
 * The vault's security score (M11): one number from 0 to 100 for the header
 * band, the status card and the optional sensor.
 *
 * It is the average of the health-check scores (health.ts, KeePassXC's
 * rules: entropy, reuse and expiry) of the entries that have a password and
 * are not excluded from reports, each capped at 100. A vault where every
 * password is "excellent" scores 100; reused, weak and expired passwords
 * pull it down by as much as the health check marks them down. No entries
 * with a password: no score (null), not a perfect one.
 *
 * Only the number and the counts leave this module; never a title or value.
 */
import { isExcludedFromReports } from './flags';
import { HealthChecker, hasReference, type HealthOptions } from './health';
import { fieldValue, isEntryExpired } from '../vault/entry-data';
import type { Kdbx } from '../vault/kdbx';
import { liveEntries } from './walk';

export const SCORE_MAX = 100;

export interface SecurityScore {
  /** 0–100, or null when nothing was scored. */
  score: number | null;
  /** Entries scored (with a password, not excluded). */
  scored: number;
  /** Below "good" (weak, poor or bad, reuse and expiry included). */
  weak: number;
  /** Scored entries whose password another entry also uses. */
  reused: number;
  expired: number;
}

/** "good" (≥ 75) and up, as in the health check. */
const GOOD = 75;

export function securityScore(db: Kdbx, options: HealthOptions = {}): SecurityScore {
  const now = options.now ?? Date.now();
  const checker = new HealthChecker(db, options);
  const result: SecurityScore = { score: null, scored: 0, weak: 0, reused: 0, expired: 0 };
  const uses = new Map<string, number>();
  const scored: { password: string; points: number }[] = [];
  for (const [entry] of liveEntries(db)) {
    const password = fieldValue(entry, 'Password');
    if (!password || isExcludedFromReports(entry)) continue;
    // A {REF:…} points at another entry's password; the same text is not reuse.
    if (!hasReference(password)) uses.set(password, (uses.get(password) ?? 0) + 1);
    const health = checker.evaluate(entry);
    const points = Math.max(0, Math.min(SCORE_MAX, health.score));
    scored.push({ password, points });
    if (points < GOOD) result.weak++;
    if (isEntryExpired(entry, now)) result.expired++;
  }
  if (scored.length === 0) return result;
  let total = 0;
  for (const item of scored) {
    total += item.points;
    if ((uses.get(item.password) ?? 0) > 1) result.reused++;
  }
  result.scored = scored.length;
  result.score = Math.round(total / scored.length);
  return result;
}

/** The band a score falls in, for colour and wording. */
export function scoreBand(score: number | null): 'none' | 'low' | 'fair' | 'good' {
  if (score === null) return 'none';
  if (score < 50) return 'low';
  if (score < GOOD) return 'fair';
  return 'good';
}
