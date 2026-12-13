/**
 * Accessibility e2e (M7): every panel screen and the Lovelace card pass the
 * audit in e2e/a11y.ts (names, ARIA, contrast as rendered) in Home
 * Assistant's default light and dark themes; focus is always visible; and a
 * vault can be created, filled, locked and unlocked with the keyboard alone.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type FrameLocator, type Locator, type Page } from '@playwright/test';
import { expectAccessible, tabThrough } from './a11y';
import { startServer } from './server.mjs';

const MASTER = 'violet tractor quietly sings 7 tunes';

let server: Server;
let port = 0;
const base = () => `http://127.0.0.1:${port}`;

test.beforeAll(async () => {
  server = (await startServer(0)) as Server;
  port = (server.address() as AddressInfo).port;
});

test.afterAll(() => {
  server.close();
});

const frame = (page: Page): FrameLocator => page.frameLocator('ha-secure-keypass-panel iframe');
const row = (f: FrameLocator, title: string): Locator =>
  f.locator('tbody tr[data-entry]').filter({ hasText: title });

function fake<T>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    ([name, rest]) =>
      (window as unknown as { __fake: Record<string, (...a: unknown[]) => unknown> }).__fake[
        name as string
      ]!(...(rest as unknown[])),
    [method, args] as const,
  ) as Promise<T>;
}

async function createVault(page: Page, path = '/'): Promise<FrameLocator> {
  await page.goto(`${base()}${path}`);
  const f = frame(page);
  await f.locator('#password').fill(MASTER);
  await f.locator('#confirm').fill(MASTER);
  await f.getByRole('checkbox').check();
  await f.getByRole('button', { name: 'Create vault' }).click();
  await expect(f.locator('#kit-dialog')).toBeVisible();
  await expectAccessible(f, 'emergency kit offer');
  await f.locator('#kit-dialog').getByRole('button', { name: 'Later' }).click();
  await expect(f.locator('#kit-dialog')).toHaveCount(0);
  return f;
}

async function addLogin(
  f: FrameLocator,
  login: { title: string; url: string; userName: string; password: string; totp?: string },
): Promise<void> {
  await f.locator('#add').click();
  const dialog = f.locator('#entry-dialog');
  await dialog.locator('input[name="title"]').fill(login.title);
  await dialog.locator('input[name="url"]').fill(login.url);
  await dialog.locator('input[name="username"]').fill(login.userName);
  await dialog.locator('input[name="password"]').fill(login.password);
  if (login.totp) {
    await dialog.locator('#tab-totp').click();
    await dialog.locator('input[name="totp-secret"]').fill(login.totp);
    await dialog.locator('#apply-totp').click();
  }
  await dialog.locator('#save-entry').click();
  await expect(dialog).toBeHidden();
}

/** The deepest focused element is `target` (inside shadow roots). */
function isFocused(target: Locator): Promise<boolean> {
  return target.evaluate((element) => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active === element;
  });
}

