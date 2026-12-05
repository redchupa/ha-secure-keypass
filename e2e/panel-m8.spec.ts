/**
 * Panel e2e for M8, passkeys in entries: the entry editor's Passkey tab
 * (a KeePassXC `.passkey` file goes onto the unsaved entry, shows its key
 * type, exports, is replaced or removed, and nothing changes until Save),
 * the "Import passkeys" dialog (several files and a zip, into KeePassXC's
 * "Imported Passkeys" group or onto an existing entry), Reports › Passkeys
 * (list, export with a warning, import), and the import wizard pointing a
 * `.passkey` file to that dialog. The vault Home Assistant stores is opened
 * here to check the entries are KeePassXC's. Every test also fails on a CSP
 * violation in the frame.
 */
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import { unzipSync, zipSync } from 'fflate';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';
import { expectAccessible } from './a11y';
import { startServer } from './server.mjs';

const MASTER = 'violet tractor quietly sings 7 tunes';
/** The attributes KeePassXC writes for a passkey (BrowserService::addPasskeyToEntry). */
const PASSKEY_ATTRIBUTES = [
  'KPEX_PASSKEY_USERNAME',
  'KPEX_PASSKEY_CREDENTIAL_ID',
  'KPEX_PASSKEY_PRIVATE_KEY_PEM',
  'KPEX_PASSKEY_RELYING_PARTY',
  'KPEX_PASSKEY_USER_HANDLE',
  'KPEX_PASSKEY_FLAG_BE',
  'KPEX_PASSKEY_FLAG_BS',
];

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

