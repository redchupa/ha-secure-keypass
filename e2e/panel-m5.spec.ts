/**
 * Panel e2e for M5: the emergency kit at the end of the creation wizard and
 * in Vault settings (printed from the sandboxed frame, or saved as HTML),
 * panel quick unlock with a passkey (a CDP virtual authenticator with PRF;
 * the WebAuthn ceremony runs in the shell), the M5 acceptance check that a
 * new master key removes every passkey bundle, and the warning when Home
 * Assistant serves an older copy than this browser opened before. Every test
 * also fails on a CSP violation in the frame.
 */
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type Frame, type FrameLocator, type Page } from '@playwright/test';
import { startServer } from './server.mjs';

const MASTER = 'violet tractor quietly sings 7 tunes';
const NEW_MASTER = 'amber kettle softly hums 9 songs';

let server: Server;
let port = 0;
const base = () => `http://127.0.0.1:${port}`;
/** WebAuthn needs a domain name as RP ID (not an IP address). */
const localhost = () => `http://localhost:${port}`;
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

/** The sandboxed frame itself, for stubbing `window.print` in it. */
function vaultFrame(page: Page): Frame {
  const found = page.frame({ url: /\/ha_secure_keypass\/frame\.html/ });
  if (!found) throw new Error('vault frame not found');
  return found;
}

async function fillCreateForm(page: Page, origin: string): Promise<FrameLocator> {
  await page.goto(`${origin}/`);
  const f = frame(page);
  await f.locator('#password').fill(MASTER);
  await f.locator('#confirm').fill(MASTER);
  await f.getByRole('checkbox').check();
  await f.getByRole('button', { name: 'Create vault' }).click();
  return f;
}

async function createVault(page: Page, origin = base()): Promise<FrameLocator> {
  const f = await fillCreateForm(page, origin);
  await f.locator('#kit-dialog').getByRole('button', { name: 'Later' }).click();
  await expect(f.getByText('No logins yet. Add your first one.')).toBeVisible();
  return f;
}

async function addLogin(f: FrameLocator, title: string): Promise<void> {
  await f.getByRole('button', { name: 'Add login' }).click();
  const dialog = f.locator('#entry-dialog');
  await dialog.locator('input[name="title"]').fill(title);
  await dialog.locator('input[name="username"]').fill('user@example.com');
  await dialog.locator('input[name="password"]').fill(`${title}-pw`);
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
}

function row(f: FrameLocator, title: string) {
  return f.locator('tbody tr[data-entry]').filter({ hasText: title });
}

async function waitForRevision(page: Page, revision: number): Promise<void> {
  await expect
    .poll(async () => (await fake<number[]>(page, 'revisions'))[0] ?? 0)
    .toBeGreaterThanOrEqual(revision);
}

async function openVaultSettings(f: FrameLocator, tab: string): Promise<void> {
  await f.locator('#menu-tools').click();
  await f.locator('#open-vault-settings').click();
  await f.locator(tab).click();
}

async function closeVaultSettings(f: FrameLocator): Promise<void> {
  await f.locator('#vault-settings').getByRole('button', { name: 'Close' }).last().click();
}

async function unlock(f: FrameLocator, password = MASTER): Promise<void> {
  await f.locator('#password').fill(password);
  await f.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(f.locator('#lock')).toBeVisible();
}

/** A platform-like authenticator with PRF that answers without a prompt. */
async function addAuthenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  const options = {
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
    options,
  } as never)) as { authenticatorId: string };
  const credentials = async () =>
    (
      (await cdp.send('WebAuthn.getCredentials', { authenticatorId })) as {
        credentials: { credentialId: string }[];
      }
    ).credentials;
  return {
    credentials,
    /** The passkey is deleted on the device: the browser finds no match. */
    removeAll: async () => {
      for (const { credentialId } of await credentials()) {
        await cdp.send('WebAuthn.removeCredential', { authenticatorId, credentialId });
      }
    },
  };
}

