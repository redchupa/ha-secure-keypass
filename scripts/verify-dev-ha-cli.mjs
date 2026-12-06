/**
 * M10 check of the command line tool (cli/haskp.py) against a real
 * development Home Assistant (scripts/dev-ha-wsl.sh), run with this
 * computer's Python:
 *
 * 1. a long-lived access token for the tool and a synthetic vault (fast KDF)
 *    are made for the check
 * 2. `info`, `vaults` (also in Korean) and `pull` (the stored ciphertext,
 *    byte for byte) need no master password. `info` is quick even where
 *    `localhost` has an IPv6 address that goes nowhere (Windows next to WSL):
 *    the tool tries the next address after 250 ms, as browsers do
 * 3. a change made with keepassxc-cli is uploaded as the "cli" client.
 *    tests/fake_keepassxc.py stands in for keepassxc-cli and writes vault
 *    files this script makes with kdbxweb (the tests run the real program in
 *    CI). Another device saves first meanwhile: the upload gets 412, the
 *    newest revision is merged (`merge -s`), and the merged vault is uploaded
 *    on top of it; the working copy is gone afterwards
 * 4. `backups`, `backup-get` (byte for byte) and `restore --yes` (a new
 *    revision with the old content, recorded as the "cli" client)
 * 5. `db-edit --set-password` raises the vault's credentials epoch; the new
 *    file opens with the new password only. `db-create` adds a vault
 * 6. `devices` lists a browser registered for the check; `revoke --yes`
 *    signs it out: its refresh token is refused and its notice is gone
 * 7. `lock-all` raises the user's lock count (`lock_seq` of GET /vaults)
 * 8. refusals: a wrong token, an unknown vault, plain HTTP to another
 *    computer (refused before connecting); no token in any output
 * 9. clean-up: the test vaults go to the trash; the long-lived token, the
 *    browser's and the script's own tokens are deleted; the "failed login"
 *    notice that steps 6 and 8 make Home Assistant raise is dismissed
 *
 * The tool runs as a child process the script waits for without blocking:
 * Home Assistant closes a WebSocket that misses its heartbeat (a ping every
 * 55 seconds), and the script keeps one open throughout.
 *
 *   $env:HASKP_DEV_CREDS = '\\wsl.localhost\<distro>\home\<user>\haskp-dev\dev-credentials.json'
 *   node scripts/verify-dev-ha-cli.mjs
 *
 * HASKP_PYTHON chooses the Python (default python, or python3 outside
 * Windows). Credentials and tokens are never printed. Synthetic data only.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';

const repo = resolve(import.meta.dirname, '..');
const base = (process.env.HASKP_HA_URL ?? 'http://localhost:8123').replace(/\/$/, '');
const creds = JSON.parse(readFileSync(process.env.HASKP_DEV_CREDS ?? '', 'utf8'));
const python = process.env.HASKP_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
const CLI = resolve(repo, 'cli', 'haskp.py');
const FAKE_KEEPASSXC = resolve(repo, 'tests', 'fake_keepassxc.py');
// The script's own sign-in uses the frontend's client id; the browser of
// step 6 uses one of the extension's shape.
const SCRIPT_CLIENT_ID = `${base}/`;
const BROWSER_CLIENT_ID = 'https://onfkapiodcjnciimcdbocncnjpalhgbb.chromiumapp.org/';
const MASTER = 'amber falcon gently hums 4 notes';
const NEW_MASTER = 'copper meadow slowly folds 9 maps';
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

// ---------------------------------------------------------------- Home Assistant

/** Tokens of the dev user through the login flow (PKCE). */
async function tokenFor(clientId, redirectUri) {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const start = await fetch(`${base}/auth/login_flow`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      handler: ['homeassistant', null],
      redirect_uri: redirectUri,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    }),
  });
  const flow = await start.json();
  const finish = await fetch(`${base}/auth/login_flow/${flow.flow_id}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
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
      client_id: clientId,
      code_verifier: verifier,
    }),
  });
  return token.json();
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
    // A call never waits for an answer that cannot come.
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
    get closed() {
      return closed !== null;
    },
    close: () => socket.close(),
  };
}

// ---------------------------------------------------------------- vault files

/** A new vault with a fast KDF for the check. */
function fastVault(name) {
  const db = kdbxweb.Kdbx.create(
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)),
    name,
  );
  db.setVersion(4);
  db.setKdf(kdbxweb.Consts.KdfId.Argon2id);
  db.header.kdfParameters.set(
    'M',
    kdbxweb.VarDictionary.ValueType.UInt64,
    kdbxweb.Int64.from(16 * 1024 * 1024),
  );
  db.header.kdfParameters.set('I', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(2));
  return db;
}

function addLogin(db, title) {
  const entry = db.createEntry(db.getDefaultGroup());
  entry.fields.set('Title', title);
  entry.fields.set('URL', 'https://example.com/login');
  entry.fields.set('UserName', `${title.toLowerCase()}@example.com`);
  entry.fields.set(
    'Password',
    kdbxweb.ProtectedValue.fromString(randomBytes(12).toString('base64url')),
  );
}

const asArrayBuffer = (bytes) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

const open = (bytes, password) =>
  kdbxweb.Kdbx.load(
    asArrayBuffer(bytes),
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(password)),
  );

const opens = (bytes, password) =>
  open(bytes, password).then(
    () => true,
    () => false,
  );

const titles = (db) => db.getDefaultGroup().entries.map((entry) => entry.fields.get('Title'));

/** ``bytes`` (a revision of the test vault) with one more login. */
async function withLogin(bytes, title) {
  const db = await open(bytes, MASTER);
  addLogin(db, title);
  return Buffer.from(await db.save());
}

// ---------------------------------------------------------------- the tool

const work = mkdtempSync(join(tmpdir(), 'haskp-cli-check-'));
const planPath = join(work, 'plan.json');
const logPath = join(work, 'calls.log');
let launcher = join(work, 'keepassxc-cli');
if (process.platform === 'win32') {
  launcher += '.cmd';
  writeFileSync(launcher, `@"${python}" -I "${FAKE_KEEPASSXC}" %*\r\n`);
} else {
  writeFileSync(launcher, `#!/bin/sh\nexec "${python}" -I "${FAKE_KEEPASSXC}" "$@"\n`);
  chmodSync(launcher, 0o755);
}