async function addLogin(
  f: FrameLocator,
  login: { title: string; url?: string; userName?: string; password?: string },
): Promise<void> {
  await f.getByRole('button', { name: 'Add login' }).click();
  const dialog = f.locator('#entry-dialog');
  await dialog.locator('input[name="title"]').fill(login.title);
  if (login.url) await dialog.locator('input[name="url"]').fill(login.url);
  if (login.userName) await dialog.locator('input[name="username"]').fill(login.userName);
  if (login.password) await dialog.locator('input[name="password"]').fill(login.password);
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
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

const passkeyNames = (entry: kdbxweb.KdbxEntry) =>
  [...entry.fields.keys()].filter((name) => name.startsWith('KPEX_PASSKEY'));

interface PasskeyFile {
  credentialId: string;
  privateKey: string;
  relyingParty: string;
  url: string;
  userHandle: string;
  username: string;
}

/** A synthetic KeePassXC `.passkey` file with a fresh key (P-256 unless RSA is asked for). */
function passkeyFile(overrides: Partial<PasskeyFile> = {}, kind: 'ec' | 'rsa' = 'ec'): PasskeyFile {
  const { privateKey } =
    kind === 'rsa'
      ? generateKeyPairSync('rsa', { modulusLength: 2048 })
      : generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    credentialId: randomBytes(32).toString('base64url'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    relyingParty: 'example.com',
    url: 'https://example.com',
    userHandle: randomBytes(16).toString('base64url'),
    username: 'user@example.com',
    ...overrides,
  };
}

/** The file as KeePassXC writes it (Qt: keys sorted, four spaces). */
function fileBytes(file: PasskeyFile): Buffer {
  const keys = ['credentialId', 'privateKey', 'relyingParty', 'url', 'userHandle', 'username'];
  const ordered = Object.fromEntries(keys.map((key) => [key, file[key as keyof PasskeyFile]]));
  return Buffer.from(`${JSON.stringify(ordered, null, 4)}\n`);
}

function upload(name: string, file: PasskeyFile) {
  return { name, mimeType: 'application/json', buffer: fileBytes(file) };
}

/** Accepts the next confirm() and resolves with its text. */
function acceptDialog(page: Page): Promise<string> {
  return new Promise((resolve) => {
    page.once('dialog', (dialog) => {
      resolve(dialog.message());
      void dialog.accept();
    });
  });
}

async function openEditor(f: FrameLocator, title: string) {
  await row(f, title).getByRole('button', { name: 'Edit' }).click();
  const dialog = f.locator('#entry-dialog');
  await dialog.locator('#tab-passkey').click();
  return dialog;
}

// ------------------------------------------------------------------ tests

test('entry editor: a .passkey file goes onto the entry when it is saved, and comes off again', async ({
  page,
}) => {
  const f = await createVault(page);
  await addLogin(f, {
    title: 'Example',
    url: 'https://www.example.com/login',
    userName: 'user@example.com',
    password: 'example-password',
  });
  await waitForRevision(page, 2);
  const ec = passkeyFile();

  let dialog = await openEditor(f, 'Example');
  await expect(dialog.locator('#passkey-none')).toHaveText('This entry has no passkey.');
  await expect(dialog.locator('#passkey-export')).toHaveCount(0);
  await expect(dialog.locator('#passkey-remove')).toHaveCount(0);

  // A file that is not a passkey says what is wrong and changes nothing.
  await dialog.locator('#passkey-file').setInputFiles({
    name: 'empty.passkey',
    mimeType: 'application/json',
    buffer: Buffer.from('{}'),
  });
  await expect(dialog.locator('#passkey-notice')).toHaveText(
    'This passkey file is missing: credentialId, privateKey, relyingParty, url, userHandle, username',
  );
  await expect(dialog.locator('#passkey-none')).toBeVisible();

  await dialog.locator('#passkey-file').setInputFiles(upload('Example.passkey', ec));
  await expect(dialog.locator('#passkey-notice')).toHaveText(
    'Passkey imported. Save the entry to keep it.',
  );
  const info = dialog.locator('#passkey-info');
  await expect(info).toContainText('example.com');
  await expect(info).toContainText('user@example.com');
  await expect(info).toContainText(ec.credentialId);
  await expect(dialog.locator('#passkey-algorithm')).toHaveText('ES256');
  await expectAccessible(f, 'entry editor, passkey tab with a passkey');

  // The Advanced tab shows the same unsaved attributes.
  await dialog.locator('#tab-advanced').click();
  await expect
    .poll(() =>
      dialog
        .locator('input[name="attr-name"]')
        .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value)),
    )
    .toEqual(PASSKEY_ATTRIBUTES);

  // Export what is shown, after the warning.
  await dialog.locator('#tab-passkey').click();
  const warning = acceptDialog(page);
  const download = page.waitForEvent('download');
  await dialog.locator('#passkey-export').click();
  expect(await warning).toContain('private key unencrypted');
  const exported = await download;
  expect(exported.suggestedFilename()).toBe('Example.passkey');
  expect(JSON.parse(readFileSync((await exported.path())!, 'utf8'))).toEqual({
    ...ec,
    url: 'https://www.example.com/login',
  });

  // Cancel leaves the entry as it was.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  dialog = await openEditor(f, 'Example');
  await expect(dialog.locator('#passkey-none')).toBeVisible();

  // Import again and save: the vault has KeePassXC's attributes, protected.
  await dialog.locator('#passkey-file').setInputFiles(upload('Example.passkey', ec));
  await expect(dialog.locator('#passkey-algorithm')).toHaveText('ES256');
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
  await waitForRevision(page, 3);
  let entry = storedEntry(await storedVault(page), 'Example');
  expect(passkeyNames(entry).sort()).toEqual([...PASSKEY_ATTRIBUTES].sort());
  for (const name of [
    'KPEX_PASSKEY_CREDENTIAL_ID',
    'KPEX_PASSKEY_PRIVATE_KEY_PEM',
    'KPEX_PASSKEY_USER_HANDLE',
  ]) {
    expect(entry.fields.get(name), name).toBeInstanceOf(kdbxweb.ProtectedValue);
  }
  expect(text(entry.fields.get('KPEX_PASSKEY_PRIVATE_KEY_PEM'))).toBe(ec.privateKey);
  expect(text(entry.fields.get('KPEX_PASSKEY_CREDENTIAL_ID'))).toBe(ec.credentialId);
  expect(text(entry.fields.get('KPEX_PASSKEY_RELYING_PARTY'))).toBe('example.com');
  expect(text(entry.fields.get('KPEX_PASSKEY_FLAG_BE'))).toBe('1');
  expect(text(entry.fields.get('KPEX_PASSKEY_FLAG_BS'))).toBe('1');
  expect(text(entry.fields.get('Password'))).toBe('example-password');
  expect(entry.tags).toContain('Passkey');

  // Replace it (after a question), then remove it; only the removal is saved.
  dialog = await openEditor(f, 'Example');
  await expect(dialog.locator('#passkey-algorithm')).toHaveText('ES256');
  const rsa = passkeyFile({ username: 'second@example.com' }, 'rsa');
  const replace = acceptDialog(page);
  await dialog.locator('#passkey-file').setInputFiles(upload('Second.passkey', rsa));
  expect(await replace).toBe(
    'This entry already has a passkey. Replace the passkey in "Example" (user@example.com)?',
  );
  await expect(dialog.locator('#passkey-algorithm')).toHaveText('RS256');
  await expect(dialog.locator('#passkey-info')).toContainText('second@example.com');
  const remove = acceptDialog(page);
  await dialog.locator('#passkey-remove').click();
  expect(await remove).toContain('Remove the passkey from this entry?');
  await expect(dialog.locator('#passkey-none')).toBeVisible();
  await expect(dialog.locator('#passkey-notice')).toHaveText(
    'Passkey removed. Save the entry to keep the change.',
  );
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
  await waitForRevision(page, 4);
  entry = storedEntry(await storedVault(page), 'Example');
  expect(passkeyNames(entry)).toEqual([]);
  expect(entry.tags).not.toContain('Passkey');
  // The history keeps the passkey that was saved.
  expect(text(entry.history.at(-1)!.fields.get('KPEX_PASSKEY_PRIVATE_KEY_PEM'))).toBe(
    ec.privateKey,
  );
});

