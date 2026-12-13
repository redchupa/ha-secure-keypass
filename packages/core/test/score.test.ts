/**
 * M11 security score: the average of the health-check scores, capped at 100,
 * of entries with a password that are not excluded from reports.
 */
import { describe, expect, it } from 'vitest';
import {
  scoreBand,
  securityScore,
  setExcludedFromReports,
  type HealthOptions,
} from '../src/reports';
import { addEntry, createVault, rootGroup, type Kdbx } from '../src/vault';
import { FAST_KDF, TEST_PASSWORD } from './helpers';

const NOW = new Date(2026, 0, 10, 12, 0, 0).getTime();

function vault(): Kdbx {
  return createVault({ name: 'Score', password: TEST_PASSWORD, kdf: FAST_KDF });
}

function add(db: Kdbx, title: string, password: string) {
  return addEntry(db, { title, userName: 'user@example.com', password }, rootGroup(db));
}

function bits(table: Record<string, number>): HealthOptions {
  return { now: NOW, entropy: (_entry, password) => table[password] ?? 200 };
}

describe('security score (M11)', () => {
  it('is null for a vault with no passwords, 100 when every password is excellent', () => {
    const db = vault();
    expect(securityScore(db, bits({})).score).toBeNull();
    add(db, 'Note only', '');
    expect(securityScore(db, bits({})).score).toBeNull();
    add(db, 'A', 'alpha');
    add(db, 'B', 'beta');
    expect(securityScore(db, bits({ alpha: 140, beta: 100 }))).toEqual({
      score: 100,
      scored: 2,
      weak: 0,
      reused: 0,
      expired: 0,
    });
  });

  it('averages the health scores: weak, reused and expired passwords pull it down', () => {
    const db = vault();
    add(db, 'Strong', 'strong');
    add(db, 'Weak', 'weak');
    add(db, 'Shared 1', 'shared');
    add(db, 'Shared 2', 'shared');
    const expired = add(db, 'Old', 'old');
    expired.times.expires = true;
    expired.times.expiryTime = new Date(NOW - 86_400_000);
    // strong 100, weak 30, shared: 120 − 15 → capped at 74 (×2), expired 0.
    const result = securityScore(db, bits({ strong: 120, weak: 30, shared: 120, old: 120 }));
    expect(result.score).toBe(Math.round((100 + 30 + 74 + 74 + 0) / 5));
    expect(result).toMatchObject({ scored: 5, weak: 4, reused: 2, expired: 1 });
    expect(scoreBand(result.score)).toBe('fair');
  });

  it('leaves out excluded entries and does not count references as reuse', () => {
    const db = vault();
    const bad = add(db, 'Router', 'admin');
    add(db, 'Good', 'good');
    add(db, 'Ref 1', '{REF:P@I:00000000000000000000000000000000}');
    add(db, 'Ref 2', '{REF:P@I:00000000000000000000000000000000}');
    setExcludedFromReports(db, bad, true);
    const result = securityScore(db, bits({ admin: 5, good: 110 }));
    expect(result.scored).toBe(3);
    expect(result.reused).toBe(0);
  });

  it('maps scores to bands', () => {
    expect(scoreBand(null)).toBe('none');
    expect(scoreBand(0)).toBe('low');
    expect(scoreBand(49)).toBe('low');
    expect(scoreBand(50)).toBe('fair');
    expect(scoreBand(74)).toBe('fair');
    expect(scoreBand(75)).toBe('good');
  });
});
