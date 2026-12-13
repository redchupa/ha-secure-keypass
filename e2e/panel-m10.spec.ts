/**
 * Panel e2e for M10, item types: a card, an identity, a secure note and a
 * Wi-Fi network made from the "Add" menu, each with its own form (card
 * network detection, the checksum warning, the card's month and year as
 * the item's expiry, the Wi-Fi QR code), the sidebar's type filter, the
 * preview's masked fields, and a login turned into a card without losing
 * its username. The vault Home Assistant stores is opened here to check the
 * KDBX shape (`HASKP_TYPE`, protected fields, expiry). Every test also fails
 * on a CSP violation in the frame.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';
import { expectAccessible } from './a11y';
import { startServer } from './server.mjs';

const MASTER = 'amber kettle hums 9 quiet songs';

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

// ---------------------------------------------------------------- helpers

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

/** Opens the editor for a new item of a type from the "Add" button's menu. */
async function addFromMenu(f: FrameLocator, type: 'card' | 'identity' | 'note' | 'wifi') {
  await f.locator('#menu-add-type').click();
  await f.locator(`#add-${type}`).click();
  const dialog = f.locator('#entry-dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

function row(f: FrameLocator, title: string) {
  return f.locator('tbody tr[data-entry]').filter({ hasText: title });
}

async function revision(page: Page): Promise<number> {
  return (await fake<number[]>(page, 'revisions'))[0] ?? 0;
}

async function waitForRevision(page: Page, at: number): Promise<void> {
  await expect.poll(() => revision(page)).toBeGreaterThanOrEqual(at);
}

/** The vault as Home Assistant stores it, opened here. */
async function storedVault(page: Page): Promise<kdbxweb.Kdbx> {
  const [id] = await fake<string[]>(page, 'vaultIds');
  const bytes = Buffer.from(await fake<string>(page, 'exportVault', id), 'base64');
  return kdbxweb.Kdbx.load(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)),
  );
}

function storedEntry(db: kdbxweb.Kdbx, title: string): kdbxweb.KdbxEntry {
  const entry = [...db.getDefaultGroup().allEntries()].find(
    (candidate) => text(candidate.fields.get('Title')) === title,
  );
  if (!entry) throw new Error(`no entry ${title}`);
  return entry;
}

function text(value: kdbxweb.KdbxEntryField | undefined): string {
  return value instanceof kdbxweb.ProtectedValue ? value.getText() : (value ?? '');
}

const typeOf = (entry: kdbxweb.KdbxEntry) => entry.customData?.get('HASKP_TYPE')?.value;

/** Turns off "Never show the password in the preview pane" (on by default, as in KeePassXC). */
async function allowPreviewPasswords(f: FrameLocator): Promise<void> {
  await f.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = f.locator('#settings-dialog');
  await settings.getByRole('tab', { name: 'Display and editing' }).click();
  await settings.getByLabel('Never show the password in the preview pane').uncheck();
  await settings.getByRole('button', { name: 'Save' }).click();
  await expect(settings).toHaveCount(0);
}

// ------------------------------------------------------------------ tests

