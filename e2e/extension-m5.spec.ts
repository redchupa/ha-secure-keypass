/**
 * Extension e2e for M5 quick unlock (PLAN.md §4.10): the real extension and
 * the real panel against one fake Home Assistant holding a seeded vault.
 *
 * - session PIN: set in the options page, opens the popup, five wrong tries
 *   remove it; kept in `chrome.storage.session` only
 * - "lock all" this browser missed: the open vault locks once it is back,
 *   and a PIN set before it stops working even if the vault was locked
 * - passkey (CDP virtual authenticator with PRF): registered in the options
 *   page, opens the vault in the quick unlock window; the popup offers it
 * - M5 acceptance: a new master key set in the panel locks the open vault
 *   and voids the extension's passkey bundle and PIN
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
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
import { FakeHomeAssistant, PANEL_TOKEN, TEST_USER } from './fake-ha.mjs';
import { unlockPanel } from './panel-frame';
import { submitSignIn } from './sign-in';

const REPO = resolve(import.meta.dirname, '..');
const EXTENSION_DIR = resolve(REPO, 'packages', 'extension');
const BUILD_DIR = resolve(EXTENSION_DIR, 'dist-e2e-m5');
const EXTENSION_ID = 'onfkapiodcjnciimcdbocncnjpalhgbb';
const MASTER = 'violet tractor quietly sings 7 tunes';
const NEW_MASTER = 'amber kettle softly hums 9 songs';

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
let context: BrowserContext;
let profile: string;
let options: Page;
let popup: Page;
let vaultId = '';

const extensionUrl = (path: string) => `chrome-extension://${EXTENSION_ID}/${path}`;
const frame = (page: Page): FrameLocator => page.frameLocator('ha-secure-keypass-panel iframe');

/** Asks the service worker, from an extension page (chrome.* APIs available). */
function ask<T>(message: Record<string, unknown>): Promise<T> {
  return popup.evaluate(
    (body) => chrome.runtime.sendMessage({ to: 'background', ...body }),
    message,
  );
}

async function engineUnlocked(): Promise<boolean> {
  const state = await ask<{ engine: { unlocked: boolean } | null }>({ kind: 'state' });
  return state.engine?.unlocked ?? false;
}

async function lockVault(): Promise<void> {
  await ask({ kind: 'vault.lock' });
  await expect.poll(engineUnlocked).toBe(false);
}

async function openPopup(): Promise<Page> {
  await popup.goto(extensionUrl('popup.html'));
  return popup;
}

async function unlockPopupWith(password: string): Promise<void> {
  await openPopup();
  await popup.locator('#master').fill(password);
  await popup.locator('#unlock').click();
  await expect(popup.locator('#search')).toBeVisible();
}

async function sessionKeys(): Promise<string[]> {
  return popup.evaluate(async () => Object.keys(await chrome.storage.session.get(null)));
}

async function seedVault(): Promise<string> {
  const db = kdbxweb.Kdbx.create(
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)),
    'M5',
  );
  db.setKdf(kdbxweb.Consts.KdfId.Argon2id);
  const params = db.header.kdfParameters!;
  params.set('M', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(1024 * 1024));
  params.set('I', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(1));
  params.set('P', kdbxweb.VarDictionary.ValueType.UInt32, 1);
  const entry = db.createEntry(db.getDefaultGroup());
  entry.fields.set('Title', 'Example Bank');
  entry.fields.set('URL', 'https://bank.example.com/');
  entry.fields.set('UserName', 'user@example.com');
  entry.fields.set('Password', kdbxweb.ProtectedValue.fromString('Bank-Pass-1'));
  const response = await fetch(`${fake.origin}/api/ha_secure_keypass/vaults`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${PANEL_TOKEN}`, 'X-HASKP-Label': 'M5' },
    body: new Uint8Array(await db.save()),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { vault_id: string }).vault_id;
}

/** A platform-like authenticator with PRF in `page` (kept across its navigations). */
async function addAuthenticator(page: Page) {
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  const authenticatorOptions = {
    protocol: 'ctap2',
    ctap2Version: 'ctap2_1',
    transport: 'internal',
    hasResidentKey: true,
    hasUserVerification: true,
    isUserVerified: true,
    hasPrf: true,
    automaticPresenceSimulation: true,
  };
  const { authenticatorId } = (await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: authenticatorOptions,
  } as never)) as { authenticatorId: string };
  return {
    credentials: async () =>
      (
        (await cdp.send('WebAuthn.getCredentials', { authenticatorId })) as {
          credentials: unknown[];
        }
      ).credentials,
  };
}

test.beforeAll(async () => {
  fake = await new FakeHomeAssistant().start();
  const env = {
    ...process.env,
    HASKP_EXT_OUT_DIR: 'dist-e2e-m5',
    HASKP_EXT_TEST_HOSTS: 'http://127.0.0.1/*',
  };
  const vite = resolve(REPO, 'node_modules', 'vite', 'bin', 'vite.js');
  execFileSync(process.execPath, [vite, 'build'], { cwd: EXTENSION_DIR, env, stdio: 'ignore' });
  profile = mkdtempSync(join(tmpdir(), 'haskp-e2e-m5-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: EXTENSION_CHANNEL,
    headless: true,
    locale: 'en-US',
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${BUILD_DIR}`, `--load-extension=${BUILD_DIR}`],
  });
  if (context.serviceWorkers().length === 0) await context.waitForEvent('serviceworker');
  options = await context.newPage();
  popup = await context.newPage();
  if (process.env.HASKP_E2E_DEBUG) {
    for (const [name, p] of Object.entries({ options, popup })) {
      p.on('console', (message) => console.log(`[${name}] ${message.type()}: ${message.text()}`));
    }
  }
  await options.goto(extensionUrl('options.html'));
});

