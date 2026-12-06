/**
 * Firefox e2e (M10, PLAN.md §6 "Firefox·Edge 포팅"): the Firefox build of the
 * extension (Manifest V2, persistent background page with the engine in a
 * frame, build/firefox.mjs) in Firefox, against the fake Home Assistant.
 *
 * Playwright cannot load extensions into Firefox, so these tests drive the
 * browser over WebDriver BiDi themselves (e2e/firefox/bidi.ts, no new
 * package) in the Firefox build Playwright downloads
 * (`npx playwright install firefox`). Run with
 * `npx playwright test -c e2e/playwright.firefox.config.ts`.
 *
 * Checks: the Manifest V2 build starts (background page, engine frame, the
 * `chrome` names on Firefox's `browser`); the options page shows no page
 * integration, HTTP authentication, passkeys or screen-lock option; sign-in
 * with Home Assistant through Firefox's identity window (client id on
 * extensions.allizom.org) registers a Firefox device; the popup unlocks the
 * vault and fills the page's login (only the page's own visible fields, I3)
 * and a card into a checkout page; a copied password is cleared from the
 * clipboard; a login typed on a page is saved from the popup and uploaded;
 * revoking the browser in Home Assistant locks the open vault.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, firefox as playwrightFirefox, test } from '@playwright/test';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';
import { GECKO_ID } from '../packages/extension/build/firefox.mjs';
import { FakeHomeAssistant, TEST_USER } from './fake-ha.mjs';
import { Firefox } from './firefox/bidi';
import { startSite } from './site.mjs';

const REPO = resolve(import.meta.dirname, '..');
const EXTENSION_DIR = resolve(REPO, 'packages', 'extension');
const BUILD_DIR = resolve(EXTENSION_DIR, 'dist-e2e-firefox');
const UUID = randomUUID();
const MASTER = 'copper lantern drifts 9 calm miles';
const VAULT_ID = randomBytes(16).toString('hex');
const SHOP = { userName: 'user@example.com', password: 'Shop-Pass-Firefox-1' };
const TYPED = { userName: 'typed@example.com', password: 'Typed-Pass-Firefox-2' };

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
let browser: Firefox;
/** BiDi context of the options page (also used to call extension APIs). */
let options = '';
let popup = '';
let shopTab = -1;
let shop = '';

const extensionUrl = (path: string) => `moz-extension://${UUID}/${path}`;

// ---------------------------------------------------------------- helpers

/** Asks the background page, as the popup does. */
function ask<T>(request: object): Promise<T> {
  return browser.call<T>(
    options,
    (_deep, message) => chrome.runtime.sendMessage({ to: 'background', ...message }),
    request,
  );
}

/** Opens a web page in a new tab (through the extension); its tab id and BiDi context. */
async function openTab(url: string): Promise<{ tabId: number; context: string }> {
  const tabId = await browser.call<number>(
    options,
    async (_deep, address) => (await chrome.tabs.create({ url: address, active: false })).id,
    url,
  );
  const context = await browser.waitForContext((address) => address === url);
  await browser.waitFor(context, () => document.readyState === 'complete', [], 20_000, 'load');
  return { tabId, context };
}

/** The popup for a tab, opened (or reloaded) in its own tab. */
async function openPopup(tabId: number): Promise<void> {
  const url = extensionUrl(`popup.html?tab=${tabId}`);
  if (popup) await browser.navigate(popup, url);
  else {
    await browser.call(options, (_deep, address) => chrome.tabs.create({ url: address }), url);
    popup = await browser.waitForContext((address) => address === url);
  }
  await browser.waitFor(popup, (deep) => deep('#master') ?? deep('#search'), [], 20_000, 'popup');
}

function click(context: string, selector: string): Promise<void> {
  return browser.call(
    context,
    (deep, query) => {
      const element = deep(query) as HTMLElement | null;
      if (!element) throw new Error(`no ${query}`);
      element.click();
    },
    selector,
  );
}

