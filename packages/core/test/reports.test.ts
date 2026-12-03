/**
 * M6 reports on real kdbxweb vaults: the health check's scoring rules
 * (KeePassXC PasswordHealth), statistics (DatabaseStats), browser
 * statistics, HIBP k-anonymity helpers, "exclude from reports", "expire"
 * and custom icon maintenance.
 */
import * as kdbxweb from 'kdbxweb';
import { describe, expect, it } from 'vitest';
import {
  browserStatistics,
  cleanRange,
  daysTo,
  DEFAULT_BROWSER_STATS_OPTIONS,
  excludeFromReports,
  expireEntries,
  exposureBucket,
  hasReference,
  HealthChecker,
  healthFromEntropy,
  healthReport,
  hibpHashes,
  hibpItems,
  isExcludedFromReports,
  isHibpPrefix,
  KNOWN_BAD_KEY,
  MAX_RANGE_BYTES,
  MAX_REUSE_DETAILS,
  parseRange,
  passwordHealth,
  removeBrowserSettings,
  setExcludedFromReports,
  sha1Hex,
  statsWarnings,
  summaryOf,
  vaultStats,
  visibleBrowserItems,
  visibleHealthItems,
  type HealthOptions,
} from '../src/reports';
import {
  addCustomIcon,
  addEntry,
  BROWSER_SETTINGS_KEY,
  createGroup,
  createVault,
  customIconUsage,
  deleteEntries,
  findAnyEntry,
  findGroup,
  ICON_FOLDER,
  ICON_KEY,
  makeCredentials,
  openVault,
  purgeUnusedCustomIcons,
  pushHistory,
  removeCustomIcons,
  rootGroup,
  saveVault,
  type Kdbx,
  type KdbxEntry,
} from '../src/vault';
import { FAST_KDF, TEST_PASSWORD } from './helpers';

function vault(): Kdbx {
  return createVault({ name: 'Reports', password: TEST_PASSWORD, kdf: FAST_KDF });
}

/** A fixed noon, so calendar-day arithmetic is the same in every time zone. */
const NOW = new Date(2026, 0, 10, 12, 0, 0).getTime();

function inDays(days: number, hour = 12): Date {
  return new Date(2026, 0, 10 + days, hour, 0, 0);
}

function entry(db: Kdbx, title: string, password: string, group = rootGroup(db)): KdbxEntry {
  return addEntry(db, { title, userName: 'user@example.com', password }, group);
}

function expiring(target: KdbxEntry, when: Date): KdbxEntry {
  target.times.expires = true;
  target.times.expiryTime = when;
  return target;
}

/** Fixed entropy per password, so the rules are tested apart from zxcvbn. */
function fixedEntropy(bits: Record<string, number>, fallback = 200): HealthOptions {
  return { now: NOW, entropy: (_entry, password) => bits[password] ?? fallback };
}

describe('password health (KeePassXC TestPasswordHealth::testNoDb)', () => {
  it('rates the KeePassXC sample passwords in the same quality bands', () => {
    const empty = passwordHealth('');
    expect([empty.score, empty.entropy, empty.quality]).toEqual([0, 0, 'bad']);
    expect(empty.reasons).toEqual([{ kind: 'very_weak' }]);
    expect(empty.details).toEqual([{ kind: 'entropy', bits: 0 }]);

    const poor = passwordHealth('secret');
    expect(poor.score).toBe(6);
    expect(poor.quality).toBe('poor');
    expect(poor.reasons).toEqual([{ kind: 'very_weak' }]);

    const weak = passwordHealth('Yohb2ChR4');
    expect(weak.quality).toBe('weak');
    expect(weak.reasons).toEqual([{ kind: 'weak' }]);
    expect(weak.details).toHaveLength(1);

    const good = passwordHealth('MIhIN9UKrgtPL2hp');
    expect(good.quality).toBe('good');
    expect(good.reasons).toEqual([]);
    expect(good.details).toEqual([]);

    const excellent = passwordHealth(
      'prompter-ream-oversleep-step-extortion-quarrel-reflected-prefix',
    );
    expect(excellent.quality).toBe('excellent');
    expect(excellent.reasons).toEqual([]);
  });

  it('truncates the entropy to a whole score and maps the bands', () => {
    const bands: [number, number, string][] = [
      [0, 0, 'bad'],
      [0.9, 0, 'bad'],
      [1, 1, 'poor'],
      [39.99, 39, 'poor'],
      [40, 40, 'weak'],
      [74.99, 74, 'weak'],
      [75, 75, 'good'],
      [99.99, 99, 'good'],
      [100, 100, 'excellent'],
    ];
    for (const [entropy, score, quality] of bands) {
      const health = healthFromEntropy(entropy);
      expect([entropy, health.score, health.quality]).toEqual([entropy, score, quality]);
    }
  });
});

