/**
 * Panel e2e (M1 acceptance): the real shell and sandboxed frame in Chromium
 * against a fake Home Assistant API.
 *
 * - create a vault, add a login, see saved date / site / address / username /
 *   masked password, reveal it only with the button
 * - vault strings render as text (I9), uploads carry only ciphertext (I2)
 * - lock / unlock, copy, runtime language switch
 * - no unlock screen over plain HTTP
 * - KeePassXC opens what the panel wrote and vice versa (when keepassxc-cli
 *   is installed; CI installs it)
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type FrameLocator, type Page } from '@playwright/test';
import { startServer } from './server.mjs';

const MASTER = 'violet tractor quietly sings 7 tunes';
const LOGIN = {
  title: 'Example Shop',
  url: 'https://shop.example.com/login',
  userName: 'user@example.com',
  password: 'Hunter2-Example-비밀',
};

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

function frame(page: Page): FrameLocator {
  return page.frameLocator('ha-secure-keypass-panel iframe');
}

async function createVault(page: Page, path = '/'): Promise<FrameLocator> {
  await page.goto(`${base()}${path}`);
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
  login: { title: string; url: string; userName: string; password: string; notes?: string },
): Promise<void> {
  await f.getByRole('button', { name: 'Add login' }).click();
  const dialog = f.locator('#entry-dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('input[name="title"]').fill(login.title);
  await dialog.locator('input[name="url"]').fill(login.url);
  await dialog.locator('input[name="username"]').fill(login.userName);
  await dialog.locator('input[name="password"]').fill(login.password);
  if (login.notes) await dialog.locator('textarea[name="notes"]').fill(login.notes);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();
}

/** Waits until the fake server holds at least `revision` of the first vault. */
async function waitForRevision(page: Page, revision: number): Promise<void> {
  await expect
    .poll(async () => {
      const revisions = await page.evaluate(() =>
        (window as unknown as { __fake: { revisions(): number[] } }).__fake.revisions(),
      );
      return revisions[0] ?? 0;
    })
    .toBeGreaterThanOrEqual(revision);
}

async function uploadsAsText(page: Page): Promise<string[]> {
  const uploads = await page.evaluate(() =>
    (window as unknown as { __fake: { uploads(): string[] } }).__fake.uploads(),
  );
  return uploads.map((b64) => Buffer.from(b64, 'base64').toString('latin1'));
}

/** Heights of the panel, its title bar and its frame, in CSS pixels. */
async function panelHeights(
  page: Page,
): Promise<{ window: number; panel: number; bar: number; frame: number }> {
  return page.evaluate(() => {
    const panel = document.querySelector('ha-secure-keypass-panel') as HTMLElement;
    const height = (element: Element | null) => element?.getBoundingClientRect().height ?? 0;
    return {
      window: window.innerHeight,
      panel: height(panel),
      bar: height(panel.firstElementChild),
      frame: height(panel.querySelector('iframe')),
    };
  });
}