function fill(context: string, selector: string, value: string): Promise<void> {
  return browser.call(
    context,
    (deep, query, text) => {
      const element = deep(query) as HTMLInputElement | null;
      if (!element) throw new Error(`no ${query}`);
      element.focus();
      element.value = text;
      element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      element.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    },
    selector,
    value,
  );
}

function valuesOf(context: string, ids: string[]): Promise<Record<string, string>> {
  return browser.call(
    context,
    (_deep, names: string[]) =>
      Object.fromEntries(
        names.map((id) => [id, (document.getElementById(id) as HTMLInputElement).value]),
      ),
    ids,
  );
}

async function serverVault(): Promise<kdbxweb.Kdbx> {
  const data = fake.vaultData(VAULT_ID)!;
  return kdbxweb.Kdbx.load(
    data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer,
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)),
  );
}

async function seed(): Promise<void> {
  const db = kdbxweb.Kdbx.create(
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)),
    'Personal',
  );
  db.setKdf(kdbxweb.Consts.KdfId.Argon2id);
  const params = db.header.kdfParameters!;
  params.set('M', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(1024 * 1024));
  params.set('I', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(1));
  params.set('P', kdbxweb.VarDictionary.ValueType.UInt32, 1);
  const login = db.createEntry(db.getDefaultGroup());
  login.fields.set('Title', 'Example Shop');
  login.fields.set('URL', `${site.origin}/login`);
  login.fields.set('UserName', SHOP.userName);
  login.fields.set('Password', kdbxweb.ProtectedValue.fromString(SHOP.password));
  const card = db.createEntry(db.getDefaultGroup());
  card.fields.set('Title', 'Everyday card');
  card.customData = new Map([['HASKP_TYPE', { value: 'card' }]]);
  card.fields.set('card_cardholderName', 'Alex Example');
  card.fields.set('card_number', kdbxweb.ProtectedValue.fromString('4111111111111111'));
  card.fields.set('card_expMonth', '09');
  card.fields.set('card_expYear', '2031');
  card.fields.set('card_code', kdbxweb.ProtectedValue.fromString('123'));
  card.fields.set('card_brand', 'Visa');
  fake.addVault({ vaultId: VAULT_ID, label: 'Personal', data: await db.save() });
}

// ------------------------------------------------------------------ setup

test.beforeAll(async () => {
  fake = await new FakeHomeAssistant().start();
  site = await startSite();
  await seed();
  execFileSync(process.execPath, [resolve(EXTENSION_DIR, 'build', 'build-firefox.mjs')], {
    cwd: EXTENSION_DIR,
    env: {
      ...process.env,
      HASKP_EXT_OUT_DIR: 'dist-e2e-firefox',
      HASKP_EXT_TEST_HOSTS: 'http://127.0.0.1/*,http://localhost/*,http://shop.example.com/*',
      // Lets the test read the clipboard to check that a copy is cleared.
      HASKP_EXT_TEST_PERMISSIONS: 'clipboardRead',
    },
    stdio: 'ignore',
  });
  browser = await Firefox.launch({
    executable: process.env.HASKP_FIREFOX ?? playwrightFirefox.executablePath(),
    prefs: {
      'extensions.webextensions.uuids': JSON.stringify({ [GECKO_ID]: UUID }),
      // The test site's names, like Chromium's --host-resolver-rules.
      'network.dns.localDomains': 'shop.example.com,ads.example.net',
    },
  });
  // The add-on opens no page in a test build; the first tab shows the options.
  const [first] = await browser.tabs();
  await browser.install(BUILD_DIR);
  options = first!.context;
  await browser.navigate(options, extensionUrl('options.html'));
  await browser.waitFor(options, (deep) => deep('#new-server'), [], 30_000, 'options page');
});

// A failure leaves what each page showed, Firefox's output and the fake's log.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  const dir = testInfo.outputPath('firefox');
  mkdirSync(dir, { recursive: true });
  const pages: string[] = [];
  for (const item of await browser.contexts().catch(() => [])) {
    const text = await browser.text(item.context).catch((error: Error) => `(${error.message})`);
    pages.push(`## ${item.url}\n${text.slice(0, 4000)}`);
  }
  writeFileSync(resolve(dir, 'pages.txt'), pages.join('\n\n'));
  writeFileSync(resolve(dir, 'firefox.log'), browser.log.slice(-20_000));
  writeFileSync(resolve(dir, 'fake-ha.log'), (fake?.recent ?? []).join('\n'));
});

