/**
 * Panel e2e for M11, themes and appearance: the theme gallery applies a
 * theme at once and saves it to the Home Assistant user, "Automatic" follows
 * Home Assistant's dark mode, an accent colour that would be unreadable is
 * adjusted (and the panel says so), "Undo changes" brings the opening look
 * back, density, corners, text size and the card list change the layout,
 * and the audit in e2e/a11y.ts passes in a light, a dark and the
 * high-contrast theme. Every test also fails on a CSP violation in the frame.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type FrameLocator, type Locator, type Page } from '@playwright/test';
import { expectAccessible } from './a11y';
import { startServer } from './server.mjs';

const MASTER = 'copper lantern drifts 4 slow rivers';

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

function fake<T>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    ([name, params]) =>
      (window as unknown as { __fake: Record<string, (...a: unknown[]) => unknown> }).__fake[
        name as string
      ]!(...(params as unknown[])),
    [method, args] as const,
  ) as Promise<T>;
}

const frame = (page: Page): FrameLocator => page.frameLocator('ha-secure-keypass-panel iframe');
const prefs = (page: Page) => fake<Record<string, unknown>>(page, 'prefs');

async function createVault(page: Page, path = '/'): Promise<FrameLocator> {
  await page.goto(`${base()}${path}`);
  const f = frame(page);
  await f.locator('#password').fill(MASTER);
  await f.locator('#confirm').fill(MASTER);
  await f.getByRole('checkbox').check();
  await f.getByRole('button', { name: 'Create vault' }).click();
  await f.locator('#kit-dialog').getByRole('button', { name: 'Later' }).click();
  await expect(f.getByText('No logins yet. Add your first one.')).toBeVisible();
  return f;
}

async function addLogin(f: FrameLocator, title: string, url: string): Promise<void> {
  await f.locator('#add').click();
  const dialog = f.locator('#entry-dialog');
  await dialog.locator('input[name="title"]').fill(title);
  await dialog.locator('input[name="url"]').fill(url);
  await dialog.locator('input[name="username"]').fill('user@example.com');
  await dialog.locator('input[name="password"]').fill('correct-horse-battery-9');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
}

async function openAppearance(f: FrameLocator): Promise<Locator> {
  await f.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = f.locator('#settings-dialog');
  await settings.getByRole('tab', { name: 'Appearance' }).click();
  await expect(settings.locator('#as-panel-appearance')).toBeVisible();
  return settings;
}

/** A computed custom property (or property) of the frame's root element. */
function rootStyle(f: FrameLocator, name: string): Promise<string> {
  return f
    .locator('html')
    .evaluate((root, prop) => getComputedStyle(root).getPropertyValue(prop).trim(), name);
}

/** The background the vault list actually shows (the page behind it). */
const bodyBackground = (f: FrameLocator) =>
  f.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor);

// ------------------------------------------------------------------ tests

