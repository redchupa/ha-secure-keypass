/**
 * Extension e2e (M2 acceptance): the real MV3 extension and the real panel
 * (shell + sandboxed frame) against one fake Home Assistant (e2e/fake-ha.mjs).
 *
 * - sign in with Home Assistant (OAuth + PKCE), device registered
 * - test login page: toolbar → account → filled (only the page's own fields)
 * - a login saved in the extension appears in the panel; a panel edit
 *   reaches the extension
 * - both sides edit at the same time: both changes survive
 * - Home Assistant off: unlock and look up from the encrypted cache
 * - language switch
 * - revoking the browser in the panel locks its open vault at once, also
 *   when the browser missed the live event
 * - a key file added in the panel: chosen in the popup or the options page,
 *   remembered in this browser, forgotten again (M3, PARITY A)
 *
 * Runs a TEST build (packages/extension/dist-e2e) that pre-grants the fake
 * hosts and lets the popup target a tab with ?tab=<id>, because Playwright
 * cannot click Chrome's permission prompt or the toolbar button.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  chromium,
  expect,
  test,
  type BrowserContext,
  type FrameLocator,
  type Page,
} from '@playwright/test';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';
import { expectAccessible } from './a11y';
import { EXTENSION_CHANNEL } from './browser-channel';
import { PageLog, saveDiagnostics } from './diagnostics';
import { FakeHomeAssistant, TEST_USER } from './fake-ha.mjs';
import { unlockPanel } from './panel-frame';
import { startSite } from './site.mjs';
import { submitSignIn } from './sign-in';

const REPO = resolve(import.meta.dirname, '..');
const EXTENSION_DIR = resolve(REPO, 'packages', 'extension');
const EXTENSION_VERSION = (
  JSON.parse(readFileSync(resolve(EXTENSION_DIR, 'manifest.json'), 'utf8')) as { version: string }
).version;
const BUILD_DIR = resolve(EXTENSION_DIR, 'dist-e2e');
const EXTENSION_ID = 'onfkapiodcjnciimcdbocncnjpalhgbb';
const MASTER = 'violet tractor quietly sings 7 tunes';
const SHOP = {
  title: 'Example Shop',
  userName: 'user@example.com',
  password: 'Hunter2-Example-비밀',
};
const SIGNUP = { userName: 'new-user@example.com', password: 'N3w-Passw0rd!-예시' };

kdbxweb.CryptoEngine.setArgon2Impl(
  async (password, salt, memory, iterations, length, parallelism, type) => {
    const options = {
      password: new Uint8Array(password),
      salt: new Uint8Array(salt),
      memorySize: memory,
      iterations,
      hashLength: length,
      parallelism,
      outputType: 'binary' as const,
    };
    const hash =
      type === kdbxweb.CryptoEngine.Argon2TypeArgon2id
        ? await argon2id(options)
        : await argon2d(options);
    return hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength) as ArrayBuffer;
  },
);

test.describe.configure({ mode: 'serial' });

let fake: FakeHomeAssistant;
let site: Awaited<ReturnType<typeof startSite>>;
let context: BrowserContext;
let profile: string;
let panel: Page;
let shop: Page;
let popup: Page;
let options: Page;
let shopTabId = -1;
const pageLog = new PageLog();

const extensionUrl = (path: string) => `chrome-extension://${EXTENSION_ID}/${path}`;
const frame = (page: Page): FrameLocator => page.frameLocator('ha-secure-keypass-panel iframe');

/** Runs code in an extension page (chrome.* APIs available). */
function inExtension<T>(fn: () => Promise<T>): Promise<T> {
  return options.evaluate(fn);
}

async function serverVault(): Promise<kdbxweb.Kdbx> {
  const [vaultId] = fake.vaults.keys();
  const data = fake.vaultData(vaultId!)!;
  const buffer = data.buffer.slice(
    data.byteOffset,
    data.byteOffset + data.byteLength,
  ) as ArrayBuffer;
  return kdbxweb.Kdbx.load(
    buffer,
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)),
  );
}

function entryByUser(db: kdbxweb.Kdbx, userName: string): kdbxweb.KdbxEntry | undefined {
  for (const entry of db.getDefaultGroup().allEntries()) {
    const value = entry.fields.get('UserName');
    if ((typeof value === 'string' ? value : value?.getText()) === userName) return entry;
  }
  return undefined;
}

const text = (entry: kdbxweb.KdbxEntry | undefined, field: string): string => {
  const value = entry?.fields.get(field);
  return typeof value === 'string' ? value : (value?.getText() ?? '');
};

