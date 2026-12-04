/**
 * README screenshots (M7) of the panel and the dashboard card, made in the
 * e2e harness (e2e/server.mjs) with synthetic data only: example.com sites,
 * test passwords. Run after `npm run build`:
 *
 *   node scripts/make-screenshots.mjs [folder]     (default docs/images)
 *
 * The extension screenshots come from the extension e2e when
 * HASKP_SCREENSHOTS points at the same folder.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { startServer } from '../e2e/server.mjs';

const REPO = resolve(import.meta.dirname, '..');
const out = resolve(REPO, process.argv[2] ?? 'docs/images');
mkdirSync(out, { recursive: true });
const MASTER = 'violet tractor quietly sings 7 tunes';
const LOGINS = [
  {
    title: 'Example Mail',
    url: 'https://mail.example.com',
    userName: 'user@example.com',
    password: 'Mail-Example-2026!',
    tags: 'personal',
  },
  {
    title: 'Example Shop',
    url: 'https://shop.example.com/login',
    userName: 'user@example.com',
    password: 'shop1234',
    tags: 'shopping',
    notes: 'Order history under "My account".',
  },
  {
    title: 'Example Forum',
    url: 'https://forum.example.org',
    userName: 'example-user',
    password: 'shop1234',
    tags: 'community',
  },
  {
    title: 'Example Bank',
    url: 'https://bank.example.net',
    userName: 'user-1024',
    password: 'Bank-Example-v4f9-Kq2m',
    tags: 'finance',
    totp: 'JBSWY3DPEHPK3PXP',
  },
];

const server = await startServer(0);
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
const fake = (method, ...args) =>
  page.evaluate(([name, rest]) => window.__fake[name](...rest), [method, args]);
const frame = () => page.locator('ha-secure-keypass-panel iframe').contentFrame();
const shot = async (name, target = page) => {
  // No hover or focus ring left over from the clicks that led here.
  await page.mouse.move(1, 1);
  await target.screenshot({ path: resolve(out, `${name}.png`) });
  console.info(`${name}.png`);
};

try {
  await page.goto(`${base}/`);
  const f = frame();
  await f.locator('#password').fill(MASTER);
  await f.locator('#confirm').fill(MASTER);
  await f.getByRole('checkbox').check();
  await f.getByRole('button', { name: 'Create vault' }).click();
  await f.locator('#kit-dialog').getByRole('button', { name: 'Later' }).click();

  for (const login of LOGINS) {
    await f.locator('#add').click();
    const editor = f.locator('#entry-dialog');
    await editor.locator('input[name="title"]').fill(login.title);
    await editor.locator('input[name="url"]').fill(login.url);
    await editor.locator('input[name="username"]').fill(login.userName);
    await editor.locator('input[name="password"]').fill(login.password);
    await editor.locator('input[name="tags"]').fill(login.tags);
    if (login.notes) await editor.locator('textarea[name="notes"]').fill(login.notes);
    if (login.totp) {
      await editor.locator('#tab-totp').click();
      await editor.locator('input[name="totp-secret"]').fill(login.totp);
      await editor.locator('#apply-totp').click();
    }
    await editor.locator('#save-entry').click();
    await editor.waitFor({ state: 'detached' });
  }
  // Wait for the uploads: the frame gathers edits for a moment, so wait
  // until the revision has moved and then stays put.
  let revision = 1;
  for (let settled = 0; settled < 3;) {
    await page.waitForTimeout(700);
    const now = (await fake('revisions'))[0];
    settled = now > 1 && now === revision ? settled + 1 : 0;
    revision = now;
  }

  await f.locator('tbody tr').filter({ hasText: 'Example Shop' }).click();
  await shot('panel-vault');

  await f
    .locator('tbody tr')
    .filter({ hasText: 'Example Bank' })
    .getByRole('button', { name: 'Edit' })
    .click();
  const editor = f.locator('#entry-dialog');
  await editor.locator('#open-generator').click();
  await shot('panel-editor');
  await editor.locator('#open-generator').click();
  await editor.getByRole('button', { name: 'Cancel' }).click();
  await editor.waitFor({ state: 'detached' });

  await f.locator('#menu-tools').click();
  await f.locator('#open-reports').click();
  await f.locator('#reports-health').click();
  await f.locator('#reports tbody tr').first().waitFor();
  await shot('panel-reports');
  await page.keyboard.press('Escape');
  await f.locator('#menu-tools').evaluate((button) => button.blur());

  await fake('setDark', true);
  // The theme reaches the frame by message: wait for its dark background.
  await f.locator('body').evaluate(
    (body) =>
      new Promise((done) => {
        const dark = () => {
          const [r] = getComputedStyle(body).backgroundColor.match(/\d+/g).map(Number);
          if (r < 80) done();
          else requestAnimationFrame(dark);
        };
        dark();
      }),
  );
  await shot('panel-dark');
  await fake('setDark', false);

  // The dashboard card: its own unlock, read only.
  const [vaultId] = await fake('vaultIds');
  const data = await fake('exportVault', vaultId);
  await page.goto(`${base}/?manual`);
  // A fresh page for the card: forget the revision the panel saw, or the
  // re-imported copy (revision 1) would show the rollback warning.
  await page.evaluate(() => localStorage.clear());
  const id = await fake('importVault', 'Personal', data);
  await fake('startCard', { vault_id: id, title: 'Passwords' });
  const card = page.locator('ha-secure-keypass-card');
  const inside = card.locator('iframe').contentFrame();
  await inside.locator('#password').fill(MASTER);
  await inside.getByRole('button', { name: 'Unlock', exact: true }).click();
  await inside.locator('#card-table tbody tr').first().waitFor();
  await page.setViewportSize({ width: 720, height: 400 });
  await shot('card', card);
} finally {
  await browser.close();
  server.close();
}