describe('health checker rules', () => {
  it('takes 15 points per extra use of a password and caps it at 74', () => {
    const db = vault();
    const group = createGroup(db, rootGroup(db).uuid.id, { name: 'Shop' });
    const shared = [
      entry(db, 'A', 'shared'),
      entry(db, 'B', 'shared'),
      entry(db, 'C', 'shared', findGroup(db, group)!),
    ];
    const strong = [entry(db, 'D', 'strong'), entry(db, 'E', 'strong')];
    const unique = entry(db, 'F', 'unique');
    const checker = new HealthChecker(db, fixedEntropy({ shared: 90, strong: 300, unique: 90 }));

    const reused = checker.evaluate(shared[0]!);
    expect(reused.score).toBe(90 - 15 * 2);
    expect(reused.quality).toBe('weak');
    expect(reused.reasons).toEqual([{ kind: 'reused', count: 3 }]);
    expect(reused.details).toEqual([
      { kind: 'used_in', path: 'Reports', title: 'A' },
      { kind: 'used_in', path: 'Reports', title: 'B' },
      { kind: 'used_in', path: 'Reports/Shop', title: 'C' },
    ]);
    // A strong password shared by two entries is never better than "weak".
    expect(checker.evaluate(strong[0]!).score).toBe(74);
    expect(checker.evaluate(strong[1]!).quality).toBe('weak');
    expect(checker.evaluate(unique)).toMatchObject({ score: 90, quality: 'good', reasons: [] });
    expect(checker.uses('shared')).toBe(3);
  });

  it('lists at most 20 uses, then "more"', () => {
    const db = vault();
    const entries = Array.from({ length: MAX_REUSE_DETAILS + 3 }, (_, i) =>
      entry(db, `E${i}`, 'same'),
    );
    const health = new HealthChecker(db, fixedEntropy({})).evaluate(entries[0]!);
    expect(health.details.filter((d) => d.kind === 'used_in')).toHaveLength(MAX_REUSE_DETAILS);
    expect(health.details.at(-1)).toEqual({ kind: 'more' });
    expect(health.reasons).toEqual([{ kind: 'reused', count: MAX_REUSE_DETAILS + 3 }]);
  });

  it('ignores the recycle bin and references when counting reuse', () => {
    const db = vault();
    const kept = entry(db, 'Kept', 'shared');
    const recycled = entry(db, 'Recycled', 'shared');
    deleteEntries(db, [recycled.uuid.id]);
    const reference = `{REF:P@I:${kept.uuid.id}}`;
    entry(db, 'Ref 1', reference);
    entry(db, 'Ref 2', reference);
    const checker = new HealthChecker(db, fixedEntropy({}));
    expect(checker.uses('shared')).toBe(1);
    expect(checker.uses(reference)).toBe(0);
    expect(checker.evaluate(kept).reasons).toEqual([]);
    expect(hasReference('{ref:u@t:Title}')).toBe(true);
    expect(hasReference('{REF:X@I:1}')).toBe(false);
  });

  it('scores an expired entry 0 and caps one expiring within 30 days', () => {
    const db = vault();
    const cases: [number, number, unknown][] = [
      [0, 70 - 30 * 2, { kind: 'about_to_expire' }],
      [2, 70 - 28 * 2, { kind: 'about_to_expire' }],
      [3, 70 - 27 * 2, { kind: 'expires_in', days: 3 }],
      [10, 70 - 20 * 2, { kind: 'expires_in', days: 10 }],
      [11, 70 - 19 * 2, { kind: 'expires_soon' }],
      [30, 70, { kind: 'expires_soon' }],
    ];
    for (const [days, score, reason] of cases) {
      const target = expiring(entry(db, `In ${days}`, `pw${days}`), inDays(days, 18));
      const health = new HealthChecker(db, fixedEntropy({})).evaluate(target);
      expect([days, health.score, health.reasons]).toEqual([days, score, [reason]]);
      expect(health.details).toEqual([{ kind: 'expires_on', time: inDays(days, 18).getTime() }]);
    }
    const later = expiring(entry(db, 'Later', 'later'), inDays(31));
    expect(new HealthChecker(db, fixedEntropy({})).evaluate(later).reasons).toEqual([]);

    const expired = expiring(entry(db, 'Expired', 'expired'), inDays(-1));
    const health = new HealthChecker(db, fixedEntropy({})).evaluate(expired);
    expect(health).toMatchObject({ score: 0, quality: 'bad' });
    expect(health.reasons).toEqual([{ kind: 'expired' }]);
    expect(health.details).toEqual([{ kind: 'expired_on', time: inDays(-1).getTime() }]);
  });

  it('applies reuse before expiry, as KeePassXC does', () => {
    const db = vault();
    const first = expiring(entry(db, 'A', 'shared'), inDays(20));
    entry(db, 'B', 'shared');
    const health = new HealthChecker(db, fixedEntropy({ shared: 100 })).evaluate(first);
    // 100 - 15 = 85, capped at 74, then at 70, minus 2 × 10 days.
    expect(health.score).toBe(50);
    expect(health.reasons.map((r) => r.kind)).toEqual(['reused', 'expires_soon']);
  });

  it('counts calendar days in local time', () => {
    expect(daysTo(NOW, inDays(1, 0).getTime())).toBe(1);
    expect(daysTo(NOW, inDays(1, 23).getTime())).toBe(1);
    expect(daysTo(NOW, inDays(0, 23).getTime())).toBe(0);
    expect(daysTo(NOW, inDays(-3).getTime())).toBe(-3);
  });
});