test.afterAll(async () => {
  await browser?.close();
  await fake?.stop().catch(() => undefined);
  await site?.close().catch(() => undefined);
  rmSync(BUILD_DIR, { recursive: true, force: true });
});

// ------------------------------------------------------------------ tests

test('the Manifest V2 build starts: background page, engine frame, chrome names on browser', async () => {
  const facts = await browser.call<{ version: number; badge: string; frames: number }>(
    options,
    async () => ({
      version: chrome.runtime.getManifest().manifest_version,
      badge: await chrome.action.getBadgeText({}),
      frames: (await chrome.runtime.getBackgroundPage())?.frames.length ?? -1,
    }),
  );
  expect(facts).toEqual({ version: 2, badge: '!', frames: 1 });
  const state = await ask<{ status: string; engine: { unlocked: boolean } | null }>({
    kind: 'state',
  });
  expect(state.status).toBe('not_configured');
  // The engine frame answers (Chrome: "not running" is null; Firefox: always there).
  expect(state.engine?.unlocked).toBe(false);
});

test('the options page offers nothing Firefox cannot do', async () => {
  const shown = await browser.call<Record<string, boolean>>(options, (deep) => ({
    notice: Boolean(deep('#firefox-pages')),
    pages: Boolean(deep('#pages-enable')),
    httpAuth: Boolean(deep('#opt-httpAuth')),
    passkeys: Boolean(deep('#passkeys-heading')),
    screenLock: Boolean(deep('#lock-on-screen')),
  }));
  expect(shown).toEqual({
    notice: true,
    pages: false,
    httpAuth: false,
    passkeys: false,
    screenLock: false,
  });
});

test('signs in with Home Assistant through the Firefox identity window', async () => {
  // Firefox lets an extension ask for access only during the user's own input,
  // which WebDriver cannot give an extension page. The test build has the
  // access already; the server goes in through the options page's own message.
  await ask({ kind: 'settings.save', patch: { servers: [fake.origin] } });
  await browser.navigate(options, extensionUrl('options.html'));
  await browser.waitFor(
    options,
    (deep) => deep('#servers')?.textContent?.includes('Access allowed'),
    [],
    20_000,
    'server added',
  );
  await click(options, '#login');
  const login = await browser.waitForContext((url) => url.includes('/auth/authorize?'));
  await browser.waitFor(login, () => document.querySelector('input[name="username"]'));
  await browser.call(
    login,
    (_deep, user, password) => {
      (document.querySelector('input[name="username"]') as HTMLInputElement).value = user;
      (document.querySelector('input[name="password"]') as HTMLInputElement).value = password;
      (document.querySelector('form') as HTMLFormElement).submit();
    },
    TEST_USER.username,
    TEST_USER.password,
  );
  await browser.waitFor(
    options,
    (deep, name) => deep('#signed-in')?.textContent?.trim() === `Signed in as ${name}.`,
    [TEST_USER.name],
    30_000,
    'signed in',
  );
  const [device] = fake.devicesOf(TEST_USER.id);
  expect(device?.name).toMatch(/^Firefox · /);
  expect(fake.refreshById(device!.refreshId)?.clientId).toMatch(
    /^https:\/\/[0-9a-f]+\.extensions\.allizom\.org\/$/,
  );
});

test('unlocks in the popup and fills only the page’s own login fields', async () => {
  ({ tabId: shopTab, context: shop } = await openTab(`${site.origin}/login`));
  await openPopup(shopTab);
  await fill(popup, '#master', MASTER);
  await click(popup, '#unlock');
  await browser.waitFor(popup, (deep) => deep('#site-logins li'), [], 30_000, 'site logins');
  await click(popup, '#site-logins li button.fill');
  await expect
    .poll(() => valuesOf(shop, ['username', 'password', 'honeypot']), { timeout: 15_000 })
    .toEqual({ username: SHOP.userName, password: SHOP.password, honeypot: '' });
  const frame = (await browser.contexts()).find((item) => item.url.includes('/ad'));
  expect(frame).toBeTruthy();
  expect(await valuesOf(frame!.context, ['ad-user', 'ad-password'])).toEqual({
    'ad-user': '',
    'ad-password': '',
  });
});