test.afterAll(async () => {
  await context?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
  await fake?.stop().catch(() => undefined);
  rmSync(BUILD_DIR, { recursive: true, force: true });
});

test('setup: a seeded vault, signed in and unlocked', async () => {
  vaultId = await seedVault();
  await options.locator('#new-server').fill(fake.origin);
  await options.locator('#add-server').click();
  await expect(options.locator('#servers')).toContainText('Access allowed');
  const authWindow = context.waitForEvent('page');
  await options.locator('#login').click();
  const login = await authWindow;
  await login.waitForURL(/\/auth\/authorize\?/);
  await login.locator('input[name="username"]').fill(TEST_USER.username);
  await login.locator('input[name="password"]').fill(TEST_USER.password);
  await submitSignIn(login);
  await expect(options.locator('#signed-in')).toHaveText(`Signed in as ${TEST_USER.name}.`);
  await unlockPopupWith(MASTER);
});

test('session PIN: set in the options page, opens the popup, five wrong tries remove it', async () => {
  await options.reload();
  await expect(options.locator('#quick-section')).toBeVisible();
  await expect(options.locator('#quick-needs-unlock')).toHaveCount(0);
  await options.locator('#pin-new').fill('12');
  await options.locator('#pin-set').click();
  await expect(options.locator('#quick-section').getByRole('alert')).toContainText(
    'at least 4 characters',
  );
  await options.locator('#pin-new').fill('2468');
  await options.locator('#pin-set').click();
  await expect(options.locator('#pin-state')).toContainText('A PIN is set');
  await expectAccessible(options, 'options page, quick unlock');
  // Memory only: the session area, never the disk.
  expect(await sessionKeys()).toContain('pin');
  const local = await popup.evaluate(async () => JSON.stringify(await chrome.storage.local.get()));
  expect(local).not.toContain('"kind":"pin"');

  await lockVault();
  await openPopup();
  await expect(popup.locator('#pin-attempts')).toHaveText('Tries left: 5');
  await expectAccessible(popup, 'popup, PIN');
  await popup.locator('#pin').fill('2468');
  await popup.locator('#pin-unlock').click();
  await expect(popup.locator('#search')).toBeVisible();

  await lockVault();
  await openPopup();
  for (let left = 4; left >= 1; left--) {
    await popup.locator('#pin').fill('0000');
    await popup.locator('#pin-unlock').click();
    await expect(popup.getByRole('alert')).toContainText('Wrong PIN.');
    await expect(popup.locator('#pin-attempts')).toHaveText(`Tries left: ${left}`);
  }
  await popup.locator('#pin').fill('0000');
  await popup.locator('#pin-unlock').click();
  await expect(popup.getByRole('alert')).toContainText('Too many wrong PINs');
  await expect(popup.locator('#pin')).toHaveCount(0);
  await expect(popup.locator('#master')).toBeVisible();
  expect(await sessionKeys()).not.toContain('pin');
  expect(await engineUnlocked()).toBe(false);
  await unlockPopupWith(MASTER);
});

test('"lock all" missed while offline: the open vault locks when the browser is back', async () => {
  expect(await engineUnlocked()).toBe(true);
  fake.setClientOffline('extension', true);
  // The request goes by while this browser cannot hear it.
  fake.lockAll(TEST_USER.id, { notify: false });
  await popup.waitForTimeout(300);
  expect(await engineUnlocked()).toBe(true);
  fake.setClientOffline('extension', false);
  await expect.poll(engineUnlocked, { timeout: 15_000 }).toBe(false);
  // Unlocked after the request: the vault stays open.
  await unlockPopupWith(MASTER);
  await popup.waitForTimeout(1_500);
  expect(await engineUnlocked()).toBe(true);
});

