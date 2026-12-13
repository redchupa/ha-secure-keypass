/**
 * Store images of the extension (scripts/make-store-images.mjs), made only
 * when HASKP_STORE_SCREENSHOTS names a folder; skipped otherwise.
 *
 * The README shots come from the e2e tests, where the test site is plain
 * HTTP on a random port, so the popup warns about the connection and every
 * address carries the port. Here the browser answers https://shop.example.com
 * itself (request routing, no server and no certificate), so the pictures
 * show what a user sees on an ordinary site. Synthetic data only.
 *
 *   HASKP_STORE_SCREENSHOTS=<folder> npx playwright test -c e2e/playwright.config.ts e2e/store-shots.spec.ts
 *
 * Writes extension-popup-store.png (380x420) and extension-menu-store.png
 * (640x420) into that folder.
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
  type Frame,
  type Page,
} from '@playwright/test';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';
import { EXTENSION_CHANNEL } from './browser-channel';
import { FakeHomeAssistant, PANEL_TOKEN, TEST_USER } from './fake-ha.mjs';
import { submitSignIn } from './sign-in';

const OUT = process.env.HASKP_STORE_SCREENSHOTS;
test.skip(!OUT, 'store images only: set HASKP_STORE_SCREENSHOTS to a folder');

const REPO = resolve(import.meta.dirname, '..');
const EXTENSION_DIR = resolve(REPO, 'packages', 'extension');
const BUILD_DIR = resolve(EXTENSION_DIR, 'dist-e2e-store');
const EXTENSION_ID = 'onfkapiodcjnciimcdbocncnjpalhgbb';
const MASTER = 'violet tractor quietly sings 7 tunes';
const SITE = 'https://shop.example.com';

const LOGIN_PAGE = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Shop — Sign in</title>
  <style>body{font:16px sans-serif;margin:40px} input{display:block;width:280px;height:32px;margin:8px 0}</style></head>
  <body><h1>Shop</h1>
  <form id="login" action="/session" method="post">
    <label>Email <input id="username" name="username" type="email" autocomplete="username"></label>
    <label>Password <input id="password" name="password" type="password" autocomplete="current-password"></label>
    <button id="submit" type="submit">Sign in</button>
  </form></body>
</html>`;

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

const extensionUrl = (path: string) => `chrome-extension://${EXTENSION_ID}/${path}`;

async function seedVault(): Promise<void> {
  const db = kdbxweb.Kdbx.create(
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)),
    'My vault',
  );
  db.setKdf(kdbxweb.Consts.KdfId.Argon2id);
  const params = db.header.kdfParameters!;
  params.set('M', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(1024 * 1024));
  params.set('I', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(1));
  params.set('P', kdbxweb.VarDictionary.ValueType.UInt32, 1);
  const add = (title: string, user: string, password: string) => {
    const entry = db.createEntry(db.getDefaultGroup());
    entry.fields.set('Title', title);
    entry.fields.set('URL', `${SITE}/login`);
    entry.fields.set('UserName', user);
    entry.fields.set('Password', kdbxweb.ProtectedValue.fromString(password));
  };
  add('Shop', 'user@example.com', 'Store-Shot-Pass-1');
  add('Shop (family)', 'family@example.com', 'Store-Shot-Pass-2');
  const data = await db.save();
  const response = await fetch(`${fake.origin}/api/ha_secure_keypass/vaults`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${PANEL_TOKEN}`, 'X-HASKP-Label': 'My vault' },
    body: new Uint8Array(data),
  });
  expect(response.status).toBe(201);
}

async function extensionFrame(target: Page, path: string): Promise<Frame> {
  let found: Frame | undefined;
  await expect
    .poll(() => (found = target.frames().find((frame) => frame.url().includes(path))) !== undefined)
    .toBe(true);
  return found!;
}

test.beforeAll(async () => {
  fake = await new FakeHomeAssistant().start();
  const env = {
    ...process.env,
    HASKP_EXT_OUT_DIR: 'dist-e2e-store',
    HASKP_EXT_TEST_HOSTS: `http://127.0.0.1/*,${SITE}/*`,
    HASKP_EXT_PAGE_HOSTS: `${SITE}/*`,
  };
  const vite = resolve(REPO, 'node_modules', 'vite', 'bin', 'vite.js');
  execFileSync(process.execPath, [vite, 'build'], { cwd: EXTENSION_DIR, env, stdio: 'ignore' });
  execFileSync(process.execPath, [vite, 'build', '-c', 'vite.content.config.ts'], {
    cwd: EXTENSION_DIR,
    env,
    stdio: 'ignore',
  });
  profile = mkdtempSync(join(tmpdir(), 'haskp-e2e-store-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: EXTENSION_CHANNEL,
    headless: true,
    locale: 'en-US',
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${BUILD_DIR}`, `--load-extension=${BUILD_DIR}`],
  });
  // The browser answers the site itself: no server, no port, no certificate.
  await context.route(`${SITE}/**`, (route) =>
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: LOGIN_PAGE }),
  );
  if (context.serviceWorkers().length === 0) await context.waitForEvent('serviceworker');
  options = await context.newPage();
  await options.goto(extensionUrl('options.html'));
});

test.afterAll(async () => {
  await context?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
  await fake?.stop().catch(() => undefined);
  rmSync(BUILD_DIR, { recursive: true, force: true });
});

test('store images: the popup and the page menu on an HTTPS site', async () => {
  await seedVault();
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

  const shop = await context.newPage();
  await shop.goto(`${SITE}/login`);
  const tabId = await options.evaluate(async (site) => {
    const [tab] = await chrome.tabs.query({ url: `${site}/*` });
    return tab!.id!;
  }, SITE);

  const popup = await context.newPage();
  await popup.setViewportSize({ width: 380, height: 420 });
  await popup.goto(extensionUrl(`popup.html?tab=${tabId}`));
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  const rows = popup.locator('#site-logins li');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Shop');
  await popup.screenshot({ path: resolve(OUT!, 'extension-popup-store.png') });
  await popup.close();

  await shop.bringToFront();
  await shop.reload();
  await shop.locator('#username').click();
  const menu = await extensionFrame(shop, '/menu.html');
  await expect(menu.locator('button.login')).toHaveCount(2);
  await expect(menu.locator('body')).toHaveAttribute('data-armed', '', { timeout: 5_000 });
  await shop.screenshot({
    path: resolve(OUT!, 'extension-menu-store.png'),
    clip: { x: 0, y: 0, width: 640, height: 420 },
  });
});
