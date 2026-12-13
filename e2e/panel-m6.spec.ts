/**
 * Panel e2e for M6: the health check and statistics of the open vault, the
 * HIBP check (only five-character SHA-1 prefixes leave the frame, fetched by
 * the shell with padding and without cookies, referrer or redirects), the
 * owner's "publish statistics" switch (counts only reach Home Assistant), and
 * the Lovelace card: read only, every card unlocking on its own, and its
 * editor saving a title and a vault id. Every test also fails on a CSP
 * violation in the frame.
 */
import { createHash } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type FrameLocator, type Locator, type Page } from '@playwright/test';
import { startServer } from './server.mjs';

const MASTER = 'violet tractor quietly sings 7 tunes';
const STRONG = 'q7#Vt9!pL2@xR8$wZ4^mK6&';
/** Weak and used twice: listed for both reasons. */
const SHARED = 'sunshine2024';
/** In every breach list; the fake range answer below says so. */
const BREACHED = 'password123';
/** The commands card mode may send (packages/shell/src/card-policy.ts). */
const CARD_COMMANDS = [
  'ha_secure_keypass/vaults/list',
  'ha_secure_keypass/prefs/get',
  'ha_secure_keypass/quick_unlock/list',
  // M9: the card reads (never changes) the user's sharing key record.
  'ha_secure_keypass/sharing/identity/get',
];

let server: Server;
let port = 0;
const base = () => `http://127.0.0.1:${port}`;
let cspErrors: string[] = [];

test.beforeAll(async () => {
  server = (await startServer(0)) as Server;
  port = (server.address() as AddressInfo).port;
});

test.afterAll(() => {
  server.close();
});

test.beforeEach(({ page }) => {
  cspErrors = [];
  page.on('console', (message) => {
    if (/Content Security Policy|Refused to/i.test(message.text())) cspErrors.push(message.text());
  });
});

test.afterEach(() => {
  expect(cspErrors).toEqual([]);
});

/** Calls a method of the harness's fake Home Assistant (`window.__fake`). */
function fake<T>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    ([name, params]) =>
      (window as unknown as { __fake: Record<string, (...a: unknown[]) => unknown> }).__fake[
        name as string
      ]!(...(params as unknown[])),
    [method, args] as const,
  ) as Promise<T>;
}

function frame(page: Page): FrameLocator {
  return page.frameLocator('ha-secure-keypass-panel iframe');
}

function sha1(text: string): string {
  return createHash('sha1').update(text).digest('hex').toUpperCase();
}

async function createVault(page: Page): Promise<FrameLocator> {
  await page.goto(`${base()}/`);
  const f = frame(page);
  await f.locator('#password').fill(MASTER);
  await f.locator('#confirm').fill(MASTER);
  await f.getByRole('checkbox').check();
  await f.getByRole('button', { name: 'Create vault' }).click();
  await f.locator('#kit-dialog').getByRole('button', { name: 'Later' }).click();
  await expect(f.getByText('No logins yet. Add your first one.')).toBeVisible();
  return f;
}

async function addLogin(f: FrameLocator, title: string, password: string): Promise<void> {
  await f.getByRole('button', { name: 'Add login' }).click();
  const dialog = f.locator('#entry-dialog');
  await dialog.locator('input[name="title"]').fill(title);
  await dialog.locator('input[name="username"]').fill(`${title.toLowerCase()}@example.com`);
  await dialog.locator('input[name="password"]').fill(password);
  await dialog.locator('input[name="url"]').fill(`https://${title.toLowerCase()}.example.com/`);
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
}

async function waitForRevision(page: Page, revision: number): Promise<void> {
  await expect
    .poll(async () => (await fake<number[]>(page, 'revisions'))[0] ?? 0)
    .toBeGreaterThanOrEqual(revision);
}

async function openReports(f: FrameLocator, tab: string): Promise<void> {
  await f.locator('#menu-tools').click();
  await f.locator('#open-reports').click();
  await f.locator(tab).click();
}

/** The row whose title is `title` (other rows name it in their details). */
function healthRow(f: FrameLocator, title: string) {
  return f.locator('#health-table tbody tr', {
    has: f.getByRole('button', { name: title, exact: true }),
  });
}

