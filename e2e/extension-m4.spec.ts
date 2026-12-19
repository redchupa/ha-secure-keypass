/**
 * Page integration e2e (M4 acceptance, PLAN.md §6 M4): the real extension
 * with tier 2 access to the test sites (TEST build), one fake Home Assistant
 * holding a seeded vault, and synthetic login pages (e2e/site-m4.mjs).
 *
 * - login types: single form, two-step, single-page app, shadow DOM,
 *   same-origin iframe
 * - a cross-origin iframe asks before filling (and matches the frame's site)
 * - clickjacking: a page that fades itself out or covers the menu gets no fill
 * - save banner after a real form post; update banner for a changed password
 * - generator in a sign-up form, one-time code field
 * - HTTP authentication window; popup one-time code, delete; a site rule;
 *   access confirmation remembered in KeePassXC's Allow list; automatic
 *   one-time code filling stays off until turned on (I10)
 * - the menu frame is as tall as its content, for one login or several
 *   (M7 follow-up); a menu that changes height arms again only once its
 *   frame has the new one, so tests wait for the content, then for `armed`
 *
 * Icons live in a closed shadow root that Playwright cannot query, so tests
 * click them at their drawn position (right edge of the field), as a user
 * does. The menu and banner are extension frames found in `page.frames()`.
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
  type Locator,
  type Page,
} from '@playwright/test';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';
import { generateTotp, parseTotpSettings } from '../packages/core/src/totp/index';
import { menuHeightEstimate } from '../packages/extension/src/shared/menu-frame';
import { expectAccessible } from './a11y';
import { EXTENSION_CHANNEL } from './browser-channel';
import { FakeHomeAssistant, PANEL_TOKEN, TEST_USER } from './fake-ha.mjs';
import { startSite } from './site-m4.mjs';
import { submitSignIn } from './sign-in';

const REPO = resolve(import.meta.dirname, '..');
const EXTENSION_DIR = resolve(REPO, 'packages', 'extension');
const BUILD_DIR = resolve(EXTENSION_DIR, 'dist-e2e-m4');
const EXTENSION_ID = 'onfkapiodcjnciimcdbocncnjpalhgbb';
const MASTER = 'violet tractor quietly sings 7 tunes';
const TOTP_URI = 'otpauth://totp/Shop:shop@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Shop';
const SHOP = { userName: 'shop@example.com', password: 'Shop-Pass-1-비밀' };
const SSO = { userName: 'sso@example.com', password: 'Sso-Pass-2' };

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
let page: Page;
let options: Page;
/** The menu frame's height with the two shop logins listed, and one login's row. */
let twoLogins = 0;
let loginRow = 0;

const extensionUrl = (path: string) => `chrome-extension://${EXTENSION_ID}/${path}`;

function inExtension<T>(fn: () => Promise<T>): Promise<T> {
  return options.evaluate(fn);
}