/** Presses Tab until `target` has focus: it must be reachable by keyboard. */
async function tabTo(page: Page, target: Locator, max = 60): Promise<void> {
  for (let press = 0; press < max; press += 1) {
    if (await isFocused(target)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`not reachable with Tab: ${target.toString()}`);
}

/** Walks every screen of an unlocked vault and audits each one. */
async function auditVaultScreens(page: Page, f: FrameLocator, theme: string): Promise<void> {
  const check = (label: string) => expectAccessible(f, `${label} (${theme})`);
  await check('vault list');

  for (const id of ['search', 'view', 'tools']) {
    await f.locator(`#menu-${id}`).click();
    await check(`${id} menu`);
    await page.keyboard.press('Escape');
    await expect(f.locator(`#menu-${id}-list`)).toHaveCount(0);
  }
  await row(f, 'Example Shop').getByRole('button', { name: 'More actions' }).click();
  await check('row menu');
  await page.keyboard.press('Escape');

  await row(f, 'Example Shop').getByRole('button', { name: 'Edit' }).click();
  const editor = f.locator('#entry-dialog');
  for (const tab of [
    'entry',
    'advanced',
    'browser',
    'icon',
    'totp',
    'passkey',
    'history',
    'properties',
  ]) {
    await editor.locator(`#tab-${tab}`).click();
    await check(`entry editor, ${tab} tab`);
  }
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await expect(editor).toBeHidden();

  await f.locator('#menu-tools').click();
  await f.locator('#open-generator-tool').click();
  const generator = f.locator('#generator-dialog');
  await check('generator, password');
  await generator.getByRole('tab', { name: 'Passphrase' }).click();
  await check('generator, passphrase');
  await page.keyboard.press('Escape');
  await expect(generator).toHaveCount(0);

  await f.locator('#menu-tools').click();
  await f.locator('#open-reports').click();
  for (const tab of ['health', 'hibp', 'stats', 'browser', 'passkeys']) {
    await f.locator(`#reports-${tab}`).click();
    await check(`reports, ${tab}`);
  }
  await page.keyboard.press('Escape');
  await expect(f.locator('#reports')).toHaveCount(0);

  await f.locator('#menu-tools').click();
  await f.locator('#open-vault-settings').click();
  for (const tab of [
    'general',
    'public',
    'security',
    'master',
    'quick',
    'backups',
    'maintenance',
  ]) {
    await f.locator(`#vs-${tab}`).click();
    await check(`vault settings, ${tab}`);
  }
  await page.keyboard.press('Escape');
  await expect(f.locator('#vault-settings')).toHaveCount(0);

  for (const [opener, dialog] of [
    ['#open-import', '#import-dialog'],
    ['#open-passkey-import', '#passkey-import-dialog'],
    ['#open-export', '#export-dialog'],
    ['#open-shortcuts', '#shortcuts-dialog'],
  ]) {
    await f.locator('#menu-tools').click();
    await f.locator(opener!).click();
    await expect(f.locator(dialog!)).toBeVisible();
    await check(dialog!.slice(1));
    await page.keyboard.press('Escape');
    await expect(f.locator(dialog!)).toHaveCount(0);
  }

  await f.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(f.locator('#settings-dialog')).toBeVisible();
  await check('app settings');
  // M11: every tab of the settings, the theme gallery included.
  for (const tab of ['Appearance', 'Display and editing', 'Browsers and data']) {
    await f.locator('#settings-dialog').getByRole('tab', { name: tab }).click();
    await check(`app settings: ${tab}`);
  }
  await page.keyboard.press('Escape');

  await row(f, 'Example Shop').getByRole('button', { name: 'Delete', exact: true }).click();
  await check('delete confirmation');
  await page.keyboard.press('Escape');

  await f.locator('#lock').click();
  await expect(f.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
  await check('unlock screen');
  await f.locator('#password').fill(MASTER);
  await f.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(row(f, 'Example Shop')).toBeVisible();
}

test.describe('accessibility (M7)', () => {
  test('panel screens in the light theme', async ({ page }) => {
    await page.goto(base());
    const f = frame(page);
    await expect(f.locator('#password')).toBeVisible();
    await expectAccessible(page, 'harness page with the panel');
    await expectAccessible(f, 'create vault');
    await createVault(page);
    await expectAccessible(f, 'empty vault');
    await addLogin(f, {
      title: 'Example Shop',
      url: 'https://shop.example.com/login',
      userName: 'user@example.com',
      password: 'Hunter2-Example-비밀',
      totp: 'JBSWY3DPEHPK3PXP',
    });
    await addLogin(f, {
      title: 'Mail',
      url: 'https://mail.example.com',
      userName: 'user@example.com',
      password: 'weak',
    });
    await auditVaultScreens(page, f, 'light');
  });

  test('panel screens in the dark theme', async ({ page }) => {
    const f = await createVault(page, '/?dark');
    await expect(page.locator('html')).toHaveClass(/dark/);
    await addLogin(f, {
      title: 'Example Shop',
      url: 'https://shop.example.com/login',
      userName: 'user@example.com',
      password: 'Hunter2-Example-비밀',
      totp: 'JBSWY3DPEHPK3PXP',
    });
    await auditVaultScreens(page, f, 'dark');
    // Switching the theme while open re-derives the readable colours.
    await fake(page, 'setDark', false);
    await expectAccessible(f, 'vault list after switching to light');
  });

  test('the Lovelace card, locked and unlocked', async ({ page }) => {
    const f = await createVault(page);
    await addLogin(f, {
      title: 'Example Shop',
      url: 'https://shop.example.com/login',
      userName: 'user@example.com',
      password: 'Hunter2-Example-비밀',
    });
    // The frame gathers uploads for a moment: export once the login is in.
    await expect.poll(async () => (await fake<number[]>(page, 'revisions'))[0] ?? 0).toBe(2);
    const [vaultId] = await fake<string[]>(page, 'vaultIds');
    const data = await fake<string>(page, 'exportVault', vaultId);
    await page.goto(`${base()}/?manual`);
    const id = await fake<string>(page, 'importVault', 'Personal', data);
    await fake(page, 'startCard', { vault_id: id, title: 'Passwords' });
    const card = page.locator('ha-secure-keypass-card').locator('iframe').contentFrame();
    await expect(card.locator('#password')).toBeVisible();
    await expectAccessible(page, 'dashboard page with the card');
    await expectAccessible(card, 'card, locked');
    await card.locator('#password').fill(MASTER);
    await card.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(card.locator('#card-table tbody tr')).toHaveCount(1);
    await expectAccessible(card, 'card, unlocked');
  });

  test('keyboard only: create a vault, add a login, use menus and tabs, lock, unlock', async ({
    page,
  }) => {
    await page.goto(base());
    const f = frame(page);
    await expect(f.locator('#password')).toBeVisible();

    await tabTo(page, f.locator('#password'));
    await page.keyboard.type(MASTER);
    await tabTo(page, f.locator('#confirm'));
    await page.keyboard.type(MASTER);
    await tabTo(page, f.getByRole('checkbox'));
    await page.keyboard.press('Space');
    await tabTo(page, f.getByRole('button', { name: 'Create vault' }));
    await page.keyboard.press('Enter');
    const later = f.locator('#kit-dialog').getByRole('button', { name: 'Later' });
    await expect(later).toBeVisible();
    await tabTo(page, later);
    await page.keyboard.press('Enter');
    await expect(f.locator('#kit-dialog')).toHaveCount(0);

    await tabTo(page, f.locator('#add'));
    await page.keyboard.press('Enter');
    const editor = f.locator('#entry-dialog');
    await expect(editor).toBeVisible();
    await tabTo(page, editor.locator('input[name="title"]'));
    await page.keyboard.type('Example Shop');
    await tabTo(page, editor.locator('input[name="username"]'));
    await page.keyboard.type('user@example.com');
    await tabTo(page, editor.locator('input[name="password"]'));
    await page.keyboard.type('Hunter2-Example');
    // Tabs: arrow keys move between them and select.
    await tabTo(page, editor.locator('#tab-entry'));
    await page.keyboard.press('ArrowRight');
    await expect(editor.locator('#tab-advanced')).toHaveAttribute('aria-selected', 'true');
    expect(await isFocused(editor.locator('#tab-advanced'))).toBe(true);
    await page.keyboard.press('Home');
    await expect(editor.locator('#tab-entry')).toHaveAttribute('aria-selected', 'true');
    await tabTo(page, editor.locator('input[name="password"]'));
    await page.keyboard.press('Enter');
    await expect(editor).toBeHidden();
    await expect(row(f, 'Example Shop')).toBeVisible();

    // A menu: focus moves in, arrows move, Escape returns to the button.
    const tools = f.locator('#menu-tools');
    await tabTo(page, tools);
    await page.keyboard.press('Enter');
    expect(await isFocused(f.locator('#open-generator-tool'))).toBe(true);
    await page.keyboard.press('ArrowDown');
    expect(await isFocused(f.locator('#open-reports'))).toBe(true);
    await page.keyboard.press('End');
    expect(await isFocused(f.locator('#open-shortcuts'))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(f.locator('#menu-tools-list')).toHaveCount(0);
    expect(await isFocused(tools)).toBe(true);

    // A menu item opens a dialog; closing it returns focus to the menu button.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    expect(await isFocused(f.locator('#open-reports'))).toBe(true);
    await page.keyboard.press('Enter');
    await expect(f.locator('#reports')).toBeVisible();
    await tabTo(page, f.locator('#reports-health'));
    await page.keyboard.press('End');
    await expect(f.locator('#reports-passkeys')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Escape');
    await expect(f.locator('#reports')).toHaveCount(0);
    expect(await isFocused(tools)).toBe(true);

    await tabTo(page, f.locator('#lock'));
    await page.keyboard.press('Enter');
    await tabTo(page, f.locator('#password'));
    await page.keyboard.type(MASTER);
    await page.keyboard.press('Enter');
    await expect(row(f, 'Example Shop')).toBeVisible();
  });

  test('focus is always visible', async ({ page }) => {
    const f = await createVault(page);
    await addLogin(f, {
      title: 'Example Shop',
      url: 'https://shop.example.com/login',
      userName: 'user@example.com',
      password: 'Hunter2-Example-비밀',
    });
    await f.locator('#search-input').focus();
    const stops = await tabThrough(page, f, 60, 'vault view');
    expect(stops.length).toBeGreaterThan(8);

    await row(f, 'Example Shop').getByRole('button', { name: 'Edit' }).click();
    await expect(f.locator('#entry-dialog')).toBeVisible();
    await tabThrough(page, f, 30, 'entry editor');
    // Tab past the last control leaves the frame for the page around it
    // (the dialog is modal only inside the frame); Escape needs focus inside.
    await f.locator('#entry-dialog input[name="title"]').focus();
    await page.keyboard.press('Escape');
    await expect(f.locator('#entry-dialog')).toBeHidden();

    await f.locator('#lock').click();
    await f.locator('#password').focus();
    await tabThrough(page, f, 10, 'unlock screen');
  });
});
