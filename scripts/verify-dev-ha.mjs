/**
 * M1 check against a real development Home Assistant (scripts/dev-ha-wsl.sh):
 * the panel loads, a vault is created or unlocked, a login is added and shown
 * masked, the file on disk is a KDBX that opens with the master password and
 * holds the login, and plain HTTP shows the HTTPS notice instead of the frame.
 *
 * M3 on the same server: a column choice lands in the per-user preferences,
 * a master key change (same password, re-encrypted) bumps
 * `credentials_epoch`, and restoring the newest backup makes a new revision
 * that still opens and holds the login. No CSP violations in the console.
 *
 *   $env:HASKP_DEV_CREDS  = '\\wsl.localhost\<distro>\home\<user>\haskp-dev\dev-credentials.json'
 *   $env:HASKP_DEV_CONFIG = '\\wsl.localhost\<distro>\home\<user>\haskp-dev\config'
 *   npm run build; node scripts/verify-dev-ha.mjs
 *
 * Synthetic dev instance only. Credentials are read from the onboarding file
 * and never printed; the master password below is a test value.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';

const base = (process.env.HASKP_HA_URL ?? 'http://localhost:8123').replace(/\/$/, '');
const insecurePort = new URL(base).port || '8123';
const creds = JSON.parse(readFileSync(process.env.HASKP_DEV_CREDS ?? '', 'utf8'));
const configDir = process.env.HASKP_DEV_CONFIG ?? '';
const MASTER = 'violet tractor quietly sings 7 tunes';
const title = `Dev check ${new Date().toISOString().slice(0, 19)}`;
const login = {
  url: 'https://dev-check.example.com/login',
  userName: 'dev@example.com',
  password: `pw-${Date.now()}-예시`,
};
const report = { base, checks: {}, headers: {} };
const check = (name, pass, detail = '') =>
  (report.checks[name] = { status: pass ? 'pass' : 'fail', detail });

kdbxweb.CryptoEngine.setArgon2Impl(
  async (password, salt, memory, iterations, length, parallelism, type) => {
    const options = {
      password: new Uint8Array(password),
      salt: new Uint8Array(salt),
      memorySize: memory,
      iterations,
      hashLength: length,
      parallelism,
      outputType: 'binary',
    };
    const hash =
      type === kdbxweb.CryptoEngine.Argon2TypeArgon2id
        ? await argon2id(options)
        : await argon2d(options);
    return hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength);
  },
);

async function signIn(page, url) {
  await page.goto(`${url}/secure-keypass`);
  await page.waitForURL(/\/auth\/authorize/, { timeout: 60_000 });
  await page.locator('input[name="username"]').fill(creds.username);
  await page.locator('input[name="password"]').fill(creds.password);
  await page.locator('input[name="password"]').press('Enter');
  await page.waitForURL(`${url}/secure-keypass`, { timeout: 60_000 });
  // A fresh browser profile: Home Assistant reloads the page once when its
  // service worker takes control (stock pages do the same). Wait for it.
  const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker?.controller));
  if (!controlled) {
    await page
      .waitForEvent('framenavigated', { predicate: (f) => f === page.mainFrame(), timeout: 20_000 })
      .catch(() => undefined);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readIndex = () =>
  JSON.parse(readFileSync(join(configDir, '.storage', 'ha_secure_keypass'), 'utf8')).data;

/** Polls `probe` until it returns something truthy (20 s). */
async function poll(probe) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const value = await probe();
    if (value) return value;
    await sleep(500);
  }
  return null;
}

