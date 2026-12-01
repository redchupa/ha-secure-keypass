// Spikes S4 + S5 — the real extension against a development Home Assistant.
//
//   HASKP_DEV_CREDS=<dev-credentials.json> HASKP_LAN_URL=http://<lan-ip>:8123 node scripts/spike-s4-s5.mjs
//
// S4: chrome.identity.launchWebAuthFlow → HA login page → code + PKCE →
//     tokens in chrome.storage.local → refresh → REST + WebSocket → revoke.
// S5: requests from the service worker with and without host permission,
//     to loopback HTTP and to a private-network (LAN) HTTP address.
//
// Builds two TEST variants of the extension (dist-test-*) whose manifests
// pre-grant host permissions, because Playwright cannot click Chrome's
// permission prompt. Credentials come from the dev onboarding file and are
// never printed.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';

const repo = resolve(import.meta.dirname, '..');
const base = (process.env.HASKP_HA_URL ?? 'http://localhost:8123').replace(/\/$/, '');
const lan = process.env.HASKP_LAN_URL?.replace(/\/$/, '');
const creds = JSON.parse(readFileSync(process.env.HASKP_DEV_CREDS ?? '', 'utf8'));
const report = { s4: {}, s5: {} };
const record = (section, id, pass, detail) => {
  report[section][id] = { status: pass ? 'pass' : 'fail', detail };
};
const pattern = (url) => `${new URL(url).protocol}//${new URL(url).hostname}/*`;

function buildVariant(name, hosts) {
  execFileSync(process.execPath, [resolve(repo, 'node_modules/vite/bin/vite.js'), 'build'], {
    cwd: resolve(repo, 'packages/extension'),
    env: { ...process.env, HASKP_EXT_OUT_DIR: name, HASKP_EXT_TEST_HOSTS: hosts.join(',') },
    stdio: 'ignore',
  });
  return resolve(repo, 'packages/extension', name);
}

async function withExtension(path, run) {
  const profile = mkdtempSync(join(tmpdir(), 'haskp-s4s5-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${path}`, `--load-extension=${path}`],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const id = new URL(worker.url()).host;
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/options.html`);
    const ask = (message) =>
      page.evaluate((m) => chrome.runtime.sendMessage({ to: 'background', ...m }), message);
    await run({ context, page, ask, id });
  } finally {
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- S4 + S5 (loopback)
const loopbackBuild = buildVariant('dist-test-loopback', [pattern(base)]);
await withExtension(loopbackBuild, async ({ context, page, ask, id }) => {
  // S4: interactive login through chrome.identity.launchWebAuthFlow.
  await page.locator('#server').fill(base);
  const popupPromise = context.waitForEvent('page', { timeout: 15_000 });
  await page.getByRole('button', { name: '2. Log in with Home Assistant' }).click();
  const popup = await popupPromise;
  await popup.waitForURL(/\/auth\/authorize/, { timeout: 15_000 });
  const authorize = new URL(popup.url());
  record(
    's4',
    'authorize_request',
    authorize.searchParams.get('client_id') === `https://${id}.chromiumapp.org/` &&
      authorize.searchParams.get('redirect_uri') === `https://${id}.chromiumapp.org/cb` &&
      authorize.searchParams.get('code_challenge_method') === 'S256',
    {
      client_id: authorize.searchParams.get('client_id'),
      redirect_uri: authorize.searchParams.get('redirect_uri'),
      pkce: authorize.searchParams.get('code_challenge_method'),
    },
  );
  await popup.locator('input[name="username"]').fill(creds.username);
  await popup.locator('input[name="password"]').fill(creds.password);
  await popup.locator('input[name="password"]').press('Enter');
  await page.waitForFunction(
    () => document.getElementById('output')?.textContent?.includes('expiresAt'),
    null,
    {
      timeout: 20_000,
    },
  );
  const login = JSON.parse(await page.locator('#output').textContent());
  record(
    's4',
    'launch_web_auth_flow_login',
    login.server === base && login.expiresAt > Date.now(),
    {
      server: login.server,
      expiresInS: Math.round((login.expiresAt - Date.now()) / 1000),
    },
  );

  const stored = await page.evaluate(() => chrome.storage.local.get('ha'));
  record('s4', 'tokens_stored_locally', Boolean(stored.ha?.tokens?.refreshToken), {
    keys: Object.keys(stored.ha ?? {}),
  });
  const probe = await ask({ kind: 'ha.probe' });
  record(
    's4',
    'rest_and_websocket_with_token',
    probe.restStatus === 200 && /^\d{4}\./.test(probe.haVersion ?? ''),
    probe,
  );
  const refreshed = await ask({ kind: 'ha.refresh' });
  record('s4', 'refresh_token', refreshed.expiresAt > Date.now(), refreshed.error ?? 'ok');
  const logout = await ask({ kind: 'ha.logout' });
  const afterLogout = await ask({ kind: 'ha.probe' });
  record(
    's4',
    'logout_revokes',
    logout.ok === true && /not logged in/.test(afterLogout.error ?? ''),
    afterLogout,
  );

  // S5 (loopback, host permission granted for this host).
  const api = await ask({ kind: 'net.fetch', url: `${base}/api/` });
  record('s5', 'loopback_http_with_permission', api.status === 401, api);
  const ws = await ask({ kind: 'net.ws', url: `${base.replace(/^http/, 'ws')}/api/websocket` });
  record('s5', 'loopback_websocket', ws.ok && ws.first.includes('auth_required'), ws);
  if (lan) {
    const noPerm = await ask({ kind: 'net.fetch', url: `${lan}/api/` });
    record(
      's5',
      'lan_http_without_permission_blocked',
      noPerm.ok === false && Boolean(noPerm.error),
      noPerm,
    );
    const lanWs = await ask({ kind: 'net.ws', url: `${lan.replace(/^http/, 'ws')}/api/websocket` });
    report.s5.lan_websocket_without_permission = { status: 'info', detail: lanWs };
    const contains = await ask({ kind: 'perm.contains', origin: lan });
    record('s5', 'permission_reported_absent', contains.granted === false, contains);
  }
});

// ---------------------------------------------------------------- S5 (LAN with permission)
if (lan) {
  const lanBuild = buildVariant('dist-test-lan', [pattern(lan)]);
  await withExtension(lanBuild, async ({ ask }) => {
    const api = await ask({ kind: 'net.fetch', url: `${lan}/api/` });
    record('s5', 'lan_http_with_permission', api.status === 401, api);
    const manifest = await ask({ kind: 'net.fetch', url: `${lan}/manifest.json` });
    record('s5', 'lan_http_public_resource', manifest.status === 200, manifest);
    const loop = await ask({ kind: 'net.fetch', url: `${base}/api/` });
    report.s5.loopback_without_permission = { status: 'info', detail: loop };
  });
} else {
  report.s5.note = 'LAN checks skipped (set HASKP_LAN_URL)';
}

for (const name of ['dist-test-loopback', 'dist-test-lan']) {
  rmSync(resolve(repo, 'packages/extension', name), { recursive: true, force: true });
}
const failed = [...Object.values(report.s4), ...Object.values(report.s5)].filter(
  (c) => c.status === 'fail',
);
console.log(JSON.stringify(report, null, 2));
console.log(
  failed.length ? `S4/S5: ${failed.length} failing check(s)` : 'S4/S5: all checks passed',
);
process.exitCode = failed.length ? 1 : 0;
