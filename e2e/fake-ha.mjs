/**
 * Fake Home Assistant for the extension + panel end-to-end tests (M2).
 *
 * Mirrors what the real integration and HA core do for these clients:
 * - OAuth authorization code flow with PKCE (S256) at /auth/authorize,
 *   /auth/token (code and refresh grants) and /auth/revoke, with HA's rule
 *   that redirect_uri must share scheme and host with client_id
 * - /api/ha_secure_keypass/{info,vaults,vaults/{id}/blob,devices} with the
 *   same status codes and bodies as custom_components/ha_secure_keypass
 * - /api/websocket: auth, ha_secure_keypass/* commands, subscribe events,
 *   auth/current_user, ping; revoking a token closes its sockets
 * - the panel harness (/panel/) with the real shell.js and frame.html
 * - M9: a second user, vaults with an owner and members, sharing keys
 *   (public halves) and envelopes, each vault event sent to the users who
 *   may see the vault, 403 for everyone else
 *
 * It only ever stores KDBX ciphertext. Test-only switches (offline clients,
 * stop/start) are plain methods for the spec running in the same process.
 * All data is synthetic.
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { frameCsp } from './server.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND = resolve(ROOT, 'custom_components', 'ha_secure_keypass', 'frontend');
const API = '/api/ha_secure_keypass';
const KDBX_SIGNATURE = 0x9aa2d903;
const HA_VERSION = '2026.11.3';
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const TEST_USER = {
  // Home Assistant user ids are 32 lowercase hex characters (M9 checks them).
  id: 'e5'.repeat(16),
  name: 'Test User',
  username: 'tester',
  password: 'test-password',
};
/** A second Home Assistant user: owns a vault shared with TEST_USER (M9). */
export const OTHER_USER = {
  id: 'f6'.repeat(16),
  name: 'Other User',
  username: 'other',
  password: 'other-password',
};
export const PANEL_TOKEN = 'panel-test-token';

const hex = (bytes = 16) => randomBytes(bytes).toString('hex');
const now = () => new Date().toISOString();
const base64url = (buffer) => Buffer.from(buffer).toString('base64url');

function json(response, status, body, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(body));
}

async function readBody(request, limit = 64 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > limit) throw new Error('too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function revisionHeader(value) {
  if (value === undefined) return undefined;
  const text = String(value).trim().replace(/^W\//, '').replaceAll('"', '');
  return /^\d+$/.test(text) ? Number(text) : NaN;
}

// ------------------------------------------------------------------ WebSocket

function wsAccept(key) {
  return createHash('sha1')
    .update(key + WS_GUID)
    .digest('base64');
}

function wsFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const length = payload.length;
  let header;
  if (length < 126) header = Buffer.from([0x81, length]);
  else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

/** Minimal RFC 6455 server side: unfragmented text frames, ping, close. */
class WsConnection {
  constructor(socket, onMessage, onClose) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.onMessage = onMessage;
    this.onClose = onClose;
    socket.on('data', (data) => this.#receive(data));
    socket.on('close', () => this.#closed());
    socket.on('error', () => this.#closed());
  }

  #closed() {
    if (this.closed) return;
    this.closed = true;
    this.onClose();
  }

  #receive(data) {
    this.buffer = Buffer.concat([this.buffer, data]);
    for (;;) {
      if (this.buffer.length < 2) return;
      const opcode = this.buffer[0] & 0x0f;
      const masked = (this.buffer[1] & 0x80) !== 0;
      let length = this.buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buffer.length < 4) return;
        length = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buffer.length < 10) return;
        length = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLength = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLength + length) return;
      const mask = masked ? this.buffer.subarray(offset, offset + 4) : null;
      const payload = Buffer.from(
        this.buffer.subarray(offset + maskLength, offset + maskLength + length),
      );
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      this.buffer = this.buffer.subarray(offset + maskLength + length);
      if (opcode === 0x8) {
        this.close();
        return;
      }
      if (opcode === 0x9) {
        this.socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload]));
        continue;
      }
      if (opcode === 0x1) this.onMessage(payload.toString('utf8'));
    }
  }

  send(message) {
    if (!this.closed) this.socket.write(wsFrame(JSON.stringify(message)));
  }

  close() {
    if (this.closed) return;
    try {
      this.socket.write(Buffer.from([0x88, 0x02, 0x03, 0xe8]));
      this.socket.end();
    } catch {
      // Already gone.
    }
    this.#closed();
  }

  destroy() {
    this.socket.destroy();
    this.#closed();
  }
}

// ---------------------------------------------------------------- the server