describe('health report', () => {
  it('keeps passwords below "good", worst first, and flags excluded and expired entries', () => {
    const db = vault();
    const bits = { weak: 50, poor: 10, good: 90, fine: 120, other: 10 };
    entry(db, 'Weak', 'weak');
    entry(db, 'Poor', 'poor');
    entry(db, 'Good', 'good');
    entry(db, 'No password', '');
    const excluded = entry(db, 'Excluded', 'other');
    setExcludedFromReports(db, excluded, true);
    expiring(entry(db, 'Expired', 'fine'), inDays(-2));
    const recycled = entry(db, 'Recycled', 'poor');
    deleteEntries(db, [recycled.uuid.id]);

    const report = healthReport(db, fixedEntropy(bits));
    expect(report.items.map((item) => [item.title, item.health.score])).toEqual([
      ['Expired', 0],
      ['Poor', 10],
      ['Excluded', 10],
      ['Weak', 50],
    ]);
    expect(report.anyExcluded).toBe(true);
    const hidden = { showExcluded: false, showExpired: false };
    expect(visibleHealthItems(report, hidden).map((item) => item.title)).toEqual(['Poor', 'Weak']);
    expect(
      visibleHealthItems(report, { showExcluded: true, showExpired: true }).map((i) => i.title),
    ).toEqual(['Expired', 'Poor', 'Excluded', 'Weak']);
    expect(report.items[0]).toMatchObject({ expired: true, excluded: false, path: 'Reports' });
  });
});

