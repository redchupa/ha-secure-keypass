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
 * M5 on the same server: a passkey (CDP virtual authenticator with PRF) is
 * registered for panel quick unlock behind its warning, stored on the server
 * as an opaque bundle, and opens the vault; a master key change removes it;
 * the emergency kit downloads without secrets; the repairs match the server's
 * URL settings; the `lock_all` service locks the open panel, and also a panel
 * whose connection was down at the time (suspended the way the frontend does
 * for a hidden tab): it locks once the frontend reconnects and subscribes.
 *
 * M6 on the same server: the health check lists a weak test password and a
 * live HIBP check (api.pwnedpasswords.com, five-character prefixes only,
 * padded, no cookies or referrer) finds it; turning the statistics option on
 * reloads the integration while the panel stays where it is with the vault
 * open, and a "lock all" right after still reaches it live; with the owner
 * publishing, the sensors show the stats tab's numbers and no
 * secrets, under a vault device linked to the integration's device; the
 * diagnostics hold no secrets or names; unpublishing removes the device; the
 * backup services answer; the Lovelace card on a dashboard unlocks, shows a
 * masked password and uploads nothing. Options are put back as found.
 *
 * M9 on the same server, with a second Home Assistant user made for the
 * check (a synthetic member, deleted afterwards): each sets sharing up in a
 * vault of their own; the dev user creates a shared vault and adds the
 * member after comparing the member's words; the member is told, opens it
 * without another password while their own vault is open, and with only
 * their own master password once locked; a login the member adds reaches the
 * owner live; the owner removes the member: the member's panel closes it, the
 * server refuses the member (403) and the owner's panel seals a new vault key
 * to the owner alone. The index keeps envelopes (public fields only) and no
 * password; the shared vault file holds no plaintext.
 *
 * M10 on the same server: a card made from the "Add" menu is stored as an
 * item type in the vault file on disk (the kind in custom data, number and
 * security code protected, no plaintext), and the table names it by its
 * network and last four digits only.
 *
 *   $env:HASKP_DEV_CREDS  = '\\wsl.localhost\<distro>\home\<user>\haskp-dev\dev-credentials.json'
 *   $env:HASKP_DEV_CONFIG = '\\wsl.localhost\<distro>\home\<user>\haskp-dev\config'
 *   npm run build; node scripts/verify-dev-ha.mjs
 *
 * Synthetic dev instance only. Credentials are read from the onboarding file
 * and never printed; the master password below is a test value.
 */
import { randomBytes } from 'node:crypto';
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
// The synthetic member's own master password (M9).
const MEMBER_MASTER = 'cobalt walrus naps 9 long days';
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