test('fills a card into a checkout page (M10)', async () => {
  const checkout = await openTab(`http://localhost:${site.port}/checkout`);
  await expect(async () => {
    await openPopup(checkout.tabId);
    await browser.waitFor(
      popup,
      (deep) => deep('#site-items li[data-type="card"] button.fill'),
      [],
      3_000,
      'card offered',
    );
  }).toPass({ timeout: 20_000 });
  await click(popup, '#site-items li[data-type="card"] button.fill');
  await expect
    .poll(
      () =>
        valuesOf(checkout.context, [
          'cc-name',
          'cc-number',
          'cc-exp',
          'cc-csc',
          'cc-honeypot',
          'ship-name',
        ]),
      { timeout: 15_000 },
    )
    .toEqual({
      'cc-name': 'Alex Example',
      'cc-number': '4111111111111111',
      'cc-exp': '09 / 31',
      'cc-csc': '123',
      'cc-honeypot': '',
      'ship-name': '',
    });
});

test('a copied password is cleared from the clipboard', async () => {
  await ask({ kind: 'settings.save', patch: { clipboardClearSeconds: 10 } });
  await openPopup(shopTab);
  await browser.waitFor(popup, (deep) => deep('#site-logins li'), [], 20_000, 'site logins');
  await browser.call(popup, (deep) => {
    const button = (deep('#site-logins li button.icon-button', true) as HTMLButtonElement[]).find(
      (item) => item.getAttribute('aria-label') === 'Copy password',
    );
    if (!button) throw new Error('no copy button');
    button.click();
  });
  const clipboard = () => browser.call<string>(options, () => navigator.clipboard.readText());
  await expect.poll(clipboard, { timeout: 10_000 }).toBe(SHOP.password);
  await expect.poll(clipboard, { timeout: 20_000, intervals: [1_000] }).toBe('');
});

test('saves a login typed on a page from the popup and uploads it', async () => {
  const before = fake.vaults.get(VAULT_ID)!.meta.revision;
  await fill(shop, '#username', TYPED.userName);
  await fill(shop, '#password', TYPED.password);
  await openPopup(shopTab);
  await click(popup, '#add');
  await browser.waitFor(popup, (deep) => deep('#from-page'), [], 10_000, 'editor');
  await click(popup, '#from-page');
  await browser.waitFor(
    popup,
    (deep, user) => (deep('#editor input[name="userName"]') as HTMLInputElement)?.value === user,
    [TYPED.userName],
    10_000,
    'login taken from the page',
  );
  await click(popup, '#save');
  await expect
    .poll(() => fake.vaults.get(VAULT_ID)!.meta.revision, { timeout: 20_000 })
    .toBeGreaterThan(before);
  const db = await serverVault();
  const saved = [...db.getDefaultGroup().allEntries()].find(
    (entry) => entry.fields.get('UserName') === TYPED.userName,
  );
  const password = saved?.fields.get('Password');
  expect(password instanceof kdbxweb.ProtectedValue ? password.getText() : password).toBe(
    TYPED.password,
  );
});

test('revoking this browser in Home Assistant locks the open vault', async () => {
  const before = await ask<{ engine: { unlocked: boolean } | null }>({ kind: 'state' });
  expect(before.engine?.unlocked).toBe(true);
  const [device] = fake.devicesOf(TEST_USER.id);
  expect(fake.revokeDevice(device!.device_id)).toBe(true);
  await expect
    .poll(
      async () => {
        const state = await ask<{ status: string; engine: { unlocked: boolean } | null }>({
          kind: 'state',
        });
        return `${state.status}/${state.engine?.unlocked}`;
      },
      { timeout: 20_000 },
    )
    .toBe('login_needed/false');
});