describe('statistics (DatabaseStats)', () => {
  it('counts the vault outside the recycle bin', () => {
    const db = vault();
    const sub = findGroup(db, createGroup(db, rootGroup(db).uuid.id, { name: 'Sub' }))!;
    entry(db, 'A', 'abc'); // short and weak
    entry(db, 'B', 'abc'); // reused
    entry(db, 'C', 'abc');
    entry(db, 'D', 'abc');
    entry(db, 'E', 'abc'); // used five times
    entry(db, 'F', 'a-long-passphrase-that-zxcvbn-skips', sub);
    entry(db, 'G', ''); // no password
    const totp = entry(db, 'TOTP', 'Kt7#pQ9!vL2@xW5$', sub);
    totp.fields.set('otp', 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP');
    const passkey = entry(db, 'Passkey', 'Zr8$nM3%bT6^cY1&', sub);
    passkey.fields.set('KPEX_PASSKEY_USERNAME', 'user@example.com');
    expiring(entry(db, 'Expired', 'Wq4*eR7(tY0)uI3_'), inDays(-1));
    expiring(entry(db, 'Soon', 'Hj5+kL8=zX1~cV4`'), inDays(9));
    expiring(entry(db, 'Later', 'Bn6[mQ9]wE2{rT5}'), inDays(40));
    setExcludedFromReports(db, entry(db, 'Excluded', 'Pa1|sD4;fG7:hJ0"'), true);
    const recycled = entry(db, 'Recycled', 'abc');
    deleteEntries(db, [recycled.uuid.id]);

    const stats = vaultStats(db, { now: NOW, entropy: (_entry, pw) => (pw === 'abc' ? 5 : 120) });
    expect(stats).toMatchObject({
      groupCount: 2,
      entryCount: 13,
      expiredEntries: 1,
      excludedEntries: 1,
      totpEntries: 1,
      passkeys: 1,
      uniquePasswords: 8,
      reusedPasswords: 4,
      maxPasswordReuse: 5,
      shortPasswords: 5,
      nextExpiry: inDays(9).getTime(),
    });
    // The five "abc" uses, the expired entry (0) and the one expiring in
    // nine days (70 - 2 × 21 = 28); the 35-character passphrase is skipped.
    expect(stats.weakPasswords).toBe(7);
    const lengths = [3, 3, 3, 3, 3, 35, 16, 16, 16, 16, 16, 16];
    expect(stats.averagePasswordLength).toBe(
      Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length),
    );

    expect(statsWarnings(stats)).toEqual({
      anyExpired: true,
      tooManyReused: true,
      reusedTooOften: true,
      anyShort: true,
      anyWeak: true,
      anyExcluded: true,
      averageTooShort: false,
    });
  });

  it('warns about reuse only above a tenth of the unique passwords', () => {
    const base = vaultStats(vault());
    expect(statsWarnings({ ...base, uniquePasswords: 20, reusedPasswords: 2 }).tooManyReused).toBe(
      false,
    );
    expect(statsWarnings({ ...base, uniquePasswords: 20, reusedPasswords: 3 }).tooManyReused).toBe(
      true,
    );
    expect(statsWarnings({ ...base, uniquePasswords: 9, reusedPasswords: 1 }).tooManyReused).toBe(
      true,
    );
    expect(statsWarnings({ ...base, averagePasswordLength: 9 }).averageTooShort).toBe(true);
  });

  it('publishes only counts and the next expiry (I6)', () => {
    const db = vault();
    entry(db, 'Secret title', 'hunter2');
    expiring(entry(db, 'Soon', 'Hj5+kL8=zX1~cV4`'), new Date(Date.UTC(2026, 5, 1, 9, 30)));
    const summary = summaryOf(
      vaultStats(db, {
        now: Date.UTC(2026, 0, 1),
        entropy: (_entry, pw) => (pw === 'hunter2' ? 10 : 120),
      }),
    );
    expect(summary).toEqual({
      entries: 2,
      weak: 1,
      reused: 0,
      expired: 0,
      next_expiry: '2026-06-01T09:30:00.000Z',
    });
    expect(JSON.stringify(summary)).not.toMatch(/Secret|hunter2|example/);
    expect(summaryOf(vaultStats(vault())).next_expiry).toBeNull();
  });
});