test('a card from the Add menu: network, checksum, expiry from month and year, masked number', async ({
  page,
}) => {
  const f = await createVault(page);
  const dialog = await addFromMenu(f, 'card');
  await expect(dialog.locator('#entry-dialog-title')).toHaveText('Add card');
  await expect(dialog.locator('select[name="item-type"]')).toHaveValue('card');
  // A card has no browser, TOTP or passkey tab.
  await expect(dialog.locator('#tab-browser')).toHaveCount(0);
  await expect(dialog.locator('#tab-totp')).toHaveCount(0);
  await expect(dialog.locator('#tab-passkey')).toHaveCount(0);

  await dialog.locator('input[name="card_cardholderName"]').fill('Alex Example');
  const number = dialog.locator('input[name="card_number"]');
  await expect(number).toHaveAttribute('type', 'password');
  await number.fill('4111 1111 1111 1112');
  await expect(dialog.getByText('Detected: Visa')).toBeVisible();
  await expect(dialog.getByRole('status')).toHaveText(
    'This number fails the card checksum. Check it for a typo.',
  );
  await number.fill('4111 1111 1111 1111');
  await expect(dialog.getByRole('status')).toHaveCount(0);
  await expect(dialog.locator('select[name="card_brand"] option').first()).toHaveText(
    'Automatic (Visa)',
  );

  await dialog.locator('select[name="card_expMonth"]').selectOption('05');
  await dialog.locator('input[name="card_expYear"]').fill('2031');
  await expect(dialog.locator('#card-expiry-hint')).toHaveText(
    'This item expires at the end of 05/2031, so expiry reminders include it.',
  );
  await expect(dialog.locator('input[name="expires"]')).toBeChecked();
  await dialog.locator('input[name="card_code"]').fill('123');
  await expect(dialog.locator('input[name="title"]')).toHaveAttribute(
    'placeholder',
    'Visa •••• 1111',
  );
  await expectAccessible(f, 'entry editor, card form');
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
  await waitForRevision(page, 2);

  // The list names the card by its network and last digits; no username or password.
  const card = row(f, 'Visa •••• 1111');
  await expect(card.locator('td[data-column="userName"]')).toHaveText('Visa •••• 1111');
  await expect(card.locator('td[data-column="password"]')).toHaveText('');

  // The preview masks the number to its last four digits. Like a password,
  // it can be shown there only when the preview may show passwords.
  await card.click();
  const preview = f.locator('#preview');
  const numberRow = preview.locator('dd[data-field="card_number"]');
  await expect(numberRow.locator('.masked')).toHaveText('•••• 1111');
  await expect(numberRow.getByRole('button', { name: 'Show Card number' })).toHaveCount(0);
  await expect(numberRow.getByRole('button', { name: 'Copy Card number' })).toBeVisible();
  await allowPreviewPasswords(f);
  await numberRow.getByRole('button', { name: 'Show Card number' }).click();
  await expect(numberRow.locator('.secret')).toHaveText('4111 1111 1111 1111');
  await expect(preview.locator('dd[data-field="card_cardholderName"]')).toContainText(
    'Alex Example',
  );
  await expect(preview.getByText('Security code')).toBeVisible();
  await expectAccessible(f, 'card preview');

  const db = await storedVault(page);
  const entry = storedEntry(db, 'Visa •••• 1111');
  expect(typeOf(entry)).toBe('card');
  expect(entry.icon).toBe(66);
  expect(entry.fields.get('card_number')).toBeInstanceOf(kdbxweb.ProtectedValue);
  expect(entry.fields.get('card_code')).toBeInstanceOf(kdbxweb.ProtectedValue);
  expect(text(entry.fields.get('card_expMonth'))).toBe('05');
  expect(text(entry.fields.get('card_expYear'))).toBe('2031');
  expect(entry.times.expires).toBe(true);
  const expiry = entry.times.expiryTime!;
  // The last second of May 2031 in the browser's time zone.
  expect(expiry.getTime()).toBe(new Date(2031, 5, 1).getTime() - 1000);
  expect(text(entry.fields.get('UserName'))).toBe('');
  expect(text(entry.fields.get('Password'))).toBe('');
});