async function openPopup(): Promise<Page> {
  await popup.goto(extensionUrl(`popup.html?tab=${shopTabId}`));
  return popup;
}

async function unlockPopup(): Promise<void> {
  await openPopup();
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  await expect(popup.locator('#search')).toBeVisible();
}

/** The panel table row whose username cell is exactly `userName`. */
async function panelRow(userName: string) {
  const f = frame(panel);
  return f.locator('tbody tr').filter({ has: f.getByText(userName, { exact: true }) });
}

/** Whether the offscreen engine holds an unlocked vault (asked through the service worker). */
function engineUnlocked(): Promise<boolean> {
  return inExtension(async () => {
    const state = (await chrome.runtime.sendMessage({ to: 'background', kind: 'state' })) as {
      engine: { unlocked: boolean } | null;
    };
    return state.engine?.unlocked ?? false;
  });
}

/** The extension's live event subscription is up on the fake Home Assistant. */
function extensionSubscribed(): boolean {
  return [...fake.sessions].some(
    (session) =>
      session.subscriptions.size > 0 &&
      Boolean(fake.refreshById(session.refreshId)?.clientId?.endsWith('.chromiumapp.org/')),
  );
}

/** Signs the extension in again from the options page. */
async function signInAgain(): Promise<void> {
  await options.reload();
  const authWindow = context.waitForEvent('page');
  await options.locator('#login').click();
  const login = await authWindow;
  await login.waitForURL(/\/auth\/authorize\?/);
  await login.locator('input[name="username"]').fill(TEST_USER.username);
  await login.locator('input[name="password"]').fill(TEST_USER.password);
  await submitSignIn(login);
  await expect(options.locator('#signed-in')).toHaveText(`Signed in as ${TEST_USER.name}.`);
}

