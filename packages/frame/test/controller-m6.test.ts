/**
 * M6 through the frame controller against the fake shell: the reports and
 * their row actions, the HIBP check (acceptance: only five-character SHA-1
 * prefixes leave the frame), statistics for Home Assistant sensors (counts
 * only, for the revision they describe, only when the owner publishes them),
 * custom icon maintenance, and the Lovelace card's read-only mode under the
 * real shell's card policy.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { KNOWN_BAD_KEY, sha1Hex, visibleHealthItems } from '../../core/src/reports';
import {
  BROWSER_SETTINGS_KEY,
  makeCredentials,
  openVault,
  summarizeEntries,
} from '../../core/src/vault';
import { FAST_KDF } from '../../core/test/helpers';
import { ClipboardService } from '../src/clipboard';
import { FrameController, HIBP_CONCURRENCY, IDLE_HIBP } from '../src/controller';
import { ShellLink } from '../src/shell-link';
import { FakeShell, settle } from './fake-shell';

const MASTER = 'violet tractor quietly sings 7 tunes';
const STRONG = 'k8#Qz!v2Lp@9wX$r7Tn^4Ys&1Mb%6Hd';
const PWNED = 'hunter2-example-only';

interface Harness {
  shell: FakeShell;
  controller: FrameController;
  copied: string[];
}

const harnesses: Harness[] = [];

async function harness(
  shell = new FakeShell(),
  options: { card?: string | true; now?: () => number } = {},
): Promise<Harness> {
  const copied: string[] = [];
  const init =
    options.card === undefined
      ? shell.init()
      : shell.cardInit(options.card === true ? undefined : options.card);
  const controller = new FrameController({
    link: new ShellLink(shell.framePort),
    init,
    clipboard: new ClipboardService({ writeText: async (text) => void copied.push(text) }),
    kdf: async () => ({ ...FAST_KDF }),
    download: () => undefined,
    statsDelayMs: 5,
    ...(options.now ? { now: options.now } : {}),
  });
  await controller.start();
  const result = { shell, controller, copied };
  harnesses.push(result);
  return result;
}

afterEach(() => {
  for (const { controller, shell } of harnesses.splice(0)) {
    controller.dispose();
    shell.close();
  }
});

async function created(shell?: FakeShell): Promise<Harness> {
  const h = await harness(shell);
  expect(await h.controller.createVault('Personal', MASTER, MASTER, true)).toBe(true);
  return h;
}

const vaultIdOf = (h: Harness) => h.controller.state.selectedVaultId!;
const idOf = (h: Harness, title: string) =>
  h.controller.state.entries.find((entry) => entry.title === title)!.id;

async function serverDb(shell: FakeShell) {
  const [stored] = [...shell.vaults.values()];
  return openVault(stored!.data.slice(0), makeCredentials(MASTER));
}

async function serverEntry(shell: FakeShell, title: string) {
  const db = await serverDb(shell);
  for (const entry of db.getDefaultGroup().allEntries()) {
    if (entry.fields.get('Title') === title) return entry;
  }
  throw new Error(`no entry ${title}`);
}

/** Every string the frame sent to the shell, ciphertext buffers left out. */
function sentText(shell: FakeShell): string {
  return JSON.stringify(shell.received, (_key, value: unknown) =>
    value instanceof ArrayBuffer ? `[${value.byteLength} bytes]` : value,
  );
}

const sentOfType = (shell: FakeShell, type: string) =>
  shell.received.filter((message) => (message as { type?: string }).type === type);