test('identity, secure note and Wi-Fi: forms, default names, the sidebar filter and the QR code', async ({
  page,
}) => {
  const f = await createVault(page);

  let dialog = await addFromMenu(f, 'identity');
  await expect(dialog.locator('#entry-dialog-title')).toHaveText('Add identity');
  await dialog.locator('input[name="identity_firstName"]').fill('Ada');
  await dialog.locator('input[name="identity_lastName"]').fill('Lovelace');
  await dialog.locator('input[name="identity_email"]').fill('user@example.com');
  await dialog.locator('input[name="identity_birthDate"]').fill('1990-12-10');
  await dialog.locator('input[name="identity_passportNumber"]').fill('M12345678');
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
  await waitForRevision(page, 2);
  await expect(row(f, 'Ada Lovelace').locator('td[data-column="userName"]')).toHaveText(
    'Ada Lovelace',
  );

  dialog = await addFromMenu(f, 'note');
  await expect(dialog.locator('#entry-dialog-title')).toHaveText('Add secure note');
  await expect(dialog.locator('input[name="username"]')).toHaveCount(0);
  await expect(dialog.locator('input[name="password"]')).toHaveCount(0);
  await dialog.locator('textarea[name="notes"]').fill('Locker code is on the back of the card.');
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
  await waitForRevision(page, 3);
  await expect(row(f, 'Secure note')).toHaveCount(1);

  dialog = await addFromMenu(f, 'wifi');
  await expect(dialog.locator('#entry-dialog-title')).toHaveText('Add Wi-Fi network');
  // A new Wi-Fi network starts without the generated login password.
  await expect(dialog.locator('input[name="password"]')).toHaveValue('');
  await dialog.locator('input[name="username"]').fill('Home Network 5G');
  await dialog.locator('input[name="password"]').fill('correct horse battery staple');
  await dialog.locator('select[name="wifi_security"]').selectOption('WPA2');
  await dialog.locator('#wifi-qr').click();
  await expect(dialog.locator('svg.qr')).toBeVisible();
  await expect(dialog.locator('svg.qr')).toHaveAttribute('aria-label', 'Wi-Fi QR code');
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
  await waitForRevision(page, 4);

  // The sidebar lists the types the vault holds and filters by them.
  const types = f.locator('#type-list');
  await expect(types.locator('[data-type]')).toHaveCount(3);
  await types.locator('[data-type="wifi"] button').click();
  await expect(f.locator('tbody tr[data-entry]')).toHaveCount(1);
  await expect(row(f, 'Home Network 5G')).toHaveCount(1);
  // "Add" now makes a Wi-Fi network.
  await expect(f.locator('#add')).toHaveText('Add Wi-Fi network');

  await row(f, 'Home Network 5G').click();
  const preview = f.locator('#preview');
  await expect(preview.locator('dd[data-field="UserName"]')).toContainText('Home Network 5G');
  await expect(preview.locator('dd[data-field="wifi_security"]')).toContainText('WPA2');
  // The QR code holds the password: the preview offers it only when it may show passwords.
  await expect(preview.locator('#preview-wifi-qr')).toHaveCount(0);
  await allowPreviewPasswords(f);
  await preview.locator('#preview-wifi-qr').click();
  await expect(preview.locator('svg.qr')).toBeVisible();
  await expectAccessible(f, 'Wi-Fi preview with its QR code');

  await types.locator('[data-type="identity"] button').click();
  await expect(f.locator('tbody tr[data-entry]')).toHaveCount(1);
  await row(f, 'Ada Lovelace').click();
  const passport = preview.locator('dd[data-field="identity_passportNumber"]');
  await expect(passport.locator('.masked')).toHaveText('••••••••');

  const db = await storedVault(page);
  const identity = storedEntry(db, 'Ada Lovelace');
  expect(typeOf(identity)).toBe('identity');
  expect(text(identity.fields.get('identity_birthDate'))).toBe('1990-12-10');
  expect(identity.fields.get('identity_passportNumber')).toBeInstanceOf(kdbxweb.ProtectedValue);
  const note = storedEntry(db, 'Secure note');
  expect(typeOf(note)).toBe('note');
  expect(text(note.fields.get('Notes'))).toBe('Locker code is on the back of the card.');
  const wifi = storedEntry(db, 'Home Network 5G');
  expect(typeOf(wifi)).toBe('wifi');
  expect(text(wifi.fields.get('UserName'))).toBe('Home Network 5G');
  expect(text(wifi.fields.get('Password'))).toBe('correct horse battery staple');
  expect(text(wifi.fields.get('wifi_security'))).toBe('WPA2');
});

test('a login turned into a card keeps its username, and the Advanced tab hides the card fields', async ({
  page,
}) => {
  const f = await createVault(page);
  await f.getByRole('button', { name: 'Add login' }).click();
  let dialog = f.locator('#entry-dialog');
  await dialog.locator('input[name="title"]').fill('Store card');
  await dialog.locator('input[name="username"]').fill('user@example.com');
  await dialog.locator('input[name="password"]').fill('');
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
  await waitForRevision(page, 2);

  await row(f, 'Store card').getByRole('button', { name: 'Edit' }).click();
  dialog = f.locator('#entry-dialog');
  await dialog.locator('select[name="item-type"]').selectOption('card');
  await expect(dialog.locator('#entry-dialog-title')).toHaveText('Edit card');
  // The username the card type does not use stays, under "Other fields".
  const other = dialog.locator('fieldset.other-fields');
  await expect(other.locator('input[name="username"]')).toHaveValue('user@example.com');
  await dialog.locator('input[name="card_number"]').fill('5555555555554444');
  await dialog.locator('#tab-advanced').click();
  await expect(dialog.locator('input[name="attr-name"]')).toHaveCount(0);
  await dialog.locator('#tab-entry').click();
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
  await waitForRevision(page, 3);

  await expect(row(f, 'Store card').locator('td[data-column="userName"]')).toHaveText(
    'Mastercard •••• 4444',
  );
  const db = await storedVault(page);
  const entry = storedEntry(db, 'Store card');
  expect(typeOf(entry)).toBe('card');
  expect(text(entry.fields.get('UserName'))).toBe('user@example.com');
  expect(text(entry.fields.get('card_number'))).toBe('5555555555554444');
  // The previous state, a login, is in the history.
  expect(entry.history.length).toBeGreaterThan(0);
  expect(typeOf(entry.history[entry.history.length - 1]!)).toBeUndefined();
});