async function seedVault(): Promise<void> {
  const db = kdbxweb.Kdbx.create(
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)),
    'M4',
  );
  db.setKdf(kdbxweb.Consts.KdfId.Argon2id);
  const params = db.header.kdfParameters!;
  params.set('M', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(1024 * 1024));
  params.set('I', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(1));
  params.set('P', kdbxweb.VarDictionary.ValueType.UInt32, 1);
  const add = (title: string, url: string, user: string, password: string, otp?: string) => {
    const entry = db.createEntry(db.getDefaultGroup());
    entry.fields.set('Title', title);
    entry.fields.set('URL', url);
    entry.fields.set('UserName', user);
    entry.fields.set('Password', kdbxweb.ProtectedValue.fromString(password));
    if (otp) entry.fields.set('otp', kdbxweb.ProtectedValue.fromString(otp));
    return entry;
  };
  add('Shop vault login', `${site.origin}/`, SHOP.userName, SHOP.password, TOTP_URI);
  // KeePassXC entry options: not for HTTP authentication / only for it.
  add('Partner sign-in', `${site.partner}/`, SSO.userName, SSO.password).customData = new Map([
    ['BrowserNotHttpAuth', { value: 'true' }],
  ]);
  add('Router (HTTP auth)', `${site.partner}/basic`, 'admin', 'Router-Pass-3').customData = new Map(
    [['BrowserOnlyHttpAuth', { value: 'true' }]],
  );
  add('Old shop login', `${site.origin}/`, 'old@example.com', 'Old-Pass-0');
  const data = await db.save();
  const response = await fetch(`${fake.origin}/api/ha_secure_keypass/vaults`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${PANEL_TOKEN}`, 'X-HASKP-Label': 'M4' },
    body: new Uint8Array(data),
  });
  expect(response.status).toBe(201);
}

async function serverEntries(): Promise<
  Map<string, { user: string; password: string; access: string; inBin: boolean }>
> {
  const [vaultId] = fake.vaults.keys();
  const bytes = fake.vaultData(vaultId!)!;
  const db = await kdbxweb.Kdbx.load(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)),
  );
  const text = (value: unknown) =>
    typeof value === 'string'
      ? value
      : value instanceof kdbxweb.ProtectedValue
        ? value.getText()
        : '';
  const out = new Map<string, { user: string; password: string; access: string; inBin: boolean }>();
  const bin = db.meta.recycleBinUuid?.id;
  for (const entry of db.getDefaultGroup().allEntries()) {
    out.set(text(entry.fields.get('Title')), {
      user: text(entry.fields.get('UserName')),
      password: text(entry.fields.get('Password')),
      access: entry.customData?.get('KeePassXC-Browser Settings')?.value ?? '',
      inBin: entry.parentGroup?.uuid.id === bin,
    });
  }
  return out;
}

/** The extension frame whose path is `path` (menu or banner), once it exists. */
async function extensionFrame(target: Page, path: string): Promise<Frame> {
  let found: Frame | undefined;
  await expect
    .poll(
      () => (found = target.frames().find((frame) => frame.url().includes(path))) !== undefined,
      {
        timeout: 10_000,
      },
    )
    .toBe(true);
  return found!;
}

/** Waits until the page's extension frame is gone (menu closed after filling). */
async function noFrame(target: Page, path: string): Promise<void> {
  await expect.poll(() => target.frames().some((frame) => frame.url().includes(path))).toBe(false);
}

async function armed(frame: Frame): Promise<void> {
  await expect(frame.locator('body')).toHaveAttribute('data-armed', '', { timeout: 5_000 });
}

/**
 * The menu frame's height once it fits the menu: the menu fills its frame
 * exactly, with nothing below it and nothing scrolled out of sight.
 */
async function fittedMenuHeight(menu: Frame): Promise<number> {
  let height = 0;
  await expect
    .poll(
      async () => {
        const size = await menu.evaluate(() => {
          const app = document.querySelector('haskp-menu')!;
          const main = app.shadowRoot!.querySelector('main')!;
          return {
            frame: innerHeight,
            menu: app.getBoundingClientRect().height,
            hidden: main.scrollHeight - main.clientHeight,
          };
        });
        height = size.frame;
        return Math.abs(size.frame - size.menu) <= 1 && size.hidden <= 0;
      },
      { timeout: 5_000 },
    )
    .toBe(true);
  return height;
}

const menuIsOpen = async (): Promise<boolean> =>
  page.frames().some((frame) => frame.url().includes('/menu.html'));

/**
 * Clicks the icon drawn at the right edge of a field (closed shadow root)
 * until what it opens is there (by default its menu): the page script draws
 * icons a moment after the page changes, like a user who clicks once the
 * icon is there.
 */
async function clickIcon(
  field: Locator,
  opened: () => Promise<boolean> = menuIsOpen,
): Promise<void> {
  await expect(field).toBeVisible();
  await noFrame(page, '/menu.html');
  for (let attempt = 0; attempt < 20; attempt++) {
    const box = (await field.boundingBox())!;
    const size = Math.max(14, Math.min(22, box.height - 8));
    await page.mouse.click(box.x + box.width - size / 2 - 8, box.y + box.height / 2);
    const done = await expect
      .poll(opened, { timeout: 500 })
      .toBe(true)
      .then(
        () => true,
        () => false,
      );
    if (done) return;
  }
  throw new Error('the field icon did not open what it should');
}

async function setSettings(patch: Record<string, unknown>): Promise<void> {
  await options.evaluate(async (values) => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...(settings as object), ...values } });
  }, patch);
}

async function pickFirstLogin(target: Page): Promise<Frame> {
  const menu = await extensionFrame(target, '/menu.html');
  const first = menu.locator('button.login').first();
  // The list first: a frame that takes a new height for it arms again later.
  await expect(first).toBeVisible();
  await armed(menu);
  await first.click();
  return menu;
}

test.beforeAll(async () => {
  fake = await new FakeHomeAssistant().start();
  site = await startSite();
  const env = {
    ...process.env,
    HASKP_EXT_OUT_DIR: 'dist-e2e-m4',
    HASKP_EXT_TEST_HOSTS: 'http://127.0.0.1/*,http://shop.example.com/*,http://login.example.net/*',
    HASKP_EXT_PAGE_HOSTS: 'http://shop.example.com/*,http://login.example.net/*',
    HASKP_EXT_TEST_PERMISSIONS: 'webRequest,webRequestAuthProvider',
  };
  const vite = resolve(REPO, 'node_modules', 'vite', 'bin', 'vite.js');
  execFileSync(process.execPath, [vite, 'build'], { cwd: EXTENSION_DIR, env, stdio: 'ignore' });
  execFileSync(process.execPath, [vite, 'build', '-c', 'vite.content.config.ts'], {
    cwd: EXTENSION_DIR,
    env,
    stdio: 'ignore',
  });
  profile = mkdtempSync(join(tmpdir(), 'haskp-e2e-m4-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: EXTENSION_CHANNEL,
    headless: true,
    locale: 'en-US',
    viewport: { width: 1280, height: 900 },
    args: [
      `--disable-extensions-except=${BUILD_DIR}`,
      `--load-extension=${BUILD_DIR}`,
      '--host-resolver-rules=MAP shop.example.com 127.0.0.1, MAP login.example.net 127.0.0.1',
    ],
  });
  if (context.serviceWorkers().length === 0) await context.waitForEvent('serviceworker');
  options = await context.newPage();
  page = await context.newPage();
  if (process.env.HASKP_E2E_DEBUG) {
    for (const [name, p] of Object.entries({ page, options })) {
      p.on('console', (message) => console.log(`[${name}] ${message.type()}: ${message.text()}`));
    }
  }
  await options.goto(extensionUrl('options.html'));
});

test.afterAll(async () => {
  await context?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
  await fake?.stop().catch(() => undefined);
  await site?.close();
  rmSync(BUILD_DIR, { recursive: true, force: true });
});

test('setup: a seeded vault, signed in, unlocked, page integration on', async () => {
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
  // Tier 2 is on in this build: the options page says so.
  await expect(options.locator('#pages-state')).toHaveText('On');

  const popup = await context.newPage();
  await popup.goto(extensionUrl('popup.html'));
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  await expect(popup.locator('#search')).toBeVisible();
  await popup.close();
});

test('single form: clicking the username field opens the menu and fills both fields', async () => {
  await page.goto(`${site.origin}/login`);
  await page.locator('#username').click();
  const menu = await extensionFrame(page, '/menu.html');
  await expect(menu.locator('button.login')).toHaveCount(2);
  await expect(menu.locator('button.login').first()).toContainText('Shop vault login');
  // The frame is as tall as the two logins, not a fixed 300 px.
  twoLogins = await fittedMenuHeight(menu);
  loginRow = Math.round((await menu.locator('ul li').first().boundingBox())!.height);
  expect(twoLogins).toBeLessThan(300);
  // The page has no way to see the list: it lives in the extension's frame.
  expect(await page.content()).not.toContain('Shop vault login');
  await expectAccessible(menu, 'account menu');
  if (process.env.HASKP_SCREENSHOTS) {
    // README screenshot: the account menu under the page's username field.
    await page.screenshot({
      path: resolve(process.env.HASKP_SCREENSHOTS, 'extension-menu.png'),
      clip: { x: 0, y: 0, width: 640, height: 420 },
    });
  }
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectAccessible(menu, 'account menu (dark)');
  await page.emulateMedia({ colorScheme: null });
  await pickFirstLogin(page);
  await expect(page.locator('#username')).toHaveValue(SHOP.userName);
  await expect(page.locator('#password')).toHaveValue(SHOP.password);
  await noFrame(page, '/menu.html');
});

test('two-step login: the username step, then the password step via its icon', async () => {
  await page.goto(`${site.origin}/two-step`);
  await page.locator('#username').click();
  await pickFirstLogin(page);
  await expect(page.locator('#username')).toHaveValue(SHOP.userName);
  await page.locator('#next').click();
  await clickIcon(page.locator('#password'));
  await pickFirstLogin(page);
  await expect(page.locator('#password')).toHaveValue(SHOP.password);
});

test('single-page app: a form added later is found', async () => {
  await page.goto(`${site.origin}/spa`);
  await expect(page.locator('#username')).toBeVisible();
  await page.locator('#username').click();
  await pickFirstLogin(page);
  await expect(page.locator('#password')).toHaveValue(SHOP.password);
});

test('shadow DOM: fields in an open shadow root', async () => {
  await page.goto(`${site.origin}/shadow`);
  const user = page.locator('login-box #username');
  await user.click();
  await pickFirstLogin(page);
  await expect(user).toHaveValue(SHOP.userName);
  await expect(page.locator('login-box #password')).toHaveValue(SHOP.password);
});

test('same-origin iframe: filled without asking', async () => {
  await page.goto(`${site.origin}/iframe-same`);
  const inner = page.frameLocator('#inner');
  await inner.locator('#username').click();
  const menu = await extensionFrame(page, '/menu.html');
  await expect(menu.locator('button.login').first()).toBeVisible();
  await armed(menu);
  await expect(menu.locator('#confirm-frame')).toHaveCount(0);
  await menu.locator('button.login').first().click();
  await expect(inner.locator('#password')).toHaveValue(SHOP.password);
});

test("cross-origin iframe: the partner site's login, after confirming the frame", async () => {
  await page.goto(`${site.origin}/iframe-cross`);
  const sso = page.frameLocator('#sso');
  await sso.locator('#username').click();
  const menu = await extensionFrame(page, '/menu.html');
  // Matched against the frame's own address, not the page's.
  await expect(menu.locator('button.login')).toHaveCount(1);
  await expect(menu.locator('button.login')).toContainText('Partner sign-in');
  await expect(menu.getByText(/belongs to/)).toBeVisible();
  // One login and the notice: the frame grew to fit both (inside the
  // partner's 260 px frame) and the menu arms once it has.
  await fittedMenuHeight(menu);
  await armed(menu);
  await menu.locator('button.login').first().click();
  await expect(menu.locator('#confirm-frame')).toBeVisible();
  await expect(sso.locator('#username')).toHaveValue('');
  // The question has its own height, and arms again once the frame has it.
  await fittedMenuHeight(menu);
  await armed(menu);
  await menu.locator('#confirm-frame button.primary').click();
  await expect(sso.locator('#username')).toHaveValue(SSO.userName);
  await expect(sso.locator('#password')).toHaveValue(SSO.password);
});

for (const trick of ['opacity', 'overlay'] as const) {
  test(`clickjacking (${trick}): a hidden or covered menu does not fill`, async () => {
    await page.goto(`${site.origin}/clickjack-${trick}`);
    await page.locator('#username').click();
    const menu = await extensionFrame(page, '/menu.html');
    // Give the visibility check time to arm if it were going to.
    await page.waitForTimeout(1200);
    await expect(menu.locator('body')).not.toHaveAttribute('data-armed', '');
    await menu.locator('button.login').first().click({ force: true });
    await expect(menu.getByRole('alert')).toContainText('covered or made transparent');
    await expect(page.locator('#username')).toHaveValue('');
    await expect(page.locator('#password')).toHaveValue('');
  });
}

test('save banner: a new login sent by the page is offered and saved', async () => {
  await page.goto(`${site.origin}/login`);
  await page.locator('#username').fill('new-user@example.com');
  await page.locator('#password').fill('Brand-New-Pass-9');
  await page.locator('#submit').click();
  await page.waitForURL(/\/welcome$/);
  const banner = await extensionFrame(page, '/banner.html');
  await expect(banner.getByText('new-user@example.com')).toBeVisible();
  await expectAccessible(banner, 'save banner');
  await armed(banner);
  await banner.locator('#banner-save').click();
  await noFrame(page, '/banner.html');
  await expect
    .poll(async () => (await serverEntries()).get('shop.example.com')?.user, { timeout: 15_000 })
    .toBe('new-user@example.com');
  expect((await serverEntries()).get('shop.example.com')?.password).toBe('Brand-New-Pass-9');
});

test('update banner: a changed password for a saved login', async () => {
  await page.goto(`${site.origin}/login`);
  await page.locator('#username').fill(SHOP.userName);
  await page.locator('#password').fill('Changed-Pass-2');
  await page.locator('#submit').click();
  await page.waitForURL(/\/welcome$/);
  const banner = await extensionFrame(page, '/banner.html');
  await expect(banner.locator('#banner-update')).toBeVisible();
  await armed(banner);
  await banner.locator('#banner-update').click();
  await expect
    .poll(async () => (await serverEntries()).get('Shop vault login')?.password, {
      timeout: 15_000,
    })
    .toBe('Changed-Pass-2');
  // The same login sent again offers nothing.
  await page.goto(`${site.origin}/login`);
  await page.locator('#username').fill(SHOP.userName);
  await page.locator('#password').fill('Changed-Pass-2');
  await page.locator('#submit').click();
  await page.waitForURL(/\/welcome$/);
  await page.waitForTimeout(800);
  expect(page.frames().some((frame) => frame.url().includes('/banner.html'))).toBe(false);
});

test('generator: a sign-up form gets the same new password twice', async () => {
  await inExtension(async () => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({
      settings: { ...(settings as object), usePasswordGeneratorIcons: true },
    });
  });
  await page.goto(`${site.origin}/signup`);
  await clickIcon(page.locator('#confirm-password'));
  const menu = await extensionFrame(page, '/menu.html');
  await expect(menu.locator('#generated')).toBeVisible();
  await fittedMenuHeight(menu);
  await armed(menu);
  const generated = (await menu.locator('#generated').textContent())?.trim() ?? '';
  expect(generated.length).toBeGreaterThanOrEqual(16);
  await expectAccessible(menu, 'page generator');
  await menu.locator('button.primary').click();
  await expect(page.locator('#new-password')).toHaveValue(generated);
  await expect(page.locator('#confirm-password')).toHaveValue(generated);
});

test('one-time code: the TOTP icon fills the current code', async () => {
  await page.goto(`${site.origin}/otp`);
  await clickIcon(page.locator('#otp'));
  const menu = await extensionFrame(page, '/menu.html');
  // One login has a one-time code: the frame is one row shorter than for two.
  await expect(menu.locator('button.login')).toHaveCount(1);
  expect(loginRow).toBeGreaterThan(0);
  expect(await fittedMenuHeight(menu)).toBe(twoLogins - loginRow);
  await pickFirstLogin(page);
  const settings = parseTotpSettings(TOTP_URI)!;
  const now = Math.floor(Date.now() / 1000);
  const expected = [
    await generateTotp(settings, now),
    await generateTotp(settings, now - settings.period),
  ];
  await expect.poll(() => page.locator('#otp').inputValue()).toMatch(/^\d{6}$/);
  expect(expected).toContain(await page.locator('#otp').inputValue());
});

test('HTTP authentication: the window offers the login marked for it', async () => {
  await setSettings({ httpAuth: true });
  const prompt = context.waitForEvent('page', (p) => p.url().includes('/httpauth.html'));
  const navigation = page.goto(`${site.partner}/basic`);
  const auth = await prompt;
  // "Only HTTP auth" counts here; the partner login is marked "not HTTP auth".
  await expect(auth.locator('li button')).toHaveCount(1);
  await auth.getByText('Router (HTTP auth)').click();
  await navigation;
  await expect(page.locator('#router')).toHaveText('Router admin');
});

test('popup: one-time code shown and filled, a login moved to the recycle bin', async () => {
  await page.goto(`${site.origin}/otp`);
  const tabId = await options.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'http://shop.example.com/*' });
    return tab!.id!;
  });
  const popup = await context.newPage();
  await popup.goto(extensionUrl(`popup.html?tab=${tabId}`));
  const shop = popup.locator('#site-logins li').filter({ hasText: 'Shop vault login' });
  await shop.getByRole('button', { name: 'Details' }).click();
  await expect(popup.locator('#detail-totp-code')).toHaveText(/^\d{6}$/);
  await popup.locator('#fill-totp').click();
  await expect(page.locator('#otp')).toHaveValue(/^\d{6}$/);

  await popup.goto(extensionUrl(`popup.html?tab=${tabId}`));
  const old = popup.locator('#site-logins li').filter({ hasText: 'Old shop login' });
  await old.getByRole('button', { name: 'Details' }).click();
  popup.once('dialog', (dialog) => void dialog.accept());
  await popup.locator('#delete').click();
  await expect(popup.locator('#site-logins li').filter({ hasText: 'Old shop login' })).toHaveCount(
    0,
  );
  await expect
    .poll(async () => (await serverEntries()).get('Old shop login')?.inBin, { timeout: 15_000 })
    .toBe(true);
  await popup.close();
});

test('site rule: an ignored page gets no icons or menu', async () => {
  await setSettings({
    sitePreferences: [
      {
        url: 'http://shop.example.com/login',
        ignore: 'normal',
        usernameOnly: false,
        improvedFieldDetection: false,
        allowIframes: false,
      },
    ],
  });
  await page.goto(`${site.origin}/login`);
  await page.locator('#username').click();
  await page.waitForTimeout(1000);
  expect(page.frames().some((frame) => frame.url().includes('/menu.html'))).toBe(false);
  expect(await page.locator('haskp-ui').count()).toBe(0);
  await setSettings({ sitePreferences: [] });
});

test('access confirmation: asked once, "Always allow" kept in KeePassXC\'s Allow list', async () => {
  await setSettings({ accessConfirmation: true });
  await page.goto(`${site.origin}/login`);
  await page.locator('#username').click();
  const menu = await extensionFrame(page, '/menu.html');
  const shop = menu.locator('button.login').filter({ hasText: 'Shop vault login' });
  await expect(shop).toBeVisible();
  await armed(menu);
  await shop.click();
  await expect(menu.locator('#confirm-access')).toBeVisible();
  // The question takes the full height whatever the login's title (the page
  // can measure the frame) and arms again once the frame has it.
  await expect.poll(() => menu.evaluate(() => innerHeight)).toBe(300);
  await armed(menu);
  await menu.locator('#confirm-access button.primary').click();
  await expect(page.locator('#username')).toHaveValue(SHOP.userName);
  await expect
    .poll(async () => (await serverEntries()).get('Shop vault login')?.access, { timeout: 15_000 })
    .toBe('{"Allow":["shop.example.com"],"Deny":[],"Realm":""}');

  // Remembered: no question the second time.
  await page.goto(`${site.origin}/login`);
  await page.locator('#username').click();
  const again = await extensionFrame(page, '/menu.html');
  const remembered = again.locator('button.login').filter({ hasText: 'Shop vault login' });
  await expect(remembered).toBeVisible();
  await armed(again);
  await remembered.click();
  await expect(page.locator('#username')).toHaveValue(SHOP.userName);
  await setSettings({ accessConfirmation: false });
});

test('automatic one-time code: off by default (I10), fills once turned on', async () => {
  await page.goto(`${site.origin}/otp`);
  await page.waitForTimeout(1000);
  await expect(page.locator('#otp')).toHaveValue('');
  await setSettings({ autoFillSingleTotp: true });
  await page.goto(`${site.origin}/otp`);
  await expect(page.locator('#otp')).toHaveValue(/^\d{6}$/);
  await setSettings({ autoFillSingleTotp: false });
});

test('locked: no menu over the form; the field icon opens the toolbar popup to unlock', async () => {
  const ask = <T>(message: Record<string, unknown>): Promise<T> =>
    options.evaluate((body) => chrome.runtime.sendMessage({ to: 'background', ...body }), message);
  const unlocked = async () =>
    (await ask<{ engine: { unlocked: boolean } | null }>({ kind: 'state' })).engine?.unlocked ??
    false;
  const popups = () =>
    options.evaluate(
      async () => (await chrome.runtime.getContexts({ contextTypes: ['POPUP'] })).length,
    );
  const popupOpen = async () => (await popups()) === 1;
  await ask({ kind: 'vault.lock' });
  await expect.poll(unlocked).toBe(false);

  // Clicking the username field or pressing ↓ in it shows nothing over the
  // form: the user can sign in by hand.
  await page.goto(`${site.origin}/login`);
  await page.locator('#username').click();
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(1000);
  expect(await menuIsOpen()).toBe(false);
  await page.locator('#username').pressSequentially('someone');
  await page.keyboard.press('Tab');
  await page.keyboard.type('by hand');
  await expect(page.locator('#password')).toHaveValue('by hand');
  expect(await menuIsOpen()).toBe(false);

  // The field's icon opens the toolbar popup at its unlock screen, no menu.
  await page.goto(`${site.origin}/login`);
  await clickIcon(page.locator('#username'), popupOpen);
  expect(await menuIsOpen()).toBe(false);
  await expect
    .poll(() =>
      options.evaluate(() =>
        chrome.extension
          .getViews({ type: 'popup' })
          .some((view) =>
            Boolean(
              view.document.querySelector('haskp-popup')?.shadowRoot?.querySelector('#master'),
            ),
          ),
      ),
    )
    .toBe(true);
  await options.evaluate(() => {
    for (const view of chrome.extension.getViews({ type: 'popup' })) view.close();
  });
  await expect.poll(popups).toBe(0);

  // Chrome before 127 opens the popup only for extensions installed by
  // policy: then the icon opens the locked menu, which says where the
  // toolbar button is.
  const [worker] = context.serviceWorkers();
  await worker!.evaluate(() => {
    const action = chrome.action as unknown as Record<string, unknown>;
    action.haskpOpenPopup = action.openPopup;
    Object.defineProperty(action, 'openPopup', {
      configurable: true,
      writable: true,
      value: () => Promise.reject(new Error('refused')),
    });
  });
  try {
    await page.goto(`${site.origin}/login`);
    await clickIcon(page.locator('#username'));
    const menu = await extensionFrame(page, '/menu.html');
    await expect(menu.locator('.empty')).toHaveText('The vault is locked.');
    await expect(menu.locator('#unlock')).toHaveText('Unlock');
    // The frame opened at the locked menu's height: no resize, so no wait
    // before the button takes a click.
    expect(await fittedMenuHeight(menu)).toBe(menuHeightEstimate('login', 'locked', 0));
    await expectAccessible(menu, 'account menu (locked)');
    await armed(menu);
    await menu.locator('#unlock').click();
    await expect(menu.locator('.empty')).toHaveText(
      'The vault is locked. Click the KeyPass button in the toolbar to unlock.',
    );
    await expect(menu.locator('#unlock')).toHaveCount(0);
    expect(await popups()).toBe(0);
  } finally {
    await worker!.evaluate(() => {
      const action = chrome.action as unknown as Record<string, unknown>;
      Object.defineProperty(action, 'openPopup', {
        configurable: true,
        writable: true,
        value: action.haskpOpenPopup,
      });
    });
  }

  // Unlocked again for any test after this one.
  const popup = await context.newPage();
  await popup.goto(extensionUrl('popup.html'));
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  await expect(popup.locator('#search')).toBeVisible();
  await popup.close();
  expect(await unlocked()).toBe(true);
});

test('the menu gets out of the way: typing in its field or moving on closes it', async () => {
  await page.goto(`${site.origin}/login`);
  await page.locator('#username').click();
  await extensionFrame(page, '/menu.html');
  // Typing a different user name by hand.
  await page.keyboard.type('x');
  await noFrame(page, '/menu.html');
  await expect(page.locator('#username')).toHaveValue('x');

  await page.goto(`${site.origin}/login`);
  await page.locator('#username').click();
  await extensionFrame(page, '/menu.html');
  // Tab to the password field: the menu would cover it.
  await page.keyboard.press('Tab');
  await noFrame(page, '/menu.html');
  await expect(page.locator('#password')).toBeFocused();
});
