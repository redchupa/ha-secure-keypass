/**
 * M2 check against a real development Home Assistant (scripts/dev-ha-wsl.sh):
 *
 * 1. a synthetic vault with one login for a local test page is created over
 *    the REST API (ciphertext only)
 * 2. the extension signs in through Home Assistant's own login page
 *    (chrome.identity.launchWebAuthFlow, PKCE) and registers itself; the
 *    device is listed by ha_secure_keypass/devices/list
 *    (M6) the `ha_secure_keypass_device_registered` event names ids only;
 *    administrators get a "new browser" repair notice that stores no names,
 *    whose fix flow names the browser and closes on "I know this browser"
 * 3. popup: unlock → the page's login → filled; a login typed on the page is
 *    saved → uploaded as ciphertext, `updated_by` names the device
 *    (M5) a session PIN set in the options page reopens the vault; the
 *    `ha_secure_keypass.lock_all` service, called the moment it is open (the
 *    new event stream may not be subscribed yet), still locks it and the PIN
 *    is gone; a PIN set again stops working after a "lock all" that ran
 *    while the vault was locked
 * 4. ha_secure_keypass/devices/revoke (as the panel does) locks the open
 *    vault at once through the live `device_revoked` event, before the
 *    server deletes the refresh token; the extension ends up signed out and
 *    never retries the dead token (no "Login attempt failed")
 * 5. signed in again, the token deleted in the Home Assistant profile (no
 *    event): the closed socket, the refused token and the refused refresh
 *    still lock the open vault within seconds
 * 6. clean-up: the test vault goes to the trash, the script's own token is
 *    revoked
 *
 *   $env:HASKP_DEV_CREDS = '\\wsl.localhost\<distro>\home\<user>\haskp-dev\dev-credentials.json'
 *   npm run build; node scripts/verify-dev-ha-extension.mjs
 *
 * Builds a TEST variant of the extension (dist-verify, deleted afterwards)
 * that pre-grants http://localhost and the test page's host. Credentials come
 * from the dev onboarding file and are never printed. Synthetic data only.
 */
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';
import { startSite } from '../e2e/site.mjs';

const repo = resolve(import.meta.dirname, '..');
const base = (process.env.HASKP_HA_URL ?? 'http://localhost:8123').replace(/\/$/, '');
const creds = JSON.parse(readFileSync(process.env.HASKP_DEV_CREDS ?? '', 'utf8'));
const EXTENSION_ID = 'onfkapiodcjnciimcdbocncnjpalhgbb';
const CLIENT_ID = `https://${EXTENSION_ID}.chromiumapp.org/`;
const MASTER = 'violet tractor quietly sings 7 tunes';
const stamp = new Date().toISOString().slice(0, 19);
const report = { base, checks: {} };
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

// ------------------------------------------------------- the script's own token

async function scriptToken() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const start = await fetch(`${base}/auth/login_flow`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: CLIENT_ID,
      handler: ['homeassistant', null],
      redirect_uri: `${CLIENT_ID}cb`,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }),
  });
  const flow = await start.json();
  const finish = await fetch(`${base}/auth/login_flow/${flow.flow_id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: CLIENT_ID,
      username: creds.username,
      password: creds.password,
    }),
  });
  const code = (await finish.json()).result;
  const token = await fetch(`${base}/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: CLIENT_ID,
      code_verifier: verifier,
    }),
  });
  return token.json();
}

function ws(accessToken) {
  const socket = new WebSocket(`${base.replace(/^http/, 'ws')}/api/websocket`);
  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();
  const ready = new Promise((resolveReady, rejectReady) => {
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.type === 'auth_required')
        socket.send(JSON.stringify({ type: 'auth', access_token: accessToken }));
      else if (message.type === 'auth_ok') resolveReady();
      else if (message.type === 'auth_invalid') rejectReady(new Error('auth_invalid'));
      else if (message.type === 'result') {
        pending.get(message.id)?.(message);
        pending.delete(message.id);
      } else if (message.type === 'event') listeners.get(message.id)?.(message.event);
    };
  });
  return {
    async call(type, payload = {}) {
      await ready;
      const id = nextId++;
      return new Promise((resolveCall) => {
        pending.set(id, resolveCall);
        socket.send(JSON.stringify({ id, type, ...payload }));
      });
    },
    /** Home Assistant bus events of one type (`subscribe_events`). */
    async subscribe(eventType, callback) {
      await ready;
      const id = nextId++;
      listeners.set(id, callback);
      return new Promise((resolveCall) => {
        pending.set(id, resolveCall);
        socket.send(JSON.stringify({ id, type: 'subscribe_events', event_type: eventType }));
      });
    },
    close: () => socket.close(),
  };
}

