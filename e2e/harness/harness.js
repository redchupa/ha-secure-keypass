/**
 * Stand-in for the Home Assistant frontend: a fake `hass` object backed by an
 * in-page copy of the integration API, hosting the real panel shell
 * (shell.js) which in turn hosts the real sandboxed frame.
 *
 * Exposes `window.__fake` so tests can inspect uploads and inject vaults.
 * M5: panel quick-unlock records (opaque bundles, dropped with a new master
 * key) and `rollBack`, which puts an older revision back the way a Home
 * Assistant backup restore does. "Lock all" is counted like the integration
 * counts it: every subscription starts with `lock_state`, and `reconnect`
 * subscribes again the way the frontend does after the connection dropped.
 * M6: the owner's statistics switch (`publish_stats`), the `stats/report`
 * command, and `startCard`, which shows the Lovelace card instead of the
 * panel.
 */
const API = '/api/ha_secure_keypass';
const SIGNATURE = 0x9aa2d903;

const vaults = new Map();
/** Backup ring per vault (earlier revisions), like the integration keeps. */
const backups = new Map();
const listeners = new Set();
/** "Lock all" requests counted for the user (`lock_seq`). */
let lockSeq = 0;
const uploads = [];
const wsCalls = [];
const devices = [];
/** `stats/report` messages the integration accepted (M6). */
const statsReports = [];
/** Panel quick-unlock records, like the integration's index keeps them (M5). */
let quick = [];
const MAX_QUICK_PER_VAULT = 10;
let prefs = {
  language: 'auto',
  auto_lock_minutes: 15,
  lock_on_hidden_minutes: 5,
  clipboard_clear_seconds: 10,
};
let nextId = 1;
let language = 'en';
let offline = false;

function record(meta) {
  return {
    color: null,
    icon: null,
    credentials_epoch: 0,
    publish_stats: false,
    ...meta,
    owner_user_id: 'test-user',
    sha256: '',
    updated_by: { client: 'panel', device_id: null },
    members: [],
  };
}