test('the theme gallery applies a theme at once and saves it to the user', async ({ page }) => {
  const f = await createVault(page);
  const html = f.locator('html');
  await expect(html).toHaveAttribute('data-theme-id', 'ha');
  const haBackground = await bodyBackground(f);

  const settings = await openAppearance(f);
  // Ten choices: Home Assistant, automatic and the nine fixed themes.
  await expect(settings.locator('[data-theme-choice]')).toHaveCount(11);
  await settings.locator('[data-theme-choice="midnight"]').click();
  await expect(html).toHaveAttribute('data-theme-id', 'midnight');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  expect(await bodyBackground(f)).toBe('rgb(10, 15, 30)');
  await expect.poll(async () => (await prefs(page)).theme).toBe('midnight');
  expect(await rootStyle(f, '--haskp-hero-from')).toBe('#1d3b8a');

  // Locked, the panel keeps the theme (it comes with the settings, not the vault).
  await settings.getByRole('button', { name: 'Cancel' }).click();
  await f.locator('#lock').click();
  await expect(f.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
  await expect(f.locator('html')).toHaveAttribute('data-theme-id', 'midnight');
  await f.locator('#password').fill(MASTER);
  await f.locator('#password').press('Enter');
  await expect(f.locator('#lock')).toBeVisible();

  // Undo goes back to the look the dialog opened with.
  const again = await openAppearance(f);
  await again.locator('[data-theme-choice="paper"]').click();
  await expect(f.locator('html')).toHaveAttribute('data-theme-id', 'paper');
  await expect(f.locator('html')).toHaveAttribute('data-theme', 'light');
  await again.locator('#appearance-undo').click();
  await expect(f.locator('html')).toHaveAttribute('data-theme-id', 'midnight');
  await expect.poll(async () => (await prefs(page)).theme).toBe('midnight');
  await expect(again.locator('#appearance-undo')).toBeDisabled();

  // "Default look" is Home Assistant's theme again.
  await again.locator('#appearance-reset').click();
  await expect(f.locator('html')).toHaveAttribute('data-theme-id', 'ha');
  expect(await bodyBackground(f)).toBe(haBackground);
  await expect.poll(async () => (await prefs(page)).theme).toBe('ha');
});

test('automatic follows the dark mode of Home Assistant', async ({ page }) => {
  const f = await createVault(page);
  const settings = await openAppearance(f);
  await settings.locator('[data-theme-choice="auto"]').click();
  await settings.locator('select[name="appearance-theme_light"]').selectOption('glacier');
  await settings.locator('select[name="appearance-theme_dark"]').selectOption('aurora');
  await expect(f.locator('html')).toHaveAttribute('data-theme-id', 'glacier');
  await expect.poll(async () => (await prefs(page)).theme_dark).toBe('aurora');

  await fake(page, 'setDark', true);
  await expect(f.locator('html')).toHaveAttribute('data-theme-id', 'aurora');
  await expect(f.locator('html')).toHaveAttribute('data-theme', 'dark');
  await fake(page, 'setDark', false);
  await expect(f.locator('html')).toHaveAttribute('data-theme-id', 'glacier');
});

test('an accent colour is kept readable and the panel says when it changed it', async ({
  page,
}) => {
  const f = await createVault(page);
  const settings = await openAppearance(f);
  await settings.locator('[data-theme-choice="paper"]').click();
  const accent = settings.locator('#appearance-accent');

  // A dark blue reads well on paper: used as it is.
  await accent.fill('#1d3a8f');
  await expect.poll(async () => (await prefs(page)).accent).toBe('#1d3a8f');
  expect(await rootStyle(f, '--haskp-primary-fill')).toBe('#1d3a8f');
  await expect(settings.locator('#accent-adjusted')).toHaveCount(0);

  // Pale yellow does not: the panel darkens it and says so.
  await accent.fill('#fff176');
  await expect.poll(async () => (await prefs(page)).accent).toBe('#fff176');
  await expect(settings.locator('#accent-adjusted')).toBeVisible();
  expect(await rootStyle(f, '--haskp-primary')).not.toBe('#fff176');

  await settings.locator('#appearance-accent-reset').click();
  await expect.poll(async () => (await prefs(page)).accent).toBe('');
  expect(await rootStyle(f, '--haskp-primary-fill')).toBe('#2d55c8');
});

test('density, corners, text size, motion and the card list', async ({ page }) => {
  const f = await createVault(page);
  await addLogin(f, 'Example Shop', 'https://shop.example.com');
  await addLogin(f, 'Example Mail', 'https://mail.example.com');
  const html = f.locator('html');
  const fontSize = () => html.evaluate((root) => getComputedStyle(root).fontSize);
  expect(await fontSize()).toBe('15px');

  const settings = await openAppearance(f);
  await settings.getByRole('radio', { name: 'Spacious' }).check();
  await expect(html).toHaveAttribute('data-density', 'comfortable');
  await settings.getByRole('radio', { name: 'Compact' }).check();
  await expect(html).toHaveAttribute('data-density', 'compact');
  // M7's switch follows, so an older panel shows the same.
  await expect.poll(async () => (await prefs(page)).compact).toBe(true);

  await settings.getByRole('radio', { name: 'Round' }).check();
  expect(await rootStyle(f, '--haskp-radius')).toBe('20px');
  await settings.getByRole('radio', { name: '125%' }).check();
  await expect.poll(fontSize).toBe('17.5px');

  await settings.locator('#appearance-animations').uncheck();
  await expect(html).toHaveAttribute('data-motion', 'reduced');
  expect(await rootStyle(f, '--haskp-motion')).toBe('0');

  await settings.getByRole('radio', { name: 'Cards' }).check();
  await expect.poll(async () => (await prefs(page)).list_style).toBe('cards');
  await settings.getByRole('button', { name: 'Cancel' }).click();
  const table = f.locator('table[role="grid"]');
  await expect(table).toHaveClass(/cards/);
  // Cards sit side by side, and the rows keep working as rows.
  const boxes = await f
    .locator('tbody tr[data-entry]')
    .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().top));
  expect(boxes).toHaveLength(2);
  expect(Math.abs(boxes[0]! - boxes[1]!)).toBeLessThan(2);
  await f.locator('tbody tr[data-entry]').first().click();
  await expect(f.locator('tbody tr[data-entry]').first()).toHaveAttribute('aria-selected', 'true');

  const saved = await prefs(page);
  expect(saved).toMatchObject({
    density: 'compact',
    radius: 'round',
    font_scale: 125,
    animations: false,
    list_style: 'cards',
  });
});