function statsValue(f: FrameLocator, label: string) {
  return f
    .locator('#stats-table tr', { has: f.locator('td', { hasText: new RegExp(`^${label}$`) }) })
    .locator('.value');
}

/**
 * Adds a login and waits for its upload, so every login is one revision
 * (logins added within the upload delay would share one).
 */
async function addSaved(page: Page, f: FrameLocator, title: string, password: string) {
  const before = (await fake<number[]>(page, 'revisions'))[0] ?? 0;
  await addLogin(f, title, password);
  await waitForRevision(page, before + 1);
}

/** A vault at revision 4 with three logins, made in the panel. */
async function vaultWithLogins(page: Page): Promise<FrameLocator> {
  const f = await createVault(page);
  await addSaved(page, f, 'Mail', 'abc');
  await addSaved(page, f, 'Shop', SHARED);
  await addSaved(page, f, 'Forum', SHARED);
  return f;
}

test('health check and statistics follow the KeePassXC rules', async ({ page }) => {
  const f = await vaultWithLogins(page);
  await addSaved(page, f, 'Bank', STRONG);

  await openReports(f, '#reports-health');
  await expect(healthRow(f, 'Mail')).toContainText('Very weak password');
  await expect(healthRow(f, 'Shop')).toContainText('Used in 2 entries');
  await expect(healthRow(f, 'Forum')).toContainText('Used in 2 entries');
  // A strong password used once is good: not listed.
  await expect(healthRow(f, 'Bank')).toHaveCount(0);

  await f.locator('#reports-stats').click();
  await expect(statsValue(f, 'Entries')).toHaveText('4');
  // Like KeePassXC, a password counts as reused from its second use on.
  await expect(statsValue(f, 'Reused passwords')).toHaveText('1');
  expect(Number(await statsValue(f, 'Weak passwords').textContent())).toBeGreaterThanOrEqual(1);
});