test('Import passkeys: several files and a zip, into Imported Passkeys or onto an entry', async ({
  page,
}) => {
  const f = await createVault(page);
  await addLogin(f, { title: 'Bank', userName: 'me@example.com', password: 'bank-password' });
  await waitForRevision(page, 2);
  const one = passkeyFile({ username: 'one@example.com' });
  const two = passkeyFile({
    relyingParty: 'example.org',
    url: 'https://example.org',
    username: 'two@example.org',
  });

  await f.locator('#menu-tools').click();
  await f.locator('#open-passkey-import').click();
  const dialog = f.locator('#passkey-import-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#run-passkey-import')).toBeDisabled();
  await dialog
    .locator('#passkey-import-file')
    .setInputFiles([
      upload('one.passkey', one),
      upload('two.passkey', two),
      { name: 'broken.passkey', mimeType: 'application/json', buffer: Buffer.from('not json') },
    ]);
  const items = dialog.locator('#passkey-import-list li');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText('example.com · one@example.com');
  await expect(items.nth(1)).toContainText('example.org · two@example.org');
  await expect(items.nth(2)).toHaveAttribute('data-ok', 'false');
  await expect(items.nth(2)).toContainText('This is not a passkey file, or it cannot be read.');
  await expectAccessible(f, 'passkey import with files');
  // Several passkeys always make new entries.
  await expect(dialog.locator('#passkey-import-entry')).toHaveCount(0);
  await expect(dialog.locator('#run-passkey-import')).toHaveText('Import 2 passkeys');
  await dialog.locator('#run-passkey-import').click();
  await expect(dialog.locator('#passkey-import-result')).toHaveText('Imported 2 passkeys.');
  await expect(items).toHaveCount(0);

  // A zip as exported here: its .passkey files only. One can go onto an entry.
  const three = passkeyFile({ username: 'three@example.com' });
  await dialog.locator('#passkey-import-file').setInputFiles({
    name: 'My vault passkeys.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(
      zipSync({ 'Three.passkey': fileBytes(three), 'readme.txt': Buffer.from('hello') }),
    ),
  });
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText('Three.passkey');
  await expect(dialog.locator('#passkey-import-entry option')).toHaveText(['Create a new entry']);
  await dialog.locator('#passkey-import-group').selectOption({ label: 'Root group' });
  await dialog.locator('#passkey-import-entry').selectOption({ label: 'Bank' });
  await expect(dialog.locator('#run-passkey-import')).toHaveText('Import 1 passkey');
  await dialog.locator('#run-passkey-import').click();
  await expect(dialog.locator('#passkey-import-result')).toHaveText('Imported 1 passkey.');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);

  await expect(f.locator('#group-tree')).toContainText('Imported Passkeys');
  await waitForRevision(page, 3);
  await expect
    .poll(async () => {
      const db = await storedVault(page);
      return [...db.getDefaultGroup().allEntries()].filter((e) => passkeyNames(e).length > 0)
        .length;
    })
    .toBe(3);
  const db = await storedVault(page);
  const imported = db.getDefaultGroup().groups.find((g) => g.name === 'Imported Passkeys')!;
  expect(imported.entries.map((e) => text(e.fields.get('Title'))).sort()).toEqual([
    'example.com (Passkey)',
    'example.org (Passkey)',
  ]);
  const bank = storedEntry(db, 'Bank');
  expect(text(bank.fields.get('KPEX_PASSKEY_PRIVATE_KEY_PEM'))).toBe(three.privateKey);
  expect(text(bank.fields.get('Password'))).toBe('bank-password');
  expect(bank.history).toHaveLength(1);
  expect(passkeyNames(bank.history[0]!)).toEqual([]);
});