test('the frame fills the window below the title bar inside ha-panel-custom', async ({ page }) => {
  // Home Assistant's <ha-panel-custom> has no height of its own; a panel that
  // took `height: 100%` from it showed the vault in a 150px strip.
  await page.setViewportSize({ width: 660, height: 657 });
  await page.goto(`${base()}/`);
  await expect(frame(page).locator('#password')).toBeVisible();
  let heights = await panelHeights(page);
  expect(heights.bar).toBeGreaterThan(0);
  expect(heights.panel).toBeCloseTo(heights.window, 0);
  expect(heights.frame).toBeCloseTo(heights.window - heights.bar, 0);

  // It follows the window, and leaves room for the safe-area padding Home
  // Assistant puts around the panel on phones.
  await page.addStyleTag({
    content: 'html { --safe-area-inset-top: 20px; --safe-area-inset-bottom: 10px; }',
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect.poll(async () => (await panelHeights(page)).panel).toBeCloseTo(870, 0);
  heights = await panelHeights(page);
  expect(heights.frame).toBeCloseTo(870 - heights.bar, 0);
  const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  expect(pageHeight).toBeLessThanOrEqual(900);
});

/** How far the vault frame's document runs past the frame (0: no scroll bar). */
async function frameOverflow(page: Page): Promise<number> {
  const vaultFrame = page.frames().find((candidate) => candidate.url().includes('/frame.html'));
  if (!vaultFrame) throw new Error('no vault frame');
  return vaultFrame.evaluate(
    () => document.documentElement.scrollHeight - document.documentElement.clientHeight,
  );
}

test('the create, vault and unlock screens fit the frame without a scroll bar', async ({
  page,
}) => {
  // A view's top margin collapsed through the app element, so the document
  // was that margin taller than the frame (48px on the unlock screen).
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${base()}/`);
  const f = frame(page);
  await expect(f.locator('#password')).toBeVisible();
  expect(await frameOverflow(page), 'create').toBe(0);

  await f.locator('#password').fill(MASTER);
  await f.locator('#confirm').fill(MASTER);
  await f.getByRole('checkbox').check();
  await f.getByRole('button', { name: 'Create vault' }).click();
  await f.locator('#kit-dialog').getByRole('button', { name: 'Later' }).click();
  await expect(f.getByText('No logins yet. Add your first one.')).toBeVisible();
  expect(await frameOverflow(page), 'vault').toBe(0);

  await f.locator('#lock').click();
  await expect(f.getByRole('heading', { name: 'Unlock vault' })).toBeVisible();
  expect(await frameOverflow(page), 'unlock').toBe(0);
});

test('creates a vault and lists logins with a masked password', async ({ page }) => {
  const f = await createVault(page);
  await addLogin(f, LOGIN);
  const row = f.locator('tbody tr').first();
  await expect(row).toContainText(LOGIN.title);
  await expect(row).toContainText('shop.example.com');
  await expect(row).toContainText(LOGIN.userName);
  await expect(row).toContainText('••••••••');
  await expect(row).toContainText(String(new Date().getFullYear()));
  await expect(f.getByText(LOGIN.password)).toHaveCount(0);

  await row.getByRole('button', { name: 'Show password' }).click();
  await expect(row.locator('[data-revealed]')).toHaveText(LOGIN.password);
  await row.getByRole('button', { name: 'Hide password' }).click();
  await expect(f.getByText(LOGIN.password)).toHaveCount(0);
  await waitForRevision(page, 2);
  await expect(f.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();

  // I2 end to end: what left the frame is KDBX ciphertext, never plaintext.
  const uploads = await uploadsAsText(page);
  expect(uploads.length).toBeGreaterThanOrEqual(2);
  for (const text of uploads) {
    expect(text.charCodeAt(0)).toBe(0x03);
    for (const secret of [MASTER, LOGIN.password, LOGIN.userName, LOGIN.title]) {
      expect(text.includes(secret)).toBe(false);
    }
  }
  const ws = JSON.stringify(
    await page.evaluate(() =>
      (window as unknown as { __fake: { wsCalls(): unknown } }).__fake.wsCalls(),
    ),
  );
  for (const secret of [MASTER, LOGIN.password, LOGIN.userName, LOGIN.title, 'shop.example.com']) {
    expect(ws.includes(secret)).toBe(false);
  }
});

test('renders vault strings as text, never as markup (I9)', async ({ page }) => {
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  const f = await createVault(page);
  const xss = {
    title: '<img src=x onerror="window.__xss=1">',
    url: 'javascript:window.__xss=3',
    userName: '<script>window.__xss=2</script>',
    password: '"><svg onload=alert(1)>',
    notes: '<b>bold</b>',
  };
  await addLogin(f, xss);
  const row = f.locator('tbody tr').first();
  await expect(row).toContainText(xss.title);
  await expect(row).toContainText(xss.userName);
  await expect(row).toContainText(xss.url);
  // No element was created from the strings and no script ran.
  await expect(f.locator('tbody img')).toHaveCount(0);
  await expect(f.locator('tbody script')).toHaveCount(0);
  await expect(row.locator('button.link')).toHaveCount(0);
  await row.getByRole('button', { name: 'Show password' }).click();
  await expect(row.locator('[data-revealed]')).toHaveText(xss.password);
  await expect(f.locator('tbody svg[onload]')).toHaveCount(0);
  const frameHandle = page.frames().find((candidate) => candidate.url().includes('frame.html'))!;
  expect(
    await frameHandle.evaluate(() => (window as unknown as { __xss?: number }).__xss),
  ).toBeUndefined();
  expect(
    await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
  ).toBeUndefined();
  expect(dialogs).toEqual([]);
});

test('locks and unlocks with the master password', async ({ page }) => {
  const f = await createVault(page);
  await addLogin(f, LOGIN);
  await waitForRevision(page, 2);
  await f.locator('#lock').click();
  await expect(f.getByRole('heading', { name: 'Unlock vault' })).toBeVisible();
  await expect(f.getByText(LOGIN.title)).toHaveCount(0);

  await f.locator('#password').fill('not the password');
  await f.getByRole('button', { name: 'Unlock' }).click();
  await expect(f.getByRole('alert')).toContainText('Wrong master password');

  await f.locator('#password').fill(MASTER);
  await f.getByRole('button', { name: 'Unlock' }).click();
  await expect(f.locator('tbody tr').first()).toContainText(LOGIN.title);
});

test('groups accounts of the same site as account 1, 2', async ({ page }) => {
  const f = await createVault(page);
  await addLogin(f, LOGIN);
  await addLogin(f, { ...LOGIN, title: 'Example Shop (work)', userName: 'work@example.com' });
  await addLogin(f, { title: 'Router', url: 'http://192.0.2.1', userName: 'admin', password: 'r' });
  await f.locator('#group-by-site').click();
  const shop = f.locator('tbody.site-group', { hasText: 'shop.example.com' });
  await expect(shop.locator('tr.site-row')).toContainText('2 logins');
  await expect(shop.locator('tr[data-entry]').nth(0)).toContainText('Account 1');
  await expect(shop.locator('tr[data-entry]').nth(1)).toContainText('Account 2');
  const router = f.locator('tbody.site-group', { hasText: '192.0.2.1' });
  await expect(router.locator('tr[data-entry]')).toHaveCount(1);
  await expect(router).not.toContainText('Account 1');
});

test('lock_requested from Home Assistant locks the frame', async ({ page }) => {
  const f = await createVault(page);
  await page.evaluate(() =>
    (window as unknown as { __fake: { lockAll(): void } }).__fake.lockAll(),
  );
  await expect(f.getByRole('heading', { name: 'Unlock vault' })).toBeVisible();
});

test('a "lock all" missed while disconnected locks the frame on reconnect (M5)', async ({
  page,
}) => {
  type Fake = { __fake: { reconnect(): void; lockAllWhileAway(): void } };
  const f = await createVault(page);
  await addLogin(f, LOGIN);
  // Reconnected with nothing missed: the vault stays open.
  await page.evaluate(() => (window as unknown as Fake).__fake.reconnect());
  await page.waitForTimeout(300);
  await expect(f.getByRole('heading', { name: 'Unlock vault' })).toHaveCount(0);
  await expect(f.locator('tbody tr').first()).toContainText(LOGIN.title);

  await page.evaluate(() => {
    const fake = (window as unknown as Fake).__fake;
    fake.lockAllWhileAway();
    fake.reconnect();
  });
  await expect(f.getByRole('heading', { name: 'Unlock vault' })).toBeVisible();
});

test('copies a password inside the frame', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base() });
  const f = await createVault(page);
  await addLogin(f, LOGIN);
  await f.locator('tbody tr').first().getByRole('button', { name: 'Copy password' }).click();
  // The toast says "Copied."; the countdown says when it clears (M11).
  await expect(f.getByText('Copied.', { exact: true })).toBeVisible();
  await expect(f.locator('#clipboard-countdown')).toContainText('Clipboard clears in');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(LOGIN.password);
});

test('switches language at runtime', async ({ page }) => {
  const f = await createVault(page);
  await addLogin(f, LOGIN);
  await expect(f.getByRole('columnheader', { name: 'Site' })).toBeVisible();

  // Home Assistant's language follows through while the preference is "auto".
  await page.evaluate(() =>
    (window as unknown as { __fake: { setLanguage(l: string): void } }).__fake.setLanguage('ko'),
  );
  await expect(f.getByRole('columnheader', { name: '사이트명' })).toBeVisible();
  await expect(f.getByRole('columnheader', { name: '저장일' })).toBeVisible();

  // An explicit choice in the settings wins.
  await f.getByRole('button', { name: '설정' }).click();
  await f.locator('select[name="language"]').selectOption('en');
  await f.locator('#settings-dialog').getByRole('button', { name: '저장', exact: true }).click();
  await expect(f.getByRole('columnheader', { name: 'Site' })).toBeVisible();
  await expect(f.getByRole('columnheader', { name: 'Saved' })).toBeVisible();
});

test('lists, renames and revokes connected browsers (M2)', async ({ page }) => {
  const f = await createVault(page);
  await page.evaluate(() =>
    (window as unknown as { __fake: { addDevice(name: string): string } }).__fake.addDevice(
      'Work laptop',
    ),
  );
  await f.getByRole('button', { name: 'Settings' }).click();
  await f.locator('#settings-dialog').getByRole('tab', { name: 'Browsers and data' }).click();
  const list = f.locator('.device-list');
  await expect(list.locator('.device-name')).toHaveText('Work laptop');
  await expect(list).toContainText('Extension 0.1.0');

  await list.getByRole('button', { name: 'Rename' }).click();
  await list.getByLabel('Browser name').fill('Home desktop');
  await list.getByLabel('Browser name').press('Enter');
  await expect(list.locator('.device-name')).toHaveText('Home desktop');
  // Enter in the rename field did not save and close the settings.
  await expect(f.locator('#settings-dialog')).toBeVisible();

  page.once('dialog', (dialog) => void dialog.accept());
  await list.getByRole('button', { name: 'Revoke: Home desktop' }).click();
  await expect(f.locator('#devices-empty')).toBeVisible();
  const calls = await page.evaluate(() =>
    (window as unknown as { __fake: { wsCalls(): { type: string }[] } }).__fake
      .wsCalls()
      .map((call) => call.type),
  );
  expect(calls).toEqual(
    expect.arrayContaining([
      'ha_secure_keypass/devices/list',
      'ha_secure_keypass/devices/rename',
      'ha_secure_keypass/devices/revoke',
    ]),
  );
});

test('does not start the vault frame over plain HTTP', async ({ page }) => {
  await page.goto(`http://haskp-insecure.test:${port}/`);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
  await expect(page.getByRole('heading', { name: 'HTTPS is required' })).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect(page.getByText('Master password')).toHaveCount(0);
});

// ------------------------------------------------------------- KeePassXC

const CLI = process.env.KEEPASSXC_CLI ?? 'keepassxc-cli';
const hasCli = spawnSync(CLI, ['--version'], { encoding: 'utf8' }).status === 0;

function cli([command, ...rest]: string[], stdinLines: string[]): string {
  const result = spawnSync(CLI, [command!, '-q', ...rest], {
    input: `${stdinLines.join('\n')}\n`,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`keepassxc-cli ${command} failed: ${result.stderr}`);
  return result.stdout;
}

test.describe('KeePassXC interop', () => {
  test.skip(
    !hasCli && process.env.HASKP_REQUIRE_KEEPASSXC !== '1',
    'keepassxc-cli is not installed',
  );

  test('KeePassXC opens the vault the panel created', async ({ page }) => {
    const f = await createVault(page);
    await addLogin(f, LOGIN);
    await waitForRevision(page, 2);
    const [vaultId] = await page.evaluate(() =>
      (window as unknown as { __fake: { vaultIds(): string[] } }).__fake.vaultIds(),
    );
    const b64 = await page.evaluate(
      (id) =>
        (window as unknown as { __fake: { exportVault(id: string): string } }).__fake.exportVault(
          id,
        ),
      vaultId!,
    );
    const dir = mkdtempSync(join(tmpdir(), 'haskp-e2e-'));
    try {
      const file = join(dir, 'panel.kdbx');
      writeFileSync(file, Buffer.from(b64, 'base64'));
      expect(cli(['ls', '-R', '-f', file], [MASTER])).toContain(LOGIN.title);
      expect(cli(['show', '-s', '-a', 'Password', file, LOGIN.title], [MASTER]).trim()).toBe(
        LOGIN.password,
      );
      expect(cli(['show', '-a', 'UserName', file, LOGIN.title], [MASTER]).trim()).toBe(
        LOGIN.userName,
      );
      expect(cli(['show', '-a', 'URL', file, LOGIN.title], [MASTER]).trim()).toBe(LOGIN.url);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('the panel opens a vault created by KeePassXC', async ({ page }) => {
    const dir = mkdtempSync(join(tmpdir(), 'haskp-e2e-'));
    try {
      const file = join(dir, 'kpxc.kdbx');
      cli(['db-create', '--set-password', '-t', '200', file], [MASTER, MASTER]);
      cli(
        [
          'add',
          '-u',
          'kpxc-user',
          '--url',
          'https://kpxc.example.org',
          '-p',
          file,
          'Made in KeePassXC',
        ],
        [MASTER, 'kpxc-pass', 'kpxc-pass'],
      );
      const b64 = readFileSync(file).toString('base64');
      await page.goto(`${base()}/?manual`);
      await page.evaluate(
        (data) =>
          (
            window as unknown as { __fake: { importVault(l: string, d: string): string } }
          ).__fake.importVault('KeePassXC vault', data),
        b64,
      );
      await page.evaluate(() =>
        (window as unknown as { __fake: { startPanel(): Promise<void> } }).__fake.startPanel(),
      );
      const f = frame(page);
      await f.locator('#password').fill(MASTER);
      await f.getByRole('button', { name: 'Unlock' }).click();
      const row = f.locator('tbody tr').first();
      await expect(row).toContainText('Made in KeePassXC');
      await expect(row).toContainText('kpxc-user');
      await expect(row).toContainText('kpxc.example.org');
      await row.getByRole('button', { name: 'Show password' }).click();
      await expect(row.locator('[data-revealed]')).toHaveText('kpxc-pass');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