async function decrypt(data) {
  return kdbxweb.Kdbx.load(
    data,
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)),
  );
}

const text = (entry, field) => {
  const value = entry?.fields.get(field);
  return typeof value === 'string' ? value : (value?.getText() ?? '');
};

// ------------------------------------------------------------------- run

const site = await startSite();
const tokens = await scriptToken();
const api = (path, init = {}) =>
  fetch(`${base}/api/ha_secure_keypass${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${tokens.access_token}` },
  });
const socket = ws(tokens.access_token);
const shopLogin = { userName: 'dev@example.com', password: `pw-${Date.now()}-예시` };
const typed = { userName: 'typed@example.com', password: `typed-${Date.now()}-비밀` };
const buildDir = resolve(repo, 'packages', 'extension', 'dist-verify');
let vaultId;
let profile;
let context;

try {
  // 1. A synthetic vault (fast KDF for the check) with a login for the test page.
  const db = kdbxweb.Kdbx.create(
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)),
    'M2 check',
  );
  db.setVersion(4);
  db.setKdf(kdbxweb.Consts.KdfId.Argon2id);
  db.header.kdfParameters.set(
    'M',
    kdbxweb.VarDictionary.ValueType.UInt64,
    kdbxweb.Int64.from(16 * 1024 * 1024),
  );
  db.header.kdfParameters.set('I', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(2));
  const entry = db.createEntry(db.getDefaultGroup());
  entry.fields.set('Title', `Dev shop ${stamp}`);
  entry.fields.set('URL', `${site.origin}/login`);
  entry.fields.set('UserName', shopLogin.userName);
  entry.fields.set('Password', kdbxweb.ProtectedValue.fromString(shopLogin.password));
  const created = await api('/vaults', {
    method: 'POST',
    body: Buffer.from(await db.save()),
    headers: {
      'X-HASKP-Label': encodeURIComponent(`M2 check ${stamp}`),
      'Content-Type': 'application/octet-stream',
    },
  });
  vaultId = (await created.json()).vault_id;
  check('vault_created', created.status === 201, vaultId);
  const registeredEvents = [];
  await socket.subscribe('ha_secure_keypass_device_registered', (event) =>
    registeredEvents.push(event),
  );

  // 2. The extension (test build) signs in through HA's login page.
  execFileSync(
    process.execPath,
    [resolve(repo, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'],
    {
      cwd: resolve(repo, 'packages', 'extension'),
      env: {
        ...process.env,
        HASKP_EXT_OUT_DIR: 'dist-verify',
        HASKP_EXT_TEST_HOSTS: `${new URL(base).protocol}//${new URL(base).hostname}/*,http://shop.example.com/*`,
      },
      stdio: 'ignore',
    },
  );
  profile = mkdtempSync(join(tmpdir(), 'haskp-verify-ext-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    // Text selectors are English; the extension follows the browser language.
    locale: 'en-US',
    args: [
      `--disable-extensions-except=${buildDir}`,
      `--load-extension=${buildDir}`,
      '--host-resolver-rules=MAP shop.example.com 127.0.0.1, MAP ads.example.net 127.0.0.1',
    ],
  });
  if (context.serviceWorkers().length === 0) await context.waitForEvent('serviceworker');
  const options = await context.newPage();
  await options.goto(`chrome-extension://${EXTENSION_ID}/options.html`);
  await options.locator('#new-server').fill(base);
  await options.locator('#add-server').click();
  await options.locator('#servers').getByText('Access allowed').waitFor({ timeout: 15_000 });
  await options.locator('#device-name').fill(`M2 check ${stamp}`);
  await options.locator('#device-name').press('Tab');
  const loginWindow = context.waitForEvent('page');
  await options.locator('#login').click();
  const login = await loginWindow;
  await login.waitForURL(/\/auth\/authorize/, { timeout: 30_000 });
  const authorize = new URL(login.url());
  check(
    'authorize_request',
    authorize.searchParams.get('client_id') === CLIENT_ID &&
      authorize.searchParams.get('code_challenge_method') === 'S256',
  );
  await login.locator('input[name="username"]').fill(creds.username);
  await login.locator('input[name="password"]').fill(creds.password);
  await login.locator('input[name="password"]').press('Enter');
  await options.locator('#signed-in').waitFor({ timeout: 30_000 });
  check('signed_in', true, await options.locator('#signed-in').innerText());

  const listed = await socket.call('ha_secure_keypass/devices/list');
  const device = listed.result?.devices?.find((item) => item.name === `M2 check ${stamp}`);
  check(
    'device_registered',
    Boolean(device) && device.client === 'extension' && device.current === false,
    device
      ? `${device.client} ${device.client_version}`
      : JSON.stringify(listed.error ?? listed.result),
  );
  check(
    'device_has_no_token_fields',
    !JSON.stringify(listed.result).match(/refresh_token|token_id/),
  );

  // M6: the bus event names ids only; administrators get a notice to confirm.
  const registeredEvent = registeredEvents.find(
    (event) => event.data?.device_id === device?.device_id,
  );
  check(
    'm6_device_registered_event_ids_only',
    Boolean(registeredEvent) &&
      Object.keys(registeredEvent.data).sort().join(',') === 'client,device_id,user_id' &&
      !JSON.stringify(registeredEvent).includes(`M2 check ${stamp}`),
    registeredEvent ? Object.keys(registeredEvent.data).sort().join(', ') : 'no event',
  );
  const repairsApi = (path, body) =>
    fetch(`${base}/api/repairs/${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }).then((response) => response.json());
  const issueId = `new_device_${device?.device_id}`;
  const notice = (await socket.call('repairs/list_issues')).result?.issues?.find(
    (issue) => issue.domain === 'ha_secure_keypass' && issue.issue_id === issueId,
  );
  const fix = notice
    ? await repairsApi('issues/fix', { handler: 'ha_secure_keypass', issue_id: issueId })
    : null;
  const confirmed = fix?.flow_id
    ? await repairsApi(`issues/fix/${fix.flow_id}`, { next_step_id: 'confirm' })
    : null;
  const noticeAfter = (await socket.call('repairs/list_issues')).result?.issues?.some(
    (issue) => issue.issue_id === issueId,
  );
  check(
    'm6_new_browser_notice',
    Boolean(notice) &&
      notice.is_fixable === true &&
      notice.severity === 'warning' &&
      Object.keys(notice.translation_placeholders ?? {}).length === 0 &&
      fix?.type === 'menu' &&
      String(fix.menu_options) === 'confirm,revoke' &&
      String(fix.description_placeholders?.device ?? '').includes('M2 check') &&
      confirmed?.type === 'create_entry' &&
      noticeAfter === false,
    notice
      ? `menu ${fix?.menu_options}, placeholders stored: ${JSON.stringify(notice.translation_placeholders)}`
      : 'no notice',
  );

  // 3. Choose the vault, unlock in the popup, fill the test page.
  await options.reload();
  await options.locator('#vault').selectOption(vaultId);
  const shop = await context.newPage();
  await shop.goto(`${site.origin}/login`);
  const tabId = await options.evaluate(
    async () => (await chrome.tabs.query({ url: 'http://shop.example.com/*' }))[0].id,
  );
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${EXTENSION_ID}/popup.html?tab=${tabId}`);
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  await popup.locator('#site-logins li').first().waitFor({ timeout: 30_000 });
  await popup.locator('#site-logins li button.fill').first().click();
  await shop.waitForFunction(() => document.querySelector('#password')?.value !== '', null, {
    timeout: 15_000,
  });
  check(
    'filled',
    (await shop.inputValue('#username')) === shopLogin.userName &&
      (await shop.inputValue('#password')) === shopLogin.password &&
      (await shop.inputValue('#honeypot')) === '',
  );

  // 3b. A change made elsewhere reaches the open extension through the live
  // event stream (ha_secure_keypass/subscribe from the offscreen engine).
  const before = await api(`/vaults/${vaultId}/blob`);
  const baseRevision = Number(before.headers.get('X-HASKP-Revision'));
  const beforeBytes = Buffer.from(await before.arrayBuffer());
  const remote = await decrypt(
    beforeBytes.buffer.slice(
      beforeBytes.byteOffset,
      beforeBytes.byteOffset + beforeBytes.byteLength,
    ),
  );
  const [remoteEntry] = [...remote.getDefaultGroup().allEntries()];
  remoteEntry.pushHistory();
  remoteEntry.fields.set('UserName', 'changed-elsewhere@example.com');
  remoteEntry.times.update();
  const put = await api(`/vaults/${vaultId}/blob`, {
    method: 'PUT',
    body: Buffer.from(await remote.save()),
    headers: { 'If-Match': `"${baseRevision}"`, 'Content-Type': 'application/octet-stream' },
  });
  const remoteRevision = (await put.json()).revision;
  const seen = await popup
    .locator('#site-logins')
    .getByText('changed-elsewhere@example.com')
    .waitFor({ timeout: 30_000 })
    .then(
      () => true,
      () => false,
    );
  check('remote_change_seen_live', put.status === 200 && seen, `revision ${remoteRevision}`);

  await shop.locator('#username').fill(typed.userName);
  await shop.locator('#password').fill(typed.password);
  await popup.reload();
  await popup.locator('#add').click();
  await popup.locator('#from-page').click();
  await popup.locator('#save').click();
  let saved = null;
  for (let attempt = 0; attempt < 40 && !saved; attempt++) {
    await new Promise((done) => setTimeout(done, 500));
    const record = (await (await api('/vaults')).json()).vaults.find(
      (vault) => vault.vault_id === vaultId,
    );
    if (record.revision > remoteRevision) saved = record;
  }
  const blob = await api(`/vaults/${vaultId}/blob`);
  const bytes = Buffer.from(await blob.arrayBuffer());
  const latest = await decrypt(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
  const savedEntry = latest
    .getDefaultGroup()
    .allEntries()
    .find((item) => text(item, 'UserName') === typed.userName);
  check(
    'saved_from_page',
    text(savedEntry, 'Password') === typed.password &&
      savedEntry?.parentGroup?.name === 'HA Secure KeyPass',
    saved ? `revision ${saved.revision}` : 'no upload',
  );
  check(
    'updated_by_device',
    saved?.updated_by?.client === 'extension' && saved?.updated_by?.device_id === device?.device_id,
    JSON.stringify(saved?.updated_by),
  );
  check(
    'no_plaintext_uploaded',
    !bytes.includes(Buffer.from(typed.password)) && !bytes.includes(Buffer.from(typed.userName)),
  );

  // 3c. M5: a session PIN reopens the vault; the lock_all service (every
  // user) locks it and drops the PIN.
  const isUnlocked = () =>
    options.evaluate(async () => {
      const state = await chrome.runtime.sendMessage({ to: 'background', kind: 'state' });
      return state?.engine?.unlocked ?? false;
    });
  const sessionHasPin = () =>
    options.evaluate(async () => 'pin' in (await chrome.storage.session.get('pin')));
  await options.reload();
  await options.locator('#pin-new').fill('2468');
  await options.locator('#pin-set').click();
  await options.locator('#pin-state', { hasText: 'A PIN is set' }).waitFor({ timeout: 15_000 });
  await options.evaluate(() =>
    chrome.runtime.sendMessage({ to: 'background', kind: 'vault.lock' }),
  );
  await popup.reload();
  await popup.locator('#pin').fill('2468');
  await popup.locator('#pin-unlock').click();
  const openedWithPin = await popup
    .locator('#site-logins li')
    .first()
    .waitFor({ timeout: 30_000 })
    .then(
      () => true,
      () => false,
    );
  check('m5_session_pin_unlock', openedWithPin && (await sessionHasPin()));
  // No waiting for the new event stream: a request it was too late for is
  // counted, and the subscription's first event (lock_state) shows it.
  const lockAllStarted = Date.now();
  const lockAll = await socket.call('call_service', {
    domain: 'ha_secure_keypass',
    service: 'lock_all',
    service_data: {},
  });
  let lockedByServiceMs = null;
  for (let waited = 0; waited < 10_000 && lockedByServiceMs === null; waited += 100) {
    if (!(await isUnlocked())) lockedByServiceMs = Date.now() - lockAllStarted;
    else await new Promise((done) => setTimeout(done, 100));
  }
  check(
    'm5_lock_all_service_locks_extension',
    lockAll.success === true && lockedByServiceMs !== null,
    lockedByServiceMs === null
      ? JSON.stringify(lockAll.error ?? 'still unlocked 10 s later')
      : `${lockedByServiceMs} ms`,
  );
  let pinKept = true;
  for (let waited = 0; waited < 5_000 && pinKept; waited += 250) {
    pinKept = await sessionHasPin();
    if (pinKept) await new Promise((done) => setTimeout(done, 250));
  }
  check('m5_lock_all_drops_session_pin', !pinKept);
  // A PIN set again, then "lock all" while the vault is locked (no event
  // stream to hear it): the PIN no longer opens the vault.
  await popup.reload();
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  await popup.locator('#site-logins li').first().waitFor({ timeout: 30_000 });
  await options.reload();
  await options.locator('#pin-new').fill('2468');
  await options.locator('#pin-set').click();
  await options.locator('#pin-state', { hasText: 'A PIN is set' }).waitFor({ timeout: 15_000 });
  await options.evaluate(() =>
    chrome.runtime.sendMessage({ to: 'background', kind: 'vault.lock' }),
  );
  const lockAllWhileLocked = await socket.call('call_service', {
    domain: 'ha_secure_keypass',
    service: 'lock_all',
    service_data: {},
  });
  await popup.reload();
  await popup.locator('#pin').fill('2468');
  await popup.locator('#pin-unlock').click();
  const pinRefused = await popup
    .getByRole('alert')
    .filter({ hasText: '"Lock all" was used after the PIN was set' })
    .waitFor({ timeout: 30_000 })
    .then(
      () => true,
      () => false,
    );
  check(
    'm5_pin_refused_after_lock_all_while_locked',
    lockAllWhileLocked.success === true &&
      pinRefused &&
      !(await sessionHasPin()) &&
      !(await isUnlocked()),
  );
  await popup.reload();
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  await popup.locator('#site-logins li').first().waitFor({ timeout: 30_000 });
  // Step 4 expects the revoke to arrive as a live event: subscribe first.
  await new Promise((done) => setTimeout(done, 3_000));

  // 4. Revoking the device locks the open vault at once and signs the
  // extension out. Nobody locks it by hand here.
  const engineUnlocked = () =>
    options.evaluate(async () => {
      const state = await chrome.runtime.sendMessage({ to: 'background', kind: 'state' });
      return state?.engine?.unlocked ?? false;
    });
  // Home Assistant re-creates this notification on every failed login (and
  // counts it for IP bans); only its time is compared, never printed text.
  const failedLoginAt = async () =>
    (await socket.call('persistent_notification/get')).result?.find(
      (item) => item.notification_id === 'http-login',
    )?.created_at ?? null;
  check('unlocked_before_revoke', await engineUnlocked());
  const failedBefore = await failedLoginAt();
  const revokeStarted = Date.now();
  const lockedAfterMs = (async () => {
    for (let waited = 0; waited < 10_000; waited += 100) {
      if (!(await engineUnlocked())) return Date.now() - revokeStarted;
      await new Promise((done) => setTimeout(done, 100));
    }
    return null;
  })();
  const revoked = await socket.call('ha_secure_keypass/devices/revoke', {
    device_id: device.device_id,
  });
  check('revoke_answered', revoked.success === true, `${Date.now() - revokeStarted} ms`);
  const lockMs = await lockedAfterMs;
  check(
    'vault_locked_by_revoke',
    lockMs !== null,
    lockMs === null ? 'still unlocked 10 s later' : `${lockMs} ms`,
  );
  // The server deletes the token 1 s after the event (REVOKE_EVENT_GRACE_SECONDS).
  check('locked_by_the_live_event', lockMs !== null && lockMs < 1_000);
  await popup.reload();
  const signedOut = await popup
    .getByText('Sign-in needed')
    .waitFor({ timeout: 10_000 })
    .then(
      () => true,
      () => false,
    );
  check('signed_out_after_revoke', signedOut);
  const after = await socket.call('ha_secure_keypass/devices/list');
  check('device_gone', !after.result.devices.some((item) => item.device_id === device.device_id));
  // Give a stale client time to reconnect with its dead token, then compare.
  await new Promise((done) => setTimeout(done, 5_000));
  const failedAfter = await failedLoginAt();
  check(
    'no_failed_login_after_revoke',
    failedAfter === failedBefore,
    failedAfter === failedBefore ? 'none' : `failed login at ${failedAfter}`,
  );

  // 5. Signed in again, the token is deleted in the Home Assistant profile
  // instead (auth/delete_refresh_token): no event, only the closed socket.
  await options.reload();
  const loginAgainWindow = context.waitForEvent('page');
  await options.locator('#login').click();
  const loginAgain = await loginAgainWindow;
  await loginAgain.waitForURL(/\/auth\/authorize/, { timeout: 30_000 });
  await loginAgain.locator('input[name="username"]').fill(creds.username);
  await loginAgain.locator('input[name="password"]').fill(creds.password);
  await loginAgain.locator('input[name="password"]').press('Enter');
  await options.locator('#signed-in').waitFor({ timeout: 30_000 });
  await popup.reload();
  await popup.locator('#master').fill(MASTER);
  await popup.locator('#unlock').click();
  await popup.locator('#site-logins li').first().waitFor({ timeout: 30_000 });
  // Let the live event stream connect with the new token.
  await new Promise((done) => setTimeout(done, 3_000));
  const extensionToken = ((await socket.call('auth/refresh_tokens')).result ?? [])
    .filter((item) => item.client_id === CLIENT_ID && !item.is_current)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
  const deleteStarted = Date.now();
  const deleted = await socket.call('auth/delete_refresh_token', {
    refresh_token_id: extensionToken?.id,
  });
  let lockedAfterDeleteMs = null;
  for (let waited = 0; waited < 20_000 && lockedAfterDeleteMs === null; waited += 250) {
    if (!(await engineUnlocked())) lockedAfterDeleteMs = Date.now() - deleteStarted;
    else await new Promise((done) => setTimeout(done, 250));
  }
  check(
    'locked_after_profile_token_delete',
    deleted.success === true && lockedAfterDeleteMs !== null,
    lockedAfterDeleteMs === null ? 'still unlocked 20 s later' : `${lockedAfterDeleteMs} ms`,
  );
  await popup.reload();
  check(
    'signed_out_after_profile_token_delete',
    await popup
      .getByText('Sign-in needed')
      .waitFor({ timeout: 10_000 })
      .then(
        () => true,
        () => false,
      ),
  );
} catch (error) {
  report.error = String(error?.message ?? error).slice(0, 300);
} finally {
  if (vaultId)
    await socket
      .call('ha_secure_keypass/vaults/delete', { vault_id: vaultId })
      .catch(() => undefined);
  socket.close();
  await fetch(`${base}/auth/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: tokens.refresh_token }),
  }).catch(() => undefined);
  await context?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
  rmSync(buildDir, { recursive: true, force: true });
  await site.close();
}

const failed = Object.values(report.checks).filter((item) => item.status === 'fail');
console.log(JSON.stringify(report, null, 2));
console.log(
  report.error || failed.length
    ? `Extension real-HA check: ${failed.length} failing check(s)${report.error ? ', error' : ''}`
    : `Extension real-HA check: all ${Object.keys(report.checks).length} checks passed`,
);
process.exitCode = report.error || failed.length ? 1 : 0;