test('session PIN: a "lock all" while the vault was locked makes it stop working', async () => {
  await options.reload();
  await options.locator('#pin-new').fill('2468');
  await options.locator('#pin-set').click();
  await expect(options.locator('#pin-state')).toContainText('A PIN is set');
  await lockVault();
  // Locked, so no event stream: the request is only counted.
  fake.lockAll(TEST_USER.id);
  await openPopup();
  await popup.locator('#pin').fill('2468');
  await popup.locator('#pin-unlock').click();
  await expect(popup.getByRole('alert')).toContainText('"Lock all" was used after the PIN was set');
  await expect(popup.locator('#pin')).toHaveCount(0);
  await expect(popup.locator('#master')).toBeVisible();
  expect(await sessionKeys()).not.toContain('pin');
  expect(await engineUnlocked()).toBe(false);
  await unlockPopupWith(MASTER);
});

test('passkey: registered in the options page, opens the vault in the quick unlock window', async () => {
  const authenticator = await addAuthenticator(options);
  await options.reload();
  // WebAuthn answers only the focused tab (as in a real browser).
  await options.bringToFront();
  await options.locator('#passkey-label').fill('Test key');
  await options.locator('#passkey-register').click();
  await expect(options.locator('#quick-section').getByRole('status')).toContainText(
    'Passkey registered.',
  );
  await expect(options.locator('#passkeys li')).toHaveCount(1);
  await expect(options.locator('#passkeys')).toContainText('Test key');
  expect(await authenticator.credentials()).toHaveLength(1);
  const listed = await ask<{ vaultId: string; label: string }[]>({ kind: 'quick.list' });
  expect(listed).toMatchObject([{ vaultId, label: 'Test key' }]);

  // The popup offers it and opens the quick unlock window for this vault.
  await lockVault();
  await openPopup();
  await expect(popup.locator('#passkey-unlock')).toBeVisible();
  await expectAccessible(popup, 'popup, passkey');
  const stubbed = await popup.evaluate(() => {
    const opened: string[] = [];
    (window as unknown as { opened: string[] }).opened = opened;
    const stub = async (data: { url?: string }) => {
      opened.push(String(data.url));
      return {};
    };
    Object.defineProperty(chrome.windows, 'create', { value: stub, configurable: true });
    return chrome.windows.create === (stub as unknown);
  });
  expect(stubbed).toBe(true);
  await popup.locator('#passkey-unlock').click();
  await expect
    .poll(() => popup.evaluate(() => (window as unknown as { opened: string[] }).opened))
    .toEqual([extensionUrl(`quick-unlock.html?vault=${vaultId}`)]);

  // That window asks the authenticator at once and opens the vault.
  await options.bringToFront();
  await options.goto(extensionUrl(`quick-unlock.html?vault=${vaultId}`));
  await expect(options.locator('#quick-done')).toBeVisible();
  await expectAccessible(options, 'quick unlock window');
  await expect.poll(engineUnlocked).toBe(true);
  await options.goto(extensionUrl('options.html'));
});

test('M5 acceptance: a new master key set in the panel voids the passkey and the PIN', async () => {
  await expect(options.locator('#passkeys li')).toHaveCount(1);
  await options.locator('#pin-new').fill('1357');
  await options.locator('#pin-set').click();
  await expect(options.locator('#pin-state')).toContainText('A PIN is set');
  expect(await engineUnlocked()).toBe(true);

  const panel = await context.newPage();
  await panel.goto(`${fake.origin}/panel/`);
  const f = frame(panel);
  await unlockPanel(f, MASTER);
  await f.locator('#menu-tools').click();
  await f.locator('#open-vault-settings').click();
  await f.locator('#vs-master').click();
  await f.locator('input[name="current-password"]').fill(MASTER);
  await f.locator('input[name="new-password"]').fill(NEW_MASTER);
  await f.locator('input[name="confirm-password"]').fill(NEW_MASTER);
  await f.locator('#change-master-key').click();
  await expect(f.locator('#vault-settings')).toContainText('Master key changed.');
  expect(fake.vaults.get(vaultId)!.meta.credentials_epoch).toBe(1);
  await panel.close();

  // The extension cannot open the new file with the old key: it locks, and
  // both quick unlock ways for this vault are gone.
  await expect.poll(engineUnlocked, { timeout: 30_000 }).toBe(false);
  await expect.poll(() => ask<unknown[]>({ kind: 'quick.list' })).toEqual([]);
  await expect.poll(sessionKeys).not.toContain('pin');
  await openPopup();
  await expect(popup.locator('#master')).toBeVisible();
  await expect(popup.locator('#pin')).toHaveCount(0);
  await expect(popup.locator('#passkey-unlock')).toHaveCount(0);
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  await expect(popup.getByRole('alert')).toBeVisible();
  await unlockPopupWith(NEW_MASTER);
  await options.reload();
  await expect(options.locator('#passkeys-none')).toBeVisible();
});