describe('browser statistics', () => {
  it('lists URLs and remembered decisions, and forgets them on request', () => {
    const db = vault();
    const site = entry(db, 'Site', 'pw');
    site.fields.set('URL', 'https://{TITLE}.example.com/login');
    site.fields.set('KP2A_URL_1', 'https://alt.example.com');
    site.fields.set('KP2A_URL_2', '');
    site.customData = new Map([
      [
        BROWSER_SETTINGS_KEY,
        { value: JSON.stringify({ Allow: ['app.example.com'], Deny: ['evil.example.net'] }) },
      ],
    ]);
    entry(db, 'No URL', 'pw');
    const expired = expiring(entry(db, 'Old', 'pw'), new Date(Date.now() - 86_400_000));
    expired.fields.set('URL', 'https://old.example.com');

    const items = browserStatistics(db);
    const row = items.find((item) => item.title === 'Site')!;
    expect(row).toMatchObject({
      urls: ['https://Site.example.com/login', 'https://alt.example.com'],
      allowed: ['app.example.com'],
      denied: ['evil.example.net'],
      hasSettings: true,
      expired: false,
    });
    const titles = (options = DEFAULT_BROWSER_STATS_OPTIONS) =>
      visibleBrowserItems(items, options).map((item) => item.title);
    expect(titles()).toEqual(['Site']);
    expect(titles({ onlyWithUrls: false, onlyWithSettings: false, showExpired: true })).toEqual([
      'Site',
      'No URL',
      'Old',
    ]);
    expect(titles({ onlyWithUrls: true, onlyWithSettings: true, showExpired: true })).toEqual([
      'Site',
    ]);

    const before = site.times.lastModTime?.getTime() ?? 0;
    expect(removeBrowserSettings(db, [site.uuid.id, expired.uuid.id])).toEqual([site.uuid.id]);
    expect(site.customData?.has(BROWSER_SETTINGS_KEY)).toBe(false);
    expect(site.times.lastModTime!.getTime()).toBeGreaterThanOrEqual(before);
  });
});

describe('HIBP k-anonymity', () => {
  const FOO = '0BEEC7B5EA3F0FDBC95D0DD47F3C5BC275DA8A33';
  const BAR = '62CDB7020FF920E5AA642C3D4066950DD1F01F4D';

  it('hashes UTF-8 with SHA-1 in upper-case hex (TestHibp vectors)', async () => {
    expect(await sha1Hex('foo')).toBe(FOO);
    expect(await sha1Hex('bar')).toBe(BAR);
    expect(await sha1Hex('비밀')).toMatch(/^[0-9A-F]{40}$/);
  });

  it('accepts only five upper-case hex digits as a prefix', () => {
    expect(isHibpPrefix('0BEEC')).toBe(true);
    for (const bad of ['0beec', '0BEE', '0BEEC7', 'GGGGG', FOO, 12345, null]) {
      expect(isHibpPrefix(bad)).toBe(false);
    }
  });

  it('reads the range body, skipping padding and junk', () => {
    const body = [
      `${FOO.slice(5).toLowerCase()}:123`,
      '00000000000000000000000000000000000:0',
      'barf:nope',
      `${BAR.slice(5)}:456\r`,
      '',
    ].join('\n');
    const counts = parseRange(body);
    expect([...counts]).toEqual([
      [FOO.slice(5), 123],
      [BAR.slice(5), 456],
    ]);
    expect(cleanRange(body).split('\n')).toEqual([
      `${FOO.slice(5)}:123`,
      '00000000000000000000000000000000000:0',
      `${BAR.slice(5)}:456`,
    ]);
    const huge = `${FOO.slice(5)}:1\n`.repeat(Math.ceil(MAX_RANGE_BYTES / 37) + 1);
    expect(parseRange(huge).size).toBe(0);
    expect(cleanRange(huge)).toBe('');
  });

  it('groups distinct live passwords by prefix and reports the found ones (TestHibp::testPwned)', async () => {
    const db = vault();
    const root = rootGroup(db);
    const entry1 = entry(db, 'Entry 1', 'foo');
    entry(db, 'Entry 2', 'xyz');
    entry(db, 'Entry 2b', 'foo');
    const entry3 = entry(db, 'Entry 3', 'only-in-the-bin');
    deleteEntries(db, [entry3.uuid.id]);
    const group1 = findGroup(db, createGroup(db, root.uuid.id, { name: 'Group 1' }))!;
    const entry4 = entry(db, 'Entry 4', 'bar', group1);
    entry(db, 'Empty', '');

    const byPrefix = await hibpHashes(db);
    const hashes = [...byPrefix.values()].flatMap((set) => [...set]);
    expect(hashes.sort()).toEqual([FOO, BAR, await sha1Hex('xyz')].sort());
    for (const [prefix, set] of byPrefix) {
      expect(isHibpPrefix(prefix)).toBe(true);
      for (const hash of set) expect(hash.startsWith(prefix)).toBe(true);
    }

    setExcludedFromReports(db, entry1, true);
    const found = new Map([
      [FOO, 123],
      [BAR, 456],
    ]);
    const items = await hibpItems(db, found);
    expect(items.map((item) => [item.id, item.count, item.excluded, item.path])).toEqual([
      [entry4.uuid.id, 456, false, 'Reports/Group 1'],
      [entry1.uuid.id, 123, true, 'Reports'],
      [findEntry(db, 'Entry 2b').uuid.id, 123, false, 'Reports'],
    ]);
    expect(await hibpItems(db, new Map())).toEqual([]);
  });

  it('names the exposure in the KeePassXC buckets', () => {
    const cases: [number, string][] = [
      [1, 'once'],
      [2, 'up_to_10'],
      [10, 'up_to_10'],
      [11, 'up_to_100'],
      [1000, 'up_to_1000'],
      [10_000, 'up_to_10000'],
      [100_000, 'up_to_100000'],
      [1_000_000, 'up_to_1000000'],
      [1_000_001, 'millions'],
    ];
    for (const [count, bucket] of cases)
      expect([count, exposureBucket(count)]).toEqual([count, bucket]);
  });
});