describe('reports (M6)', () => {
  it('builds the health check from the open vault, worst first', async () => {
    const h = await created();
    const c = h.controller;
    c.addEntry({ title: 'Weak', password: '1234' });
    c.addEntry({ title: 'Reused A', password: 'summer2024' });
    c.addEntry({ title: 'Reused B', password: 'summer2024' });
    c.addEntry({ title: 'Strong', password: STRONG });
    const report = c.healthReport();
    const titles = report.items.map((item) => item.title);
    const scores = report.items.map((item) => item.health.score);
    expect(scores).toEqual([...scores].sort((a, b) => a - b));
    expect(titles).toEqual(expect.arrayContaining(['Weak', 'Reused A', 'Reused B']));
    expect(titles).not.toContain('Strong');
    const reused = report.items.find((item) => item.title === 'Reused A')!;
    expect(reused.health.reasons).toContainEqual({ kind: 'reused', count: 2 });
    expect(reused.health.details).toContainEqual({
      kind: 'used_in',
      path: expect.any(String),
      title: 'Reused B',
    });
  });

  it('excludes, includes and expires entries, and saves each change to the server', async () => {
    const h = await created();
    const c = h.controller;
    c.addEntry({ title: 'Weak', password: '1234' });
    await c.flush();
    const weak = idOf(h, 'Weak');

    expect(c.setExcludedFromReports([weak], true)).toBe(1);
    expect(c.setExcludedFromReports([weak], true)).toBe(0);
    const report = c.healthReport();
    expect(report.anyExcluded).toBe(true);
    expect(report.items[0]).toMatchObject({ title: 'Weak', excluded: true });
    expect(visibleHealthItems(report, { showExcluded: false, showExpired: false })).toEqual([]);
    await c.flush();
    // Our vaults are KDBX 4.0: KeePassXC's KnownBad custom data, not QualityCheck.
    expect((await serverEntry(h.shell, 'Weak')).customData?.get(KNOWN_BAD_KEY)?.value).toBe('true');

    expect(c.setExcludedFromReports([weak], false)).toBe(1);
    await c.flush();
    expect((await serverEntry(h.shell, 'Weak')).customData?.has(KNOWN_BAD_KEY) ?? false).toBe(
      false,
    );

    expect(c.expireNow([weak])).toBe(1);
    await c.flush();
    const expired = await serverEntry(h.shell, 'Weak');
    expect(expired.times.expires).toBe(true);
    expect(expired.times.expiryTime!.getTime()).toBeLessThanOrEqual(Date.now());
    expect(c.statistics().stats.expiredEntries).toBe(1);
  });

  it('shows browser decisions and forgets them on request', async () => {
    const h = await created();
    const c = h.controller;
    c.addEntry({ title: 'Site', url: 'https://example.com/login', password: STRONG });
    await c.flush();
    // The extension remembered decisions on another device.
    const db = await serverDb(h.shell);
    const site = [...db.getDefaultGroup().allEntries()].find(
      (entry) => entry.fields.get('Title') === 'Site',
    )!;
    site.customData = new Map([
      [BROWSER_SETTINGS_KEY, { value: JSON.stringify({ Allow: ['app.example.com'], Deny: [] }) }],
    ]);
    site.times.update();
    const revision = h.shell.putRemote(vaultIdOf(h), await db.save());
    h.shell.event({ event: 'vault_updated', vault_id: vaultIdOf(h), revision });
    await settle(10);

    const [row] = c.browserStatistics();
    expect(row).toMatchObject({
      title: 'Site',
      urls: ['https://example.com/login'],
      allowed: ['app.example.com'],
      hasSettings: true,
    });
    expect(c.forgetBrowserDecisions([row!.id])).toBe(1);
    await c.flush();
    expect((await serverEntry(h.shell, 'Site')).customData?.has(BROWSER_SETTINGS_KEY)).toBe(false);
  });

  it('reports statistics with the server revision and unsaved changes', async () => {
    const h = await created();
    const c = h.controller;
    c.addEntry({ title: 'One', password: 'short' });
    c.addEntry({ title: 'Two', password: STRONG });
    let info = c.statistics();
    expect(info.unsaved).toBe(true);
    expect(info.stats).toMatchObject({ entryCount: 2, shortPasswords: 1 });
    expect(info.warnings.anyShort).toBe(true);
    await c.flush();
    info = c.statistics();
    expect(info.unsaved).toBe(false);
    expect(info.revision).toBe(h.shell.vaults.get(vaultIdOf(h))!.meta.revision);
  });
});