/** The next steps of the keepassxc-cli stand-in; clears its call log. */
function plan(...steps) {
  writeFileSync(planPath, JSON.stringify(steps));
  writeFileSync(logPath, '');
}

/** What the stand-in was called with since the last plan(). */
const calls = () =>
  readFileSync(logPath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

function file(name, bytes) {
  const path = join(work, name);
  writeFileSync(path, bytes);
  return path;
}

const tokens = await tokenFor(SCRIPT_CLIENT_ID, `${base}/?auth_callback=1`);
const socket = ws(tokens.access_token);
const api = (path, init = {}) =>
  fetch(`${base}/api/ha_secure_keypass${path}`, {
    ...init,
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${tokens.access_token}` },
  });
const LLAT_NAME = `haskp CLI check ${stamp}`;
const secrets = [creds.password, tokens.access_token, tokens.refresh_token];
let toolEnv;
let leaked = 0;

/** Runs `haskp args` (UTF-8 output so the Korean text can be read here). */
function haskp(args, env = {}) {
  const startedAt = Date.now();
  return new Promise((resolveRun) => {
    const child = spawn(python, ['-I', '-X', 'utf8', CLI, ...args], {
      env: { ...toolEnv, ...env },
      timeout: 120_000,
      windowsHide: true,
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (out += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (err += chunk));
    child.stdin.end();
    const finish = (code) => {
      if (secrets.some((secret) => secret && (out.includes(secret) || err.includes(secret))))
        leaked++;
      resolveRun({ code, out, err, ms: Date.now() - startedAt });
    };
    child.on('error', (error) => {
      err += String(error);
      finish(null);
    });
    child.on('close', finish);
  });
}

const json = (result) => {
  try {
    return JSON.parse(result.out);
  } catch {
    return null;
  }
};

async function current(vaultId) {
  const response = await api(`/vaults/${vaultId}/blob`);
  const bytes = Buffer.from(await response.arrayBuffer());
  return { bytes, revision: Number(response.headers.get('X-HASKP-Revision')) };
}

async function listing() {
  return (await api('/vaults')).json();
}

const recordOf = async (vaultId) =>
  (await listing()).vaults.find((vault) => vault.vault_id === vaultId);

/**
 * When Home Assistant last raised its "failed login" notice. The refused
 * refresh of step 6 and the wrong token of step 8 raise it; only its time is
 * compared, and the clean-up dismisses the notice if the check changed it.
 */
const failedLoginAt = async (connection) =>
  (await connection.call('persistent_notification/get')).result?.find(
    (item) => item.notification_id === 'http-login',
  )?.created_at ?? null;

let vaultId;
let madeVaultId;
let browser;
let device;
let failedBefore;

try {
  // 1. A long-lived token for the tool and a synthetic vault.
  const made = await socket.call('auth/long_lived_access_token', {
    client_name: LLAT_NAME,
    lifespan: 1,
  });
  const llat = made.result;
  secrets.push(llat);
  check('long_lived_token', made.success === true && typeof llat === 'string');
  const first = fastVault('CLI check');
  addLogin(first, 'Example');
  const v1 = Buffer.from(await first.save());
  const label = `CLI check ${stamp}`;
  const created = await api('/vaults', {
    method: 'POST',
    body: v1,
    headers: {
      'X-HASKP-Label': encodeURIComponent(label),
      'Content-Type': 'application/octet-stream',
    },
  });
  vaultId = (await created.json()).vault_id;
  check('vault_created', created.status === 201, vaultId);

  toolEnv = {
    ...process.env,
    HASKP_SERVER: base,
    HASKP_TOKEN: llat,
    HASKP_CONFIG_DIR: join(work, 'config'),
    HASKP_KEEPASSXC_CLI: launcher,
    HASKP_LANG: 'en',
    FAKE_KP_LOG: logPath,
    FAKE_KP_PLAN: planPath,
    // The stand-in is plain urllib, which waits out one address after
    // another: it gets the IPv4 loopback address itself.
    FAKE_KP_SERVER: base.replace(/^(https?:\/\/)localhost(?=[:/]|$)/, '$1127.0.0.1'),
    // "Another device" of step 3 saves with the script's own token.
    FAKE_KP_TOKEN: tokens.access_token,
    FAKE_KP_VAULT: vaultId,
  };
  delete toolEnv.HASKP_DEV_CREDS;
  delete toolEnv.HASKP_DEV_CONFIG;
  delete toolEnv.FAKE_KP_REAL;

  // 2. No master password needed.
  const info = await haskp(['info', '--json']);
  check(
    'info',
    info.code === 0 && json(info)?.features?.restore_client === true,
    json(info)?.version,
  );
  // One request: well under the 21 seconds Windows waits on an address that
  // goes nowhere.
  check('connects_quickly', info.code === 0 && info.ms < 10_000, `${info.ms} ms`);
  const vaults = await haskp(['vaults', '--json']);
  const listed = json(vaults)?.find((vault) => vault.vault_id === vaultId);
  check('vaults', vaults.code === 0 && listed?.label === label && listed?.revision === 1);
  const korean = await haskp(['vaults'], { HASKP_LANG: 'ko' });
  check(
    'vaults_in_korean',
    korean.code === 0 && korean.out.includes('리비전') && korean.out.includes(vaultId),
  );
  const pulledPath = join(work, 'pulled.kdbx');
  const pull = await haskp(['pull', label, '-o', pulledPath]);
  check('pull', pull.code === 0 && readFileSync(pulledPath).equals(v1));

  // 3. A change meets one another device saved first: merged, then uploaded.
  const theirs = await withLogin(v1, 'Theirs');
  const merged = await withLogin(theirs, 'Mine');
  plan(
    { race: file('theirs.kdbx', theirs), write: file('mine.kdbx', await withLogin(v1, 'Mine')) },
    { write: file('merged.kdbx', merged) },
  );
  const add = await haskp(['add', vaultId, '/Mine']);
  const [addCall, mergeCall] = calls();
  const afterAdd = await current(vaultId);
  const mergedTitles = titles(await open(afterAdd.bytes, MASTER));
  check(
    'conflict_merged_and_uploaded',
    add.code === 0 &&
      add.err.includes('now revision 2') &&
      add.out.includes('revision 3') &&
      afterAdd.revision === 3 &&
      afterAdd.bytes.equals(merged) &&
      ['Example', 'Theirs', 'Mine'].every((title) => mergedTitles.includes(title)) &&
      (await recordOf(vaultId))?.updated_by?.client === 'cli',
    `revision ${afterAdd.revision}`,
  );
  check(
    'keepassxc_commands',
    addCall?.args?.[0] === 'add' &&
      addCall.args[2] === '/Mine' &&
      mergeCall?.args?.[0] === 'merge' &&
      mergeCall.args[1] === '-s' &&
      /\.r2\.kdbx$/.test(mergeCall.args[2] ?? '') &&
      mergeCall.args[3] === addCall.args[1] &&
      !existsSync(dirname(addCall.args[1])),
  );

  // 4. Backups, a backup's file, and a restore.
  const backups = json(await haskp(['backups', vaultId, '--json'])) ?? [];
  const revisions = backups.map((backup) => backup.revision);
  check('backups', revisions.includes(1) && revisions.includes(2), revisions.join(','));
  const r1Path = join(work, 'r1.kdbx');
  const got = await haskp(['backup-get', vaultId, '1', '-o', r1Path]);
  check('backup_get', got.code === 0 && readFileSync(r1Path).equals(v1));
  const restore = await haskp(['restore', vaultId, '1', '--yes']);
  const restored = await current(vaultId);
  const afterRestore = await recordOf(vaultId);
  check(
    'restore',
    restore.code === 0 &&
      restored.revision === 4 &&
      restored.bytes.equals(v1) &&
      afterRestore?.updated_by?.client === 'cli',
    `revision ${restored.revision}`,
  );

  // 5. A new master key, and a new vault.
  const rekeyedDb = await open(v1, MASTER);
  await rekeyedDb.credentials.setPassword(kdbxweb.ProtectedValue.fromString(NEW_MASTER));
  plan({ write: file('rekeyed.kdbx', Buffer.from(await rekeyedDb.save())) });
  const edit = await haskp(['db-edit', vaultId, '--set-password']);
  const rekeyed = await current(vaultId);
  check(
    'master_key_change',
    edit.code === 0 &&
      calls()[0]?.args?.at(-1) === '--set-password' &&
      rekeyed.revision === 5 &&
      (await recordOf(vaultId))?.credentials_epoch === afterRestore.credentials_epoch + 1 &&
      (await opens(rekeyed.bytes, NEW_MASTER)) &&
      !(await opens(rekeyed.bytes, MASTER)),
    `revision ${rekeyed.revision}`,
  );
  const fresh = fastVault('CLI made');
  addLogin(fresh, 'Fresh');
  const freshBytes = Buffer.from(await fresh.save());
  plan({ write: file('fresh.kdbx', freshBytes) });
  const madeLabel = `CLI made ${stamp}`;
  const create = await haskp(['db-create', madeLabel]);
  const madeRecord = (await listing()).vaults.find((vault) => vault.label === madeLabel);
  madeVaultId = madeRecord?.vault_id;
  check(
    'db_create',
    create.code === 0 &&
      madeRecord?.revision === 1 &&
      madeRecord.updated_by?.client === 'cli' &&
      (await current(madeVaultId)).bytes.equals(freshBytes),
  );

  // 6. A browser registered for the check, listed and signed out.
  failedBefore = await failedLoginAt(socket);
  browser = await tokenFor(BROWSER_CLIENT_ID, `${BROWSER_CLIENT_ID}cb`);
  secrets.push(browser.access_token, browser.refresh_token);
  const browserName = `CLI check browser ${stamp}`;
  const registered = await fetch(`${base}/api/ha_secure_keypass/devices`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${browser.access_token}`,
      'X-HASKP-Device-Name': encodeURIComponent(browserName),
      'X-HASKP-Client': 'extension',
      'X-HASKP-Client-Version': '1.0.0',
    },
  });
  device = await registered.json();
  const devices = json(await haskp(['devices', '--json'])) ?? [];
  check(
    'devices',
    registered.status === 201 &&
      devices.some((item) => item.device_id === device.device_id && item.name === browserName),
  );
  const revoke = await haskp(['revoke', browserName, '--yes']);
  const refresh = await fetch(`${base}/auth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: browser.refresh_token,
      client_id: BROWSER_CLIENT_ID,
    }),
  });
  await refresh.body?.cancel();
  const remaining = json(await haskp(['devices', '--json'])) ?? [];
  const issues = (await socket.call('repairs/list_issues')).result?.issues ?? [];
  check(
    'revoke',
    revoke.code === 0 &&
      refresh.status === 400 &&
      !remaining.some((item) => item.device_id === device.device_id) &&
      !issues.some((issue) => issue.issue_id.includes(device.device_id)),
    `refresh ${refresh.status}`,
  );

  // 7. Lock all.
  const seqBefore = (await listing()).lock_seq;
  const lock = await haskp(['lock-all']);
  const seqAfter = (await listing()).lock_seq;
  check('lock_all', lock.code === 0 && seqAfter === seqBefore + 1, `${seqBefore} -> ${seqAfter}`);

  // 8. Refusals.
  const wrong = await haskp(['vaults'], { HASKP_TOKEN: 'not-a-token' });
  check('wrong_token', wrong.code === 1 && wrong.err.includes('refused the access token'));
  const unknown = await haskp(['pull', `No vault ${stamp}`]);
  check('unknown_vault', unknown.code === 1 && unknown.err.includes('No vault called'));
  const plain = await haskp(['vaults'], { HASKP_SERVER: 'http://ha.example.com:8123' });
  check('plain_http_refused', plain.code === 1 && plain.err.includes('uses plain HTTP'));
  check('no_secret_in_output', leaked === 0, `${leaked} output(s)`);
} catch (error) {
  report.error = String(error?.message ?? error).slice(0, 300);
} finally {
  // A new connection if Home Assistant closed the first one.
  const admin = socket.closed ? ws(tokens.access_token) : socket;
  for (const id of [vaultId, madeVaultId].filter(Boolean)) {
    await admin.call('ha_secure_keypass/vaults/delete', { vault_id: id }).catch(() => undefined);
  }
  if (device?.device_id)
    await admin
      .call('ha_secure_keypass/devices/revoke', { device_id: device.device_id })
      .catch(() => undefined);
  const refreshTokens = (await admin.call('auth/refresh_tokens').catch(() => null))?.result;
  for (const token of refreshTokens ?? []) {
    if (token.client_name === LLAT_NAME)
      await admin
        .call('auth/delete_refresh_token', { refresh_token_id: token.id })
        .catch(() => undefined);
  }
  if (failedBefore !== undefined) {
    const failedAfter = await failedLoginAt(admin).catch(() => failedBefore);
    if (failedAfter !== failedBefore)
      await admin
        .call('call_service', {
          domain: 'persistent_notification',
          service: 'dismiss',
          service_data: { notification_id: 'http-login' },
        })
        .catch(() => undefined);
  }
  admin.close();
  socket.close();
  for (const refreshToken of [browser?.refresh_token, tokens.refresh_token].filter(Boolean)) {
    await fetch(`${base}/auth/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refreshToken }),
    }).catch(() => undefined);
  }
  rmSync(work, { recursive: true, force: true });
}

const failed = Object.values(report.checks).filter((item) => item.status === 'fail');
console.log(JSON.stringify(report, null, 2));
console.log(
  report.error || failed.length
    ? `CLI real-HA check: ${failed.length} failing check(s)${report.error ? ', error' : ''}`
    : `CLI real-HA check: all ${Object.keys(report.checks).length} checks passed`,
);
process.exitCode = report.error || failed.length ? 1 : 0;