test('Reports › Passkeys lists, exports after a warning, and imports', async ({ page }) => {
  const f = await createVault(page);
  await addLogin(f, { title: 'Plain', url: 'https://plain.example.com', password: 'plain' });
  await f.locator('#menu-tools').click();
  await f.locator('#open-reports').click();
  await f.locator('#reports-passkeys').click();
  await expect(f.locator('#passkeys-empty')).toHaveText('No entries with passkeys.');

  const one = passkeyFile({ username: 'one@example.com' });
  const two = passkeyFile({
    relyingParty: 'example.org',
    url: 'https://example.org',
    username: 'two@example.org',
  });
  await f.locator('#passkeys-import').click();
  const importer = f.locator('#passkey-import-dialog');
  await importer
    .locator('#passkey-import-file')
    .setInputFiles([upload('one.passkey', one), upload('two.passkey', two)]);
  await importer.locator('#run-passkey-import').click();
  await expect(importer.locator('#passkey-import-result')).toHaveText('Imported 2 passkeys.');
  await importer.getByRole('button', { name: 'Close' }).click();
  await expect(importer).toHaveCount(0);

  // The report is still open and lists both, but not the plain login.
  const reports = f.locator('#reports');
  await expect(reports).toBeVisible();
  const rows = f.locator('#passkeys-table tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(f.locator('#passkeys-table')).toContainText('one@example.com');
  await expect(f.locator('#passkeys-table')).toContainText('example.org');
  await expect(f.locator('#passkeys-table')).not.toContainText('Plain');
  await expectAccessible(f, 'reports, passkeys table');

  // Declining the warning exports nothing.
  await reports.getByRole('checkbox', { name: 'Select all rows' }).check();
  page.once('dialog', (d) => void d.dismiss());
  await f.locator('#report-export-passkeys').click();
  await expect(f.locator('#reports-message')).toHaveCount(0);

  const warning = acceptDialog(page);
  const download = page.waitForEvent('download');
  await f.locator('#report-export-passkeys').click();
  expect(await warning).toContain('private key unencrypted');
  const zip = await download;
  expect(zip.suggestedFilename()).toMatch(/ passkeys\.zip$/);
  const inside = unzipSync(readFileSync((await zip.path())!));
  expect(Object.keys(inside).sort()).toEqual([
    'example.com (Passkey).passkey',
    'example.org (Passkey).passkey',
  ]);
  expect(
    JSON.parse(Buffer.from(inside['example.com (Passkey).passkey']!).toString('utf8')),
  ).toEqual(one);
  await expect(f.locator('#reports-message')).toHaveText('Exported 2 passkeys.');

  // Delete one from the report: it leaves the list.
  await reports.getByRole('checkbox', { name: 'Select all rows' }).uncheck();
  await reports.getByRole('checkbox', { name: 'Select example.org (Passkey)' }).check();
  const confirmDelete = acceptDialog(page);
  await f.locator('#report-delete').click();
  await confirmDelete;
  await expect(rows).toHaveCount(1);
  await expect(f.locator('#passkeys-table')).not.toContainText('example.org');
});

test('the import wizard sends a .passkey file to Import passkeys', async ({ page }) => {
  const f = await createVault(page);
  await f.locator('#menu-tools').click();
  await f.locator('#open-import').click();
  await f.locator('#import-file').setInputFiles(upload('Example.passkey', passkeyFile()));
  await expect(f.locator('#import-dialog')).toContainText(
    'This is a passkey file. Use “Import passkeys” in the More menu instead.',
  );
});