describe('Have I Been Pwned (M6 acceptance: k-anonymity)', () => {
  it('sends only five-character SHA-1 prefixes and finds the breached passwords', async () => {
    const h = await created();
    const c = h.controller;
    const pwnedHash = await sha1Hex(PWNED);
    const strongHash = await sha1Hex(STRONG);
    c.addEntry({ title: 'Old', password: PWNED });
    c.addEntry({ title: 'Same', password: PWNED });
    c.addEntry({ title: 'Fine', password: STRONG });
    h.shell.hibpRanges.set(pwnedHash.slice(0, 5), `${pwnedHash.slice(5)}:42`);

    await c.checkHibp();
    // One request per distinct prefix, each exactly five upper-case hex digits.
    expect([...h.shell.hibpPrefixes].sort()).toEqual(
      [pwnedHash.slice(0, 5), strongHash.slice(0, 5)].sort(),
    );
    for (const prefix of h.shell.hibpPrefixes) expect(prefix).toMatch(/^[0-9A-F]{5}$/);
    const text = sentText(h.shell);
    for (const secret of [PWNED, STRONG, pwnedHash, strongHash]) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(secret.slice(5));
      expect(text.toLowerCase()).not.toContain(secret.slice(5).toLowerCase());
    }
    expect(h.shell.invalid).toEqual([]);

    expect(c.state.hibp).toMatchObject({
      running: false,
      done: 2,
      total: 2,
      found: 1,
      error: null,
    });
    expect(c.state.hibp.checkedAt).not.toBeNull();
    const rows = await c.hibpReport();
    expect(rows.map((row) => [row.title, row.count])).toEqual([
      ['Old', 42],
      ['Same', 42],
    ]);
  });

  it('asks at most four ranges at a time', async () => {
    const h = await created();
    for (let i = 0; i < 12; i++)
      h.controller.addEntry({ title: `E${i}`, password: `${STRONG}${i}` });
    h.shell.hibpDelayMs = 15;
    await h.controller.checkHibp();
    expect(h.shell.hibpPrefixes.length).toBeGreaterThan(HIBP_CONCURRENCY);
    expect(h.shell.hibpMaxInFlight).toBe(HIBP_CONCURRENCY);
    expect(h.controller.state.hibp.done).toBe(h.controller.state.hibp.total);
  });

  it('stops at a failed range and keeps what it found', async () => {
    const h = await created();
    const c = h.controller;
    const pwnedHash = await sha1Hex(PWNED);
    const strongHash = await sha1Hex(STRONG);
    c.addEntry({ title: 'Old', password: PWNED });
    c.addEntry({ title: 'Fine', password: STRONG });
    h.shell.hibpRanges.set(pwnedHash.slice(0, 5), `${pwnedHash.slice(5)}:7`);
    h.shell.hibpFailOn.add(strongHash.slice(0, 5));
    h.shell.hibpErrorCode = 'rate_limited';
    await c.checkHibp();
    expect(c.state.hibp).toMatchObject({
      running: false,
      error: 'reports.hibp_error_rate_limited',
      checkedAt: null,
    });
    expect((await c.hibpReport()).map((row) => row.title)).toEqual(['Old']);

    h.shell.hibpErrorCode = 'network';
    await c.checkHibp();
    expect(c.state.hibp.error).toBe('reports.hibp_error_network');
    h.shell.hibpErrorCode = 'bad_response';
    await c.checkHibp();
    expect(c.state.hibp.error).toBe('reports.hibp_error_failed');
  });

  it('stops on request and forgets the results when the vault locks', async () => {
    const h = await created();
    const c = h.controller;
    for (let i = 0; i < 12; i++) c.addEntry({ title: `E${i}`, password: `${PWNED}${i}` });
    for (let i = 0; i < 12; i++) {
      const hash = await sha1Hex(`${PWNED}${i}`);
      const prefix = hash.slice(0, 5);
      const lines = [h.shell.hibpRanges.get(prefix), `${hash.slice(5)}:3`].filter(Boolean);
      h.shell.hibpRanges.set(prefix, lines.join('\n'));
    }
    h.shell.hibpDelayMs = 30;
    const running = c.checkHibp();
    await settle(1);
    expect(c.state.hibp.running).toBe(true);
    c.stopHibp();
    expect(c.state.hibp).toMatchObject({ running: false, error: 'reports.hibp_stopped' });
    await running;
    await settle(10);
    expect(h.shell.hibpPrefixes.length).toBeLessThanOrEqual(HIBP_CONCURRENCY);
    expect(c.state.hibp.done).toBe(0);

    h.shell.hibpDelayMs = 0;
    await c.checkHibp();
    expect(c.state.hibp.found).toBe(12);
    await c.lock('manual');
    expect(c.state.hibp).toEqual(IDLE_HIBP);
    expect(await c.unlock(vaultIdOf(h), MASTER)).toBe(true);
    expect(await c.hibpReport()).toEqual([]);
  });
});