test('the creation wizard ends with the emergency kit: save and print', async ({ page }) => {
  const f = await fillCreateForm(page, base());
  const dialog = f.locator('#kit-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Print the emergency kit now');
  const [vaultId] = await fake<string[]>(page, 'vaultIds');
  const serverPath = `ha_secure_keypass/vaults/${vaultId}/current.kdbx`;

  // Saved as a file: a self-contained page that cannot run or load anything.
  const download = page.waitForEvent('download');
  await dialog.locator('#kit-download').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('My vault - emergency kit.html');
  const saved = readFileSync((await file.path())!, 'utf8');
  expect(saved).toContain('Emergency kit');
  expect(saved).toContain(vaultId);
  expect(saved).toContain(serverPath);
  expect(saved).toContain("default-src 'none'");
  expect(saved).not.toContain(MASTER);
  expect(saved).not.toMatch(/<script/i);

  // Printed from the frame: only the sheet reaches the printer.
  const vault = vaultFrame(page);
  await vault.evaluate(() => {
    const record = window as unknown as { printed: string };
    window.print = () => {
      const sheet = document.querySelector('.print-kit');
      record.printed = document.documentElement.classList.contains('printing-kit')
        ? (sheet?.textContent ?? '')
        : 'not ready';
    };
  });
  await dialog.locator('#kit-print').click();
  await expect(dialog).toHaveCount(0);
  const printed = await vault.evaluate(() => (window as unknown as { printed: string }).printed);
  expect(printed).toContain(vaultId);
  expect(printed).toContain(serverPath);
  expect(printed).toContain('Master password');
  expect(printed).not.toContain(MASTER);
  await page.emulateMedia({ media: 'print' });
  const shown = await vault.evaluate(() => ({
    app: getComputedStyle(document.getElementById('app')!).display,
    sheet: getComputedStyle(document.querySelector('.print-kit')!).display,
  }));
  expect(shown).toEqual({ app: 'none', sheet: 'block' });
  await page.emulateMedia({ media: 'screen' });
  await vault.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  expect(await vault.evaluate(() => document.querySelectorAll('.print-kit').length)).toBe(0);
  await expect(f.getByText('No logins yet. Add your first one.')).toBeVisible();

  // Also in Vault settings › Master key, any time later.
  await openVaultSettings(f, '#vs-master');
  await expect(f.locator('#kit-section')).toContainText('Emergency kit');
  const again = page.waitForEvent('download');
  await f.locator('#kit-download-settings').click();
  expect((await again).suggestedFilename()).toBe('My vault - emergency kit.html');
});

test('panel quick unlock with a passkey; a new master key removes it (M5 acceptance)', async ({
  page,
}) => {
  const f = await createVault(page, localhost());
  const authenticator = await addAuthenticator(page);
  await addLogin(f, 'Bank');
  await waitForRevision(page, 2);

  // Register: the warning about the PRF output passing the HA page is shown.
  await openVaultSettings(f, '#vs-quick');
  await expect(f.locator('#quick-warning')).toContainText('passes through the Home Assistant page');
  await expect(f.locator('#passkeys-empty')).toBeVisible();
  await f.locator('#passkey-label').fill('Test key');
  await f.locator('#add-passkey').click();
  await expect(f.locator('#passkey-list li')).toHaveCount(1);
  await expect(f.locator('#passkey-list')).toContainText('Test key');
  expect(await authenticator.credentials()).toHaveLength(1);
  const [record] = await fake<Record<string, unknown>[]>(page, 'quick');
  expect(Object.keys(record!).sort()).toEqual(
    ['bundle', 'created_at', 'credential_id', 'epoch', 'label', 'prf_salt', 'vault_id'].sort(),
  );
  expect(record!.epoch).toBe(0);
  await closeVaultSettings(f);

  // Unlock with the passkey: no password typed.
  await f.locator('#lock').click();
  await expect(f.locator('#passkey-unlock')).toBeVisible();
  await f.locator('#passkey-unlock').click();
  await expect(row(f, 'Bank')).toBeVisible();

  // Acceptance: a new master key voids the bundle; the server forgets it.
  await openVaultSettings(f, '#vs-master');
  await f.locator('input[name="current-password"]').fill(MASTER);
  await f.locator('input[name="new-password"]').fill(NEW_MASTER);
  await f.locator('input[name="confirm-password"]').fill(NEW_MASTER);
  await f.locator('#change-master-key').click();
  await expect(f.locator('#vault-settings')).toContainText('Master key changed.');
  await expect.poll(async () => (await fake<number[]>(page, 'epochs'))[0]).toBe(1);
  expect(await fake<unknown[]>(page, 'quick')).toEqual([]);
  await f.locator('#vs-quick').click();
  await expect(f.locator('#passkeys-empty')).toBeVisible();
  await closeVaultSettings(f);
  await f.locator('#lock').click();
  await expect(f.locator('#passkey-unlock')).toHaveCount(0);
  await unlock(f, NEW_MASTER);
  await expect(row(f, 'Bank')).toBeVisible();

  // A passkey registered now seals the new key under the new epoch.
  await openVaultSettings(f, '#vs-quick');
  await f.locator('#passkey-label').fill('New key');
  await f.locator('#add-passkey').click();
  await expect(f.locator('#passkey-list li')).toHaveCount(1);
  expect((await fake<{ epoch: number }[]>(page, 'quick')).map((item) => item.epoch)).toEqual([1]);
  await closeVaultSettings(f);
  await f.locator('#lock').click();
  await f.locator('#passkey-unlock').click();
  await expect(row(f, 'Bank')).toBeVisible();

  // The passkey is gone from the device: the panel stays locked and keeps the
  // record (it cannot tell this from a closed prompt); the password still works.
  await f.locator('#lock').click();
  await authenticator.removeAll();
  await f.locator('#passkey-unlock').click();
  await expect(f.getByRole('alert')).toContainText('closed or timed out');
  await expect(f.locator('#lock')).toHaveCount(0);
  expect(await fake<unknown[]>(page, 'quick')).toHaveLength(1);
  await unlock(f, NEW_MASTER);
  await expect(row(f, 'Bank')).toBeVisible();
});