test('HIBP: only five-character prefixes leave, padded, without cookies or referrer', async ({
  page,
}) => {
  const f = await createVault(page);
  await addSaved(page, f, 'Breached', BREACHED);
  await addSaved(page, f, 'Bank', STRONG);

  // A cookie for the HIBP host proves the request leaves without credentials.
  await page.context().addCookies([
    {
      name: 'tracker',
      value: 'e2e',
      domain: 'api.pwnedpasswords.com',
      path: '/',
      secure: true,
      sameSite: 'None',
    },
  ]);
  const requests: { url: string; method: string; headers: Record<string, string> }[] = [];
  const breached = sha1(BREACHED);
  await page.route('https://api.pwnedpasswords.com/range/*', async (route) => {
    const request = route.request();
    const cors = { 'Access-Control-Allow-Origin': '*' };
    if (request.method() === 'OPTIONS') {
      await route.fulfill({
        status: 204,
        headers: { ...cors, 'Access-Control-Allow-Headers': 'Add-Padding' },
      });
      return;
    }
    requests.push({
      url: request.url(),
      method: request.method(),
      headers: await request.allHeaders(),
    });
    const prefix = request.url().slice(-5);
    // Padding lines (count 0) like the real service adds with Add-Padding.
    const lines = Array.from({ length: 40 }, (_, i) => `${sha1(`pad${i}`).slice(0, 35)}:0`);
    lines.push(`${sha1('someone else').slice(5)}:12`);
    if (prefix === breached.slice(0, 5)) lines.push(`${breached.slice(5)}:3861493`);
    await route.fulfill({
      status: 200,
      headers: { ...cors, 'Content-Type': 'text/plain' },
      body: lines.join('\r\n'),
    });
  });

  await openReports(f, '#reports-hibp');
  await f.locator('#hibp-start').click();
  await expect(f.locator('#hibp-summary')).toContainText('found in breaches');
  await expect(f.locator('#hibp-table tbody tr')).toHaveCount(1);
  await expect(f.locator('#hibp-table')).toContainText('Breached');
  await expect(f.locator('#hibp-table')).toContainText('Millions of times');

  // One request per distinct password, each naming five hex digits only.
  expect(requests).toHaveLength(2);
  const prefixes = requests.map((request) => request.url.replace(/^.*\/range\//, '')).sort();
  expect(prefixes).toEqual([breached.slice(0, 5), sha1(STRONG).slice(0, 5)].sort());
  for (const request of requests) {
    expect(request.method).toBe('GET');
    expect(request.url).toMatch(/^https:\/\/api\.pwnedpasswords\.com\/range\/[0-9A-F]{5}$/);
    expect(request.headers['add-padding']).toBe('true');
    expect(request.headers.cookie).toBeUndefined();
    expect(request.headers.referer).toBeUndefined();
    // The browser names the Home Assistant origin for CORS (SECURITY.md).
    expect(request.headers.origin).toBe(base());
  }
  const sent = JSON.stringify(requests);
  for (const hash of [breached, sha1(STRONG)]) expect(sent).not.toContain(hash.slice(5));
  expect(sent).not.toContain(BREACHED);
  expect(sent).not.toContain(STRONG);
});

test('publishing statistics sends counts only, again after each change', async ({ page }) => {
  const f = await vaultWithLogins(page);
  const [vaultId] = await fake<string[]>(page, 'vaultIds');
  // Off by default: nothing is reported.
  expect(await fake<unknown[]>(page, 'statsReports')).toEqual([]);

  await f.locator('#menu-tools').click();
  await f.locator('#open-vault-settings').click();
  await f.locator('#vs-public').click();
  await f.locator('#publish-stats').check();
  await f.locator('#save-public').click();
  await expect.poll(async () => (await fake<unknown[]>(page, 'statsReports')).length).toBe(1);
  const [first] = await fake<Record<string, unknown>[]>(page, 'statsReports');
  expect(Object.keys(first!).sort()).toEqual(
    // M11: plus the security score, a number.
    [
      'entries',
      'expired',
      'next_expiry',
      'reused',
      'revision',
      'score',
      'type',
      'vault_id',
      'weak',
    ].sort(),
  );
  expect(first).toMatchObject({
    type: 'ha_secure_keypass/stats/report',
    vault_id: vaultId,
    revision: 4,
    entries: 3,
    reused: 1,
    expired: 0,
    next_expiry: null,
  });
  expect(first!.weak).toBeGreaterThanOrEqual(1);
  const text = JSON.stringify(first);
  for (const secret of ['Mail', 'Shop', 'example.com', SHARED, 'abc"']) {
    expect(text).not.toContain(secret);
  }
  await f.locator('#vault-settings').getByRole('button', { name: 'Close' }).last().click();

  // A new entry: uploaded first, then the counts for the new revision.
  await addSaved(page, f, 'Bank', STRONG);
  await expect.poll(async () => (await fake<unknown[]>(page, 'statsReports')).length).toBe(2);
  const second = (await fake<Record<string, unknown>[]>(page, 'statsReports'))[1]!;
  expect(second).toMatchObject({ vault_id: vaultId, revision: 5, entries: 4, reused: 1 });
});

/** How far a card's frame document runs past its frame (0: no scroll bar). */
async function cardFrameOverflow(card: Locator): Promise<number> {
  const handle = await card.locator('iframe').elementHandle();
  const cardFrame = await handle?.contentFrame();
  if (!cardFrame) throw new Error('no card frame');
  return cardFrame.evaluate(
    () => document.documentElement.scrollHeight - document.documentElement.clientHeight,
  );
}

test('the Lovelace card unlocks on its own and only reads', async ({ page }) => {
  await vaultWithLogins(page);
  const [created] = await fake<string[]>(page, 'vaultIds');
  const data = await fake<string>(page, 'exportVault', created);

  // A dashboard page: two cards, no panel. The owner publishes statistics.
  await page.goto(`${base()}/?manual`);
  const vaultId = await fake<string>(page, 'importVault', 'Personal', data);
  await fake(page, 'setPublishStats', vaultId, true);
  await fake(page, 'startCard', { vault_id: vaultId, title: 'Passwords' });
  await fake(page, 'startCard', {});
  const cards = page.locator('ha-secure-keypass-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0).locator('.title')).toHaveText('Passwords');
  await expect(cards.nth(1).locator('.title')).toHaveText('HA Secure KeyPass');
  const first = cards.nth(0).locator('iframe').contentFrame();
  const second = cards.nth(1).locator('iframe').contentFrame();

  // Unlocking one card leaves the other locked.
  await first.locator('#password').fill(MASTER);
  await first.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(first.locator('#card-table tbody tr')).toHaveCount(3);
  await expect(second.locator('#password')).toBeVisible();
  await expect(second.locator('#card-table')).toHaveCount(0);
  // Both screens fit the card's frame without a scroll bar of their own.
  expect(await cardFrameOverflow(cards.nth(0)), 'unlocked card').toBe(0);
  expect(await cardFrameOverflow(cards.nth(1)), 'locked card').toBe(0);

  // Read only: masked until shown, a search box, nothing to edit.
  const shop = first.locator('#card-table tbody tr').filter({ hasText: 'Shop' });
  await expect(shop).toContainText('shop.example.com');
  await expect(shop).toContainText('shop@example.com');
  await expect(shop.locator('.password')).toHaveText('••••••••');
  await shop.getByRole('button', { name: 'Show password' }).click();
  await expect(shop.locator('.password')).toHaveText(SHARED);
  await expect(first.getByRole('button', { name: 'Add login' })).toHaveCount(0);
  await expect(first.locator('#menu-tools')).toHaveCount(0);
  await first.locator('#card-search').fill('mail');
  await expect(first.locator('#card-table tbody tr')).toHaveCount(1);
  await expect(first.locator('#card-table')).toContainText('Mail');

  // Longer than the statistics delay: the card never reports, nor uploads.
  await page.waitForTimeout(3_500);
  expect(await fake<unknown[]>(page, 'statsReports')).toEqual([]);
  expect(await fake<unknown[]>(page, 'uploads')).toEqual([]);
  const sent = (await fake<{ type: string }[]>(page, 'wsCalls')).map((call) => call.type);
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.filter((type) => !CARD_COMMANDS.includes(type))).toEqual([]);

  await first.locator('#card-lock').click();
  await expect(first.locator('#password')).toBeVisible();
  await expect(first.locator('#card-table')).toHaveCount(0);

  // Registered for the card picker; the header button opens the panel.
  const picker = await page.evaluate(
    () => (window as unknown as { customCards?: { type: string }[] }).customCards ?? [],
  );
  expect(picker.map((card) => card.type)).toContain('ha-secure-keypass-card');
  await cards.nth(0).getByRole('button', { name: 'Open in the panel' }).click();
  await expect(page).toHaveURL(/\/secure-keypass$/);
});

test('a card set to a vault that is gone says so', async ({ page }) => {
  await createVault(page);
  const [created] = await fake<string[]>(page, 'vaultIds');
  const data = await fake<string>(page, 'exportVault', created);
  await page.goto(`${base()}/?manual`);
  await fake(page, 'importVault', 'Personal', data);
  await fake(page, 'startCard', { vault_id: 'f'.repeat(32) });
  const card = page.locator('ha-secure-keypass-card iframe').contentFrame();
  await expect(card.locator('#card-vault-missing')).toContainText('was not found');
  await expect(card.locator('#password')).toHaveCount(0);
});

test('the card editor saves only a title and a vault id', async ({ page }) => {
  await createVault(page);
  const [created] = await fake<string[]>(page, 'vaultIds');
  const data = await fake<string>(page, 'exportVault', created);
  await page.goto(`${base()}/?manual`);
  const personal = await fake<string>(page, 'importVault', 'Personal', data);
  const family = await fake<string>(page, 'importVault', '<b>Family</b>', data);
  await fake(page, 'startCardEditor', { vault_id: personal });

  const editor = page.locator('ha-secure-keypass-card-editor');
  const select = editor.locator('select[name="vault_id"]');
  await expect(select.locator('option')).toHaveText(['First vault', 'Personal', '<b>Family</b>']);
  await expect(select).toHaveValue(personal);
  // A vault name is text, never markup (I9).
  await expect(editor.locator('b')).toHaveCount(0);

  await select.selectOption(family);
  const config = () =>
    page.evaluate(() => (window as unknown as { __editorConfig: unknown }).__editorConfig);
  expect(await config()).toEqual({ type: 'custom:ha-secure-keypass-card', vault_id: family });
  await editor.locator('input[name="title"]').fill('  Family passwords ');
  await editor.locator('input[name="title"]').blur();
  expect(await config()).toEqual({
    type: 'custom:ha-secure-keypass-card',
    title: 'Family passwords',
    vault_id: family,
  });
  await select.selectOption('');
  expect(await config()).toEqual({
    type: 'custom:ha-secure-keypass-card',
    title: 'Family passwords',
  });
});
