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
 * M9: several Home Assistant users (`startPanelAs` puts one panel per user
 * on the page, all talking to the same fake integration), sharing keys,
 * the directory, members, and envelopes checked like
 * custom_components/ha_secure_keypass/{sharing,envelopes}.py check them.
 * Each event goes to the users who may see the vault, as the integration
 * sends it. All names and data are synthetic.
 */
const API = '/api/ha_secure_keypass';
const SIGNATURE = 0x9aa2d903;

/** Home Assistant users of the fake (M9): id → display name. */
const USERS = new Map([
  ['a1'.repeat(16), 'Alice Example'],
  ['b2'.repeat(16), 'Bob Example'],
  ['c3'.repeat(16), 'Carol Example'],
]);
const FIRST_USER = 'a1'.repeat(16);
const MAX_SHARE_MEMBERS = 10;
const KEY_ID_INFO = new TextEncoder().encode('haskp-key-id-v1');

/** vault id → { meta, data, owner, members, envelopes, rotation_needed, epoch_revision } */
const vaults = new Map();
/** Backup ring per vault (earlier revisions), like the integration keeps. */
const backups = new Map();
/** Subscription callback → the user it belongs to. */
const listeners = new Map();
/** Public halves of sharing keys by user (M9). */
const identities = new Map();
/** "Lock all" requests counted for the user (`lock_seq`). */
let lockSeq = 0;
const uploads = [];
/** Decoded `X-HASKP-Envelopes` headers, in the order they arrived (M9). */
const envelopeHeaders = [];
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

class ApiError {
  constructor(code, status, extra = {}) {
    this.code = code;
    this.status = status;
    this.extra = extra;
    this.message = code;
  }
}

const isShared = (stored) => Object.keys(stored.envelopes).length > 0;
const audience = (stored) => new Set([stored.owner, ...stored.members]);
const publicEnvelope = (envelope) => {
  if (!envelope) return null;
  const { created_at: _created, ...rest } = envelope;
  return rest;
};

