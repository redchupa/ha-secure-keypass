/**
 * M11 check of the blueprints against a real development Home Assistant
 * (scripts/dev-ha-wsl.sh, with `automation`, `conversation` and `notify` in
 * its configuration as in dev/configuration.example.yaml):
 *
 *   - the seven blueprints are put where Home Assistant looks for them and it
 *     lists them all;
 *   - an automation is made from each through the configuration API (Home
 *     Assistant checks it) and each one is on afterwards;
 *   - by voice: a sentence to Assist (`conversation/process`) runs
 *     `lock_all`, the "lock all" count goes up and Assist gives the answer;
 *   - a new browser: registering one fires `ha_secure_keypass_device_registered`
 *     and the automation sends its question (to `notify.persistent_notification`
 *     here, as there is no phone) and waits; an answer with another run's
 *     action id does nothing; "I know it" (a `mobile_app_notification_action`
 *     event, as the Companion app sends) closes the browser's Repairs notice
 *     and keeps it signed in; "Disconnect" on a second browser removes it and
 *     its sign-in stops working.
 *
 * Everything made is removed again: automations, blueprint files this run
 * put there, the test browsers and their notifications.
 *
 *   $env:HASKP_DEV_CREDS  = '\\wsl.localhost\<distro>\home\<user>\haskp-dev\dev-credentials.json'
 *   $env:HASKP_DEV_CONFIG = '\\wsl.localhost\<distro>\home\<user>\haskp-dev\config'
 *   node scripts/verify-dev-ha-m11.mjs
 *
 * Synthetic dev instance only. Credentials are read from the onboarding file
 * and never printed.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '..');
const base = (process.env.HASKP_HA_URL ?? 'http://localhost:8123').replace(/\/$/, '');
const creds = JSON.parse(readFileSync(process.env.HASKP_DEV_CREDS ?? '', 'utf8'));
const config = process.env.HASKP_DEV_CONFIG ?? '';
if (!existsSync(join(config, 'configuration.yaml'))) {
  throw new Error('HASKP_DEV_CONFIG must point at the dev configuration folder');
}

const BLUEPRINT_DIR = join(repo, 'blueprints', 'automation', 'ha_secure_keypass');
const TARGET_DIR = join(config, 'blueprints', 'automation', 'ha_secure_keypass');
const PREFIX = 'haskp_m11_check_';
const SENTENCE = 'Lock my passwords';
const ANSWER = 'The password vaults are locked.';

/** Inputs for each blueprint (entities need not exist for the check). */
const INPUTS = {
  ask_about_new_browser: {
    notify_service: 'notify.persistent_notification',
    timeout: { hours: 0, minutes: 5, seconds: 0 },
  },
  lock_at_bedtime: {},
  lock_when_alarm_arms: { alarm_panel: 'alarm_control_panel.haskp_check' },
  lock_when_everyone_leaves: {},
  lock_with_nfc_tag: { tag_id: 'haskp-check-tag' },
  lock_with_voice: { sentences: [SENTENCE], answer: ANSWER },
  notify_before_expiry: {
    expiry_sensor: 'sensor.haskp_check_next_expiry',
    notification: [
      { action: 'persistent_notification.create', data: { message: 'A password expires soon' } },
    ],
  },
};

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail });
  console.info(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** Waits for `test` to hold, asking at most every `everyMs` (no tighter loop). */
async function until(test, { timeoutMs = 15_000, everyMs = 500 } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await test();
    if (value) return value;
    if (Date.now() > end) return value;
    await pause(everyMs);
  }
}

// ---------------------------------------------------------------- Home Assistant

/** Tokens of the dev user through the login flow (PKCE): a new sign-in each time. */
async function signIn() {
  const clientId = `${base}/`;
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const flow = await (
    await fetch(`${base}/auth/login_flow`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: clientId,
        handler: ['homeassistant', null],
        redirect_uri: `${base}/?auth_callback=1`,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      }),
    })
  ).json();
  const done = await (
    await fetch(`${base}/auth/login_flow/${flow.flow_id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: clientId,
        username: creds.username,
        password: creds.password,
      }),
    })
  ).json();
  const token = await fetch(`${base}/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: done.result,
      client_id: clientId,
      code_verifier: verifier,
    }),
  });
  return { ...(await token.json()), clientId };
}

