/**
 * Panel e2e for M3 data management: groups and the recycle bin, the entry
 * editor (attributes, attachments, TOTP, history), KeePassXC search and saved
 * searches, columns, the generator, import and export, master key change and
 * backup restore — in the real shell and sandboxed frame, against the fake
 * Home Assistant API (e2e/harness). Every test also fails on a CSP
 * violation in the frame (inline styles, scripts).
 */
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import { startServer } from './server.mjs';

const MASTER = 'violet tractor quietly sings 7 tunes';
const NEW_MASTER = 'amber kettle softly hums 9 songs';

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

type Fake = {
  revisions(): number[];
  epochs(): number[];
  prefs(): Record<string, unknown>;
};

async function fakeCall<T>(page: Page, name: keyof Fake): Promise<T> {
  return page.evaluate(
    (method) => (window as unknown as { __fake: Record<string, () => unknown> }).__fake[method]!(),
    name,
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
  // The wizard ends with the emergency kit offer (M5).
  await f.locator('#kit-dialog').getByRole('button', { name: 'Later' }).click();
  await expect(f.locator('#kit-dialog')).toHaveCount(0);
  await expect(f.getByText('No logins yet. Add your first one.')).toBeVisible();
  return f;
}

async function addLogin(
  f: FrameLocator,
  login: { title: string; url?: string; userName?: string; password?: string; tags?: string },
): Promise<void> {
  await f.getByRole('button', { name: 'Add login' }).click();
  const dialog = f.locator('#entry-dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('input[name="title"]').fill(login.title);
  if (login.url) await dialog.locator('input[name="url"]').fill(login.url);
  if (login.userName) await dialog.locator('input[name="username"]').fill(login.userName);
  if (login.password) await dialog.locator('input[name="password"]').fill(login.password);
  if (login.tags) {
    await dialog.locator('input[name="tags"]').fill(login.tags);
    await dialog.locator('input[name="tags"]').press('Tab');
  }
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
}

function row(f: FrameLocator, title: string) {
  return f.locator('tbody tr[data-entry]').filter({ hasText: title });
}

async function waitForRevision(page: Page, revision: number): Promise<void> {
  await expect
    .poll(async () => (await fakeCall<number[]>(page, 'revisions'))[0] ?? 0)
    .toBeGreaterThanOrEqual(revision);
}

test('groups: create, file a login, move it, delete to the recycle bin and restore', async ({
  page,
}) => {
  const f = await createVault(page);
  // New group under the root, from the group tree.
  await f.locator('#group-tree .item').first().hover();
  await f.getByRole('button', { name: 'Add a group here' }).first().click();
  await f.locator('input[name="group-name"]').fill('Work');
  await f.locator('#save-group').click();
  await expect(f.locator('#group-tree')).toContainText('Work');
  // The new group is selected: a new login goes into it.
  await addLogin(f, { title: 'Office mail', userName: 'me@example.com', password: 'pw-office' });
  await expect(row(f, 'Office mail')).toBeVisible();
  await expect(f.getByText('Showing 1 of 1')).toBeVisible();

  // Move it to the root group.
  await row(f, 'Office mail').getByRole('button', { name: 'More actions' }).click();
  await f.getByRole('menuitem', { name: 'Move to group' }).click();
  await f.locator('#move-target').selectOption({ label: 'Root group' });
  await f.locator('#run-move').click();
  await expect(f.getByText('No logins in this group.')).toBeVisible();

  // Delete the login: it goes to the recycle bin (with confirmation).
  await f.locator('#group-tree .label').first().click();
  await row(f, 'Office mail').getByRole('button', { name: 'Delete', exact: true }).click();
  await f.locator('#delete-dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(row(f, 'Office mail')).toHaveCount(0);
  await f.locator('#recycle-bin .label').click();
  await expect(row(f, 'Office mail')).toBeVisible();
  await row(f, 'Office mail').getByRole('button', { name: 'Restore' }).click();
  await expect(row(f, 'Office mail')).toHaveCount(0);
  await f.locator('#group-tree .label').first().click();
  await expect(row(f, 'Office mail')).toBeVisible();
});

test('entry editor: protected attribute, attachment, TOTP, then history restore', async ({
  page,
}) => {
  const f = await createVault(page);
  await addLogin(f, { title: 'Bank', userName: 'me@example.com', password: 'first-password' });
  await row(f, 'Bank').getByRole('button', { name: 'Edit' }).click();
  const dialog = f.locator('#entry-dialog');

  await dialog.locator('#tab-advanced').click();
  await dialog.locator('#add-attribute').click();
  await dialog.locator('input[name="attr-name"]').fill('PIN');
  await dialog.locator('input[name="attr-value"]').fill('4321');
  await dialog.getByRole('checkbox', { name: 'Protect (hide) this value' }).check();
  await expect(dialog.locator('input[name="attr-value"]')).toHaveAttribute('type', 'password');
  await dialog.locator('#attachment-input').setInputFiles({
    name: 'card.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('card number note'),
  });
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await expect(dialog.locator('.preview pre')).toHaveText('card number note');

  await dialog.locator('#tab-totp').click();
  await dialog.locator('input[name="totp-secret"]').fill('JBSWY3DPEHPK3PXP');
  await dialog.locator('#apply-totp').click();
  await expect(dialog.locator('#totp-code')).toHaveText(/^\d{6}$/);
  await expect(dialog.locator('svg.qr')).toBeVisible();

  await dialog.locator('#tab-entry').click();
  await dialog.locator('input[name="password"]').fill('second-password');
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
  await expect(row(f, 'Bank').locator('td').filter({ hasText: /\d/ }).first()).toBeVisible();

  // History: the first state is there and can be restored.
  await row(f, 'Bank').getByRole('button', { name: 'Edit' }).click();
  await dialog.locator('#tab-history').click();
  await expect(dialog.locator('#history li')).toHaveCount(1);
  await dialog.getByRole('button', { name: 'View' }).click();
  await expect(dialog.locator('#history-view')).toContainText('first-password');
  page.once('dialog', (d) => void d.accept());
  await dialog.getByRole('button', { name: 'Restore this version' }).click();
  await expect(dialog).toBeHidden();
  await row(f, 'Bank').getByRole('button', { name: 'Show password' }).click();
  await expect(row(f, 'Bank').locator('[data-revealed]')).toHaveText('first-password');
});

test('search syntax, saved searches and columns', async ({ page }) => {
  const f = await createVault(page);
  await addLogin(f, {
    title: 'Shop A',
    url: 'https://a.example.com',
    userName: 'alice',
    tags: 'shop',
  });
  await addLogin(f, {
    title: 'Mail B',
    url: 'https://b.example.com',
    userName: 'bob',
    tags: 'mail',
  });
  const search = f.locator('#search-input');
  await search.fill('tag:shop');
  await expect(f.locator('tbody tr[data-entry]')).toHaveCount(1);
  await expect(row(f, 'Shop A')).toBeVisible();
  await search.fill('-tag:shop');
  await expect(f.locator('tbody tr[data-entry]')).toHaveCount(1);
  await expect(row(f, 'Mail B')).toBeVisible();
  await search.fill('u:bob');
  await expect(row(f, 'Mail B')).toBeVisible();

  // Save the search; it appears in the sidebar and applies again.
  await f.locator('#menu-search').click();
  await f.getByRole('menuitem', { name: 'Save search' }).click();
  await f.locator('#search-name').fill('Bob');
  await f.locator('#save-search-dialog').getByRole('button', { name: 'Save' }).click();
  await search.fill('');
  await expect(f.locator('tbody tr[data-entry]')).toHaveCount(2);
  await f.locator('#saved-searches').getByRole('button', { name: 'Bob' }).click();
  await expect(search).toHaveValue('u:bob');
  await expect(f.locator('tbody tr[data-entry]')).toHaveCount(1);

  // Tags column on and off; the choice is a server preference.
  await f.locator('#menu-view').click();
  await f.getByRole('menuitemcheckbox', { name: 'Tags' }).locator('input').check();
  await expect(f.getByRole('columnheader', { name: 'Tags' })).toBeVisible();
  await expect
    .poll(async () => (await fakeCall<Record<string, unknown>>(page, 'prefs')).table_columns)
    .toContain('tags');
});

test('generator remembers its settings', async ({ page }) => {
  const f = await createVault(page);
  await f.locator('#menu-tools').click();
  await f.locator('#open-generator-tool').click();
  const dialog = f.locator('#generator-dialog');
  await dialog.getByRole('tab', { name: 'Passphrase' }).click();
  await expect(dialog.locator('#generated')).toHaveValue(/^(\S+ ){6}\S+$/);
  await expect(dialog.locator('#entropy')).toContainText('bits');
  await expect
    .poll(
      async () =>
        ((await fakeCall<Record<string, unknown>>(page, 'prefs')).generator as { type?: string })
          ?.type,
    )
    .toBe('passphrase');
});

test('imports a Chrome CSV into a new group and exports CSV inside the frame', async ({ page }) => {
  const f = await createVault(page);
  await f.locator('#menu-tools').click();
  await f.locator('#open-import').click();
  await f.locator('#import-file').setInputFiles({
    name: 'Chrome Passwords.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'name,url,username,password,note\nexample.org,https://example.org/,alice,imported-pw,hello\n',
    ),
  });
  await expect(f.locator('#csv-preset')).toContainText('Chrome');
  await f.locator('#run-import').click();
  await expect(f.locator('#import-result')).toContainText('Imported 1 entries');
  await f.locator('#import-dialog').getByRole('button', { name: 'Close' }).click();
  await expect(row(f, 'example.org')).toContainText('alice');
  await expect(f.locator('#group-tree')).toContainText('CSV Import');

  await f.locator('#menu-tools').click();
  await f.locator('#open-export').click();
  await f.locator('#export-dialog input[value="csv"]').check();
  await expect(f.locator('#run-export')).toBeDisabled();
  await f.locator('#export-confirm').check();
  const download = page.waitForEvent('download');
  await f.locator('#run-export').click();
  const file = await download;
  const content = readFileSync((await file.path())!, 'utf8');
  expect(content.split('\n')[0]).toBe(
    '"Group","Title","Username","Password","URL","Notes","TOTP","Icon","Last Modified","Created"',
  );
  expect(content).toContain('"imported-pw"');
});

test('changes the master key and unlocks with the new one', async ({ page }) => {
  const f = await createVault(page);
  await addLogin(f, { title: 'Kept', password: 'kept-password' });
  await f.locator('#menu-tools').click();
  await f.locator('#open-vault-settings').click();
  await f.locator('#vs-master').click();
  await f.locator('input[name="current-password"]').fill('wrong password');
  await f.locator('input[name="new-password"]').fill(NEW_MASTER);
  await f.locator('input[name="confirm-password"]').fill(NEW_MASTER);
  await f.locator('#change-master-key').click();
  await expect(f.locator('#vault-settings')).toContainText(
    'The current master password or key file is wrong.',
  );
  await f.locator('input[name="current-password"]').fill(MASTER);
  await f.locator('input[name="new-password"]').fill(NEW_MASTER);
  await f.locator('input[name="confirm-password"]').fill(NEW_MASTER);
  await f.locator('#change-master-key').click();
  await expect(f.locator('#vault-settings')).toContainText('Master key changed.');
  await expect.poll(async () => (await fakeCall<number[]>(page, 'epochs'))[0]).toBe(1);
  await f.locator('#vault-settings').getByRole('button', { name: 'Close' }).last().click();

  await f.locator('#lock').click();
  await f.locator('#password').fill(MASTER);
  await f.getByRole('button', { name: 'Unlock' }).click();
  await expect(f.getByRole('alert')).toContainText('Wrong master password');
  await f.locator('#password').fill(NEW_MASTER);
  await f.getByRole('button', { name: 'Unlock' }).click();
  await expect(row(f, 'Kept')).toBeVisible();
});

test('restores a backup from the server ring', async ({ page }) => {
  const f = await createVault(page);
  await addLogin(f, { title: 'First' });
  await waitForRevision(page, 2);
  await addLogin(f, { title: 'Second' });
  await waitForRevision(page, 3);
  await f.locator('#menu-tools').click();
  await f.locator('#open-vault-settings').click();
  await f.locator('#vs-backups').click();
  const item = f.locator('#backup-list li[data-revision="2"]');
  await expect(item).toBeVisible();
  page.once('dialog', (d) => void d.accept());
  await item.getByRole('button', { name: 'Restore' }).click();
  await expect(f.locator('#backup-list li[data-revision="3"]')).toBeVisible();
  await f.locator('#vault-settings').getByRole('button', { name: 'Close' }).last().click();
  await expect(row(f, 'First')).toBeVisible();
  await expect(row(f, 'Second')).toHaveCount(0);
  await waitForRevision(page, 4);
});

test('M4: browser options of an entry and a group, kept in the vault file', async ({ page }) => {
  const f = await createVault(page);
  await addLogin(f, { title: 'Router', url: 'http://router.example.com', userName: 'admin' });
  await waitForRevision(page, 2);
  await row(f, 'Router').getByRole('button', { name: 'Edit' }).click();
  const dialog = f.locator('#entry-dialog');
  await dialog.locator('#tab-browser').click();
  await dialog.locator('input[name="browser-onlyHttpAuth"]').check();
  await dialog.locator('input[name="browser-skipAutoSubmit"]').check();
  await dialog.locator('#add-url').click();
  await dialog.locator('input[name="browser-url"]').fill('https://*.router.example.com');
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();

  // A group option, inherited by subgroups.
  await f.locator('#group-tree .item').first().hover();
  await f.getByRole('button', { name: 'Add a group here' }).first().click();
  await f.locator('input[name="group-name"]').fill('Network');
  await f.locator('#group-browser summary').click();
  await f.locator('select[name="group-browser-omitWww"]').selectOption('enable');
  await f.locator('#save-group').click();
  await waitForRevision(page, 3);

  // Lock and unlock: what comes back is read from the saved file.
  await f.locator('#lock').click();
  await f.locator('#password').fill(MASTER);
  await f.getByRole('button', { name: 'Unlock' }).click();
  await f.locator('#group-tree .label').first().click();
  await row(f, 'Router').getByRole('button', { name: 'Edit' }).click();
  await dialog.locator('#tab-browser').click();
  await expect(dialog.locator('input[name="browser-onlyHttpAuth"]')).toBeChecked();
  await expect(dialog.locator('input[name="browser-skipAutoSubmit"]')).toBeChecked();
  await expect(dialog.locator('input[name="browser-hide"]')).not.toBeChecked();
  await expect(dialog.locator('input[name="browser-url"]')).toHaveValue(
    'https://*.router.example.com',
  );
  // The additional address is the KeePassXC attribute KP2A_URL.
  await dialog.locator('#tab-advanced').click();
  await expect(dialog.locator('input[name="attr-name"]')).toHaveValue('KP2A_URL');
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await f.locator('#group-tree .item').filter({ hasText: 'Network' }).hover();
  await f
    .locator('#group-tree .item')
    .filter({ hasText: 'Network' })
    .getByRole('button', { name: 'Edit group' })
    .click();
  await f.locator('#group-browser summary').click();
  await expect(f.locator('select[name="group-browser-omitWww"]')).toHaveValue('enable');
  await expect(f.locator('select[name="group-browser-hide"]')).toHaveValue('inherit');
});
