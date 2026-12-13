/**
 * Extension e2e for M10 item types (PLAN.md §6 M10): cards and identities
 * filled into checkout pages from the popup, on a click only (I10), and
 * the popup's typed items.
 *
 * Pages (e2e/site.mjs, synthetic):
 *   - http://localhost/checkout: address and card fields named the way shops
 *     name them (a few autocomplete attributes, mostly labels and names, a
 *     joined "MM / YY" expiry, a country menu) and a hidden card number;
 *   - http://localhost/checkout-frame: the address and the name on the card
 *     in the page, the rest of the card in a payment frame of another site
 *     (http://127.0.0.1/pay);
 *   - http://shop.example.com/checkout: the first page over plain http.
 *
 * Checks: the popup offers the card and the identity only for pages with
 * such fields and fills nothing by itself; each field gets its own value
 * and the hidden one none; another site's frame is filled only after the
 * user allows that site, and before that nothing at all is filled (each
 * frame then gets only its own fields, I3); a card never goes into a plain
 * http page while an identity still does; the type filter and the typed
 * details show one concealed field at a time.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';
import { expectAccessible } from './a11y';
import { EXTENSION_CHANNEL } from './browser-channel';
import { PageLog, saveDiagnostics } from './diagnostics';
import { FakeHomeAssistant, TEST_USER } from './fake-ha.mjs';
import { startSite } from './site.mjs';
import { fixedTheme } from '../packages/core/src/theme/index';
import { submitSignIn } from './sign-in';

const REPO = resolve(import.meta.dirname, '..');
const EXTENSION_DIR = resolve(REPO, 'packages', 'extension');
const BUILD_DIR = resolve(EXTENSION_DIR, 'dist-e2e-m10');
const EXTENSION_ID = 'onfkapiodcjnciimcdbocncnjpalhgbb';
const MASTER = 'amber kettle hums 4 slow songs';
const VAULT_ID = randomBytes(16).toString('hex');
const CARD_DIGITS = '4111111111111111';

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
let options: Page;
let popup: Page;
let checkout: Page;
let checkoutTabId = 0;
const pageLog = new PageLog();

const extensionUrl = (path: string) => `chrome-extension://${EXTENSION_ID}/${path}`;
const local = (path: string) => `http://localhost:${site.port}${path}`;

async function openPopup(): Promise<Page> {
  await popup.goto(extensionUrl(`popup.html?tab=${checkoutTabId}`));
  await expect(popup.locator('#search')).toBeVisible();
  return popup;
}

const siteItem = (type: 'card' | 'identity') =>
  popup.locator(`#site-items li[data-type="${type}"]`);

/** Opens the popup until it lists the page's items (it asks after its load event). */
async function popupWithItems(count: number): Promise<void> {
  await expect(async () => {
    await openPopup();
    await expect(popup.locator('#site-items li')).toHaveCount(count, { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

async function fillFromPopup(type: 'card' | 'identity'): Promise<void> {
  await siteItem(type).locator('button.fill').click();
}

async function expectFilled(): Promise<void> {
  await expect(popup.locator('.toast')).toHaveText('Filled in.');
}

/** Every field of the page (and of its frames) is still empty. */
async function expectAllEmpty(page: Page): Promise<void> {
  for (const frame of page.frames()) {
    const values = await frame
      .locator('input, select')
      .evaluateAll((items) => items.map((item) => (item as HTMLInputElement).value));
    expect(values.filter(Boolean), frame.url()).toEqual([]);
  }
}

// ---------------------------------------------------------------- seeding

function typed(
  db: kdbxweb.Kdbx,
  type: 'card' | 'identity' | 'note' | 'wifi',
  title: string,
  fields: Record<string, string>,
  concealed: readonly string[] = [],
): void {
  const entry = db.createEntry(db.getDefaultGroup());
  entry.fields.set('Title', title);
  for (const [name, value] of Object.entries(fields)) {
    entry.fields.set(
      name,
      concealed.includes(name) ? kdbxweb.ProtectedValue.fromString(value) : value,
    );
  }
  entry.customData = new Map([['HASKP_TYPE', { value: type }]]);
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
  login.fields.set('Title', 'Shop login');
  login.fields.set('URL', `${site.origin}/login`);
  login.fields.set('UserName', 'user@example.com');
  login.fields.set('Password', kdbxweb.ProtectedValue.fromString('Shop-Pass-1'));
  typed(
    db,
    'card',
    'Everyday card',
    {
      card_cardholderName: 'Test User',
      card_number: '4111 1111 1111 1111',
      card_expMonth: '9',
      card_expYear: '2031',
      card_code: '123',
      card_brand: 'Visa',
    },
    ['card_number', 'card_code'],
  );
  typed(db, 'identity', 'Jane at home', {
    identity_firstName: 'Jane',
    identity_lastName: 'Doe',
    identity_email: 'user@example.com',
    identity_phone: '+1 555 0100',
    identity_address1: '1 Example Street',
    identity_address2: 'Apt 2',
    identity_city: 'Springfield',
    identity_state: 'CA',
    identity_postalCode: '12345',
    identity_country: 'US',
  });
  typed(db, 'note', 'Locker code', { Notes: 'Locker 12, top row' });
  typed(
    db,
    'wifi',
    'Home Wi-Fi',
    { UserName: 'Example-Net', Password: 'wifi-pass-0', wifi_security: 'WPA2' },
    ['Password'],
  );
  fake.addVault({ vaultId: VAULT_ID, label: 'Personal', data: await db.save() });
}

// ------------------------------------------------------------------ setup

test.beforeAll(async () => {
  fake = await new FakeHomeAssistant().start();
  site = await startSite();
  const env = {
    ...process.env,
    HASKP_EXT_OUT_DIR: 'dist-e2e-m10',
    HASKP_EXT_TEST_HOSTS: 'http://127.0.0.1/*,http://localhost/*,http://shop.example.com/*',
  };
  const vite = resolve(REPO, 'node_modules', 'vite', 'bin', 'vite.js');
  execFileSync(process.execPath, [vite, 'build'], { cwd: EXTENSION_DIR, env, stdio: 'ignore' });
  profile = mkdtempSync(join(tmpdir(), 'haskp-e2e-m10-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: EXTENSION_CHANNEL,
    headless: true,
    locale: 'en-US',
    viewport: { width: 1280, height: 900 },
    args: [
      `--disable-extensions-except=${BUILD_DIR}`,
      `--load-extension=${BUILD_DIR}`,
      '--host-resolver-rules=MAP shop.example.com 127.0.0.1',
    ],
  });
  if (context.serviceWorkers().length === 0) await context.waitForEvent('serviceworker');
  options = await context.newPage();
  checkout = await context.newPage();
  popup = await context.newPage();
  for (const [name, page] of Object.entries({ options, popup, checkout }))
    pageLog.watch(name, page);
  if (process.env.HASKP_E2E_DEBUG) {
    for (const [name, p] of Object.entries({ options, popup, checkout })) {
      p.on('console', (message) => console.log(`[${name}] ${message.type()}: ${message.text()}`));
    }
  }
  await options.goto(extensionUrl('options.html'));
});

// A failure on the CI runner leaves what each page showed and the fake's log.
test.afterEach(async ({}, testInfo) => {
  await saveDiagnostics(testInfo, { options, popup, checkout }, pageLog, fake?.recent ?? []);
});

test.afterAll(async () => {
  await context?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
  await fake?.stop().catch(() => undefined);
  await site?.close().catch(() => undefined);
  rmSync(BUILD_DIR, { recursive: true, force: true });
});

test('setup: a vault with a card, an identity, a note and a Wi-Fi network; signed in', async () => {
  await seed();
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

  await checkout.goto(local('/checkout'));
  checkoutTabId = await options.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'http://localhost/*' });
    return tab!.id!;
  });
});

test('the popup offers the card and the identity for a checkout page and fills nothing itself', async () => {
  await popup.goto(extensionUrl(`popup.html?tab=${checkoutTabId}`));
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  await expect(popup.locator('#search')).toBeVisible();
  await popupWithItems(2);
  await expect(siteItem('card')).toContainText('Everyday card');
  await expect(siteItem('card')).toContainText('Card · Visa •••• 1111');
  await expect(siteItem('identity')).toContainText('Jane at home');
  await expect(siteItem('identity')).toContainText('Jane Doe');
  // Nothing in the list carries a secret, and nothing was filled on load (I10).
  await expect(popup.locator('#site-items')).not.toContainText('4111');
  await expect(popup.locator('#site-items')).not.toContainText('123');
  await expectAllEmpty(checkout);
  await expectAccessible(popup, 'popup with items for the page');
});

test('a card fills each card field, the joined expiry included, and never the hidden one', async () => {
  await fillFromPopup('card');
  await expectFilled();
  await expect(checkout.locator('#cc-name')).toHaveValue('Test User');
  await expect(checkout.locator('#cc-number')).toHaveValue(CARD_DIGITS);
  await expect(checkout.locator('#cc-exp')).toHaveValue('09 / 31');
  await expect(checkout.locator('#cc-csc')).toHaveValue('123');
  await expect(checkout.locator('#cc-honeypot')).toHaveValue('');
  // A card is not an address: the shipping fields stay empty.
  for (const id of ['#ship-name', '#ship-email', '#ship-zip']) {
    await expect(checkout.locator(id)).toHaveValue('');
  }
});

test('an identity fills the address, the country menu included', async () => {
  await openPopup();
  await fillFromPopup('identity');
  await expectFilled();
  const expected: Record<string, string> = {
    '#ship-name': 'Jane Doe',
    '#ship-email': 'user@example.com',
    '#ship-tel': '+1 555 0100',
    '#ship-address': '1 Example Street',
    '#ship-address2': 'Apt 2',
    '#ship-city': 'Springfield',
    '#ship-state': 'CA',
    '#ship-zip': '12345',
    '#ship-country': 'US',
  };
  for (const [id, value] of Object.entries(expected)) {
    await expect(checkout.locator(id), id).toHaveValue(value);
  }
  await expect(checkout.locator('#cc-number')).toHaveValue(CARD_DIGITS);
});

test('another site’s payment frame is filled only once allowed, each frame with its own fields', async () => {
  await checkout.goto(local('/checkout-frame'));
  const pay = checkout.frameLocator('#pay');
  await expect(pay.locator('#pan')).toBeVisible();
  await popupWithItems(2);
  await fillFromPopup('card');
  await expect(popup.locator('#fill-confirm')).toBeVisible();
  await expect(popup.locator('#fill-confirm-origins li')).toHaveText([`127.0.0.1:${site.port}`]);
  // Before the user answers nothing is filled, not even the page's own field.
  await expectAllEmpty(checkout);
  await expectAccessible(popup, 'popup asking about another site');
  await popup.locator('#fill-confirm-no').click();
  await expect(popup.locator('#fill-confirm')).toHaveCount(0);
  await expectAllEmpty(checkout);

  await fillFromPopup('card');
  await popup.locator('#fill-confirm-yes').click();
  await expectFilled();
  await expect(checkout.locator('#cc-name')).toHaveValue('Test User');
  await expect(pay.locator('#pan')).toHaveValue(CARD_DIGITS);
  await expect(pay.locator('#exp-month')).toHaveValue('09');
  await expect(pay.locator('#exp-year')).toHaveValue('2031');
  await expect(pay.locator('#csc')).toHaveValue('123');
  for (const id of ['#ship-given', '#ship-family', '#ship-email']) {
    await expect(checkout.locator(id)).toHaveValue('');
  }

  // The frame has no address fields, so an identity needs no question and leaves it alone.
  await openPopup();
  await fillFromPopup('identity');
  await expectFilled();
  await expect(popup.locator('#fill-confirm')).toHaveCount(0);
  await expect(checkout.locator('#ship-given')).toHaveValue('Jane');
  await expect(checkout.locator('#ship-family')).toHaveValue('Doe');
  await expect(checkout.locator('#ship-email')).toHaveValue('user@example.com');
});

test('a card never goes into a plain http page; an identity still does', async () => {
  await checkout.goto(`${site.origin}/checkout`);
  await popupWithItems(2);
  await expect(popup.getByText('This page is not encrypted (http).')).toBeVisible();
  await fillFromPopup('card');
  await expect(popup.getByRole('alert')).toHaveText(
    'Card details are filled only into secure (HTTPS) pages.',
  );
  await expectAllEmpty(checkout);
  await fillFromPopup('identity');
  await expectFilled();
  await expect(checkout.locator('#ship-email')).toHaveValue('user@example.com');
  await expect(checkout.locator('#cc-number')).toHaveValue('');
});

test('the type filter and the typed details show one concealed field at a time', async () => {
  await openPopup();
  const chip = (type: string) => popup.locator(`#type-filter button[data-type="${type}"]`);
  const results = popup.locator('#search-results li');
  await chip('card').click();
  await expect(chip('card')).toHaveAttribute('aria-pressed', 'true');
  await expect(results).toHaveText([/Everyday card/]);

  await results.getByRole('button', { name: 'Details', exact: true }).click();
  const detail = popup.locator('#detail[data-type="card"]');
  await expect(detail).toBeVisible();
  const number = detail.locator('[data-field="card_number"]');
  await expect(detail.locator('[data-field="card_cardholderName"]')).toContainText('Test User');
  await expect(number).toContainText('••••••••');
  await expect(detail.locator('[data-field="card_code"]')).toContainText('••••••••');
  await number.getByRole('button', { name: /^Show / }).click();
  await expect(number).toContainText('4111 1111 1111 1111');
  // Showing one field leaves the others hidden.
  await expect(detail.locator('[data-field="card_code"]')).toContainText('••••••••');
  await number.getByRole('button', { name: /^Hide / }).click();
  await expect(number).toContainText('••••••••');
  await detail
    .locator('[data-field="card_code"]')
    .getByRole('button', { name: /^Copy / })
    .click();
  await expect(popup.locator('.toast')).toContainText('Copied');
  await expect(popup.locator('#fill-item')).toBeVisible();
  await expectAccessible(popup, 'popup card details');

  await popup.getByRole('button', { name: 'Back' }).click();
  await chip('wifi').click();
  await expect(chip('card')).toHaveAttribute('aria-pressed', 'false');
  // The list changes when the search answers; wait for the network's row.
  await expect(results).toHaveText([/Home Wi-Fi/]);
  await results.getByRole('button', { name: 'Details', exact: true }).click();
  const wifi = popup.locator('#detail[data-type="wifi"]');
  await expect(wifi.locator('[data-field="UserName"]')).toContainText('Example-Net');
  await expect(wifi.locator('[data-field="Password"]')).toContainText('••••••••');
  await expect(wifi.locator('[data-field="wifi_security"]')).toContainText('WPA2');
  // A network is never filled into a page.
  await expect(popup.locator('#fill-item')).toHaveCount(0);

  await popup.getByRole('button', { name: 'Back' }).click();
  await chip('note').click();
  await expect(results).toHaveText([/Locker code/]);
  await results.getByRole('button', { name: 'Details', exact: true }).click();
  await expect(popup.locator('#detail-notes')).toHaveText('Locker 12, top row');
  await expectAccessible(popup, 'popup note details');
});

test("the extension follows the account's look, or keeps its own (M11 step 4)", async () => {
  const root = (page: Page) => page.locator('html');
  // A look set in the panel reaches the extension with the vault list.
  fake.prefs = { ...fake.prefs, theme: 'sakura', density: 'compact' };
  await options.reload();
  await expect(options.locator('#follow-account-look')).toBeChecked();
  await expect(root(options)).toHaveAttribute('data-theme', 'sakura');
  await expect(root(options)).toHaveAttribute('data-density', 'compact');
  await expect(options.locator('#theme')).toBeDisabled();
  await popup.goto(extensionUrl(`popup.html?tab=${checkoutTabId}`));
  await expect(root(popup)).toHaveAttribute('data-theme', 'sakura');
  await expectAccessible(popup, 'popup in the account look');

  // The user's own theme, colours and all.
  const harbour = {
    id: 'harbour1',
    name: 'Harbour',
    dark: false,
    tokens: { ...fixedTheme('paper')!.tokens, accent: '#0b4f9c' },
  };
  fake.prefs = {
    ...fake.prefs,
    theme: 'custom:harbour1',
    density: 'normal',
    custom_themes: [harbour, { ...harbour, id: 'unused1', name: 'Unused' }],
  };
  await options.reload();
  await expect(root(options)).toHaveAttribute('data-custom-theme', 'harbour1');
  await expect(root(options)).toHaveAttribute('data-theme', 'light');
  expect(
    await options.evaluate(() =>
      document.documentElement.style.getPropertyValue('--primary').trim(),
    ),
  ).toBe('#0b4f9c');
  // Only the theme in use came along.
  const stored = await options.evaluate(
    async () => (await chrome.storage.local.get('accountLook')).accountLook,
  );
  expect((stored as { custom_themes: { id: string }[] }).custom_themes.map((t) => t.id)).toEqual([
    'harbour1',
  ]);
  await expectAccessible(options, 'options in an own theme');

  // "This browser only": its own theme, whatever the account says.
  await options.locator('#follow-account-look').uncheck();
  await expect(options.locator('#theme')).toBeEnabled();
  await options.locator('#theme').selectOption('neon');
  await expect(root(options)).toHaveAttribute('data-theme', 'neon');
  await expect(root(options)).not.toHaveAttribute('data-custom-theme', /.*/);
  await options.reload();
  await expect(root(options)).toHaveAttribute('data-theme', 'neon');
  await popup.reload();
  await expect(root(popup)).toHaveAttribute('data-theme', 'neon');

  // Back to the account's look.
  await options.locator('#follow-account-look').check();
  await expect(root(options)).toHaveAttribute('data-custom-theme', 'harbour1');
});