for (const theme of ['paper', 'midnight', 'contrast'] as const) {
  test(`the panel passes the accessibility audit in the ${theme} theme`, async ({ page }) => {
    const f = await createVault(page);
    await addLogin(f, 'Example Shop', 'https://shop.example.com');
    const settings = await openAppearance(f);
    await settings.locator(`[data-theme-choice="${theme}"]`).click();
    await expect(f.locator('html')).toHaveAttribute('data-theme-id', theme);
    await expectAccessible(f, `appearance settings (${theme})`);
    await settings.getByRole('tab', { name: 'General' }).click();
    await expectAccessible(f, `general settings (${theme})`);
    await settings.getByRole('button', { name: 'Cancel' }).click();
    await f.locator('tbody tr[data-entry]').first().click();
    await expectAccessible(f, `vault (${theme})`);
    await f.locator('#lock').click();
    await expect(f.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
    await expectAccessible(f, `unlock (${theme})`);
  });
}

// ---------------------------------------------------------------- step 2

test('header band, security score, site avatars, favourites, recent and the clipboard countdown (M11 step 2)', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base() });
  const f = await createVault(page);
  await addLogin(f, 'Shop', 'https://shop.example.com');
  await addLogin(f, 'Mail', 'https://mail.example.org');

  // The band names the vault and scores it; both logins share one password,
  // so the score points at the health check.
  const hero = f.locator('#vault-hero');
  await expect(hero.getByRole('heading')).not.toBeEmpty();
  const score = hero.locator('#security-score');
  await expect(score).toContainText('Security score');
  await expect(score).toContainText('2 passwords to fix');
  await score.click();
  const reports = f.getByRole('dialog', { name: /Reports/ });
  await expect(reports).toBeVisible();
  await page.keyboard.press('Escape');
  // The report's own table has rows too: wait until it is gone.
  await expect(reports).toBeHidden();

  // Letter avatars from the address, the same colour for every page of a site.
  const avatars = f.locator('tbody .avatar');
  await expect(avatars).toHaveCount(2);
  await expect(avatars.first()).toHaveText(/[MS]/);

  // Favourites: the star marks the entry and the sidebar lists it.
  const shopRow = f.locator('tbody tr', { hasText: 'Shop' });
  await shopRow.hover();
  await shopRow.getByRole('button', { name: 'Favourite: Shop' }).click();
  await expect(shopRow.getByRole('button', { name: 'Favourite: Shop' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await f.locator('[data-quick="favorites"] button').click();
  await expect(f.locator('tbody tr')).toHaveCount(1);
  await expect(f.locator('tbody tr')).toContainText('Shop');

  // Copying a password counts as a use: "Recently used" lists it, and the
  // countdown shows until the clipboard is cleared ("Clear now" clears it).
  await f.locator('[data-group] button.label').first().click();
  await f
    .locator('tbody tr', { hasText: 'Mail' })
    .getByRole('button', { name: 'Copy password' })
    .click();
  const countdown = f.locator('#clipboard-countdown');
  await expect(countdown).toContainText(/Clipboard clears in \d+ s/);
  await f.locator('[data-quick="recent"] button').click();
  await expect(f.locator('tbody tr')).toHaveCount(1);
  await expect(f.locator('tbody tr')).toContainText('Mail');
  await countdown.getByRole('button', { name: 'Clear now' }).click();
  await expect(countdown).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('');

  await expectAccessible(f, 'vault with the header band');
});

test('quick find (Ctrl+K): entries and actions from one box, keyboard only (M11 step 2)', async ({
  page,
}) => {
  const f = await createVault(page);
  await addLogin(f, 'Shop', 'https://shop.example.com');
  await addLogin(f, 'Mail', 'https://mail.example.org');
  await f.locator('#search-input').click();

  await page.keyboard.press('Control+K');
  const finder = f.locator('#quick-find');
  await expect(finder).toBeVisible();
  const input = finder.getByRole('combobox', { name: 'Quick find' });
  await expect(input).toBeFocused();
  await expectAccessible(f, 'quick find');

  // Typing narrows entries; Enter shows the first one selected in the list.
  await input.fill('mail');
  await expect(finder.locator('[role="option"][data-entry]')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(finder).toHaveCount(0);
  const selected = f.locator('tbody tr[aria-selected="true"]');
  await expect(selected).toContainText('Mail');
  await expect(selected).toBeFocused();

  // Actions: "Change theme" opens settings on the Appearance tab.
  await page.keyboard.press('Control+K');
  await f.locator('#quick-input').fill('theme');
  await expect(f.locator('[role="option"][data-action="theme"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.keyboard.press('Enter');
  await expect(f.locator('#settings-dialog #as-panel-appearance')).toBeVisible();
  await page.keyboard.press('Escape');

  // "Lock" locks.
  await f.locator('#open-quick-find').click();
  await f.locator('#quick-input').fill('lock');
  await page.keyboard.press('Enter');
  await expect(f.getByRole('heading', { name: 'Unlock vault' })).toBeVisible();
});

test('first-run guide: emergency kit, address to copy, "Connected" when a browser signs in, drop to import (M11 step 2)', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base() });
  const f = await createVault(page);
  const guide = f.locator('#onboarding');
  await expect(guide.getByRole('heading', { name: 'Your vault is ready' })).toBeVisible();
  await expectAccessible(f, 'first-run guide');

  // The kit dialog comes back on demand.
  await guide.locator('#onboarding-kit').click();
  await expect(f.locator('#kit-dialog')).toBeVisible();
  await f.locator('#kit-dialog').getByRole('button', { name: 'Later' }).click();

  // This Home Assistant's address, to paste into the extension.
  await expect(guide.locator('#onboarding-address')).toHaveText(base());
  await guide.locator('#onboarding-copy-address').click();
  // The copy finishes after the click returns.
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(base());

  // A browser signs in: the server's device_added event turns the line green.
  const status = guide.locator('#onboarding-browser-status');
  await expect(status).toContainText('Waiting for a browser');
  await fake(page, 'addDevice', 'Work laptop');
  await expect(status).toContainText('Connected: 1 browser');

  // Dropping a browser's CSV export opens the import dialog with the file.
  await guide.locator('#onboarding-drop').evaluate((zone) => {
    const data = new DataTransfer();
    data.items.add(
      new File(
        ['name,url,username,password\nShop,https://shop.example.com,user@example.com,pw-1\n'],
        'Chrome Passwords.csv',
        {
          type: 'text/csv',
        },
      ),
    );
    zone.dispatchEvent(
      new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }),
    );
  });
  const importDialog = f.locator('haskp-import dialog');
  await expect(importDialog).toBeVisible();
  await expect(importDialog).toContainText('Chrome Passwords.csv');
});