function findEntry(db: Kdbx, title: string): KdbxEntry {
  for (const candidate of rootGroup(db).allEntries()) {
    if (candidate.fields.get('Title') === title) return candidate;
  }
  throw new Error(title);
}

describe('exclude from reports', () => {
  it('uses QualityCheck in KDBX 4.1 and the KnownBad custom data before it', async () => {
    const db40 = vault();
    expect(`${db40.versionMajor}.${db40.versionMinor}`).toBe('4.0');
    const legacy = entry(db40, 'Legacy', 'pw');
    expect(excludeFromReports(db40, [legacy.uuid.id], true)).toEqual([legacy.uuid.id]);
    expect(legacy.customData?.get(KNOWN_BAD_KEY)?.value).toBe('true');
    expect(legacy.qualityCheck).toBeUndefined();
    expect(excludeFromReports(db40, [legacy.uuid.id], true)).toEqual([]);

    const db41 = vault();
    db41.header.versionMinor = 1;
    const modern = entry(db41, 'Modern', 'pw');
    modern.customData = new Map([[KNOWN_BAD_KEY, { value: 'false' }]]);
    setExcludedFromReports(db41, modern, true);
    expect(modern.qualityCheck).toBe(false);
    expect(modern.customData.has(KNOWN_BAD_KEY)).toBe(false);

    for (const [db, id] of [
      [db40, legacy.uuid.id],
      [db41, modern.uuid.id],
    ] as const) {
      const reopened = await openVault(await saveVault(db), makeCredentials(TEST_PASSWORD));
      const copy = findAnyEntry(reopened, id)!;
      expect(isExcludedFromReports(copy)).toBe(true);
      expect(setExcludedFromReports(reopened, copy, false)).toBe(true);
      expect(isExcludedFromReports(copy)).toBe(false);
      expect(copy.customData?.has(KNOWN_BAD_KEY) ?? false).toBe(false);
      expect(copy.qualityCheck).toBeUndefined();
    }
  });

  it('changes the modification time without a history item', () => {
    const db = vault();
    const target = entry(db, 'Target', 'pw');
    target.times.lastModTime = new Date(2020, 0, 1);
    setExcludedFromReports(db, target, true);
    expect(target.history).toHaveLength(0);
    expect(target.times.lastModTime.getTime()).toBeGreaterThan(new Date(2020, 0, 1).getTime());
  });
});

describe('expire entries', () => {
  it('expires the entries now (GuiTools::expireEntries)', () => {
    const db = vault();
    const target = entry(db, 'Target', 'pw');
    expect(expireEntries(db, [target.uuid.id, 'missing'], NOW)).toEqual([target.uuid.id]);
    expect(target.times.expires).toBe(true);
    expect(target.times.expiryTime?.getTime()).toBe(NOW);
    expect(target.history).toHaveLength(0);
    expect(vaultStats(db, { now: NOW + 1 }).expiredEntries).toBe(1);
  });
});