function backup(stored) {
  const list = backups.get(stored.meta.vault_id) ?? [];
  list.push({
    revision: stored.meta.revision,
    data: stored.data.slice(0),
    created_at: new Date().toISOString(),
  });
  backups.set(stored.meta.vault_id, list);
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function isKdbx(buffer) {
  return buffer.byteLength >= 12 && new DataView(buffer).getUint32(0, true) === SIGNATURE;
}

function addVault(label, data) {
  const now = new Date().toISOString();
  const vault_id = (nextId++).toString(16).padStart(32, '0');
  const meta = {
    vault_id,
    label,
    revision: 1,
    size: data.byteLength,
    created_at: now,
    updated_at: now,
    kdbx: {
      version: '4.0',
      cipher: 'chacha20',
      kdf: 'argon2id',
      kdf_memory: 67108864,
      kdf_iterations: 3,
      kdf_parallelism: 2,
    },
  };
  vaults.set(vault_id, { meta, data: data.slice(0) });
  emit({ event: 'vault_updated', vault_id, revision: 1, client: 'panel' });
  return meta;
}

function lockAll() {
  lockSeq += 1;
  emit({ event: 'lock_requested', lock_seq: lockSeq });
}

/** What every new subscription receives first, after the result. */
function sendLockState(listener) {
  setTimeout(() => {
    if (listeners.has(listener)) listener({ event: 'lock_state', lock_seq: lockSeq });
  }, 0);
}

function emit(event) {
  for (const listener of listeners) listener(event);
}

function header(init, name) {
  const headers = new Headers(init?.headers ?? {});
  return headers.get(name);
}

async function fetchWithAuth(path, init = {}) {
  if (offline) throw new TypeError('Failed to fetch');
  const method = (init.method ?? 'GET').toUpperCase();
  const blob = path.match(/^\/api\/ha_secure_keypass\/vaults\/([0-9a-f]{32})\/blob$/);
  const backupBlob = path.match(
    /^\/api\/ha_secure_keypass\/vaults\/([0-9a-f]{32})\/backups\/(\d+)\/blob$/,
  );
  if (backupBlob && method === 'GET') {
    const item = (backups.get(backupBlob[1]) ?? []).find(
      (entry) => entry.revision === Number(backupBlob[2]),
    );
    if (!item) return json({ code: 'not_found' }, 404);
    return new Response(item.data.slice(0), { status: 200 });
  }
  if (method === 'POST' && path === `${API}/vaults`) {
    const body = init.body;
    uploads.push(body.slice(0));
    if (!isKdbx(body)) return json({ code: 'invalid_kdbx' }, 400);
    const label = decodeURIComponent(header(init, 'X-HASKP-Label') ?? '');
    return json(record(addVault(label, body)), 201);
  }
  if (blob) {
    const stored = vaults.get(blob[1]);
    if (!stored) return json({ code: 'not_found' }, 404);
    if (method === 'GET') {
      return new Response(stored.data.slice(0), {
        status: 200,
        headers: {
          ETag: `"${stored.meta.revision}"`,
          'X-HASKP-Revision': String(stored.meta.revision),
        },
      });
    }
    if (method === 'PUT') {
      const body = init.body;
      uploads.push(body.slice(0));
      const ifMatch = Number(String(header(init, 'If-Match') ?? '').replaceAll('"', ''));
      if (ifMatch !== stored.meta.revision) {
        return json({ code: 'revision_conflict', current_revision: stored.meta.revision }, 412);
      }
      if (!isKdbx(body)) return json({ code: 'invalid_kdbx' }, 400);
      backup(stored);
      const epoch = stored.meta.credentials_epoch ?? 0;
      const rekeyed = header(init, 'X-HASKP-Credentials-Changed') === '1';
      // Like the integration: a new master key voids every quick-unlock bundle.
      if (rekeyed) quick = quick.filter((item) => item.vault_id !== stored.meta.vault_id);
      stored.data = body.slice(0);
      stored.meta = {
        ...stored.meta,
        revision: stored.meta.revision + 1,
        size: body.byteLength,
        updated_at: new Date().toISOString(),
        credentials_epoch: epoch + (rekeyed ? 1 : 0),
      };
      emit({
        event: 'vault_updated',
        vault_id: stored.meta.vault_id,
        revision: stored.meta.revision,
      });
      return json(record(stored.meta));
    }
  }
  return json({ code: 'not_found' }, 404);
}

async function callWS(message) {
  wsCalls.push(structuredClone(message));
  if (offline) throw { code: 'not_connected', message: 'offline' };
  switch (message.type) {
    case 'ha_secure_keypass/vaults/list':
      return { vaults: [...vaults.values()].map((vault) => record(vault.meta)) };
    case 'ha_secure_keypass/prefs/get':
      return { prefs };
    case 'ha_secure_keypass/prefs/set':
      prefs = { ...prefs, ...message.prefs };
      emit({ event: 'prefs_updated', prefs });
      return { prefs };
    case 'ha_secure_keypass/vaults/update': {
      const stored = vaults.get(message.vault_id);
      if (!stored) throw { code: 'not_found', message: 'not_found' };
      for (const key of ['label', 'color', 'icon', 'publish_stats']) {
        if (key in message) stored.meta[key] = message[key];
      }
      return record(stored.meta);
    }
    case 'ha_secure_keypass/stats/report': {
      const stored = vaults.get(message.vault_id);
      if (!stored) throw { code: 'not_found', message: 'not_found' };
      if (!stored.meta.publish_stats) throw { code: 'forbidden', message: 'forbidden' };
      if (message.revision > stored.meta.revision) {
        throw { code: 'invalid_request', message: 'invalid_request' };
      }
      statsReports.push(structuredClone(message));
      return { accepted: true };
    }
    case 'ha_secure_keypass/vaults/backups':
      return {
        backups: (backups.get(message.vault_id) ?? []).map((item) => ({
          revision: item.revision,
          size: item.data.byteLength,
          created_at: item.created_at,
        })),
      };
    case 'ha_secure_keypass/vaults/restore_backup': {
      const stored = vaults.get(message.vault_id);
      if (!stored) throw { code: 'not_found', message: 'not_found' };
      if (stored.meta.revision !== message.base_revision) {
        throw { code: 'revision_conflict', message: 'revision_conflict' };
      }
      const item = (backups.get(message.vault_id) ?? []).find(
        (entry) => entry.revision === message.revision,
      );
      if (!item) throw { code: 'not_found', message: 'not_found' };
      backup(stored);
      stored.data = item.data.slice(0);
      stored.meta = { ...stored.meta, revision: stored.meta.revision + 1 };
      emit({
        event: 'vault_updated',
        vault_id: stored.meta.vault_id,
        revision: stored.meta.revision,
      });
      return record(stored.meta);
    }
    case 'ha_secure_keypass/lock_all':
      lockAll();
      return {};
    case 'ha_secure_keypass/devices/list':
      return { devices: devices.map((device) => ({ ...device })) };
    case 'ha_secure_keypass/quick_unlock/list':
      return {
        passkeys: quick
          .filter(
            (item) =>
              (!message.vault_id || item.vault_id === message.vault_id) &&
              item.epoch === vaults.get(item.vault_id)?.meta.credentials_epoch,
          )
          .map((item) => ({ ...item })),
      };
    case 'ha_secure_keypass/quick_unlock/put': {
      const stored = vaults.get(message.vault_id);
      if (!stored) throw { code: 'not_found', message: 'not_found' };
      if (message.epoch !== stored.meta.credentials_epoch) {
        throw { code: 'stale_epoch', message: 'stale_epoch' };
      }
      const others = quick.filter(
        (item) =>
          !(item.vault_id === message.vault_id && item.credential_id === message.credential_id),
      );
      if (
        others.filter((item) => item.vault_id === message.vault_id).length >= MAX_QUICK_PER_VAULT
      ) {
        throw { code: 'quota_exceeded', message: 'quota_exceeded' };
      }
      const saved = {
        vault_id: message.vault_id,
        credential_id: message.credential_id,
        label: message.label,
        prf_salt: message.prf_salt,
        epoch: message.epoch,
        bundle: message.bundle,
        created_at: new Date().toISOString(),
      };
      quick = [...others, saved];
      return { ...saved };
    }
    case 'ha_secure_keypass/quick_unlock/delete':
      quick = quick.filter(
        (item) =>
          !(item.vault_id === message.vault_id && item.credential_id === message.credential_id),
      );
      return {};
    case 'ha_secure_keypass/devices/rename': {
      const device = devices.find((item) => item.device_id === message.device_id);
      if (!device) throw { code: 'not_found', message: 'not_found' };
      device.name = message.name;
      return { ...device };
    }
    case 'ha_secure_keypass/devices/revoke': {
      const index = devices.findIndex((item) => item.device_id === message.device_id);
      if (index < 0) throw { code: 'not_found', message: 'not_found' };
      devices.splice(index, 1);
      return { device_id: message.device_id };
    }
    default:
      throw { code: 'unknown_command', message: message.type };
  }
}

let dark = new URLSearchParams(location.search).has('dark');
document.documentElement.classList.toggle('dark', dark);

function makeHass() {
  return {
    language,
    locale: { language },
    themes: { darkMode: dark },
    connection: {
      async subscribeMessage(callback) {
        listeners.add(callback);
        sendLockState(callback);
        return async () => listeners.delete(callback);
      },
    },
    callWS,
    fetchWithAuth,
  };
}

let panel;

async function startPanel() {
  await import('/shell.js');
  panel = document.createElement('ha-secure-keypass-panel');
  panel.panel = { config: { frame_url: '/ha_secure_keypass/frame.html' } };
  panel.hass = makeHass();
  document.body.append(panel);
}

/** The Lovelace card (M6) with a configuration, as a dashboard shows it. */
async function startCard(config = {}) {
  await import('/card.js');
  const card = document.createElement('ha-secure-keypass-card');
  card.setConfig({ type: 'custom:ha-secure-keypass-card', ...config });
  card.hass = makeHass();
  document.body.append(card);
}

/** The card editor, answering with the configuration it would save. */
async function startCardEditor(config = {}) {
  await import('/card.js');
  const editor = document.createElement('ha-secure-keypass-card-editor');
  editor.addEventListener('config-changed', (event) => {
    window.__editorConfig = event.detail.config;
  });
  editor.setConfig({ type: 'custom:ha-secure-keypass-card', ...config });
  editor.hass = makeHass();
  document.body.append(editor);
}

function toBase64(buffer) {
  let text = '';
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte);
  return btoa(text);
}