test('quick add: an address names the new login, a password is already generated (M11 step 2)', async ({
  page,
}) => {
  const f = await createVault(page);
  await f.locator('#add').click();
  const dialog = f.locator('#entry-dialog');
  await expect(dialog.locator('input[name="password"]')).not.toHaveValue('');
  await dialog.locator('input[name="url"]').fill('https://shop.example.com/login');
  await dialog.locator('input[name="url"]').blur();
  await expect(dialog.locator('input[name="title"]')).toHaveValue('Example');
  // A name the user typed stays.
  await dialog.locator('input[name="title"]').fill('My shop');
  await dialog.locator('input[name="url"]').fill('https://other.example.net');
  await dialog.locator('input[name="url"]').blur();
  await expect(dialog.locator('input[name="title"]')).toHaveValue('My shop');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(f.locator('tbody .avatar')).toHaveText('M');
});

test('status card: sensors only, setup guidance without them, and its button locks open vaults (M11 step 3)', async ({
  page,
}) => {
  const f = await createVault(page);
  const entity = (entity_id: string, translation_key: string, device_id: string) => ({
    entity_id,
    translation_key,
    device_id,
    platform: 'ha_secure_keypass',
  });
  const lock = entity('button.ha_secure_keypass_lock_all_vaults', 'lock_all', 'service');

  // Statistics off: how to turn them on, and the lock button still there.
  await fake(
    page,
    'startStatusCard',
    {},
    { [lock.entity_id]: 'unknown' },
    { [lock.entity_id]: lock },
  );
  const setupCard = page.locator('ha-secure-keypass-status-card').nth(0);
  await expect(setupCard.locator('#status-setup')).toContainText('No statistics yet');
  await expect(setupCard.locator('#status-score')).toHaveCount(0);

  // A published vault: score ring, counts, the next expiry.
  const entities = {
    [lock.entity_id]: lock,
    'sensor.personal_security_score': entity('sensor.personal_security_score', 'score', 'personal'),
    'sensor.personal_weak_passwords': entity('sensor.personal_weak_passwords', 'weak', 'personal'),
    'sensor.personal_reused_passwords': entity(
      'sensor.personal_reused_passwords',
      'reused',
      'personal',
    ),
    'sensor.personal_expired_entries': entity(
      'sensor.personal_expired_entries',
      'expired',
      'personal',
    ),
    'sensor.personal_next_expiry': entity('sensor.personal_next_expiry', 'next_expiry', 'personal'),
  };
  const inFiveDays = new Date(Date.now() + 5 * 86_400_000 + 3_600_000).toISOString();
  await fake(
    page,
    'startStatusCard',
    { title: 'Family vault' },
    {
      [lock.entity_id]: 'unknown',
      'sensor.personal_security_score': '68',
      'sensor.personal_weak_passwords': '2',
      'sensor.personal_reused_passwords': '0',
      'sensor.personal_expired_entries': '1',
      'sensor.personal_next_expiry': inFiveDays,
    },
    entities,
  );
  const card = page.locator('ha-secure-keypass-status-card').nth(1);
  await expect(card.locator('.title')).toHaveText('Family vault');
  const ring = card.locator('#status-score');
  await expect(ring).toHaveAttribute('aria-label', 'Security score 68 of 100');
  await expect(ring).toHaveAttribute('data-band', 'fair');
  await expect(card.locator('[data-fact="weak"] dd')).toHaveText('2');
  await expect(card.locator('[data-fact="reused"] dd')).toHaveText('0');
  await expect(card.locator('[data-fact="expired"] dd')).toHaveText('1');
  await expect(card.locator('#status-expiry')).toContainText('in 5 days');
  await expectAccessible(page, 'status card');

  // The button entity locks every open vault: the panel above asks again.
  await card.getByRole('button', { name: 'Lock all vaults' }).click();
  await expect(card.getByRole('status')).toHaveText('Lock sent to every open vault.');
  await expect(f.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();
  expect(await fake(page, 'statusPresses')).toEqual([
    { domain: 'button', service: 'press', data: { entity_id: lock.entity_id } },
  ]);
});