describe('custom icon maintenance', () => {
  const PNG_A = new Uint8Array([137, 80, 78, 71, 1]);
  const PNG_B = new Uint8Array([137, 80, 78, 71, 2]);
  const PNG_C = new Uint8Array([137, 80, 78, 71, 3]);

  function iconVault() {
    const db = vault();
    const a = addCustomIcon(db, PNG_A, 'a');
    const b = addCustomIcon(db, PNG_B, 'b');
    const c = addCustomIcon(db, PNG_C, 'c');
    const group = findGroup(db, createGroup(db, rootGroup(db).uuid.id, { name: 'G' }))!;
    group.customIcon = new kdbxweb.KdbxUuid(a);
    const withIcon = entry(db, 'With icon', 'pw', group);
    withIcon.customIcon = new kdbxweb.KdbxUuid(a);
    pushHistory(withIcon);
    withIcon.customIcon = new kdbxweb.KdbxUuid(b);
    return { db, a, b, c, group, withIcon };
  }

  it('reports where each icon is used', () => {
    const { db, a, b, c } = iconVault();
    expect(customIconUsage(db)).toEqual([
      { id: a, entries: 0, groups: 1, history: 1 },
      { id: b, entries: 1, groups: 0, history: 0 },
      { id: c, entries: 0, groups: 0, history: 0 },
    ]);
  });

  it('removes icons: default icons for users, none for history, a deleted object each', () => {
    const { db, a, b, group, withIcon } = iconVault();
    withIcon.times.lastModTime = new Date(2020, 0, 1);
    expect(removeCustomIcons(db, [a, b, 'missing'], new Date(NOW))).toEqual([withIcon.uuid.id]);
    expect([...db.meta.customIcons.keys()]).toHaveLength(1);
    expect(group.customIcon).toBeUndefined();
    expect(group.icon).toBe(ICON_FOLDER);
    expect(withIcon.customIcon).toBeUndefined();
    expect(withIcon.icon).toBe(ICON_KEY);
    expect(withIcon.times.lastModTime.getTime()).toBeGreaterThan(new Date(2020, 0, 1).getTime());
    expect(withIcon.history[0]!.customIcon).toBeUndefined();
    const deleted = db.deletedObjects.map((item) => item.uuid?.id);
    expect(deleted).toEqual(expect.arrayContaining([a, b]));
  });

  it('purges icons no entry or group uses, history-only ones included', () => {
    const { db, a, b, c, group } = iconVault();
    group.customIcon = undefined;
    expect(purgeUnusedCustomIcons(db, new Date(NOW))).toBe(2);
    expect([...db.meta.customIcons.keys()]).toEqual([b]);
    expect(db.deletedObjects.map((item) => item.uuid?.id)).toEqual(expect.arrayContaining([a, c]));
    expect(purgeUnusedCustomIcons(db)).toBe(0);
  });

  it('keeps a removed icon removed through a sync merge with an older copy', async () => {
    const { db, b, group, withIcon } = iconVault();
    // KDBX times have whole seconds: start well before the edit.
    withIcon.times.lastModTime = new Date(2020, 0, 1);
    group.times.lastModTime = new Date(2020, 0, 1);
    const base = await saveVault(db);
    const local = await openVault(base.slice(0), makeCredentials(TEST_PASSWORD));
    const older = await openVault(base.slice(0), makeCredentials(TEST_PASSWORD));
    removeCustomIcons(local, [b]);
    local.merge(older);
    expect(local.meta.customIcons.has(b)).toBe(false);
    expect(findAnyEntry(local, withIcon.uuid.id)!.icon).toBe(ICON_KEY);

    // And the other way: the older copy takes the removal. kdbxweb keeps the
    // replaced state as a history item, so the icon lingers for history only
    // and the next purge removes it.
    const remote = await openVault(await saveVault(local), makeCredentials(TEST_PASSWORD));
    older.merge(remote);
    expect(findAnyEntry(older, withIcon.uuid.id)!.customIcon).toBeUndefined();
    expect(customIconUsage(older).find((usage) => usage.id === b)).toMatchObject({
      entries: 0,
      groups: 0,
    });
    expect(purgeUnusedCustomIcons(older)).toBeGreaterThanOrEqual(1);
    expect(older.meta.customIcons.has(b)).toBe(false);
  });
});