/** What the APIs return to `viewer` (no envelopes but the viewer's own). */
function record(stored, viewer) {
  return {
    color: null,
    icon: null,
    credentials_epoch: 0,
    publish_stats: false,
    ...stored.meta,
    owner_user_id: stored.owner,
    sha256: '',
    updated_by: { client: 'panel', device_id: null },
    members: [...stored.members],
    share: isShared(stored)
      ? {
          role: viewer === stored.owner ? 'owner' : 'member',
          envelope: publicEnvelope(stored.envelopes[viewer]),
          rotation_needed: stored.rotation_needed,
        }
      : null,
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

function stamped(envelopes) {
  const now = new Date().toISOString();
  return Object.fromEntries(
    Object.entries(envelopes).map(([user, envelope]) => [user, { ...envelope, created_at: now }]),
  );
}

function addVault(label, data, owner = FIRST_USER, { vaultId, envelopes } = {}) {
  const now = new Date().toISOString();
  const vault_id = vaultId ?? (nextId++).toString(16).padStart(32, '0');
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
  const stored = {
    meta,
    data: data.slice(0),
    owner,
    members: [],
    envelopes: envelopes ? stamped(envelopes) : {},
    rotation_needed: false,
    epoch_revision: 1,
  };
  vaults.set(vault_id, stored);
  emit({ event: 'vault_updated', vault_id, revision: 1, client: 'panel' }, audience(stored));
  return stored;
}

/** A vault the user may read and write (owner or member), else 404/403. */
function accessible(user, vaultId) {
  const stored = vaults.get(vaultId);
  if (!stored) throw new ApiError('not_found', 404);
  if (!audience(stored).has(user)) throw new ApiError('forbidden', 403);
  return stored;
}

/** Like `get_owned_record`: renaming, sharing and members are the owner's. */
function owned(user, vaultId) {
  const stored = accessible(user, vaultId);
  if (stored.owner !== user) throw new ApiError('forbidden', 403);
  return stored;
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

/** Sends an event to the users in `to` (everyone when missing). */
function emit(event, to) {
  for (const [listener, user] of listeners) {
    if (!to || to.has(user)) listener(event);
  }
}

function header(init, name) {
  const headers = new Headers(init?.headers ?? {});
  return headers.get(name);
}

function fromBase64Url(text) {
  const padded = text.replaceAll('-', '+').replaceAll('_', '/');
  return Uint8Array.from(atob(padded + '='.repeat((4 - (padded.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  );
}

function hex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** SHA-256("haskp-key-id-v1" ‖ key), first 8 bytes, as the integration names keys. */
async function keyIdOf(publicKey) {
  const raw = fromBase64Url(publicKey);
  const joined = new Uint8Array(KEY_ID_INFO.length + raw.length);
  joined.set(KEY_ID_INFO);
  joined.set(raw, KEY_ID_INFO.length);
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', joined)).subarray(0, 8));
}

function envelopesOf(init) {
  const value = header(init, 'X-HASKP-Envelopes');
  if (value === null) return null;
  const envelopes = JSON.parse(new TextDecoder().decode(fromBase64Url(value)));
  envelopeHeaders.push(structuredClone(envelopes));
  return envelopes;
}

/**
 * A new vault key must reach the owner and exactly the current members, from
 * the owner's sharing key, for `epoch`; a member's envelope is sealed to the
 * key their previous one was (envelopes.py `check_envelopes`).
 */
function checkEnvelopes(envelopes, { owner, members, epoch, sealedTo }) {
  const ownerIdentity = identities.get(owner);
  if (!ownerIdentity) throw new ApiError('no_identity', 409);
  const users = Object.keys(envelopes).sort();
  if (users.join() !== [owner, ...members].sort().join()) {
    throw new ApiError('members_changed', 409, { members: [...members].sort() });
  }
  for (const envelope of Object.values(envelopes)) {
    if (envelope.epoch !== epoch) {
      throw new ApiError('stale_epoch', 409, { credentials_epoch: epoch - 1 });
    }
    if (
      envelope.sender_key_id !== ownerIdentity.key_id ||
      envelope.sender_public_key !== ownerIdentity.public_key
    ) {
      throw new ApiError('identity_mismatch', 409);
    }
  }
  if (envelopes[owner].key_id !== ownerIdentity.key_id) {
    throw new ApiError('identity_mismatch', 409);
  }
  for (const member of members) {
    const previous = sealedTo[member];
    if (!previous || envelopes[member].key_id !== previous.key_id) {
      throw new ApiError('identity_mismatch', 409);
    }
  }
}

const identityVaultIds = () => new Set([...identities.values()].map((item) => item.vault_id));

async function fetchWithAuth(user, path, init = {}) {
  if (offline) throw new TypeError('Failed to fetch');
  try {
    return await handleFetch(user, path, init);
  } catch (caught) {
    if (caught instanceof ApiError)
      return json({ code: caught.code, ...caught.extra }, caught.status);
    throw caught;
  }
}

async function handleFetch(user, path, init) {
  const method = (init.method ?? 'GET').toUpperCase();
  const blob = path.match(/^\/api\/ha_secure_keypass\/vaults\/([0-9a-f]{32})\/blob$/);
  const backupBlob = path.match(
    /^\/api\/ha_secure_keypass\/vaults\/([0-9a-f]{32})\/backups\/(\d+)\/blob$/,
  );
  if (backupBlob && method === 'GET') {
    accessible(user, backupBlob[1]);
    const item = (backups.get(backupBlob[1]) ?? []).find(
      (entry) => entry.revision === Number(backupBlob[2]),
    );
    if (!item) return json({ code: 'not_found' }, 404);
    return new Response(item.data.slice(0), { status: 200 });
  }
  if (method === 'POST' && path === `${API}/vaults`) {
    const body = init.body;
    uploads.push(body.slice(0));
    const envelopes = envelopesOf(init);
    const vaultId = header(init, 'X-HASKP-Vault-Id');
    if (vaultId !== null && envelopes === null) {
      return json({ code: 'invalid_request', field: 'vault_id' }, 400);
    }
    if (!isKdbx(body)) return json({ code: 'invalid_kdbx' }, 400);
    if (envelopes) {
      checkEnvelopes(envelopes, { owner: user, members: [], epoch: 0, sealedTo: {} });
      if (vaults.has(vaultId)) return json({ code: 'vault_exists' }, 409);
    }
    const label = decodeURIComponent(header(init, 'X-HASKP-Label') ?? '');
    const stored = addVault(label, body, user, {
      ...(vaultId ? { vaultId } : {}),
      ...(envelopes ? { envelopes } : {}),
    });
    return json(record(stored, user), 201);
  }
  if (blob) {
    const stored = accessible(user, blob[1]);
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
      const rekeyed = header(init, 'X-HASKP-Credentials-Changed') === '1';
      const envelopes = envelopesOf(init);
      if (envelopes && !rekeyed) return json({ code: 'invalid_request', field: 'envelopes' }, 400);
      if (!isKdbx(body)) return json({ code: 'invalid_kdbx' }, 400);
      const epoch = stored.meta.credentials_epoch ?? 0;
      if (rekeyed) {
        // vault_manager.py `_check_new_key`: who may change the key, with which envelopes.
        const isOwner = user === stored.owner;
        if (envelopes) {
          if (!isOwner) return json({ code: 'forbidden' }, 403);
          if (identityVaultIds().has(stored.meta.vault_id)) {
            return json({ code: 'identity_vault' }, 409);
          }
          checkEnvelopes(envelopes, {
            owner: user,
            members: stored.members,
            epoch: epoch + 1,
            sealedTo: stored.envelopes,
          });
        } else if (isShared(stored)) {
          if (!isOwner) return json({ code: 'forbidden' }, 403);
          if (stored.members.length > 0) return json({ code: 'envelopes_required' }, 409);
        }
      }
      backup(stored);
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
      if (rekeyed) {
        stored.epoch_revision = stored.meta.revision;
        stored.envelopes = envelopes ? stamped(envelopes) : {};
        stored.rotation_needed = false;
      }
      emit(
        { event: 'vault_updated', vault_id: stored.meta.vault_id, revision: stored.meta.revision },
        audience(stored),
      );
      return json(record(stored, user));
    }
  }
  return json({ code: 'not_found' }, 404);
}

async function callWS(user, message) {
  wsCalls.push(structuredClone(message));
  if (offline) throw { code: 'not_connected', message: 'offline' };
  try {
    return await handleWS(user, message);
  } catch (caught) {
    if (caught instanceof ApiError) throw { code: caught.code, message: caught.code };
    throw caught;
  }
}

function membersView(stored) {
  const person = (other) => {
    const envelope = stored.envelopes[other] ?? {};
    const identity = identities.get(other);
    return {
      user_id: other,
      name: USERS.get(other) ?? '',
      key_id: envelope.key_id ?? null,
      sealed_at: envelope.created_at ?? null,
      identity: identity ? { key_id: identity.key_id, public_key: identity.public_key } : null,
    };
  };
  return {
    vault_id: stored.meta.vault_id,
    owner: person(stored.owner),
    members: stored.members.map(person),
    credentials_epoch: stored.meta.credentials_epoch ?? 0,
    rotation_needed: stored.rotation_needed,
    max_members: MAX_SHARE_MEMBERS,
  };
}

const publicIdentity = (identity) => {
  if (!identity) return null;
  const { user_id: _user, ...rest } = identity;
  return rest;
};

async function handleWS(user, message) {
  switch (message.type) {
    case 'ha_secure_keypass/vaults/list':
      return {
        vaults: [...vaults.values()]
          .filter((stored) => audience(stored).has(user))
          .map((stored) => record(stored, user)),
      };
    case 'ha_secure_keypass/prefs/get':
      return { prefs };
    case 'ha_secure_keypass/prefs/set':
      prefs = { ...prefs, ...message.prefs };
      emit({ event: 'prefs_updated', prefs }, new Set([user]));
      return { prefs };
    case 'ha_secure_keypass/vaults/update': {
      const stored = owned(user, message.vault_id);
      for (const key of ['label', 'color', 'icon', 'publish_stats']) {
        if (key in message) stored.meta[key] = message[key];
      }
      return record(stored, user);
    }
    case 'ha_secure_keypass/stats/report': {
      const stored = owned(user, message.vault_id);
      if (!stored.meta.publish_stats) throw new ApiError('forbidden', 403);
      if (message.revision > stored.meta.revision) throw new ApiError('invalid_request', 400);
      statsReports.push(structuredClone(message));
      return { accepted: true };
    }
    case 'ha_secure_keypass/vaults/backups':
      accessible(user, message.vault_id);
      return {
        backups: (backups.get(message.vault_id) ?? []).map((item) => ({
          revision: item.revision,
          size: item.data.byteLength,
          created_at: item.created_at,
        })),
      };
    case 'ha_secure_keypass/vaults/restore_backup': {
      const stored = owned(user, message.vault_id);
      if (stored.meta.revision !== message.base_revision) {
        throw new ApiError('revision_conflict', 412);
      }
      const item = (backups.get(message.vault_id) ?? []).find(
        (entry) => entry.revision === message.revision,
      );
      if (!item) throw new ApiError('not_found', 404);
      if (isShared(stored) && message.revision < stored.epoch_revision) {
        throw new ApiError('stale_epoch', 409);
      }
      backup(stored);
      stored.data = item.data.slice(0);
      stored.meta = { ...stored.meta, revision: stored.meta.revision + 1 };
      emit(
        { event: 'vault_updated', vault_id: stored.meta.vault_id, revision: stored.meta.revision },
        audience(stored),
      );
      return record(stored, user);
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
      const stored = accessible(user, message.vault_id);
      // A shared vault opens with the user's sharing key (M9).
      if (isShared(stored)) throw new ApiError('shared_vault', 409);
      if (message.epoch !== stored.meta.credentials_epoch) {
        throw new ApiError('stale_epoch', 409);
      }
      const others = quick.filter(
        (item) =>
          !(item.vault_id === message.vault_id && item.credential_id === message.credential_id),
      );
      if (
        others.filter((item) => item.vault_id === message.vault_id).length >= MAX_QUICK_PER_VAULT
      ) {
        throw new ApiError('quota_exceeded', 403);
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
      if (!device) throw new ApiError('not_found', 404);
      device.name = message.name;
      return { ...device };
    }
    case 'ha_secure_keypass/devices/revoke': {
      const index = devices.findIndex((item) => item.device_id === message.device_id);
      if (index < 0) throw new ApiError('not_found', 404);
      devices.splice(index, 1);
      return { device_id: message.device_id };
    }
    // ------------------------------------------------ M9: sharing (sharing.py)
    case 'ha_secure_keypass/sharing/identity/get':
      return { identity: publicIdentity(identities.get(user)) };
    case 'ha_secure_keypass/sharing/identity/set': {
      if ((await keyIdOf(message.public_key)) !== message.key_id) {
        throw new ApiError('invalid_request', 400);
      }
      const stored = owned(user, message.vault_id);
      // Members would receive the private half with the vault.
      if (isShared(stored)) throw new ApiError('identity_vault', 409);
      const current = identities.get(user);
      if (current && current.key_id === message.key_id) {
        current.vault_id = message.vault_id;
      } else if (current && !message.replace) {
        throw new ApiError('identity_exists', 409);
      } else {
        identities.set(user, {
          user_id: user,
          key_id: message.key_id,
          public_key: message.public_key,
          vault_id: message.vault_id,
          created_at: new Date().toISOString(),
        });
      }
      return { identity: publicIdentity(identities.get(user)) };
    }
    case 'ha_secure_keypass/sharing/identity/delete':
      identities.delete(user);
      return {};
    case 'ha_secure_keypass/sharing/directory':
      return {
        users: [...identities.values()]
          .filter((identity) => identity.user_id !== user && USERS.has(identity.user_id))
          .map((identity) => ({
            user_id: identity.user_id,
            name: USERS.get(identity.user_id),
            key_id: identity.key_id,
            public_key: identity.public_key,
          }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    case 'ha_secure_keypass/vaults/members/list': {
      const stored = accessible(user, message.vault_id);
      if (!isShared(stored)) throw new ApiError('not_shared', 409);
      return membersView(stored);
    }
    case 'ha_secure_keypass/vaults/members/add': {
      const stored = owned(user, message.vault_id);
      const member = message.user_id;
      const envelope = message.envelope;
      if (!isShared(stored)) throw new ApiError('not_shared', 409);
      if (member === stored.owner) throw new ApiError('invalid_request', 400);
      if (!USERS.has(member)) throw new ApiError('not_found', 404);
      const identity = identities.get(member);
      const ownerIdentity = identities.get(user);
      if (!identity || !ownerIdentity) throw new ApiError('no_identity', 409);
      if (
        envelope.key_id !== identity.key_id ||
        envelope.sender_key_id !== ownerIdentity.key_id ||
        envelope.sender_public_key !== ownerIdentity.public_key
      ) {
        throw new ApiError('identity_mismatch', 409);
      }
      if (envelope.epoch !== (stored.meta.credentials_epoch ?? 0)) {
        throw new ApiError('stale_epoch', 409);
      }
      const joined = !stored.members.includes(member);
      if (joined && stored.members.length >= MAX_SHARE_MEMBERS) {
        throw new ApiError('quota_exceeded', 403);
      }
      if (joined) stored.members.push(member);
      Object.assign(stored.envelopes, stamped({ [member]: envelope }));
      const others = audience(stored);
      if (joined) {
        others.delete(member);
        emit({ event: 'vault_added', vault_id: stored.meta.vault_id }, new Set([member]));
      }
      emit(
        {
          event: 'vault_updated',
          vault_id: stored.meta.vault_id,
          revision: stored.meta.revision,
          meta_only: true,
        },
        others,
      );
      return membersView(stored);
    }
    case 'ha_secure_keypass/vaults/members/remove': {
      const stored = accessible(user, message.vault_id);
      return removeMember(user, stored, message.user_id);
    }
    default:
      throw new ApiError('unknown_command', 400);
  }
}

/** The owner removes a member, or a member leaves (sharing.py `remove_member`). */
function removeMember(user, stored, member) {
  if (!isShared(stored)) throw new ApiError('not_shared', 409);
  if (member === stored.owner) throw new ApiError('invalid_request', 400);
  if (user !== stored.owner && user !== member) throw new ApiError('forbidden', 403);
  if (!stored.members.includes(member)) throw new ApiError('not_found', 404);
  stored.members = stored.members.filter((other) => other !== member);
  delete stored.envelopes[member];
  stored.rotation_needed = true;
  const vault_id = stored.meta.vault_id;
  // For the person removed the vault is gone.
  emit({ event: 'vault_deleted', vault_id }, new Set([member]));
  emit(
    { event: 'vault_updated', vault_id, revision: stored.meta.revision, meta_only: true },
    audience(stored),
  );
  return { vault_id, rotation_needed: true };
}

let dark = new URLSearchParams(location.search).has('dark');
document.documentElement.classList.toggle('dark', dark);

function makeHass(user = FIRST_USER) {
  return {
    language,
    locale: { language },
    themes: { darkMode: dark },
    user: { id: user, name: USERS.get(user) ?? '' },
    connection: {
      async subscribeMessage(callback) {
        listeners.set(callback, user);
        sendLockState(callback);
        return async () => listeners.delete(callback);
      },
    },
    callWS: (message) => callWS(user, message),
    fetchWithAuth: (path, init) => fetchWithAuth(user, path, init),
  };
}

/** Panels on the page: element → user (M9 shows one per user, one below the other). */
const panels = new Map();

async function startPanelAs(user, elementId) {
  await import('/shell.js');
  const element = document.createElement('ha-secure-keypass-panel');
  if (elementId) element.id = elementId;
  element.panel = { config: { frame_url: '/ha_secure_keypass/frame.html' } };
  element.hass = makeHass(user);
  panels.set(element, user);
  // Home Assistant puts a custom panel inside <ha-panel-custom>, whose height
  // is auto (see index.html), not inside a box of the window's height.
  const container = document.createElement('ha-panel-custom');
  container.append(element);
  document.body.append(container);
}

async function startPanel() {
  await startPanelAs(FIRST_USER);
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

/** Presses of the status card's lock button (M11), in order. */
const statusPresses = [];

/**
 * The status card (M11) on a dashboard: Home Assistant's state machine and
 * entity registry as `hass.states` / `hass.entities`. Pressing the lock
 * button entity does what the integration's button does (lock_all).
 */
async function startStatusCard(config = {}, states = {}, entities = {}) {
  await import('/card.js');
  const card = document.createElement('ha-secure-keypass-status-card');
  card.setConfig({ type: 'custom:ha-secure-keypass-status-card', ...config });
  const stateObjects = Object.fromEntries(
    Object.entries(states).map(([id, state]) => [id, { state, attributes: {} }]),
  );
  card.hass = {
    ...makeHass(),
    states: stateObjects,
    entities,
    async callService(domain, service, data) {
      statusPresses.push({ domain, service, data });
      const entity = entities[data?.entity_id];
      if (domain === 'button' && service === 'press' && entity?.translation_key === 'lock_all') {
        lockAll();
      }
    },
  };
  document.body.append(card);
}

function refreshPanels() {
  for (const [element, user] of panels) element.hass = makeHass(user);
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
  startPanelAs,
  startCard,
  startCardEditor,
  startStatusCard,
  statusPresses: () => statusPresses.map((item) => ({ ...item })),
  statsReports: () => statsReports.map((item) => ({ ...item })),
  setPublishStats(id, value) {
    vaults.get(id).meta.publish_stats = value;
  },
  vaultIds: () => [...vaults.keys()],
  revisions: () => [...vaults.values()].map((vault) => vault.meta.revision),
  epochs: () => [...vaults.values()].map((vault) => vault.meta.credentials_epoch ?? 0),
  prefs: () => ({ ...prefs }),
  /** Sets the user's panel settings as if saved earlier (M11 step 4). */
  setPrefs(patch) {
    prefs = { ...prefs, ...patch };
  },
  exportVault: (id) => toBase64(vaults.get(id).data),
  importVault: (label, base64, owner = FIRST_USER) =>
    addVault(label, fromBase64(base64), owner).meta.vault_id,
  uploads: () => uploads.map(toBase64),
  wsCalls: () => wsCalls,
  setLanguage(next) {
    language = next;
    refreshPanels();
  },
  /** Switches Home Assistant's default light or dark theme, like the profile setting. */
  setDark(value) {
    dark = value;
    document.documentElement.classList.toggle('dark', dark);
    refreshPanels();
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
    for (const listener of listeners.keys()) sendLockState(listener);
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
    emit({ event: 'device_added', device_id });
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
  // ------------------------------------------------------------------ M9
  users: () => Object.fromEntries(USERS),
  /** The vaults `user` sees, by id. */
  listAs: (user) =>
    [...vaults.values()]
      .filter((stored) => audience(stored).has(user))
      .map((stored) => stored.meta.vault_id),
  /** The status a user's request for a vault body gets (200, 403, 404). */
  async blobStatusAs(user, vaultId) {
    const response = await fetchWithAuth(user, `${API}/vaults/${vaultId}/blob`);
    return response.status;
  },
  identityOf: (user) => publicIdentity(identities.get(user)),
  /** Who shares a vault, as the integration keeps it (envelopes by user). */
  shareOf(vaultId) {
    const stored = vaults.get(vaultId);
    return {
      owner: stored.owner,
      members: [...stored.members],
      sealedTo: Object.fromEntries(
        Object.entries(stored.envelopes).map(([user, envelope]) => [user, envelope.key_id]),
      ),
      epoch: stored.meta.credentials_epoch ?? 0,
      rotation_needed: stored.rotation_needed,
    };
  },
  envelopeHeaders: () => structuredClone(envelopeHeaders),
};

if (!new URLSearchParams(location.search).has('manual')) void startPanel();