export class FakeHomeAssistant {
  constructor() {
    this.users = new Map([
      [TEST_USER.id, TEST_USER],
      [OTHER_USER.id, OTHER_USER],
    ]);
    /** refresh token value → record */
    this.refreshTokens = new Map();
    /** access token value → { refreshId, expiresAt } */
    this.accessTokens = new Map();
    this.codes = new Map();
    /** vault id → { meta, data, owner, members, envelopes, rotation_needed } */
    this.vaults = new Map();
    this.devices = new Map();
    /** Public halves of sharing keys by user (M9): { key_id, public_key, vault_id, created_at }. */
    this.identities = new Map();
    /** Test switch: ids given to the next browsers that register, in order. */
    this.nextDeviceIds = [];
    this.prefs = {
      language: 'auto',
      // M11: the look the extension follows (integration defaults).
      theme: 'ha',
      theme_light: 'paper',
      theme_dark: 'midnight',
      density: 'normal',
      compact: false,
      custom_themes: [],
      auto_lock_minutes: 15,
      lock_on_hidden_minutes: 5,
      clipboard_clear_seconds: 10,
    };
    /** Live WebSocket sessions: { conn, userId, refreshId, subscriptions:Set<id> } */
    this.sessions = new Set();
    /** Test switch: requests from these clients fail like a dropped network. */
    this.offlineClients = new Set();
    this.uploads = [];
    /** Panel quick-unlock records (opaque bundles, M5). */
    this.quick = [];
    /** "Lock all" requests counted per user, like the integration's `lock_seq` (M5). */
    this.lockSeqs = new Map();
    this.sockets = new Set();
    /**
     * Last requests and WebSocket messages, for a failed test's report
     * (e2e/diagnostics.ts): method, path, status, client and message type
     * only, never tokens or bodies.
     */
    this.recent = [];
    // The panel harness signs in with a long-lived token of the same user.
    const panelRefresh = this.#issueRefresh(
      TEST_USER.id,
      null,
      'long_lived_access_token',
      'Panel harness',
    );
    this.accessTokens.set(PANEL_TOKEN, {
      refreshId: panelRefresh.id,
      expiresAt: Number.MAX_SAFE_INTEGER,
    });
  }

  // ------------------------------------------------------------ lifecycle

  async start(port = 0) {
    this.server = createServer((request, response) => {
      this.#handle(request, response).catch((error) => {
        if (!response.headersSent)
          json(response, 500, { code: 'fake_error', message: String(error) });
      });
    });
    this.server.on('connection', (socket) => {
      this.sockets.add(socket);
      socket.on('close', () => this.sockets.delete(socket));
    });
    this.server.on('upgrade', (request, socket) => this.#upgrade(request, socket));
    await new Promise((done) => this.server.listen(port, '127.0.0.1', done));
    this.port = this.server.address().port;
    this.origin = `http://127.0.0.1:${this.port}`;
    this.#note('server started');
    return this;
  }

  /** "Turn Home Assistant off": refuse everything until start() again. */
  async stop() {
    this.#note('server stopping');
    for (const session of this.sessions) session.conn.destroy();
    this.sessions.clear();
    for (const socket of this.sockets) socket.destroy();
    await new Promise((done) => this.server.close(() => done()));
  }

  setClientOffline(client, offline) {
    if (offline) {
      this.offlineClients.add(client);
      for (const session of [...this.sessions]) {
        if (this.#clientOf(session.refreshId) === client) session.conn.destroy();
      }
    } else {
      this.offlineClients.delete(client);
    }
  }

  // --------------------------------------------------------------- tokens

  #issueRefresh(userId, clientId, type = 'normal', clientName = null) {
    const record = {
      id: hex(),
      token: `rt_${hex(32)}`,
      userId,
      clientId,
      type,
      clientName,
      createdAt: now(),
      lastUsedAt: null,
    };
    this.refreshTokens.set(record.token, record);
    return record;
  }

  #issueAccess(refresh) {
    const token = `at_${hex(24)}`;
    this.accessTokens.set(token, { refreshId: refresh.id, expiresAt: Date.now() + 1_800_000 });
    refresh.lastUsedAt = now();
    return token;
  }

  refreshById(id) {
    for (const record of this.refreshTokens.values()) if (record.id === id) return record;
    return undefined;
  }

  #note(line) {
    this.recent.push(`${new Date().toISOString().slice(11, 23)} ${line}`);
    if (this.recent.length > 400) this.recent.shift();
  }

  /** Who sent a request, for the log: the client of its bearer token, if any. */
  #sender(request) {
    const header = request.headers.authorization ?? '';
    const auth = header.startsWith('Bearer ') ? this.#authenticate(header.slice(7)) : null;
    return auth ? this.#clientOf(auth.refresh.id) : '-';
  }

  /**
   * 'extension' for tokens issued to the extension's client (Chrome:
   * chromiumapp.org, Firefox: extensions.allizom.org), else 'panel'.
   */
  #clientOf(refreshId) {
    const clientId = this.refreshById(refreshId)?.clientId ?? '';
    return /\.(chromiumapp\.org|extensions\.allizom\.org)\/$/.test(clientId)
      ? 'extension'
      : 'panel';
  }

  #authenticate(token) {
    const access = this.accessTokens.get(token);
    if (!access || access.expiresAt < Date.now()) return null;
    const refresh = this.refreshById(access.refreshId);
    if (!refresh) return null;
    return { user: this.users.get(refresh.userId), refresh };
  }

  removeRefreshToken(record) {
    this.refreshTokens.delete(record.token);
    for (const [token, access] of this.accessTokens) {
      if (access.refreshId === record.id) this.accessTokens.delete(token);
    }
    for (const session of [...this.sessions]) {
      if (session.refreshId === record.id) session.conn.close();
    }
  }

  /**
   * Revokes a browser like the integration: `device_revoked` first, then the
   * refresh token goes and its sockets close. `notify: false` loses the
   * event, as for a browser that was asleep or offline at the time.
   */
  revokeDevice(deviceId, { notify = true } = {}) {
    const device = this.devices.get(deviceId);
    if (!device) return false;
    this.devices.delete(deviceId);
    if (notify) this.publish(device.userId, { event: 'device_revoked', device_id: deviceId });
    const refresh = this.refreshById(device.refreshId);
    if (refresh) this.removeRefreshToken(refresh);
    return true;
  }

  // --------------------------------------------------------------- events

  /** "Lock all" requests counted for a user so far. */
  lockSeqFor(userId) {
    return this.lockSeqs.get(userId) ?? 0;
  }

  /**
   * "Lock all" like the integration: counted first, then sent live.
   * `notify: false` loses the event, as for a browser that was not
   * subscribed at the time (offline, reconnecting, just unlocked).
   */
  lockAll(userId = TEST_USER.id, { notify = true } = {}) {
    this.lockSeqs.set(userId, this.lockSeqFor(userId) + 1);
    if (notify) {
      this.publish(userId, { event: 'lock_requested', lock_seq: this.lockSeqFor(userId) });
    }
  }

  publish(userId, event) {
    for (const session of this.sessions) {
      if (session.userId !== userId) continue;
      for (const id of session.subscriptions) {
        session.conn.send({ id, type: 'event', event });
      }
    }
  }

  // ------------------------------------------------------------ vaults

  /** Who may see a vault: its owner and members (M9). */
  #audience(vault) {
    return new Set([vault.owner, ...vault.members]);
  }

  #isShared(vault) {
    return Object.keys(vault.envelopes).length > 0;
  }

  /** What the API returns to `viewer`: of the envelopes, the viewer's own only. */
  #record(vault, viewer) {
    return {
      ...vault.meta,
      owner_user_id: vault.owner,
      color: null,
      icon: null,
      credentials_epoch: vault.meta.credentials_epoch ?? 0,
      members: [...vault.members],
      share: this.#isShared(vault)
        ? {
            role: viewer === vault.owner ? 'owner' : 'member',
            envelope: vault.envelopes[viewer] ?? null,
            rotation_needed: vault.rotation_needed,
          }
        : null,
    };
  }

  /** The account look the integration sends with the vault list (M11 step 4). */
  #look() {
    const p = this.prefs;
    const used = new Set([p.theme, p.theme_light, p.theme_dark]);
    return {
      theme: p.theme,
      theme_light: p.theme_light,
      theme_dark: p.theme_dark,
      density: p.density,
      compact: p.compact,
      custom_themes: p.custom_themes.filter((theme) => used.has(`custom:${theme.id}`)),
    };
  }

  #visibleTo(userId) {
    return [...this.vaults.values()].filter((vault) => this.#audience(vault).has(userId));
  }

  /** Sends a vault event to everyone who may see the vault. */
  #publishVault(vault, event) {
    for (const userId of this.#audience(vault)) this.publish(userId, event);
  }

  #isKdbx(body) {
    return body.length >= 12 && body.readUInt32LE(0) === KDBX_SIGNATURE;
  }

  #deviceIdFor(refreshId) {
    for (const device of this.devices.values())
      if (device.refreshId === refreshId) return device.device_id;
    return null;
  }

  /** Latest ciphertext of a vault (for Node-side checks). */
  vaultData(vaultId) {
    return this.vaults.get(vaultId)?.data;
  }

  // ------------------------------------------------------- sharing (M9)

  #meta(vaultId, label, body, client) {
    const time = now();
    return {
      vault_id: vaultId,
      label,
      revision: 1,
      sha256: createHash('sha256').update(body).digest('hex'),
      size: body.length,
      created_at: time,
      updated_at: time,
      updated_by: { client, device_id: null },
      kdbx: {
        version: '4.0',
        cipher: 'chacha20',
        kdf: 'argon2id',
        kdf_memory: 67108864,
        kdf_iterations: 3,
        kdf_parallelism: 2,
      },
    };
  }

  /**
   * Adds a vault as its owner's panel would have uploaded it. A shared vault
   * comes with its members and the envelopes sealed to them (owner included).
   */
  addVault({
    vaultId = hex(),
    label = 'Vault',
    data,
    owner = TEST_USER.id,
    members = [],
    envelopes = {},
  }) {
    const body = Buffer.from(data);
    const vault = {
      meta: this.#meta(vaultId, label, body, 'panel'),
      data: body,
      owner,
      members: [...members],
      envelopes: { ...envelopes },
      rotation_needed: false,
    };
    this.vaults.set(vaultId, vault);
    this.publish(owner, {
      event: 'vault_updated',
      vault_id: vaultId,
      revision: 1,
      client: 'panel',
    });
    for (const member of members) this.publish(member, { event: 'vault_added', vault_id: vaultId });
    return vaultId;
  }

  /** Another client saved a new revision (the owner of a shared vault, say). */
  putVault(vaultId, data, client = 'panel') {
    const vault = this.vaults.get(vaultId);
    const body = Buffer.from(data);
    vault.data = body;
    vault.meta = {
      ...vault.meta,
      revision: vault.meta.revision + 1,
      sha256: createHash('sha256').update(body).digest('hex'),
      size: body.length,
      updated_at: now(),
      updated_by: { client, device_id: null },
    };
    this.#publishVault(vault, {
      event: 'vault_updated',
      vault_id: vaultId,
      revision: vault.meta.revision,
      client,
    });
    return vault.meta.revision;
  }

  /** Registers the public half of a user's sharing key, like `sharing/identity/set`. */
  setIdentity(userId, { key_id, public_key, vault_id }) {
    this.identities.set(userId, { key_id, public_key, vault_id, created_at: now() });
  }

  /**
   * The owner takes a member out, like `vaults/members/remove`: the member
   * hears `vault_deleted` and loses access; the others hear that only the
   * members changed, and the owner's client gives the vault a new key.
   */
  removeMember(vaultId, userId) {
    const vault = this.vaults.get(vaultId);
    vault.members = vault.members.filter((id) => id !== userId);
    delete vault.envelopes[userId];
    vault.rotation_needed = true;
    this.publish(userId, { event: 'vault_deleted', vault_id: vaultId });
    this.#publishVault(vault, {
      event: 'vault_updated',
      vault_id: vaultId,
      revision: vault.meta.revision,
      meta_only: true,
    });
  }

  /** The status a request of `userId` for a vault body gets (200, 403, 404). */
  blobStatusFor(userId, vaultId) {
    const vault = this.vaults.get(vaultId);
    if (!vault) return 404;
    return this.#audience(vault).has(userId) ? 200 : 403;
  }

  // ------------------------------------------------------------ devices

  #pruneDevices() {
    for (const [id, device] of this.devices) {
      if (!this.refreshById(device.refreshId)) this.devices.delete(id);
    }
  }

  #publicDevice(device, currentRefreshId) {
    const refresh = this.refreshById(device.refreshId);
    return {
      device_id: device.device_id,
      name: device.name,
      client: device.client,
      client_version: device.client_version,
      created_at: device.created_at,
      last_used_at: refresh?.lastUsedAt ?? null,
      current: device.refreshId === currentRefreshId,
    };
  }

  devicesOf(userId) {
    this.#pruneDevices();
    return [...this.devices.values()].filter((device) => device.userId === userId);
  }

  // ------------------------------------------------------------- routing

  async #handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const path = url.pathname;
    const what = `${request.method} ${path} (${this.#sender(request)})`;
    const started = Date.now();
    this.#note(`→ ${what}`);
    response.on('close', () =>
      this.#note(
        `${response.writableFinished ? `← ${response.statusCode}` : '✕ dropped'} ${what} ${Date.now() - started} ms`,
      ),
    );

    if (path === '/auth/authorize' && request.method === 'GET')
      return this.#authorizePage(url, response);
    if (path === '/auth/fake-login' && request.method === 'POST')
      return this.#login(request, response);
    if (path === '/auth/token' && request.method === 'POST') return this.#token(request, response);
    if (path === '/auth/revoke' && request.method === 'POST')
      return this.#revoke(request, response);
    if (
      path.startsWith('/panel') ||
      path === '/shell.js' ||
      path === '/ha_secure_keypass/frame.html'
    ) {
      return this.#static(path, response);
    }
    if (path.startsWith(API)) return this.#api(request, response, url);
    response.writeHead(404).end();
  }

  #static(path, response) {
    if (path === '/ha_secure_keypass/frame.html') {
      const nonce = randomBytes(18).toString('base64url');
      const frame = readFileSync(resolve(FRONTEND, 'frame.html'), 'utf8');
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': frameCsp(nonce),
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      });
      response.end(frame.replaceAll('__HASKP_NONCE__', nonce));
      return;
    }
    const files = {
      '/panel/': ['text/html', resolve(ROOT, 'e2e', 'harness', 'live.html')],
      '/panel/live-harness.js': [
        'text/javascript',
        resolve(ROOT, 'e2e', 'harness', 'live-harness.js'),
      ],
      '/shell.js': ['text/javascript', resolve(FRONTEND, 'shell.js')],
    };
    const file = files[path];
    if (!file) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': file[0], 'Cache-Control': 'no-store' });
    response.end(readFileSync(file[1]));
  }

  // ---------------------------------------------------------------- OAuth

  #authorizePage(url, response) {
    const params = Object.fromEntries(url.searchParams);
    const clientId = new URL(params.client_id ?? 'invalid:');
    const redirect = new URL(params.redirect_uri ?? 'invalid:');
    // HA: the redirect must share scheme and host (incl. port) with client_id.
    if (clientId.protocol !== redirect.protocol || clientId.host !== redirect.host) {
      response.writeHead(403, { 'Content-Type': 'text/plain' }).end('Invalid redirect URI');
      return;
    }
    if (params.code_challenge_method !== 'S256' || !params.code_challenge) {
      response.writeHead(400, { 'Content-Type': 'text/plain' }).end('PKCE required in this fake');
      return;
    }
    const hidden = ['client_id', 'redirect_uri', 'state', 'code_challenge']
      .map(
        (name) =>
          `<input type="hidden" name="${name}" value="${encodeURIComponent(params[name] ?? '')}">`,
      )
      .join('');
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><title>Home Assistant</title>
      <form method="post" action="/auth/fake-login">${hidden}
        <label>Username <input name="username" autocomplete="username"></label>
        <label>Password <input name="password" type="password"></label>
        <button type="submit">Log in</button>
      </form>`);
  }

  async #login(request, response) {
    const form = new URLSearchParams((await readBody(request)).toString('utf8'));
    const field = (name) => decodeURIComponent(form.get(name) ?? '');
    const user = [...this.users.values()].find(
      (item) => item.username === form.get('username') && item.password === form.get('password'),
    );
    if (!user) {
      response.writeHead(401, { 'Content-Type': 'text/plain' }).end('Invalid username or password');
      return;
    }
    const code = hex();
    this.codes.set(code, {
      clientId: field('client_id'),
      redirectUri: field('redirect_uri'),
      challenge: field('code_challenge'),
      userId: user.id,
      expiresAt: Date.now() + 600_000,
    });
    const target = new URL(field('redirect_uri'));
    target.searchParams.set('code', code);
    target.searchParams.set('state', field('state'));
    response.writeHead(302, { Location: target.toString() }).end();
  }

  async #token(request, response) {
    const form = new URLSearchParams((await readBody(request)).toString('utf8'));
    const grant = form.get('grant_type');
    if (grant === 'authorization_code') {
      const entry = this.codes.get(form.get('code') ?? '');
      this.codes.delete(form.get('code') ?? '');
      if (!entry || entry.expiresAt < Date.now() || entry.clientId !== form.get('client_id')) {
        json(response, 400, { error: 'invalid_request' });
        return;
      }
      const verifier = form.get('code_verifier') ?? '';
      const challenge = base64url(createHash('sha256').update(verifier).digest());
      if (!verifier || challenge !== entry.challenge) {
        json(response, 400, { error: 'invalid_grant' });
        return;
      }
      const refresh = this.#issueRefresh(entry.userId, entry.clientId);
      json(response, 200, {
        access_token: this.#issueAccess(refresh),
        refresh_token: refresh.token,
        expires_in: 1800,
        token_type: 'Bearer',
      });
      return;
    }
    if (grant === 'refresh_token') {
      const refresh = this.refreshTokens.get(form.get('refresh_token') ?? '');
      if (!refresh || refresh.clientId !== form.get('client_id')) {
        json(response, 400, { error: 'invalid_grant' });
        return;
      }
      if (this.offlineClients.has(this.#clientOf(refresh.id))) {
        request.socket.destroy();
        return;
      }
      json(response, 200, {
        access_token: this.#issueAccess(refresh),
        expires_in: 1800,
        token_type: 'Bearer',
      });
      return;
    }
    json(response, 400, { error: 'unsupported_grant_type' });
  }

  async #revoke(request, response) {
    const form = new URLSearchParams((await readBody(request)).toString('utf8'));
    const refresh = this.refreshTokens.get(form.get('token') ?? '');
    if (refresh) this.removeRefreshToken(refresh);
    response.writeHead(200).end();
  }

  // ------------------------------------------------------------------ API

  async #api(request, response, url) {
    const header = request.headers.authorization ?? '';
    const auth = header.startsWith('Bearer ') ? this.#authenticate(header.slice(7)) : null;
    if (!auth) {
      response.writeHead(401, { 'Content-Type': 'text/plain' }).end('401: Unauthorized');
      return;
    }
    if (this.offlineClients.has(this.#clientOf(auth.refresh.id))) {
      request.socket.destroy();
      return;
    }
    const path = url.pathname.slice(API.length);
    const method = request.method ?? 'GET';
    if (path === '/info' && method === 'GET') {
      json(response, 200, {
        api_version: 1,
        version: '0.1.0-fake',
        min_client_version: '0.1.0',
        limits: {
          max_vault_bytes: 32 * 1024 * 1024,
          max_vaults_per_user: 10,
          writes_per_minute: 60,
        },
        features: { backups: true, restore_backup: true, devices: true },
      });
      return;
    }
    if (path === '/vaults' && method === 'GET') {
      const identity = this.identities.get(auth.user.id) ?? null;
      json(response, 200, {
        vaults: this.#visibleTo(auth.user.id).map((vault) => this.#record(vault, auth.user.id)),
        lock_seq: this.lockSeqFor(auth.user.id),
        user_id: auth.user.id,
        identity: identity ? { ...identity } : null,
        look: this.#look(),
      });
      return;
    }
    if (path === '/vaults' && method === 'POST') {
      const body = await readBody(request);
      if (!this.#isKdbx(body)) return json(response, 400, { code: 'invalid_kdbx' });
      const vault_id = hex();
      const time = now();
      const meta = {
        vault_id,
        label: decodeURIComponent(request.headers['x-haskp-label'] ?? 'Vault'),
        revision: 1,
        sha256: createHash('sha256').update(body).digest('hex'),
        size: body.length,
        created_at: time,
        updated_at: time,
        updated_by: {
          client: request.headers['x-haskp-client'] ?? 'unknown',
          device_id: this.#deviceIdFor(auth.refresh.id),
        },
        kdbx: {
          version: '4.0',
          cipher: 'chacha20',
          kdf: 'argon2id',
          kdf_memory: 67108864,
          kdf_iterations: 3,
          kdf_parallelism: 2,
        },
      };
      const stored = {
        meta,
        data: body,
        owner: auth.user.id,
        members: [],
        envelopes: {},
        rotation_needed: false,
      };
      this.vaults.set(vault_id, stored);
      this.publish(auth.user.id, {
        event: 'vault_updated',
        vault_id,
        revision: 1,
        client: meta.updated_by.client,
      });
      json(response, 201, this.#record(stored, auth.user.id), { ETag: '"1"' });
      return;
    }
    const blob = path.match(/^\/vaults\/([0-9a-f]{32})\/blob$/);
    if (blob) {
      const vault = this.vaults.get(blob[1]);
      if (!vault) return json(response, 404, { code: 'not_found' });
      // Shared vaults (M9): the owner and members only.
      if (!this.#audience(vault).has(auth.user.id))
        return json(response, 403, { code: 'forbidden' });
      if (method === 'GET') {
        const known = revisionHeader(request.headers['if-none-match']);
        if (known === vault.meta.revision) {
          response.writeHead(304, { ETag: `"${known}"`, 'Cache-Control': 'no-store' }).end();
          return;
        }
        response.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Cache-Control': 'no-store',
          ETag: `"${vault.meta.revision}"`,
          'X-HASKP-Revision': String(vault.meta.revision),
          'X-HASKP-SHA256': vault.meta.sha256,
        });
        response.end(vault.data);
        return;
      }
      if (method === 'PUT') {
        const ifMatch = revisionHeader(request.headers['if-match']);
        if (ifMatch === undefined) return json(response, 428, { code: 'precondition_required' });
        if (ifMatch !== vault.meta.revision) {
          return json(response, 412, {
            code: 'revision_conflict',
            current_revision: vault.meta.revision,
          });
        }
        const body = await readBody(request);
        if (!this.#isKdbx(body)) return json(response, 400, { code: 'invalid_kdbx' });
        const client = request.headers['x-haskp-client'] ?? 'unknown';
        const rekeyed = request.headers['x-haskp-credentials-changed'] === '1';
        // Like the integration: only the owner gives a shared vault a new key,
        // with envelopes for everyone in it.
        let envelopes = null;
        if (rekeyed && this.#isShared(vault)) {
          if (auth.user.id !== vault.owner) return json(response, 403, { code: 'forbidden' });
          try {
            envelopes = JSON.parse(
              Buffer.from(String(request.headers['x-haskp-envelopes'] ?? ''), 'base64url').toString(
                'utf8',
              ),
            );
          } catch {
            envelopes = null;
          }
          const wanted = [...this.#audience(vault)].sort().join();
          if (!envelopes || Object.keys(envelopes).sort().join() !== wanted) {
            return json(response, 400, { code: 'envelopes_required' });
          }
        }
        this.uploads.push({ client, data: body });
        // Like the integration: a new master key voids the panel's quick-unlock bundles.
        if (rekeyed)
          this.quick = this.quick.filter((item) => item.vault_id !== vault.meta.vault_id);
        vault.data = body;
        vault.meta = {
          ...vault.meta,
          revision: vault.meta.revision + 1,
          // Like the integration: a master key change bumps the epoch.
          credentials_epoch: (vault.meta.credentials_epoch ?? 0) + (rekeyed ? 1 : 0),
          sha256: createHash('sha256').update(body).digest('hex'),
          size: body.length,
          updated_at: now(),
          updated_by: { client, device_id: this.#deviceIdFor(auth.refresh.id) },
        };
        if (envelopes) {
          vault.envelopes = envelopes;
          vault.rotation_needed = false;
        }
        this.#publishVault(vault, {
          event: 'vault_updated',
          vault_id: vault.meta.vault_id,
          revision: vault.meta.revision,
          client,
        });
        json(response, 200, this.#record(vault, auth.user.id), {
          ETag: `"${vault.meta.revision}"`,
        });
        return;
      }
    }
    if (path === '/devices' && method === 'POST') {
      let name;
      try {
        name = decodeURIComponent(request.headers['x-haskp-device-name'] ?? '')
          .replace(/\s+/g, ' ')
          .trim();
      } catch {
        name = '';
      }
      if (!name || name.length > 64)
        return json(response, 400, { code: 'invalid_request', field: 'name' });
      const existing = [...this.devices.values()].find(
        (device) => device.refreshId === auth.refresh.id,
      );
      const fields = {
        name,
        client: request.headers['x-haskp-client'] === 'extension' ? 'extension' : 'unknown',
        client_version: request.headers['x-haskp-client-version'] ?? null,
      };
      if (existing) {
        Object.assign(existing, fields);
        return json(response, 200, this.#publicDevice(existing, auth.refresh.id));
      }
      const device = {
        device_id: this.nextDeviceIds.shift() ?? hex(),
        userId: auth.user.id,
        refreshId: auth.refresh.id,
        created_at: now(),
        ...fields,
      };
      this.devices.set(device.device_id, device);
      return json(response, 201, this.#publicDevice(device, auth.refresh.id));
    }
    json(response, 404, { code: 'not_found' });
  }

  // ------------------------------------------------------------ websocket

  #upgrade(request, socket) {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const key = request.headers['sec-websocket-key'];
    if (url.pathname !== '/api/websocket' || !key) {
      socket.destroy();
      return;
    }
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${wsAccept(key)}\r\n\r\n`,
    );
    const session = { conn: null, userId: null, refreshId: null, subscriptions: new Set() };
    const who = () => (session.refreshId ? this.#clientOf(session.refreshId) : '-');
    this.#note('ws open');
    session.conn = new WsConnection(
      socket,
      (text) => this.#wsMessage(session, text),
      () => {
        this.#note(`ws closed (${who()})`);
        this.sessions.delete(session);
      },
    );
    session.conn.send({ type: 'auth_required', ha_version: HA_VERSION });
  }

  #wsMessage(session, text) {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (!session.userId) {
      const auth = message.type === 'auth' ? this.#authenticate(message.access_token) : null;
      if (!auth || this.offlineClients.has(this.#clientOf(auth.refresh.id))) {
        this.#note('ws auth_invalid');
        session.conn.send({ type: 'auth_invalid', message: 'Invalid access token or password' });
        session.conn.close();
        return;
      }
      session.userId = auth.user.id;
      session.refreshId = auth.refresh.id;
      this.sessions.add(session);
      this.#note(`ws auth_ok (${this.#clientOf(auth.refresh.id)})`);
      session.conn.send({ type: 'auth_ok', ha_version: HA_VERSION });
      return;
    }
    const { id, type } = message;
    this.#note(`ws ${type} (${this.#clientOf(session.refreshId)})`);
    const ok = (result = null) => session.conn.send({ id, type: 'result', success: true, result });
    const fail = (code) =>
      session.conn.send({ id, type: 'result', success: false, error: { code, message: code } });
    const user = this.users.get(session.userId);
    switch (type) {
      case 'ping':
        session.conn.send({ id, type: 'pong' });
        return;
      case 'auth/current_user':
        return ok({ id: user.id, name: user.name, is_owner: true, is_admin: true });
      case 'ha_secure_keypass/subscribe':
        session.subscriptions.add(id);
        ok();
        // Every subscription starts with the user's "lock all" count.
        session.conn.send({
          id,
          type: 'event',
          event: { event: 'lock_state', lock_seq: this.lockSeqFor(user.id) },
        });
        return;
      case 'ha_secure_keypass/vaults/list':
        return ok({
          vaults: this.#visibleTo(user.id).map((vault) => this.#record(vault, user.id)),
        });
      case 'ha_secure_keypass/sharing/identity/get': {
        const identity = this.identities.get(user.id);
        return ok({ identity: identity ? { ...identity } : null });
      }
      case 'ha_secure_keypass/prefs/get':
        return ok({ prefs: this.prefs });
      case 'ha_secure_keypass/prefs/set':
        this.prefs = { ...this.prefs, ...message.prefs };
        ok({ prefs: this.prefs });
        this.publish(user.id, { event: 'prefs_updated', prefs: this.prefs });
        return;
      case 'ha_secure_keypass/lock_all':
        ok({});
        this.lockAll(user.id);
        return;
      case 'ha_secure_keypass/quick_unlock/list':
        return ok({
          passkeys: this.quick
            .filter(
              (item) =>
                (!message.vault_id || item.vault_id === message.vault_id) &&
                item.epoch === this.vaults.get(item.vault_id)?.meta.credentials_epoch,
            )
            .map((item) => ({ ...item })),
        });
      case 'ha_secure_keypass/quick_unlock/put': {
        const vault = this.vaults.get(message.vault_id);
        if (!vault) return fail('not_found');
        if (message.epoch !== (vault.meta.credentials_epoch ?? 0)) return fail('stale_epoch');
        const others = this.quick.filter(
          (item) =>
            !(item.vault_id === message.vault_id && item.credential_id === message.credential_id),
        );
        if (others.filter((item) => item.vault_id === message.vault_id).length >= 10) {
          return fail('quota_exceeded');
        }
        const saved = {
          vault_id: message.vault_id,
          credential_id: message.credential_id,
          label: message.label,
          prf_salt: message.prf_salt,
          epoch: message.epoch,
          bundle: message.bundle,
          created_at: now(),
        };
        this.quick = [...others, saved];
        return ok({ ...saved });
      }
      case 'ha_secure_keypass/quick_unlock/delete':
        this.quick = this.quick.filter(
          (item) =>
            !(item.vault_id === message.vault_id && item.credential_id === message.credential_id),
        );
        return ok({});
      case 'ha_secure_keypass/devices/list':
        return ok({
          devices: this.devicesOf(user.id).map((device) =>
            this.#publicDevice(device, session.refreshId),
          ),
        });
      case 'ha_secure_keypass/devices/rename': {
        const device = this.devices.get(message.device_id);
        if (!device || device.userId !== user.id) return fail('not_found');
        const name = String(message.name ?? '')
          .replace(/\s+/g, ' ')
          .trim();
        if (!name || name.length > 64) return fail('invalid_request');
        device.name = name;
        return ok(this.#publicDevice(device, session.refreshId));
      }
      case 'ha_secure_keypass/devices/revoke': {
        const device = this.devices.get(message.device_id);
        if (!device || device.userId !== user.id) return fail('not_found');
        ok({ device_id: device.device_id });
        this.revokeDevice(device.device_id);
        return;
      }
      default:
        return fail('unknown_command');
    }
  }
}