describe('statistics for Home Assistant sensors (M6)', () => {
  it('sends nothing until the owner publishes, then counts only, per saved revision', async () => {
    const h = await created();
    const c = h.controller;
    c.addEntry({ title: 'Weak', password: '1234', url: 'https://example.com' });
    c.addEntry({ title: 'Strong', password: STRONG, userName: 'user@example.com' });
    await c.flush();
    await settle(5);
    expect(h.shell.statsReports).toEqual([]);

    expect(await c.updateVaultMeta({ publish_stats: true })).toBe(true);
    await settle(5);
    const revision = () => h.shell.vaults.get(vaultIdOf(h))!.meta.revision;
    expect(h.shell.statsReports).toEqual([
      {
        vault_id: vaultIdOf(h),
        revision: revision(),
        entries: 2,
        weak: 1,
        reused: 0,
        expired: 0,
        next_expiry: null,
        // M11: the header band's score: one excellent password, one weak.
        score: 50,
      },
    ]);

    // An edit reports after its upload, for the new revision.
    c.addEntry({ title: 'Third', password: '1234' });
    await c.flush();
    await settle(5);
    expect(h.shell.statsReports).toHaveLength(2);
    expect(h.shell.statsReports[1]).toMatchObject({ revision: revision(), entries: 3, reused: 1 });
    // Nothing changes, nothing is sent again.
    await settle(10);
    expect(h.shell.statsReports).toHaveLength(2);

    // No title, address, user name or password ever goes out (I6).
    const text = JSON.stringify(h.shell.statsReports);
    for (const secret of ['Weak', 'Strong', 'Third', 'example.com', '1234', STRONG]) {
      expect(text).not.toContain(secret);
    }

    expect(await c.updateVaultMeta({ publish_stats: false })).toBe(true);
    c.addEntry({ title: 'Fourth' });
    await c.flush();
    await settle(10);
    expect(h.shell.statsReports).toHaveLength(2);
  });

  it('waits while local changes are not uploaded', async () => {
    const h = await created();
    const c = h.controller;
    expect(await c.updateVaultMeta({ publish_stats: true })).toBe(true);
    await settle(5);
    expect(h.shell.statsReports).toHaveLength(1);
    h.shell.offline = true;
    c.addEntry({ title: 'Offline edit' });
    await c.flush();
    await settle(10);
    expect(h.shell.statsReports).toHaveLength(1);
    h.shell.offline = false;
    await c.retrySync();
    await settle(10);
    expect(h.shell.statsReports).toHaveLength(2);
    expect(h.shell.statsReports[1]).toMatchObject({ entries: 1 });
  });

  it('shrugs off a refused report', async () => {
    const h = await created();
    h.shell.statsError = 'not_published';
    expect(await h.controller.updateVaultMeta({ publish_stats: true })).toBe(true);
    await settle(10);
    expect(h.shell.statsReports).toEqual([]);
    expect(h.controller.state.screen).toBe('unlocked');
    expect(h.controller.state.notices).toEqual([]);
  });
});

describe('custom icon maintenance (M6)', () => {
  it('lists usage, deletes icons and purges unused ones on the server too', async () => {
    const h = await created();
    const c = h.controller;
    const used = c.addCustomIcon(new Uint8Array([137, 80, 78, 71, 1]));
    const unused = c.addCustomIcon(new Uint8Array([137, 80, 78, 71, 2]));
    const id = c.addEntry({ title: 'With icon' })!;
    expect(await c.saveFullEntry(id, null, { ...c.readEntry(id)!, customIconId: used })).toBe(id);
    await c.flush();

    expect(c.customIconUsage()).toEqual([
      { id: used, entries: 1, groups: 0, history: expect.any(Number) },
      { id: unused, entries: 0, groups: 0, history: 0 },
    ]);
    expect(c.purgeUnusedIcons()).toBe(1);
    expect(c.purgeUnusedIcons()).toBe(0);
    expect(c.removeCustomIcons([used])).toBe(1);
    expect(c.state.iconUrls).toEqual({});
    expect(c.state.entries.find((entry) => entry.id === id)?.customIconId).toBeNull();
    await c.flush();
    const db = await serverDb(h.shell);
    expect(db.meta.customIcons.size).toBe(0);
  });
});