/** Whether a sign-in's refresh token still gets an access token. */
async function stillSignedIn(tokens) {
  const response = await fetch(`${base}/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: tokens.clientId,
    }),
  });
  return response.ok;
}

function api(accessToken) {
  return async (method, path, body) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
}

function ws(accessToken) {
  const socket = new WebSocket(`${base.replace(/^http/, 'ws')}/api/websocket`);
  let nextId = 1;
  let closed = null;
  const pending = new Map();
  const ready = new Promise((resolveReady, rejectReady) => {
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.type === 'auth_required')
        socket.send(JSON.stringify({ type: 'auth', access_token: accessToken }));
      else if (message.type === 'auth_ok') resolveReady();
      else if (message.type === 'auth_invalid') rejectReady(new Error('auth_invalid'));
      else if (message.type === 'result') {
        pending.get(message.id)?.resolve(message);
        pending.delete(message.id);
      }
    };
    socket.onclose = (event) => {
      closed = new Error(`WebSocket closed (${event.code})`);
      rejectReady(closed);
      for (const call of pending.values()) call.reject(closed);
      pending.clear();
    };
  });
  ready.catch(() => undefined);
  return {
    async call(type, payload = {}) {
      await ready;
      if (closed) throw closed;
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, type, ...payload }));
      });
    },
    close: () => socket.close(),
  };
}

/** Registers the sign-in as a browser of the integration; its device id. */
async function registerBrowser(tokens, name) {
  const response = await fetch(`${base}/api/ha_secure_keypass/devices`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      'X-HASKP-Device-Name': encodeURIComponent(name),
      'X-HASKP-Client': 'extension',
      'X-HASKP-Client-Version': '1.2.0',
    },
  });
  if (response.status !== 201) throw new Error(`register: ${response.status}`);
  return (await response.json()).device_id;
}

// ---------------------------------------------------------------- the check

const admin = await signIn();
const call = api(admin.access_token);
const socket = ws(admin.access_token);
const madeFiles = [];
const madeAutomations = [];
const browsers = [];

/** The latest run of an automation (by its config id), once it has one after `after`. */
async function latestRun(itemId, after = '') {
  const list = await socket.call('trace/list', { domain: 'automation', item_id: itemId });
  const runs = (list.result ?? []).filter((run) => run.run_id !== after);
  return runs.at(-1) ?? null;
}

async function runState(itemId, runId) {
  const trace = await socket.call('trace/get', {
    domain: 'automation',
    item_id: itemId,
    run_id: runId,
  });
  return trace.result ?? null;
}

async function issues() {
  const list = await socket.call('repairs/list_issues');
  return (list.result?.issues ?? []).filter((issue) => issue.domain === 'ha_secure_keypass');
}

async function lockSeq() {
  return (await call('GET', '/api/ha_secure_keypass/vaults')).body.lock_seq;
}

try {
  // 1. The blueprints, where Home Assistant looks for them.
  mkdirSync(TARGET_DIR, { recursive: true });
  const files = readdirSync(BLUEPRINT_DIR).filter((file) => file.endsWith('.yaml'));
  for (const file of files) {
    const target = join(TARGET_DIR, file);
    if (!existsSync(target)) madeFiles.push(target);
    writeFileSync(target, readFileSync(join(BLUEPRINT_DIR, file)));
  }
  const listed = await socket.call('blueprint/list', { domain: 'automation' });
  const paths = Object.keys(listed.result ?? {}).filter((path) =>
    path.startsWith('ha_secure_keypass/'),
  );
  const broken = paths.filter((path) => listed.result[path]?.error);
  check(
    'blueprints_listed',
    files.length === 7 && paths.length === files.length && broken.length === 0,
    `${paths.length}/${files.length}${broken.length ? `, errors: ${broken.join(', ')}` : ''}`,
  );

  // 2. An automation from each one, checked by Home Assistant.
  for (const file of files) {
    const name = file.replace(/\.yaml$/, '');
    const id = `${PREFIX}${name}`;
    const saved = await call('POST', `/api/config/automation/config/${id}`, {
      alias: `KeyPass check ${name}`,
      description: 'Made by scripts/verify-dev-ha-m11.mjs; removed afterwards.',
      use_blueprint: { path: `ha_secure_keypass/${file}`, input: INPUTS[name] ?? {} },
    });
    if (saved.status === 200) madeAutomations.push(id);
    check(`automation_saved_${name}`, saved.status === 200, `HTTP ${saved.status}`);
  }
  const states = await until(async () => {
    const all = (await call('GET', '/api/states')).body;
    const ours = all.filter(
      (state) =>
        state.entity_id.startsWith('automation.') &&
        String(state.attributes.id ?? '').startsWith(PREFIX),
    );
    return ours.length === files.length && ours.every((state) => state.state === 'on')
      ? ours
      : null;
  });
  check(
    'automations_on',
    states !== null,
    states ? `${states.length} on` : 'not all automations are on',
  );

  // 3. By voice: a sentence to Assist locks everything and answers.
  const before = await lockSeq();
  const spoken = await socket.call('conversation/process', { text: SENTENCE, language: 'en' });
  const speech = spoken.result?.response?.speech?.plain?.speech ?? '';
  check('voice_answer', speech === ANSWER, speech);
  const after = await until(async () => ((await lockSeq()) > before ? lockSeq() : null));
  check('voice_locks_all', after !== null && after > before, `lock_seq ${before} → ${after}`);

  // 4. A new browser: the question is asked and the answer acts.
  const askId = `${PREFIX}ask_about_new_browser`;
  const ask = async (label) => {
    const previous = (await latestRun(askId))?.run_id ?? '';
    const tokens = await signIn();
    const deviceId = await registerBrowser(tokens, `KeyPass check ${label}`);
    browsers.push({ tokens, deviceId });
    const run = await until(() => latestRun(askId, previous));
    const trace = run ? await runState(askId, run.run_id) : null;
    const contextId = trace?.context?.id ?? '';
    return { tokens, deviceId, run, contextId };
  };
  const answer = (action) => call('POST', '/api/events/mobile_app_notification_action', { action });
  const runEnded = (runId) =>
    until(async () => {
      const state = (await runState(askId, runId))?.state;
      return state === 'stopped' ? state : null;
    });

  const first = await ask('known');
  check(
    'new_browser_asks',
    first.run !== null && first.contextId !== '' && first.run.state === 'running',
    first.run ? `run ${first.run.state}` : 'no run',
  );
  const noticed = await until(async () =>
    (await issues()).some((issue) => issue.issue_id.endsWith(first.deviceId)),
  );
  check('new_browser_notice', noticed);
  // Another run's id (another phone, or a guess) answers nothing.
  await answer(`HASKP_OK_${randomBytes(13).toString('hex')}`);
  await pause(1_500);
  const stillWaiting = (await runState(askId, first.run.run_id))?.state === 'running';
  check('other_answer_ignored', stillWaiting);
  await answer(`HASKP_OK_${first.contextId}`);
  check('known_run_ends', (await runEnded(first.run.run_id)) !== null);
  const closed = await until(
    async () => !(await issues()).some((issue) => issue.issue_id.endsWith(first.deviceId)),
  );
  check('known_closes_notice', closed);
  const kept = await socket.call('ha_secure_keypass/devices/list');
  check(
    'known_stays_signed_in',
    (kept.result?.devices ?? []).some((device) => device.device_id === first.deviceId) &&
      (await stillSignedIn(first.tokens)),
  );

  const second = await ask('unknown');
  check('second_browser_asks', second.run !== null && second.contextId !== '');
  await answer(`HASKP_REVOKE_${second.contextId}`);
  check('revoke_run_ends', (await runEnded(second.run.run_id)) !== null);
  const gone = await until(async () => {
    const list = await socket.call('ha_secure_keypass/devices/list');
    return !(list.result?.devices ?? []).some((device) => device.device_id === second.deviceId);
  });
  check('revoke_removes_browser', gone);
  check(
    'revoke_signs_out',
    await until(async () => !(await stillSignedIn(second.tokens)), { timeoutMs: 10_000 }),
  );
} catch (error) {
  check('no_error', false, String(error?.message ?? error));
} finally {
  // Put everything back as found.
  for (const id of madeAutomations) {
    await call('DELETE', `/api/config/automation/config/${id}`).catch(() => undefined);
  }
  for (const { deviceId } of browsers) {
    await call('POST', '/api/services/ha_secure_keypass/revoke_browser', {
      device_id: deviceId,
    }).catch(() => undefined);
  }
  const notes = await socket.call('persistent_notification/get').catch(() => null);
  for (const note of notes?.result ?? []) {
    if (String(note.title ?? '').includes('HA Secure KeyPass')) {
      await call('POST', '/api/services/persistent_notification/dismiss', {
        notification_id: note.notification_id,
      }).catch(() => undefined);
    }
  }
  for (const file of madeFiles) rmSync(file, { force: true });
  socket.close();
}

const failed = results.filter((result) => !result.ok);
console.info(
  JSON.stringify({ passed: results.length - failed.length, total: results.length }, null, 2),
);
process.exitCode = failed.length ? 1 : 0;