function fromBase64(text) {
  const bytes = Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  return bytes.buffer;
}

window.__fake = {
  startPanel,
  startCard,
  startCardEditor,
  statsReports: () => statsReports.map((item) => ({ ...item })),
  setPublishStats(id, value) {
    vaults.get(id).meta.publish_stats = value;
  },
  vaultIds: () => [...vaults.keys()],
  revisions: () => [...vaults.values()].map((vault) => vault.meta.revision),
  epochs: () => [...vaults.values()].map((vault) => vault.meta.credentials_epoch ?? 0),
  prefs: () => ({ ...prefs }),
  exportVault: (id) => toBase64(vaults.get(id).data),
  importVault: (label, base64) => addVault(label, fromBase64(base64)).vault_id,
  uploads: () => uploads.map(toBase64),
  wsCalls: () => wsCalls,
  setLanguage(next) {
    language = next;
    panel.hass = makeHass();
  },
  /** Switches Home Assistant's default light or dark theme, like the profile setting. */
  setDark(value) {
    dark = value;
    document.documentElement.classList.toggle('dark', dark);
    if (panel) panel.hass = makeHass();
  },
  setOffline(value) {
    offline = value;
  },
  lockAll,
  /** "Lock all" while the panel's connection is down: counted, not delivered. */
  lockAllWhileAway() {
    lockSeq += 1;
  },
  /** The frontend reconnected and subscribed again. */
  reconnect() {
    for (const listener of listeners) sendLockState(listener);
  },
  addDevice(name) {
    const device_id = (nextId++).toString(16).padStart(32, 'd');
    devices.push({
      device_id,
      name,
      client: 'extension',
      client_version: '0.1.0',
      created_at: new Date().toISOString(),
      last_used_at: null,
      current: false,
    });
    return device_id;
  },
  devices: () => devices.map((device) => ({ ...device })),
  quick: () => quick.map((item) => ({ ...item })),
  /**
   * Puts backup `revision` back as the current file with its old revision
   * number, like restoring a Home Assistant backup (no event: nothing is told).
   */
  rollBack(vaultId, revision) {
    const stored = vaults.get(vaultId);
    const item = (backups.get(vaultId) ?? []).find((entry) => entry.revision === revision);
    stored.data = item.data.slice(0);
    stored.meta = { ...stored.meta, revision, size: item.data.byteLength };
  },
};

if (!new URLSearchParams(location.search).has('manual')) void startPanel();