describe('Lovelace card mode (M6)', () => {
  async function vaultWithEntries(shell: FakeShell) {
    const panel = await created(shell);
    panel.controller.addEntry({
      title: 'Example',
      url: 'https://example.com/login',
      userName: 'user@example.com',
      password: PWNED,
    });
    expect(await panel.controller.updateVaultMeta({ publish_stats: true })).toBe(true);
    await panel.controller.flush();
    await settle(5);
    const vaultId = vaultIdOf(panel);
    await panel.controller.lock('manual');
    return vaultId;
  }

  it('unlocks the pinned vault read-only, under the shell card policy', async () => {
    const shell = new FakeShell();
    const vaultId = await vaultWithEntries(shell);
    const reportsBefore = shell.statsReports.length;
    const receivedBefore = shell.received.length;
    const h = await harness(shell, { card: vaultId });
    const c = h.controller;
    expect(c.state).toMatchObject({
      mode: 'card',
      selectedVaultId: vaultId,
      cardVaultMissing: false,
    });
    expect(c.readOnly).toBe(true);
    expect(await c.unlock(vaultId, MASTER)).toBe(true);
    expect(c.state.entries.map((entry) => entry.title)).toEqual(['Example']);

    const id = idOf(h, 'Example');
    expect(c.readField(id, 'Password')).toBe(PWNED);
    expect(await c.copyField(id, 'UserName')).toBe(true);
    expect(h.copied).toEqual(['user@example.com']);
    expect(c.openUrl(id)).toBe(true);
    await settle();
    expect(shell.opened).toEqual(['https://example.com/login']);

    // No edits, no uploads, no HIBP, no statistics.
    expect(() => c.addEntry({ title: 'Sneaky' })).toThrow('read-only frame');
    expect(c.setExcludedFromReports([id], true)).toBe(0);
    expect(c.expireNow([id])).toBe(0);
    expect(c.removeCustomIcons(['x'])).toBe(0);
    await c.checkHibp();
    await c.flush();
    await settle(10);
    expect(await c.lock('manual')).toBe(true);

    const cardMessages = shell.received.slice(receivedBefore);
    const types = new Set(cardMessages.map((message) => (message as { type: string }).type));
    for (const type of ['upload', 'create_vault', 'hibp_range', 'accept_revision', 'stash_clear']) {
      expect(types.has(type)).toBe(false);
    }
    expect(shell.refused).toEqual([]);
    expect(shell.statsReports).toHaveLength(reportsBefore);
    expect(shell.invalid).toEqual([]);
    expect(summarizeEntries(await serverDb(shell)).map((entry) => entry.title)).toEqual([
      'Example',
    ]);
  });

  it('says so when the pinned vault does not exist or is deleted', async () => {
    const shell = new FakeShell();
    const vaultId = await vaultWithEntries(shell);
    const missing = await harness(shell, { card: 'f'.repeat(32) });
    expect(missing.controller.state.cardVaultMissing).toBe(true);
    missing.controller.selectVault(vaultId);
    expect(missing.controller.state.selectedVaultId).toBe('f'.repeat(32));

    const h = await harness(shell, { card: vaultId });
    expect(await h.controller.unlock(vaultId, MASTER)).toBe(true);
    shell.event({ event: 'vault_deleted', vault_id: vaultId });
    await settle(10);
    expect(h.controller.state).toMatchObject({ cardVaultMissing: true, screen: 'create' });
  });

  it('shows the first vault when the card names none', async () => {
    const shell = new FakeShell();
    const vaultId = await vaultWithEntries(shell);
    const h = await harness(shell, { card: true });
    expect(h.controller.pinnedVaultId).toBeNull();
    expect(h.controller.state.selectedVaultId).toBe(vaultId);
    expect(h.controller.state.cardVaultMissing).toBe(false);
  });

  it('refuses what a card may not do, at once (shell policy)', async () => {
    const shell = new FakeShell();
    const vaultId = await vaultWithEntries(shell);
    const h = await harness(shell, { card: vaultId });
    expect(await h.controller.unlock(vaultId, MASTER)).toBe(true);
    // A panel-only request from the card frame gets an immediate refusal.
    const link = new ShellLink(shell.framePort);
    await expect(link.ws('vaults/backups', { vault_id: vaultId })).rejects.toMatchObject({
      code: 'not_allowed',
    });
    await expect(link.hibpRange('ABCDE')).rejects.toMatchObject({ code: 'not_allowed' });
    expect(shell.refused.map((message) => message.type)).toEqual(['ws_call', 'hibp_range']);
  });
});