async function signIn(page, url, user = creds) {
  await page.goto(`${url}/secure-keypass`);
  await page.waitForURL(/\/auth\/authorize/, { timeout: 60_000 });
  await page.locator('input[name="username"]').fill(user.username);
  await page.locator('input[name="password"]').fill(user.password);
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

/**
 * How far the document inside `iframe` (an element handle or locator) runs
 * past the frame: 0 means no scroll bar of its own.
 */
async function frameOverflow(iframe) {
  const handle = 'elementHandle' in iframe ? await iframe.elementHandle() : iframe;
  const inner = await handle.contentFrame();
  return inner.evaluate(
    () => document.documentElement.scrollHeight - document.documentElement.clientHeight,
  );
}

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

  // The frame fills the window below the panel's title bar. Home Assistant's
  // <ha-panel-custom> has no height of its own, so a panel sized with
  // `height: 100%` showed the vault in a 150px strip.
  const heights = await page.locator('ha-secure-keypass-panel').evaluate((panel) => {
    const height = (element) => element?.getBoundingClientRect().height ?? 0;
    return {
      window: window.innerHeight,
      panel: height(panel),
      bar: height(panel?.firstElementChild),
      frame: height(panel?.querySelector('iframe')),
    };
  });
  check(
    'panel_fills_window',
    heights.bar > 0 &&
      Math.abs(heights.panel - heights.window) <= 1 &&
      Math.abs(heights.frame - (heights.window - heights.bar)) <= 1,
    JSON.stringify(heights),
  );
  // The unlock or create screen fits the frame: a view's top margin used to
  // collapse through the app element and leave a scroll bar.
  const firstScreenOverflow = await frameOverflow(page.locator('ha-secure-keypass-panel iframe'));
  check('panel_screen_no_scroll', firstScreenOverflow === 0, `${firstScreenOverflow}px`);

  if (await createHeading.isVisible()) {
    await frame.locator('#password').fill(MASTER);
    await frame.locator('#confirm').fill(MASTER);
    await frame.getByRole('checkbox').check();
    await frame.getByRole('button', { name: 'Create vault' }).click();
    // The wizard ends with the emergency kit offer (M5).
    await frame
      .locator('#kit-dialog')
      .getByRole('button', { name: 'Later' })
      .click({ timeout: 60_000 });
    report.mode = 'created';
  } else {
    await frame.locator('#password').fill(MASTER);
    await frame.getByRole('button', { name: 'Unlock', exact: true }).click();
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
  await frame.getByRole('button', { name: 'Unlock', exact: true }).click();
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
  // Below 1100px the toolbar folds "Columns and view" into ⋮ (v1.2.0); next to
  // Home Assistant's sidebar a 1280px window is that narrow.
  if (await frame.locator('#menu-view').isVisible()) {
    await frame.locator('#menu-view').click();
  } else {
    await frame.locator('#menu-tools').click();
    await frame
      .locator('#menu-tools-list')
      .getByRole('menuitem', { name: 'Columns and view' })
      .click();
  }
  const tagsColumn = frame.getByRole('checkbox', { name: 'Tags' });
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

  // ---- M10: a card from the "Add" menu, stored as an item type.
  const m10Title = `M10 card ${Date.now()}`;
  await frame.locator('#menu-add-type').click();
  await frame.locator('#add-card').click();
  await dialog.locator('input[name="title"]').fill(m10Title);
  await dialog.locator('input[name="card_cardholderName"]').fill('Alex Example');
  await dialog.locator('input[name="card_number"]').fill('4111 1111 1111 1111');
  await dialog.locator('select[name="card_expMonth"]').selectOption('05');
  await dialog.locator('input[name="card_expYear"]').fill('2031');
  await dialog.locator('input[name="card_code"]').fill('123');
  await dialog.locator('#save-entry').click();
  const m10Row = frame.locator('tbody tr[data-entry]', { hasText: m10Title });
  await m10Row.waitFor();
  const m10Line = (await m10Row.locator('td[data-column="userName"]').innerText()).trim();
  const m10Stored = await poll(async () => {
    const file = join(configDir, 'ha_secure_keypass', 'vaults', vaultId, 'current.kdbx');
    const bytes = readFileSync(file);
    const db = await kdbxweb.Kdbx.load(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)),
    ).catch(() => null);
    const entry = [...(db?.getDefaultGroup().allEntries() ?? [])].find(
      (item) => item.fields.get('Title') === m10Title,
    );
    if (!entry) return null;
    const number = entry.fields.get('card_number');
    return {
      type: entry.customData?.get('HASKP_TYPE')?.value,
      protectedFields:
        number instanceof kdbxweb.ProtectedValue &&
        entry.fields.get('card_code') instanceof kdbxweb.ProtectedValue,
      digits: (number instanceof kdbxweb.ProtectedValue ? number.getText() : '').replace(/\D/g, ''),
      plaintext:
        bytes.includes(Buffer.from('4111 1111 1111 1111')) ||
        bytes.includes(Buffer.from('4111111111111111')),
    };
  });
  check(
    'm10_card_stored_as_item_type',
    m10Stored?.type === 'card' &&
      m10Stored.protectedFields &&
      m10Stored.digits === '4111111111111111' &&
      !m10Stored.plaintext &&
      m10Line === 'Visa •••• 1111',
    `list line "${m10Line}", kind ${m10Stored?.type}`,
  );

  // ---- M5: quick unlock, its removal on a new master key, the emergency kit,
  // repairs and the lock_all service.
  const closeSettings = () =>
    frame.locator('#vault-settings').getByRole('button', { name: 'Close' }).last().click();
  const openSettings = async (tab) => {
    await frame.locator('#menu-tools').click();
    await frame.locator('#open-vault-settings').click();
    await frame.locator(tab).click();
  };
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      hasPrf: true,
      automaticPresenceSimulation: true,
    },
  });
  await openSettings('#vs-quick');
  const warned = (await frame.locator('#quick-warning').innerText()).includes(
    'passes through the Home Assistant page',
  );
  await frame.locator('#passkey-label').fill('Dev check key');
  await frame.locator('#add-passkey').click();
  await frame
    .locator('#passkey-list li', { hasText: 'Dev check key' })
    .waitFor({ timeout: 30_000 });
  const epochBefore = readIndex().vaults[vaultId].credentials_epoch;
  const stored = await poll(() =>
    (readIndex().quick_unlock ?? []).find(
      (item) => item.vault_id === vaultId && item.epoch === epochBefore,
    ),
  );
  const indexText = JSON.stringify(readIndex());
  check(
    'm5_passkey_stored_as_opaque_bundle',
    warned && Boolean(stored) && !indexText.includes(MASTER) && !indexText.includes(login.password),
    stored ? `epoch ${stored.epoch}, fields ${Object.keys(stored).sort().join(',')}` : 'missing',
  );
  await closeSettings();
  await frame.locator('#lock').click();
  await unlockHeading.waitFor();
  await frame.locator('#passkey-unlock').click();
  await row.waitFor({ timeout: 30_000 });
  check('m5_passkey_unlock', true);

  await openSettings('#vs-master');
  await frame.locator('input[name="current-password"]').fill(MASTER);
  await frame.locator('input[name="new-password"]').fill(MASTER);
  await frame.locator('input[name="confirm-password"]').fill(MASTER);
  await frame.locator('#change-master-key').click();
  await frame.locator('#vault-settings').getByText('Master key changed.').waitFor();
  const voided = await poll(() => {
    const index = readIndex();
    return index.vaults[vaultId].credentials_epoch === epochBefore + 1 &&
      !(index.quick_unlock ?? []).some((item) => item.vault_id === vaultId)
      ? index.vaults[vaultId]
      : null;
  });
  await frame.locator('#vs-quick').click();
  await frame.locator('#passkeys-empty').waitFor();
  await closeSettings();
  await frame.locator('#lock').click();
  await unlockHeading.waitFor();
  await sleep(2_000); // the locked screen asks the server for passkeys
  const passkeyButtons = await frame.locator('#passkey-unlock').count();
  check(
    'm5_master_key_change_removes_passkeys',
    voided !== null && passkeyButtons === 0,
    `epoch ${epochBefore} → ${voided?.credentials_epoch}, passkey buttons ${passkeyButtons}`,
  );
  await frame.locator('#password').fill(MASTER);
  await frame.getByRole('button', { name: 'Unlock', exact: true }).click();
  await row.waitFor();

  await openSettings('#vs-master');
  const kitDownload = page.waitForEvent('download');
  await frame.locator('#kit-download-settings').click();
  const kitFile = await kitDownload;
  const kitText = readFileSync(await kitFile.path(), 'utf8');
  check(
    'm5_emergency_kit_without_secrets',
    kitText.includes(vaultId) &&
      kitText.includes("default-src 'none'") &&
      !kitText.includes(MASTER) &&
      !kitText.includes(login.password) &&
      !/<script/i.test(kitText),
    kitFile.suggestedFilename(),
  );
  await closeSettings();
  await row.waitFor();

  let coreConfig = {};
  try {
    coreConfig = JSON.parse(readFileSync(join(configDir, '.storage', 'core.config'), 'utf8')).data;
  } catch {
    // Never saved from the UI: no URLs set.
  }
  const httpsKnown = [coreConfig.internal_url, coreConfig.external_url].some(
    (url) => typeof url === 'string' && url.startsWith('https://'),
  );
  const issueIds = await page.evaluate(async () => {
    const { issues } = await document
      .querySelector('home-assistant')
      .hass.callWS({ type: 'repairs/list_issues' });
    return issues
      .filter((issue) => issue.domain === 'ha_secure_keypass')
      .map((issue) => issue.issue_id);
  });
  check(
    'm5_repairs_match_server',
    issueIds.includes('insecure_connection') === !httpsKnown &&
      !issueIds.includes('weak_kdf') &&
      !issueIds.includes('frontend_missing'),
    `issues: ${issueIds.join(', ') || '(none)'}; HTTPS URL configured: ${httpsKnown}`,
  );

  const services = await page.evaluate(() =>
    Object.keys(document.querySelector('home-assistant').hass.services.ha_secure_keypass ?? {}),
  );
  await page.evaluate(() =>
    document.querySelector('home-assistant').hass.callService('ha_secure_keypass', 'lock_all', {}),
  );
  const lockedByService = await unlockHeading
    .waitFor({ timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  check(
    'm5_lock_all_service_locks_panel',
    services.includes('lock_all') && lockedByService,
    `services: ${services.join(', ')}`,
  );

  // A "lock all" the panel misses: the frontend's connection is down at the
  // time, so the live event is lost. Called over HTTP (callApi), then the
  // connection comes back and subscribes again: lock_state shows the count.
  await frame.locator('#password').fill(MASTER);
  await frame.getByRole('button', { name: 'Unlock', exact: true }).click();
  await row.waitFor();
  const suspended = await page.evaluate(() => {
    const { connection } = document.querySelector('home-assistant').hass;
    if (typeof connection.suspendReconnectUntil !== 'function') return false;
    if (typeof connection.suspend !== 'function') return false;
    connection.suspendReconnectUntil(
      new Promise((resolve) => {
        window.__haskpResume = resolve;
      }),
    );
    connection.suspend();
    return true;
  });
  const missedCall = await page.evaluate(() =>
    document
      .querySelector('home-assistant')
      .hass.callApi('POST', 'services/ha_secure_keypass/lock_all', {})
      .then(
        () => 'ok',
        (error) => String(error?.status_code ?? error?.error ?? 'failed'),
      ),
  );
  await sleep(1_500);
  const openWhileAway = await row.isVisible();
  await page.evaluate(() => window.__haskpResume?.());
  const reconnectedAt = Date.now();
  const lockedOnReconnect = await unlockHeading
    .waitFor({ timeout: 30_000 })
    .then(() => true)
    .catch(() => false);
  check(
    'm5_missed_lock_all_locks_panel_on_reconnect',
    suspended && missedCall === 'ok' && openWhileAway && lockedOnReconnect,
    `service: ${missedCall}, open while away: ${openWhileAway}, locked ${
      lockedOnReconnect ? `${Date.now() - reconnectedAt} ms after reconnecting` : 'never'
    }`,
  );

  // ---- M6: reports (the health check and a live HIBP check through the
  // shell), statistics sensors (the administrator's option and the owner's
  // switch), the backup services, diagnostics, and the Lovelace card on a
  // dashboard. Options and dashboards are left as they were found.
  const callWS = (message) =>
    page.evaluate((m) => document.querySelector('home-assistant').hass.callWS(m), message);
  const callApi = (method, path, body) =>
    page.evaluate(
      ([m, p, b]) => document.querySelector('home-assistant').hass.callApi(m, p, b),
      [method, path, body],
    );
  const unlockIfLocked = async () => {
    await unlockHeading.or(row).first().waitFor({ timeout: 60_000 });
    if (await unlockHeading.isVisible()) {
      await frame.locator('#password').fill(MASTER);
      await frame.getByRole('button', { name: 'Unlock', exact: true }).click();
    }
    await row.waitFor({ timeout: 60_000 });
  };
  await unlockIfLocked();

  // A login with a password from every breach list (a test value, added once).
  const breachedTitle = 'HIBP check';
  const breachedRow = frame.locator('tbody tr', { hasText: breachedTitle });
  if ((await breachedRow.count()) === 0) {
    await frame.getByRole('button', { name: 'Add login' }).click();
    await dialog.locator('input[name="title"]').fill(breachedTitle);
    await dialog.locator('input[name="username"]').fill('hibp@example.com');
    await dialog.locator('input[name="password"]').fill('password123');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await breachedRow.waitFor();
  }
  const hibpRequests = [];
  page.on('request', async (request) => {
    if (request.url().startsWith('https://api.pwnedpasswords.com/')) {
      hibpRequests.push({ url: request.url(), headers: await request.allHeaders() });
    }
  });
  await frame.locator('#menu-tools').click();
  await frame.locator('#open-reports').click();
  const reports = frame.locator('#reports');
  const healthListed = await frame
    .locator('#health-table tbody tr', {
      has: frame.getByRole('button', { name: breachedTitle, exact: true }),
    })
    .innerText({ timeout: 30_000 });
  await frame.locator('#reports-hibp').click();
  await frame.locator('#hibp-start').click();
  const hibpSummary = await frame
    .locator('#hibp-summary')
    .innerText({ timeout: 120_000 })
    .catch(() => '');
  const hibpListed = (await frame.locator('#hibp-table').count())
    ? await frame.locator('#hibp-table').innerText()
    : '';
  const prefixOnly = hibpRequests.every(
    (request) =>
      /^https:\/\/api\.pwnedpasswords\.com\/range\/[0-9A-F]{5}$/.test(request.url) &&
      request.headers['add-padding'] === 'true' &&
      !request.headers.cookie &&
      !request.headers.referer,
  );
  check(
    'm6_health_check_and_live_hibp',
    /weak password/i.test(healthListed) &&
      hibpSummary.includes('found in breaches') &&
      hibpListed.includes(breachedTitle) &&
      hibpRequests.length > 0 &&
      prefixOnly,
    `${hibpRequests.length} range requests, prefixes only: ${prefixOnly}; ${hibpSummary.split('·')[0].trim()}`,
  );
  await frame.locator('#reports-stats').click();
  const entriesShown = Number(
    await frame
      .locator('#stats-table tr', { has: frame.locator('td', { hasText: /^Entries$/ }) })
      .locator('.value')
      .innerText(),
  );
  await reports.getByRole('button', { name: 'Close' }).last().click();

  // Statistics sensors need the administrator's option and the owner's switch.
  const [entry] = await callWS({ type: 'config_entries/get', domain: 'ha_secure_keypass' });
  const setOptions = async (patch) => {
    const flow = await callApi('POST', 'config/config_entries/options/flow', {
      handler: entry.entry_id,
    });
    const values = Object.fromEntries(flow.data_schema.map((field) => [field.name, field.default]));
    const result = await callApi('POST', `config/config_entries/options/flow/${flow.flow_id}`, {
      ...values,
      ...patch,
    });
    return { before: values, type: result.type };
  };
  const options = await setOptions({ stats_sensors: true });
  // The entry reloads. The open panel stays where it is with the vault open,
  // and its live events still arrive: "lock all" locks it at once.
  await sleep(3_000);
  const pathAfterReload = new URL(page.url()).pathname;
  const openAfterReload = (await row.isVisible()) && !(await unlockHeading.isVisible());
  const lockAllAt = Date.now();
  await callWS({
    type: 'call_service',
    domain: 'ha_secure_keypass',
    service: 'lock_all',
    service_data: {},
  });
  const lockedLive = await unlockHeading
    .waitFor({ timeout: 10_000 })
    .then(() => Date.now() - lockAllAt)
    .catch(() => null);
  check(
    'm6_options_change_keeps_panel_open',
    options.type === 'create_entry' &&
      pathAfterReload === '/secure-keypass' &&
      openAfterReload &&
      lockedLive !== null,
    `${pathAfterReload}, vault ${openAfterReload ? 'still open' : 'closed'}; "lock all" after the reload ${
      lockedLive === null ? 'did not reach it' : `locked it in ${lockedLive} ms`
    }`,
  );
  if (pathAfterReload !== '/secure-keypass') await page.goto(`${base}/secure-keypass`);
  await unlockIfLocked();
  await openSettings('#vs-public');
  await frame.locator('#publish-stats').check();
  await frame.locator('#save-public').click();
  await closeSettings();
  const entityList = async () =>
    (await callWS({ type: 'config/entity_registry/list' })).filter(
      (item) => item.platform === 'ha_secure_keypass',
    );
  const states = () => page.evaluate(() => document.querySelector('home-assistant').hass.states);
  const sensorState = await poll(async () => {
    const registered = (await entityList()).find((item) => item.unique_id === `${vaultId}_entries`);
    const state = registered && (await states())[registered.entity_id];
    return state && Number(state.state) === entriesShown ? state : null;
  });
  const devicesList = await callWS({ type: 'config/device_registry/list' });
  const hub = devicesList.find((device) =>
    device.identifiers.some(
      ([domain, id]) => domain === 'ha_secure_keypass' && id === entry.entry_id,
    ),
  );
  const vaultDevice = devicesList.find((device) =>
    device.identifiers.some(
      ([domain, id]) => domain === 'ha_secure_keypass' && id === `vault_${vaultId}`,
    ),
  );
  const allStates = await states();
  const ours = (await entityList()).map((item) => allStates[item.entity_id]).filter(Boolean);
  const exposed = JSON.stringify(ours);
  const allowedAttributes = new Set([
    'friendly_name',
    'state_class',
    'unit_of_measurement',
    'device_class',
    'icon',
  ]);
  check(
    'm6_stats_sensors_show_counts_only',
    options.type === 'create_entry' &&
      sensorState !== null &&
      vaultDevice?.via_device_id === hub?.id &&
      ours.every((state) =>
        Object.keys(state.attributes).every((key) => allowedAttributes.has(key)),
      ) &&
      ![MASTER, login.password, login.userName, title, breachedTitle, 'password123'].some(
        (secret) => exposed.includes(secret),
      ),
    `entries ${sensorState?.state} (stats tab ${entriesShown}), ${ours.length} entities, vault device ${
      vaultDevice ? `"${vaultDevice.name}" via the integration's device` : 'missing'
    }`,
  );

  const diagnostics = await callApi('GET', `diagnostics/config_entry/${entry.entry_id}`);
  const diagnosticsText = JSON.stringify(diagnostics);
  check(
    'm6_diagnostics_counts_and_versions_only',
    Boolean(diagnostics?.data) &&
      ![
        MASTER,
        login.password,
        login.userName,
        title,
        breachedTitle,
        'Dev check key',
        'M2 check',
      ].some((secret) => diagnosticsText.includes(secret)),
    Object.keys(diagnostics?.data ?? {}).join(', '),
  );

  await openSettings('#vs-public');
  await frame.locator('#publish-stats').uncheck();
  await frame.locator('#save-public').click();
  await closeSettings();
  const deviceGone = await poll(
    async () =>
      !(await callWS({ type: 'config/device_registry/list' })).some((device) =>
        device.identifiers.some(([, id]) => id === `vault_${vaultId}`),
      ),
  );
  check('m6_unpublishing_removes_the_vault_device', Boolean(deviceGone));

  // Backup services (administrators), with their answers.
  const backupRevisions = async () =>
    (await callWS({ type: 'ha_secure_keypass/vaults/backups', vault_id: vaultId })).backups.map(
      (item) => item.revision,
    );
  const currentRevision = readIndex().vaults[vaultId].revision;
  const hadCurrent = (await backupRevisions()).includes(currentRevision);
  const backedUp = await callWS({
    type: 'call_service',
    domain: 'ha_secure_keypass',
    service: 'backup_now',
    service_data: {},
    return_response: true,
  });
  const hasCurrent = (await backupRevisions()).includes(currentRevision);
  const pruned = await callWS({
    type: 'call_service',
    domain: 'ha_secure_keypass',
    service: 'prune_backups',
    service_data: {},
    return_response: true,
  });
  check(
    'm6_backup_services',
    hasCurrent &&
      (hadCurrent || backedUp.response.vaults >= 1) &&
      Number.isInteger(pruned.response.removed) &&
      (await backupRevisions()).includes(currentRevision),
    `backup_now: ${backedUp.response.vaults} vaults, revision ${currentRevision} in the ring; prune_backups removed ${pruned.response.removed}`,
  );

  // The Lovelace card on a dashboard: unlocks on its own, reads, never uploads.
  const dashboardPath = 'haskp-check';
  const dashboards = await callWS({ type: 'lovelace/dashboards/list' });
  if (!dashboards.some((item) => item.url_path === dashboardPath)) {
    await callWS({
      type: 'lovelace/dashboards/create',
      url_path: dashboardPath,
      title: 'KeyPass check',
      icon: 'mdi:key-chain',
      show_in_sidebar: false,
    });
  }
  await callWS({
    type: 'lovelace/config/save',
    url_path: dashboardPath,
    config: {
      views: [
        {
          title: 'Check',
          cards: [
            { type: 'custom:ha-secure-keypass-card', title: 'Dev check card', vault_id: vaultId },
          ],
        },
      ],
    },
  });
  const revisionBeforeCard = readIndex().vaults[vaultId].revision;
  await page.goto(`${base}/${dashboardPath}/0`);
  const card = page.locator('ha-secure-keypass-card');
  await card.waitFor({ timeout: 60_000 });
  const cardFrame = card.locator('iframe').contentFrame();
  await cardFrame.locator('#password').waitFor({ timeout: 60_000 });
  // The card's frame keeps its minimum height (360px) on the dashboard.
  const cardFrameHeight = await card
    .locator('iframe')
    .evaluate((element) => element.getBoundingClientRect().height);
  check('m6_card_height', cardFrameHeight >= 359, `${Math.round(cardFrameHeight)}px`);
  await cardFrame.locator('#password').fill(MASTER);
  await cardFrame.getByRole('button', { name: 'Unlock', exact: true }).click();
  const cardRow = cardFrame.locator('#card-table tbody tr', { hasText: title });
  await cardRow.waitFor({ timeout: 60_000 });
  const maskedText = await cardRow.locator('.password').innerText();
  await cardRow.getByRole('button', { name: 'Show password' }).click();
  const shownText = await cardRow.locator('.password').innerText();
  const editControls = await cardFrame.getByRole('button', { name: 'Add login' }).count();
  const unlockedCardOverflow = await frameOverflow(card.locator('iframe'));
  await cardFrame.locator('#card-lock').click();
  await cardFrame.locator('#password').waitFor();
  const lockedCardOverflow = await frameOverflow(card.locator('iframe'));
  check(
    'm6_card_no_scroll',
    unlockedCardOverflow === 0 && lockedCardOverflow === 0,
    `unlocked ${unlockedCardOverflow}px, locked ${lockedCardOverflow}px`,
  );
  await sleep(4_000); // longer than the statistics delay: nothing is sent
  check(
    'm6_card_on_dashboard',
    (await card.locator('.title').innerText()) === 'Dev check card' &&
      maskedText === '••••••••' &&
      shownText === login.password &&
      editControls === 0 &&
      readIndex().vaults[vaultId].revision === revisionBeforeCard,
    `/${dashboardPath}/0, revision ${revisionBeforeCard} unchanged`,
  );

  // In a sections view at its smallest size the card still holds its frame:
  // nothing of it runs past the card's bottom edge (hidden overflow).
  await callWS({
    type: 'lovelace/config/save',
    url_path: dashboardPath,
    config: {
      views: [
        {
          title: 'Sections',
          type: 'sections',
          sections: [
            {
              type: 'grid',
              cards: [
                {
                  type: 'custom:ha-secure-keypass-card',
                  title: 'Dev sections card',
                  vault_id: vaultId,
                  grid_options: { rows: 1 }, // raised to the card's min_rows
                },
              ],
            },
          ],
        },
      ],
    },
  });
  await page.goto(`${base}/${dashboardPath}/0`);
  const sectionsCard = page.locator('ha-secure-keypass-card');
  await sectionsCard
    .locator('iframe')
    .contentFrame()
    .locator('#password')
    .waitFor({ timeout: 60_000 });
  const sectionsFit = await sectionsCard.evaluate((element) => {
    const box = (selector) => element.shadowRoot.querySelector(selector).getBoundingClientRect();
    return {
      card: Math.round(box('ha-card, .card').bottom),
      frame: Math.round(box('iframe').bottom),
    };
  });
  check(
    'm6_card_fits_sections',
    sectionsFit.frame <= sectionsFit.card + 1,
    JSON.stringify(sectionsFit),
  );
  if (options.before.stats_sensors !== true) await setOptions({ stats_sensors: false });

  // ---- M9: a shared vault between two Home Assistant users. This page is
  // the dev user (the owner); the member is a synthetic user made here and
  // deleted at the end, with a browser context of its own.
  await page.goto(`${base}/secure-keypass`);
  await unlockIfLocked();
  const m9Stamp = new Date().toISOString().slice(0, 19);
  const sharedLabel = `M9 check ${m9Stamp}`;
  const ownerId = (await callWS({ type: 'auth/current_user' })).id;
  const member = {
    name: `M9 check member ${m9Stamp}`,
    username: `haskp-m9-${randomBytes(4).toString('hex')}`,
    password: randomBytes(24).toString('base64url'),
  };
  const STORED_ENVELOPE_FIELDS = 'created_at,ct,enc,epoch,key_id,sender_key_id,sender_public_key';
  const PUBLIC_ENVELOPE_FIELDS = 'ct,enc,epoch,key_id,sender_key_id,sender_public_key';
  const memberContext = await browser.newContext();
  let memberPage;
  let sharedId;
  try {
    member.id = (
      await callWS({ type: 'config/auth/create', name: member.name, group_ids: ['system-users'] })
    ).user.id;
    await callWS({
      type: 'config/auth_provider/homeassistant/create',
      user_id: member.id,
      username: member.username,
      password: member.password,
    });
    memberPage = await memberContext.newPage();
    memberPage.on('console', (message) => {
      if (message.type() === 'error')
        consoleErrors.push(`[member] ${message.text().slice(0, 160)}`);
    });
    await signIn(memberPage, base, member);
    const memberFrame = memberPage.frameLocator('ha-secure-keypass-panel iframe');
    await memberFrame
      .getByRole('heading', { name: 'Create your vault' })
      .waitFor({ timeout: 60_000 });
    await memberFrame.locator('input[name="label"]').fill('M9 member vault');
    await memberFrame.locator('#password').fill(MEMBER_MASTER);
    await memberFrame.locator('#confirm').fill(MEMBER_MASTER);
    await memberFrame.getByRole('checkbox').check();
    await memberFrame.getByRole('button', { name: 'Create vault' }).click();
    await memberFrame
      .locator('#kit-dialog')
      .getByRole('button', { name: 'Later' })
      .click({ timeout: 60_000 });
    await memberFrame.getByRole('button', { name: 'Add login' }).waitFor({ timeout: 60_000 });

    const openSharing = async (f) => {
      await f.locator('#menu-tools').click();
      await f.locator('#open-vault-settings').click();
      const settings = f.locator('#vault-settings');
      await settings.getByRole('tab', { name: 'Sharing' }).click();
      return settings;
    };
    const closeSharing = (settings) =>
      settings.getByRole('button', { name: 'Close', exact: true }).click();
    /** Five words once the key's fingerprint is shown (null after 20 s). */
    const wordsIn = (locator) =>
      poll(async () => {
        const text = ((await locator.textContent().catch(() => '')) ?? '').trim();
        return /^\S+( \S+){4}$/.test(text) ? text : null;
      });
    const entryRow = (f, entryTitle) => f.locator('tbody tr', { hasText: entryTitle });
    const addEntry = async (f, entry) => {
      await f.getByRole('button', { name: 'Add login' }).click();
      const entryDialog = f.locator('#entry-dialog');
      await entryDialog.locator('input[name="title"]').fill(entry.title);
      await entryDialog.locator('input[name="username"]').fill(entry.userName);
      await entryDialog.locator('input[name="password"]').fill(entry.password);
      await entryDialog.getByRole('button', { name: 'Save' }).click();
      await entryRow(f, entry.title).waitFor({ timeout: 30_000 });
    };

    // Each sets sharing up in a vault of their own (the owner's may be set up
    // already by an earlier run).
    let settings = await openSharing(memberFrame);
    await settings.locator('#set-up-sharing').click();
    const memberWords = await wordsIn(settings.locator('#own-fingerprint'));
    await closeSharing(settings);
    settings = await openSharing(frame);
    const setUp = settings.locator('#set-up-sharing');
    await setUp.or(settings.locator('#own-fingerprint')).first().waitFor({ timeout: 30_000 });
    if (await setUp.isVisible()) await setUp.click();
    const ownerWords = await wordsIn(settings.locator('#own-fingerprint'));
    const keys = await poll(() => {
      const identities = readIndex().identities ?? {};
      return identities[ownerId] && identities[member.id] ? identities : null;
    });
    check(
      'm9_sharing_keys_registered',
      Boolean(memberWords && ownerWords && keys) &&
        [ownerId, member.id].every(
          (id) => /^[0-9a-f]{16}$/.test(keys[id].key_id) && keys[id].vault_id,
        ),
      keys ? `${Object.keys(keys).length} sharing keys on the server` : 'missing',
    );

    // The owner creates the shared vault (it opens as a second tab) and adds a login.
    await settings.locator('#new-shared-label').fill(sharedLabel);
    await settings.locator('#create-shared').click();
    await settings.waitFor({ state: 'hidden', timeout: 60_000 });
    const currentTab = frame.locator('.vault-tab[aria-current="page"]');
    await currentTab.filter({ hasText: sharedLabel }).waitFor({ timeout: 60_000 });
    sharedId = await currentTab.getAttribute('data-vault');
    const sharedLogin = {
      title: `M9 shared ${m9Stamp}`,
      userName: 'shared@example.com',
      password: `shared-${Date.now()}-공유`,
    };
    await addEntry(frame, sharedLogin);
    await poll(() => (readIndex().vaults[sharedId]?.revision ?? 0) >= 2);

    // The owner adds the member after comparing the words the member sees.
    settings = await openSharing(frame);
    await settings.locator('#add-person').selectOption(member.id);
    const shownWords = await wordsIn(settings.locator('#sharing-vault > p.fingerprint'));
    await settings.locator('#add-member').click();
    await settings
      .locator(`#people li[data-user="${member.id}"]`, { hasText: 'Can open the vault' })
      .waitFor({ timeout: 30_000 });
    await closeSharing(settings);
    const sharedRecord = await poll(() => {
      const record = readIndex().vaults[sharedId];
      return record?.members?.includes(member.id) ? record : null;
    });
    check(
      'm9_member_added_with_envelope',
      shownWords === memberWords &&
        sharedRecord?.owner_user_id === ownerId &&
        Object.keys(sharedRecord.envelopes).sort().join() === [ownerId, member.id].sort().join() &&
        Object.values(sharedRecord.envelopes).every(
          (envelope) => Object.keys(envelope).sort().join() === STORED_ENVELOPE_FIELDS,
        ),
      sharedRecord
        ? `epoch ${sharedRecord.credentials_epoch}, envelopes for ${Object.keys(sharedRecord.envelopes).length} people`
        : 'member not stored',
    );

    // The member is told and opens it without another password.
    await memberFrame
      .getByText(`You were given the shared vault “${sharedLabel}”.`)
      .waitFor({ timeout: 30_000 });
    await memberFrame.locator('#open-another-vault').click();
    await memberFrame.locator('#vault').selectOption(sharedId);
    const ready = await memberFrame
      .locator('#shared-notice', { hasText: 'opens with your sharing key' })
      .waitFor({ timeout: 30_000 })
      .then(
        () => true,
        () => false,
      );
    const passwordAsked = await memberFrame.locator('#password').count();
    await memberFrame.locator('#unlock-submit').click();
    await entryRow(memberFrame, sharedLogin.title).waitFor({ timeout: 60_000 });
    const memberView = await memberPage.evaluate(async (id) => {
      const { hass } = document.querySelector('home-assistant');
      const { vaults } = await hass.callWS({ type: 'ha_secure_keypass/vaults/list' });
      return vaults.find((vault) => vault.vault_id === id) ?? null;
    }, sharedId);
    check(
      'm9_member_opens_without_another_password',
      ready &&
        passwordAsked === 0 &&
        memberView?.share?.role === 'member' &&
        !('envelopes' in memberView) &&
        Object.keys(memberView.share.envelope ?? {})
          .sort()
          .join() === PUBLIC_ENVELOPE_FIELDS &&
        memberView.share.envelope.key_id === keys[member.id].key_id,
      `notice ${ready ? 'shown' : 'missing'}, password fields ${passwordAsked}`,
    );

    // The acceptance test: locked, the member opens it with their own
    // master password only (the vault that keeps their sharing key).
    await memberFrame.locator('#lock').click();
    await memberFrame.locator('#vault').selectOption(sharedId);
    await memberFrame
      .locator('#shared-notice', { hasText: 'kept in “M9 member vault”' })
      .waitFor({ timeout: 30_000 });
    await memberFrame.locator('#password').fill(MEMBER_MASTER);
    await memberFrame.locator('#unlock-submit').click();
    await entryRow(memberFrame, sharedLogin.title).waitFor({ timeout: 60_000 });
    check(
      'm9_member_opens_with_own_password_only',
      (await memberFrame.locator('.vault-tab').count()) === 2,
      'the member vault and the shared vault are open',
    );

    // A login the member adds reaches the owner's open panel.
    const memberLogin = {
      title: `M9 member ${m9Stamp}`,
      userName: 'member@example.com',
      password: `member-${Date.now()}-구성원`,
    };
    await addEntry(memberFrame, memberLogin);
    const seenByOwner = await entryRow(frame, memberLogin.title)
      .waitFor({ timeout: 30_000 })
      .then(
        () => true,
        () => false,
      );
    check('m9_member_change_reaches_owner', seenByOwner);

    // The owner removes the member.
    const before = readIndex().vaults[sharedId];
    settings = await openSharing(frame);
    page.once('dialog', (confirmation) => void confirmation.accept());
    await settings
      .locator(`#people li[data-user="${member.id}"]`)
      .getByRole('button', { name: `Remove ${member.name}` })
      .click();
    await settings
      .locator(`#people li[data-user="${member.id}"]`)
      .waitFor({ state: 'detached', timeout: 30_000 });
    await closeSharing(settings);
    const rotated = await poll(() => {
      const record = readIndex().vaults[sharedId];
      return record.members.length === 0 &&
        !record.rotation_needed &&
        record.credentials_epoch === before.credentials_epoch + 1 &&
        Object.keys(record.envelopes).join() === ownerId
        ? record
        : null;
    });
    const told = await memberFrame
      .getByText('You no longer have access to this shared vault.')
      .waitFor({ timeout: 30_000 })
      .then(
        () => true,
        () => false,
      );
    const memberTabs = await memberFrame.locator(`.vault-tab[data-vault="${sharedId}"]`).count();
    const blobStatus = (p) =>
      p.evaluate(async (id) => {
        const { hass } = document.querySelector('home-assistant');
        const response = await hass.fetchWithAuth(`/api/ha_secure_keypass/vaults/${id}/blob`);
        return response.status;
      }, sharedId);
    const memberStatus = await blobStatus(memberPage);
    const ownerStatus = await blobStatus(page);
    check(
      'm9_removed_member_loses_access',
      told && memberTabs === 0 && memberStatus === 403 && ownerStatus === 200,
      `told: ${told}, member ${memberStatus}, owner ${ownerStatus}`,
    );
    check(
      'm9_owner_seals_new_key_to_owner_alone',
      rotated !== null && rotated.envelopes[ownerId].ct !== before.envelopes[ownerId].ct,
      rotated
        ? `epoch ${before.credentials_epoch} → ${rotated.credentials_epoch}, revision ${rotated.revision}`
        : 'not rotated',
    );
    const stillThere = await entryRow(frame, memberLogin.title).isVisible();
    const indexText = readFileSync(join(configDir, '.storage', 'ha_secure_keypass'), 'utf8');
    const sharedFile = readFileSync(
      join(configDir, 'ha_secure_keypass', 'vaults', sharedId, 'current.kdbx'),
    );
    const secrets = [
      MASTER,
      MEMBER_MASTER,
      member.password,
      sharedLogin.password,
      sharedLogin.title,
      memberLogin.password,
    ];
    check(
      'm9_no_plaintext_on_server',
      stillThere &&
        secrets.every(
          (secret) => !indexText.includes(secret) && !sharedFile.includes(Buffer.from(secret)),
        ),
      `owner keeps the member's login: ${stillThere}`,
    );
  } finally {
    // The member's vault and sharing key, the shared vault, then the member.
    await memberPage
      ?.evaluate(async () => {
        const { hass } = document.querySelector('home-assistant');
        const { vaults } = await hass.callWS({ type: 'ha_secure_keypass/vaults/list' });
        for (const vault of vaults) {
          if (vault.owner_user_id === hass.user.id) {
            await hass.callWS({
              type: 'ha_secure_keypass/vaults/delete',
              vault_id: vault.vault_id,
            });
          }
        }
        await hass.callWS({ type: 'ha_secure_keypass/sharing/identity/delete' });
      })
      .catch(() => undefined);
    await memberContext.close();
    if (sharedId) {
      await callWS({ type: 'ha_secure_keypass/vaults/delete', vault_id: sharedId }).catch(
        () => undefined,
      );
    }
    if (member.id) {
      await callWS({ type: 'config/auth/delete', user_id: member.id }).catch(() => undefined);
    }
  }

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