test('warns when Home Assistant serves an older copy than this browser opened', async ({
  page,
}) => {
  const f = await createVault(page);
  const [vaultId] = await fake<string[]>(page, 'vaultIds');
  const revisionOne = await fake<string>(page, 'exportVault', vaultId);
  await addLogin(f, 'Added later');
  await waitForRevision(page, 2);
  expect(await page.evaluate((id) => localStorage.getItem(`haskp:seen:${id}`), vaultId)).toBe('2');

  // Another day: Home Assistant was restored from a backup holding revision 1.
  await page.goto(`${base()}/?manual`);
  expect(await fake<string>(page, 'importVault', 'Personal', revisionOne)).toBe(vaultId);
  await fake(page, 'startPanel');
  await unlock(frame(page));
  const warning = frame(page).locator('#older-server-copy');
  await expect(warning).toContainText('older version of this vault (revision 1)');
  await expect(warning).toContainText('(revision 2)');
  await expect(row(frame(page), 'Added later')).toHaveCount(0);
  // Still warned after locking and opening again, until the user accepts.
  await frame(page).locator('#lock').click();
  await unlock(frame(page));
  await expect(warning).toBeVisible();
  await warning.getByRole('button', { name: 'Continue with this version' }).click();
  await expect(warning).toHaveCount(0);
  await expect
    .poll(() => page.evaluate((id) => localStorage.getItem(`haskp:seen:${id}`), vaultId))
    .toBe('1');

  // Accepted: the next visit opens revision 1 without a warning.
  await page.goto(`${base()}/?manual`);
  await fake(page, 'importVault', 'Personal', revisionOne);
  await fake(page, 'startPanel');
  await unlock(frame(page));
  await expect(frame(page).getByText('No logins yet. Add your first one.')).toBeVisible();
  await expect(frame(page).locator('#older-server-copy')).toHaveCount(0);
});

test('a backup restored in the panel is not mistaken for a rollback', async ({ page }) => {
  const f = await createVault(page);
  await addLogin(f, 'First');
  await waitForRevision(page, 2);
  await addLogin(f, 'Second');
  await waitForRevision(page, 3);
  await openVaultSettings(f, '#vs-backups');
  page.once('dialog', (d) => void d.accept());
  await f
    .locator('#backup-list li[data-revision="2"]')
    .getByRole('button', { name: 'Restore' })
    .click();
  await expect(f.locator('#backup-list li[data-revision="3"]')).toBeVisible();
  await closeVaultSettings(f);
  await f.locator('#lock').click();
  await unlock(f);
  await expect(row(f, 'First')).toBeVisible();
  await expect(row(f, 'Second')).toHaveCount(0);
  await expect(f.locator('#older-server-copy')).toHaveCount(0);
});