test.beforeAll(async () => {
  fake = await new FakeHomeAssistant().start();
  site = await startSite();
  execFileSync(
    process.execPath,
    [resolve(REPO, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'],
    {
      cwd: EXTENSION_DIR,
      env: {
        ...process.env,
        HASKP_EXT_OUT_DIR: 'dist-e2e',
        HASKP_EXT_TEST_HOSTS: 'http://127.0.0.1/*,http://shop.example.com/*',
      },
      stdio: 'ignore',
    },
  );
  profile = mkdtempSync(join(tmpdir(), 'haskp-e2e-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: EXTENSION_CHANNEL,
    headless: true,
    // Text selectors are English; the extension follows the browser language.
    locale: 'en-US',
    viewport: { width: 1280, height: 900 },
    args: [
      `--disable-extensions-except=${BUILD_DIR}`,
      `--load-extension=${BUILD_DIR}`,
      '--host-resolver-rules=MAP shop.example.com 127.0.0.1, MAP ads.example.net 127.0.0.1',
    ],
  });
  if (context.serviceWorkers().length === 0) await context.waitForEvent('serviceworker');
  panel = await context.newPage();
  shop = await context.newPage();
  popup = await context.newPage();
  options = await context.newPage();
  for (const [name, page] of Object.entries({ panel, shop, popup, options })) {
    pageLog.watch(name, page);
  }
  if (process.env.HASKP_E2E_DEBUG) {
    for (const [name, page] of Object.entries({ panel, shop, popup, options })) {
      page.on('console', (message) =>
        console.log(`[${name}] ${message.type()}: ${message.text()}`),
      );
      page.on('pageerror', (error) => console.log(`[${name}] pageerror: ${error.message}`));
    }
    context.on('serviceworker', (worker) => console.log(`[sw] ${worker.url()}`));
  }
  await options.goto(extensionUrl('options.html'));
});

// A failure on the CI runner leaves what each page showed and the fake's log.
test.afterEach(async ({}, testInfo) => {
  await saveDiagnostics(testInfo, { panel, popup, options, shop }, pageLog, fake?.recent ?? []);
});

test.afterAll(async () => {
  await context?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
  await fake?.stop().catch(() => undefined);
  await site?.close();
  rmSync(BUILD_DIR, { recursive: true, force: true });
});

test('shows "not connected" until a server is added', async () => {
  await expect(options.getByRole('heading', { name: 'HA Secure KeyPass settings' })).toBeVisible();
  await expect.poll(() => inExtension(() => chrome.action.getBadgeText({}))).toBe('!');
  await openPopup();
  await expect(popup.getByText('Connect Home Assistant')).toBeVisible();
  // The getting-started guide (M7) is open, with no step done yet.
  await expect(options.locator('#getting-started details')).toHaveAttribute('open', '');
  await expect(options.locator('#guide-steps li')).toHaveCount(5);
  await expect(options.locator('#guide-steps li[data-done="yes"]')).toHaveCount(0);
  await expectAccessible(options, 'options page, no server');
  await expectAccessible(popup, 'popup, not connected');
});

test('creates a vault in the panel and a login for the shop', async () => {
  await panel.goto(`${fake.origin}/panel/`);
  const f = frame(panel);
  await f.locator('#password').fill(MASTER);
  await f.locator('#confirm').fill(MASTER);
  await f.getByRole('checkbox').check();
  await f.getByRole('button', { name: 'Create vault' }).click();
  // The wizard ends with the emergency kit offer (M5).
  await f.locator('#kit-dialog').getByRole('button', { name: 'Later' }).click();
  await f.getByRole('button', { name: 'Add login' }).click();
  const dialog = f.locator('#entry-dialog');
  await dialog.locator('input[name="title"]').fill(SHOP.title);
  await dialog.locator('input[name="url"]').fill(`${site.origin}/login`);
  await dialog.locator('input[name="username"]').fill(SHOP.userName);
  await dialog.locator('input[name="password"]').fill(SHOP.password);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect
    .poll(() => [...fake.vaults.values()][0]?.meta.revision ?? 0)
    .toBeGreaterThanOrEqual(2);
});

test('signs in with Home Assistant (OAuth + PKCE) and registers the browser', async () => {
  await options.locator('#new-server').fill(fake.origin);
  await options.locator('#add-server').click();
  await expect(options.locator('#servers')).toContainText('Access allowed');
  await expect.poll(() => inExtension(() => chrome.action.getBadgeText({}))).toBe('!');

  const authWindow = context.waitForEvent('page');
  await options.locator('#login').click();
  const login = await authWindow;
  await login.waitForURL(/\/auth\/authorize\?/);
  const authorize = new URL(login.url());
  expect(authorize.searchParams.get('client_id')).toBe(`https://${EXTENSION_ID}.chromiumapp.org/`);
  expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
  await login.locator('input[name="username"]').fill(TEST_USER.username);
  await login.locator('input[name="password"]').fill(TEST_USER.password);
  await submitSignIn(login);
  // Signing in registers the browser, looks up the user's name, then the page
  // shows it; checking each step in turn tells which one stalled.
  await expect
    .poll(() => fake.devicesOf(TEST_USER.id).length, { message: 'browser registered' })
    .toBe(1);
  await expect
    .poll(
      async () => {
        const stored = await inExtension(() => chrome.storage.local.get('auth'));
        return (stored.auth as { userName?: string | null } | undefined)?.userName ?? null;
      },
      { message: 'user name stored' },
    )
    .toBe(TEST_USER.name);
  await expect(options.locator('#signed-in')).toHaveText(`Signed in as ${TEST_USER.name}.`);

  const devices = fake.devicesOf(TEST_USER.id);
  expect(devices).toHaveLength(1);
  expect(devices[0]).toMatchObject({ client: 'extension', client_version: EXTENSION_VERSION });
  // Signed in, vault still locked: grey icon, no badge text.
  await expect.poll(() => inExtension(() => chrome.action.getBadgeText({}))).toBe('');
  await expect.poll(() => inExtension(() => chrome.action.getTitle({}))).toContain('locked');
  // The token lives in extension storage only; the device id is recorded.
  const stored = await inExtension(() => chrome.storage.local.get('auth'));
  expect((stored.auth as { deviceId: string }).deviceId).toBe(devices[0]!.device_id);
});

test('the panel lists the connected browser', async () => {
  const f = frame(panel);
  await f.getByRole('button', { name: 'Settings' }).click();
  await expect(f.locator('.device-name')).toHaveCount(1);
  await expect(f.locator('.device')).toContainText(`Extension ${EXTENSION_VERSION}`);
  await f.locator('#settings-dialog').getByRole('button', { name: 'Cancel' }).click();
});

test('fills the shop login from the toolbar popup (R4)', async () => {
  await shop.goto(`${site.origin}/login`);
  shopTabId = await inExtension(async () => {
    const [tab] = await chrome.tabs.query({ url: 'http://shop.example.com/*' });
    return tab!.id!;
  });
  await unlockPopup();
  await expect.poll(() => inExtension(() => chrome.action.getTitle({}))).toContain('unlocked');
  const rows = popup.locator('#site-logins li');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(SHOP.title);
  await expect(rows.first()).toContainText(SHOP.userName);
  await expect(popup.getByText(SHOP.password)).toHaveCount(0);

  await rows.first().locator('button.fill').click();
  await expect(popup.getByRole('status').filter({ hasText: 'Filled in.' })).toBeVisible();
  await expect(shop.locator('#username')).toHaveValue(SHOP.userName);
  await expect(shop.locator('#password')).toHaveValue(SHOP.password);
  // Hidden fields and the cross-origin frame are never filled (I3).
  await expect(shop.locator('#honeypot')).toHaveValue('');
  const ad = shop.frameLocator('#ad');
  await expect(ad.locator('#ad-password')).toHaveValue('');
  await expect(ad.locator('#ad-user')).toHaveValue('');
});

test('auto-lock: time away from the computer, up to 8 hours, time asleep included', async () => {
  const select = options.locator('#auto-lock');
  await expect(select.locator('option')).toHaveText([
    '1 minute',
    '5 minutes',
    '15 minutes',
    '30 minutes',
    '1 hour',
    '4 hours',
    '8 hours',
  ]);
  await select.selectOption('480');
  // While the vault is open a sleep check runs every five minutes; using the
  // extension starts no timer (the computer's idle state does).
  const check = () =>
    inExtension(async () => (await chrome.alarms.get('haskp-awake'))?.periodInMinutes ?? null);
  await expect.poll(check).toBe(5);
  expect(await engineUnlocked()).toBe(true);

  // The check fires nine hours late: the computer slept longer than the
  // chosen eight hours, so the vault locks (and the check stops).
  await inExtension(() =>
    chrome.alarms.create('haskp-awake', {
      when: Date.now() - 9 * 60 * 60_000,
      periodInMinutes: 5,
    }),
  );
  await expect.poll(engineUnlocked).toBe(false);
  await expect.poll(check).toBe(null);

  await select.selectOption('15');
  await unlockPopup();
  await expect.poll(check).toBe(5);
});

test('the popup and the options page pass the accessibility audit (M7)', async () => {
  // Signed in with a vault open: every getting-started step is done and the
  // guide folds itself away.
  await expect(options.locator('#guide-steps li[data-done="yes"]')).toHaveCount(5);
  await expect(options.locator('#getting-started details')).not.toHaveAttribute('open', '');
  for (const scheme of ['light', 'dark'] as const) {
    await options.emulateMedia({ colorScheme: scheme });
    await popup.emulateMedia({ colorScheme: scheme });
    await expectAccessible(options, `options page, signed in (${scheme})`);

    await openPopup();
    const rows = popup.locator('#site-logins li');
    await expect(rows).toHaveCount(1);
    await expectAccessible(popup, `popup, this site (${scheme})`);
    if (scheme === 'light' && process.env.HASKP_SCREENSHOTS) {
      // README screenshot (scripts/make-screenshots.mjs has the panel ones).
      const size = popup.viewportSize();
      await popup.setViewportSize({ width: 380, height: 420 });
      await popup.screenshot({
        path: resolve(process.env.HASKP_SCREENSHOTS, 'extension-popup.png'),
      });
      if (size) await popup.setViewportSize(size);
    }
    await rows.first().getByRole('button', { name: 'Details' }).click();
    await expect(popup.locator('#detail')).toBeVisible();
    await expectAccessible(popup, `popup, details (${scheme})`);
    await popup.locator('#edit').click();
    await expect(popup.locator('#editor')).toBeVisible();
    await expectAccessible(popup, `popup, editor (${scheme})`);

    await openPopup();
    await popup.locator('#generator').click();
    await expect(popup.locator('#generator-view')).toBeVisible();
    await expectAccessible(popup, `popup, generator (${scheme})`);

    await openPopup();
    await popup.locator('#lock').click();
    await expect(popup.locator('#master')).toBeVisible();
    await expectAccessible(popup, `popup, locked (${scheme})`);
    await unlockPopup();
  }
  await options.emulateMedia({ colorScheme: null });
  await popup.emulateMedia({ colorScheme: null });
});

test('saves a login typed on the page; the panel shows it (R5)', async () => {
  await shop.locator('#username').fill(SIGNUP.userName);
  await shop.locator('#password').fill(SIGNUP.password);
  const before = [...fake.vaults.values()][0]!.meta.revision;

  await openPopup();
  await popup.locator('#add').click();
  await popup.locator('#from-page').click();
  await expect(popup.locator('input[name="userName"]')).toHaveValue(SIGNUP.userName);
  await expect(popup.locator('input[name="password"]')).toHaveValue(SIGNUP.password);
  await expect(popup.locator('input[name="url"]')).toHaveValue(site.origin);
  await popup.locator('#save').click();
  await expect(popup.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();

  await expect.poll(() => [...fake.vaults.values()][0]!.meta.revision).toBeGreaterThan(before);
  expect(fake.uploads.at(-1)?.client).toBe('extension');
  const db = await serverVault();
  const saved = entryByUser(db, SIGNUP.userName);
  expect(text(saved, 'Password')).toBe(SIGNUP.password);
  expect(saved?.parentGroup?.name).toBe('HA Secure KeyPass');
  // Only ciphertext reached the server.
  const raw = Buffer.from(fake.vaultData([...fake.vaults.keys()][0]!)!).toString('latin1');
  expect(raw.includes(SIGNUP.password)).toBe(false);
  expect(raw.includes(SIGNUP.userName)).toBe(false);

  await expect(await panelRow(SIGNUP.userName)).toHaveCount(1);
});

test('an edit in the panel reaches the extension', async () => {
  const f = frame(panel);
  const row = await panelRow(SHOP.userName);
  await row.getByRole('button', { name: 'Edit' }).click();
  const dialog = f.locator('#entry-dialog');
  await dialog.locator('input[name="username"]').fill('changed@example.com');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  await openPopup();
  await expect(popup.locator('#site-logins')).toContainText('changed@example.com');
});

test('both clients edit at the same time and both changes survive', async () => {
  // The extension loses its connection; the panel keeps working.
  fake.setClientOffline('extension', true);
  await openPopup();
  await popup.locator('#search').fill('new-user');
  await popup
    .locator('#search-results li')
    .first()
    .getByRole('button', { name: 'Details' })
    .click();
  await popup.locator('#edit').click();
  await popup.locator('input[name="password"]').fill('ext-offline-change');
  await popup.locator('#save').click();
  await expect(popup.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  await expect(popup.locator('#sync-status')).toHaveAttribute('data-sync', /pending|saving/);

  const f = frame(panel);
  const row = await panelRow('changed@example.com');
  await row.getByRole('button', { name: 'Edit' }).click();
  const dialog = f.locator('#entry-dialog');
  await dialog.locator('input[name="password"]').fill('panel-change');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () => text(entryByUser(await serverVault(), 'changed@example.com'), 'Password'))
    .toBe('panel-change');

  fake.setClientOffline('extension', false);
  // "Retry" in the popup footer, unless the engine already reconnected and
  // saves on its own (a refused token is refreshed at once, and the fake
  // refuses tokens while "offline").
  await popup
    .locator('footer')
    .getByRole('button', { name: 'Retry' })
    .click({ timeout: 5_000 })
    .catch(() => undefined);
  await expect
    .poll(async () => text(entryByUser(await serverVault(), SIGNUP.userName), 'Password'), {
      timeout: 30_000,
    })
    .toBe('ext-offline-change');
  const db = await serverVault();
  expect(text(entryByUser(db, 'changed@example.com'), 'Password')).toBe('panel-change');

  // Both sides show the merged state.
  await openPopup();
  await expect(popup.locator('#sync-status')).toHaveAttribute('data-sync', 'saved');
  const panelSide = await panelRow(SIGNUP.userName);
  await panelSide.getByRole('button', { name: 'Show password' }).click();
  await expect(panelSide.locator('[data-revealed]')).toHaveText('ext-offline-change');
});

test('opens the cached copy while Home Assistant is off', async () => {
  await openPopup();
  await popup.locator('#lock').click();
  await expect(popup.locator('#master')).toBeVisible();
  const port = fake.port;
  await fake.stop();

  await unlockPopup();
  await expect(popup.getByText('Home Assistant is unreachable.')).toBeVisible();
  await expect(popup.locator('#site-logins')).toContainText('changed@example.com');
  await popup.locator('#search').fill('new-user');
  await expect(popup.locator('#search-results')).toContainText(SIGNUP.userName);

  await fake.start(port);
});

test('switches the extension language at once', async () => {
  await options.reload();
  await options.locator('#language-select').selectOption('ko');
  await expect(options.getByRole('heading', { name: 'HA Secure KeyPass 설정' })).toBeVisible();
  await openPopup();
  await expect(popup.getByRole('heading', { name: '이 사이트' })).toBeVisible();
  await expect(popup.getByRole('button', { name: '잠금' })).toBeVisible();
  await options.locator('#language-select').selectOption('en');
  await expect(options.getByRole('heading', { name: 'HA Secure KeyPass settings' })).toBeVisible();
});

test('revoking the browser in the panel locks its open vault at once', async () => {
  // A fresh unlock so the live event stream is connected (the server restarted).
  await openPopup();
  await popup.locator('#lock').click();
  await unlockPopup();
  await expect.poll(extensionSubscribed).toBe(true);

  // The panel's connection died with the server restart: reload and unlock.
  await panel.reload();
  const f = frame(panel);
  await unlockPanel(f, MASTER);
  await f.getByRole('button', { name: 'Settings' }).click();
  await f.locator('#settings-dialog').getByRole('tab', { name: 'Browsers and data' }).click();
  panel.once('dialog', (dialog) => void dialog.accept());
  await f.locator('button.revoke').click();
  await expect(f.locator('#devices-empty')).toBeVisible();
  expect(fake.devicesOf(TEST_USER.id)).toHaveLength(0);

  // Nobody locks it by hand: the device_revoked event does.
  await expect.poll(engineUnlocked, { timeout: 5_000 }).toBe(false);
  await expect.poll(() => inExtension(() => chrome.action.getBadgeText({}))).toBe('!');
  await openPopup();
  await expect(popup.getByText('Sign-in needed')).toBeVisible();

  // Signing in again does not bring the vault back without the master password.
  await signInAgain();
  await openPopup();
  await expect(popup.locator('#master')).toBeVisible();
  expect(await engineUnlocked()).toBe(false);
});

test('a revoked browser that missed the event still locks', async () => {
  await unlockPopup();
  await expect.poll(extensionSubscribed).toBe(true);
  const [device] = fake.devicesOf(TEST_USER.id);
  // Asleep or offline during the revoke: only the closed socket remains.
  fake.revokeDevice(device!.device_id, { notify: false });

  // The old token is refused, so is the refresh: signed out and locked.
  await expect.poll(engineUnlocked, { timeout: 15_000 }).toBe(false);
  await expect.poll(() => inExtension(() => chrome.action.getBadgeText({}))).toBe('!');
  await openPopup();
  await expect(popup.getByText('Sign-in needed')).toBeVisible();
});

test('a key file added in the panel: the popup asks for it and can remember it', async () => {
  const KEY_FILE = {
    name: 'family.key',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('synthetic e2e key file, any bytes work'),
  };
  await signInAgain();

  // The panel adds a key file to the master key (current password re-checked).
  await panel.reload();
  const f = frame(panel);
  await unlockPanel(f, MASTER);
  await f.locator('#menu-tools').click();
  await f.locator('#open-vault-settings').click();
  await f.locator('#vs-master').click();
  await f.locator('input[name="current-password"]').fill(MASTER);
  await f.locator('input[name="new-password"]').fill(MASTER);
  await f.locator('input[name="confirm-password"]').fill(MASTER);
  await f.locator('#new-key-file').setInputFiles(KEY_FILE);
  await f.locator('#change-master-key').click();
  await expect(f.locator('#vault-settings')).toContainText('Master key changed.');
  const [vaultId] = fake.vaults.keys();
  expect(fake.vaults.get(vaultId!)?.meta.credentials_epoch).toBe(1);

  // The master password alone no longer opens it.
  await openPopup();
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  await expect(popup.getByRole('alert')).toContainText('Wrong master password');

  // Chosen in the popup and remembered (the default) once it opened the vault.
  await popup.locator('#key-file').setInputFiles(KEY_FILE);
  await expect(popup.locator('#key-file-name')).toHaveText('family.key');
  await expect(popup.locator('#remember-key-file')).toBeChecked();
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  await expect(popup.locator('#search')).toBeVisible();
  await popup.locator('#lock').click();
  await expect(popup.locator('#key-file-remembered')).toBeVisible();
  await unlockPopup();

  // Forgotten in the options page: the password alone fails again …
  await options.reload();
  await expect(options.locator('#key-file-state')).toBeVisible();
  await options.locator('#key-file-forget').click();
  await expect(options.locator('#key-file')).toBeAttached();
  await openPopup();
  await popup.locator('#lock').click();
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  await expect(popup.getByRole('alert')).toContainText('Wrong master password');

  // … and chosen there instead (no popup to close while a file dialog is open).
  await options.locator('#key-file').setInputFiles(KEY_FILE);
  await expect(options.locator('#key-file-state')).toBeVisible();
  await unlockPopup();
});
