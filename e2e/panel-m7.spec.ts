/**
 * Panel e2e for the M7 app settings: compact mode (KeePassXC
 * `GUI_CompactMode`), the cover that hides the vault while the window is not
 * active (the web stand-in for KeePassXC's screen capture protection, PARITY
 * "화면 캡처 방지"), and the settings file (`Config::importSettings`).
 */
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type FrameLocator, type Page } from '@playwright/test';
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

async function prefs(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() =>
    (window as unknown as { __fake: { prefs(): Record<string, unknown> } }).__fake.prefs(),
  );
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

/** What the shell sees of the window: `document.hasFocus()` decides `window_active`. */
async function setWindowFocus(page: Page, focused: boolean): Promise<void> {
  await page.evaluate((value) => {
    document.hasFocus = () => value;
    window.dispatchEvent(new Event(value ? 'focus' : 'blur'));
  }, focused);
}

test('compact mode, the cover while the window is inactive and the settings file (M7)', async ({
  page,
}) => {
  const f = await createVault(page);
  const html = f.locator('html');
  await expect(html).not.toHaveAttribute('data-density', 'compact');

  await f.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = f.locator('#settings-dialog');
  // M11: compact is one of the densities on the Appearance tab, applied at once.
  await settings.getByRole('tab', { name: 'Appearance' }).click();
  await settings.getByRole('radio', { name: 'Compact' }).check();
  await expect(html).toHaveAttribute('data-density', 'compact');
  await settings.getByRole('tab', { name: 'Display and editing' }).click();
  await settings.getByLabel('Hide the vault while this window is not active').check();
  await settings.getByRole('button', { name: 'Save' }).click();
  await expect(settings).toHaveCount(0);
  await expect(html).toHaveAttribute('data-density', 'compact');
  await expect.poll(async () => (await prefs(page)).compact).toBe(true);
  expect((await prefs(page)).hide_when_inactive).toBe(true);

  // Another window takes the focus: the vault is covered, dialogs included.
  const cover = f.locator('#privacy-cover');
  await expect(cover).toHaveCount(0);
  await setWindowFocus(page, false);
  await expect(cover).toBeVisible();
  await expect(cover).toContainText('Hidden while this window is not active');
  // Escape does not lift it; coming back to the window does.
  await page.keyboard.press('Escape');
  await expect(cover).toBeVisible();
  await setWindowFocus(page, true);
  await expect(cover).toHaveCount(0);
  await expect(f.getByText('No logins yet. Add your first one.')).toBeVisible();

  // The settings file holds the preferences only, and brings them back.
  await f.getByRole('button', { name: 'Settings', exact: true }).click();
  await settings.getByRole('tab', { name: 'Browsers and data' }).click();
  const download = page.waitForEvent('download');
  await settings.locator('#export-settings').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('ha-secure-keypass-settings.json');
  const text = readFileSync((await file.path())!, 'utf8');
  const saved = JSON.parse(text) as Record<string, unknown>;
  expect(JSON.stringify(saved)).toContain('"compact":true');
  expect(text).not.toContain(MASTER);

  await settings.getByRole('tab', { name: 'Appearance' }).click();
  await settings.locator('input[name="appearance-density"][value="normal"]').check();
  await settings.getByRole('tab', { name: 'Display and editing' }).click();
  await settings.getByLabel('Hide the vault while this window is not active').uncheck();
  await settings.getByRole('button', { name: 'Save' }).click();
  await expect(html).not.toHaveAttribute('data-density', 'compact');
  await expect.poll(async () => (await prefs(page)).compact).toBe(false);

  await f.getByRole('button', { name: 'Settings', exact: true }).click();
  await settings.getByRole('tab', { name: 'Browsers and data' }).click();
  await settings.locator('#import-settings').setInputFiles({
    name: 'ha-secure-keypass-settings.json',
    mimeType: 'application/json',
    buffer: Buffer.from(text),
  });
  await expect(settings).toHaveCount(0);
  await expect(html).toHaveAttribute('data-density', 'compact');
  await expect.poll(async () => (await prefs(page)).hide_when_inactive).toBe(true);

  // Something that is not a settings file changes nothing.
  await f.getByRole('button', { name: 'Settings', exact: true }).click();
  await settings.getByRole('tab', { name: 'Browsers and data' }).click();
  await settings.locator('#import-settings').setInputFiles({
    name: 'notes.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{"hello": "world"}'),
  });
  await expect(settings).toBeVisible();
  expect((await prefs(page)).compact).toBe(true);
});