/** Finds the login in the stored vault file (polls until the upload landed). */
async function findOnDisk() {
  const index = join(configDir, '.storage', 'ha_secure_keypass');
  for (let attempt = 0; attempt < 40; attempt++) {
    if (existsSync(index)) {
      const vaults = Object.values(JSON.parse(readFileSync(index, 'utf8')).data.vaults ?? {});
      for (const vault of vaults) {
        const file = join(configDir, 'ha_secure_keypass', 'vaults', vault.vault_id, 'current.kdbx');
        const bytes = readFileSync(file);
        try {
          const db = await kdbxweb.Kdbx.load(
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
            new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)),
          );
          for (const entry of db.getDefaultGroup().allEntries()) {
            if (entry.fields.get('Title') === title) {
              const password = entry.fields.get('Password');
              return {
                vault,
                plaintextOnDisk:
                  bytes.includes(Buffer.from(login.password)) || bytes.includes(Buffer.from(title)),
                password: typeof password === 'string' ? password : password?.getText(),
                version: `${db.versionMajor}.${db.versionMinor}`,
              };
            }
          }
        } catch {
          // Another vault or a wrong password: keep looking.
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return null;
}

const browser = await chromium.launch({
  headless: true,
  args: ['--host-resolver-rules=MAP haskp-insecure.test 127.0.0.1'],
});
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on('response', async (response) => {
    if (response.url().includes('/ha_secure_keypass/frame.html')) {
      const headers = response.headers();
      report.headers = {
        status: response.status(),
        csp_has_nonce: /script-src 'nonce-[^']+'/.test(headers['content-security-policy'] ?? ''),
        connect_src_none: (headers['content-security-policy'] ?? '').includes("connect-src 'none'"),
        cache: headers['cache-control'],
        encoding: headers['content-encoding'] ?? '(none)',
      };
    }
  });
  const consoleErrors = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 160));
  });

  await signIn(page, base);
  const frame = page.frameLocator('ha-secure-keypass-panel iframe');
  const createHeading = frame.getByRole('heading', { name: 'Create your vault' });
  const unlockHeading = frame.getByRole('heading', { name: 'Unlock vault' });
  await createHeading.or(unlockHeading).waitFor({ timeout: 60_000 });
  check('panel_loaded', true);

  if (await createHeading.isVisible()) {
    await frame.locator('#password').fill(MASTER);
    await frame.locator('#confirm').fill(MASTER);
    await frame.getByRole('checkbox').check();
    await frame.getByRole('button', { name: 'Create vault' }).click();
    report.mode = 'created';
  } else {
    await frame.locator('#password').fill(MASTER);
    await frame.getByRole('button', { name: 'Unlock' }).click();
    report.mode = 'unlocked';
  }
  await frame.getByRole('button', { name: 'Add login' }).waitFor({ timeout: 60_000 });
  check('vault_open', true, report.mode);

  await frame.getByRole('button', { name: 'Add login' }).click();
  const dialog = frame.locator('#entry-dialog');
  await dialog.locator('input[name="title"]').fill(title);
  await dialog.locator('input[name="url"]').fill(login.url);
  await dialog.locator('input[name="username"]').fill(login.userName);
  await dialog.locator('input[name="password"]').fill(login.password);
  await dialog.getByRole('button', { name: 'Save' }).click();

  const row = frame.locator('tbody tr', { hasText: title });
  await row.waitFor();
  const rowText = (await row.innerText()).replace(/\s+/g, ' ');
  check(
    'row_columns',
    rowText.includes('dev-check.example.com') &&
      rowText.includes(login.userName) &&
      rowText.includes('••••••••') &&
      !rowText.includes(login.password),
  );
  await row.getByRole('button', { name: 'Show password' }).click();
  check('reveal_button', (await row.locator('[data-revealed]').innerText()) === login.password);
  await row.getByRole('button', { name: 'Hide password' }).click();

  const disk = await findOnDisk();
  check(
    'stored_as_kdbx',
    disk !== null && disk.password === login.password,
    disk ? `KDBX ${disk.version}, revision ${disk.vault.revision}` : 'not found',
  );
  check('no_plaintext_on_disk', disk !== null && !disk.plaintextOnDisk);
  check(
    'index_has_no_secrets',
    disk !== null && !JSON.stringify(disk.vault).includes(login.password),
  );

  await frame.locator('#lock').click();
  await unlockHeading.waitFor();
  await frame.locator('#password').fill(MASTER);
  await frame.getByRole('button', { name: 'Unlock' }).click();
  await row.waitFor();
  check('lock_unlock', true);
  check(
    'frame_headers',
    report.headers.csp_has_nonce &&
      report.headers.connect_src_none &&
      report.headers.cache === 'no-store',
    JSON.stringify(report.headers),
  );

  // ---- M3: preferences, master key change, backups (real server, real disk).
  const vaultId = disk?.vault.vault_id;
  await frame.locator('#menu-view').click();
  const tagsColumn = frame.getByRole('menuitemcheckbox', { name: 'Tags' }).locator('input');
  const tagsOn = !(await tagsColumn.isChecked());
  await tagsColumn.setChecked(tagsOn);
  await page.keyboard.press('Escape');
  const prefsSaved = await poll(() =>
    Object.values(readIndex().prefs ?? {}).some(
      (prefs) => (prefs.table_columns ?? []).includes('tags') === tagsOn,
    ),
  );
  check('m3_column_choice_saved_on_server', Boolean(prefsSaved), `tags column ${tagsOn}`);

  const before = readIndex().vaults[vaultId];
  await frame.locator('#menu-tools').click();
  await frame.locator('#open-vault-settings').click();
  await frame.locator('#vs-master').click();
  await frame.locator('input[name="current-password"]').fill(MASTER);
  await frame.locator('input[name="new-password"]').fill(MASTER);
  await frame.locator('input[name="confirm-password"]').fill(MASTER);
  await frame.locator('#change-master-key').click();
  await frame.locator('#vault-settings').getByText('Master key changed.').waitFor();
  const changed = await poll(() => {
    const record = readIndex().vaults[vaultId];
    return record.credentials_epoch === before.credentials_epoch + 1 ? record : null;
  });
  check(
    'm3_master_key_change_bumps_epoch',
    changed !== null && changed.revision === before.revision + 1,
    `epoch ${before.credentials_epoch} → ${changed?.credentials_epoch}, revision ${changed?.revision}`,
  );

  await frame.locator('#vs-backups').click();
  const items = frame.locator('#backup-list li[data-revision]');
  await items.first().waitFor();
  const revisions = await items.evaluateAll((list) =>
    list.map((li) => Number(li.dataset.revision)),
  );
  const newest = Math.max(...revisions);
  const current = readIndex().vaults[vaultId].revision;
  page.once('dialog', (dialog) => void dialog.accept());
  await frame
    .locator(`#backup-list li[data-revision="${newest}"]`)
    .getByRole('button', { name: 'Restore' })
    .click();
  await frame.locator(`#backup-list li[data-revision="${current}"]`).waitFor({ timeout: 30_000 });
  const restored = await poll(async () => {
    const found = await findOnDisk();
    return found && found.vault.revision === current + 1 ? found : null;
  });
  check(
    'm3_backup_restore_new_revision',
    restored !== null && restored.password === login.password,
    `backup ${newest} → revision ${restored?.vault.revision} (backups listed: ${revisions.length})`,
  );
  await frame.locator('#vault-settings').getByRole('button', { name: 'Close' }).last().click();
  await row.waitFor();
  check(
    'm3_no_csp_violations',
    !consoleErrors.some((text) => /Content Security Policy|Refused to/i.test(text)),
  );
  report.console_errors = consoleErrors;

  // Plain HTTP on a non-localhost name: not a secure context, no frame (D7).
  const insecure = await browser.newContext();
  const insecurePage = await insecure.newPage();
  const insecureBase = `http://haskp-insecure.test:${insecurePort}`;
  await signIn(insecurePage, insecureBase);
  const notice = insecurePage.getByRole('heading', { name: 'HTTPS is required' });
  await notice.waitFor({ timeout: 60_000 });
  check(
    'http_shows_notice_not_unlock',
    (await insecurePage.evaluate(() => window.isSecureContext)) === false &&
      (await insecurePage.locator('ha-secure-keypass-panel iframe').count()) === 0,
  );
  await insecure.close();
} catch (error) {
  report.error = String(error?.message ?? error).split('\n')[0];
  if (process.env.HASKP_DEBUG_SHOT) {
    const pages = browser.contexts().flatMap((context) => context.pages());
    await pages[0]?.screenshot({ path: process.env.HASKP_DEBUG_SHOT }).catch(() => undefined);
    const frameHandle = pages[0]?.frames().find((f) => f.url().includes('frame.html'));
    report.frame_text = await frameHandle
      ?.evaluate(() => {
        const walk = (node) =>
          [...node.childNodes]
            .map((child) =>
              child.nodeType === 3
                ? child.textContent
                : child.nodeType === 1
                  ? `${walk(child)} ${child.shadowRoot ? walk(child.shadowRoot) : ''}`
                  : '',
            )
            .join(' ');
        return walk(document.body).replace(/\s+/g, ' ').slice(0, 600);
      })
      .catch(() => undefined);
  }
} finally {
  await browser.close();
}

console.info(JSON.stringify(report, null, 2));
process.exit(
  Object.values(report.checks).every((c) => c.status === 'pass') && !report.error ? 0 : 1,
);
