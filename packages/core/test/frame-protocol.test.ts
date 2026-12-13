/** Message validation on both sides of the shell ↔ frame boundary (I2). */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GENERATOR_PREFS,
  DEFAULT_PREFS,
  isInitMessage,
  isPrefs,
  isSafeColor,
  isUserId,
  parseFrameMessage,
  parseShellMessage,
  toBackupInfo,
  toDeviceInfo,
  toDirectoryUser,
  toIdentityInfo,
  toMembersView,
  toPrefs,
  toQuickUnlockInfo,
  toShareInfo,
  toVaultMeta,
} from '../src/frame-protocol';

const VAULT = 'a'.repeat(32);
const meta = {
  vault_id: VAULT,
  label: 'Personal',
  revision: 3,
  size: 1000,
  created_at: '2026-12-01T00:00:00+00:00',
  updated_at: '2026-12-01T00:00:00+00:00',
  kdbx: {
    version: '4.0',
    cipher: 'chacha20',
    kdf: 'argon2id',
    kdf_memory: 67108864,
    kdf_iterations: 3,
    kdf_parallelism: 2,
  },
};

describe('frame → shell', () => {
  it('accepts the allowlisted shapes', () => {
    const data = new ArrayBuffer(8);
    expect(parseFrameMessage({ type: 'request_blob', req: 1, vault_id: VAULT })).not.toBeNull();
    expect(
      parseFrameMessage({
        type: 'upload',
        req: 2,
        vault_id: VAULT,
        if_match: 3,
        last_synced_at: 1,
        data,
      }),
    ).not.toBeNull();
    expect(parseFrameMessage({ type: 'create_vault', req: 3, label: 'Mine', data })).not.toBeNull();
    expect(
      parseFrameMessage({ type: 'ws_call', req: 4, command: 'vaults/list', payload: {} }),
    ).not.toBeNull();
    expect(
      parseFrameMessage({
        type: 'ws_call',
        req: 5,
        command: 'prefs/set',
        payload: { prefs: { language: 'ko' } },
      }),
    ).not.toBeNull();
    expect(
      parseFrameMessage({ type: 'open_url', url: 'https://example.com/login' }),
    ).not.toBeNull();
    expect(parseFrameMessage({ type: 'stash_clear', vault_id: VAULT })).not.toBeNull();
    expect(parseFrameMessage({ type: 'pong' })).not.toBeNull();
  });

  it('rejects unknown types and extra fields (no smuggled plaintext)', () => {
    expect(parseFrameMessage({ type: 'reveal_secret' })).toBeNull();
    expect(parseFrameMessage({ type: 'toast', message: 'Bank password: hunter2' })).toBeNull();
    expect(
      parseFrameMessage({ type: 'request_blob', req: 1, vault_id: VAULT, password: 'hunter2' }),
    ).toBeNull();
    expect(parseFrameMessage({ type: 'pong', note: 'hunter2' })).toBeNull();
    expect(
      parseFrameMessage({
        type: 'ws_call',
        req: 1,
        command: 'prefs/set',
        payload: { prefs: { language: 'ko', master_password: 'x' } },
      }),
    ).toBeNull();
    expect(
      parseFrameMessage({
        type: 'ws_call',
        req: 1,
        command: 'vaults/delete',
        payload: { vault_id: VAULT },
      }),
    ).toBeNull();
  });

  it('requires ciphertext buffers, not strings', () => {
    expect(
      parseFrameMessage({ type: 'create_vault', req: 1, label: 'x', data: 'plain text vault' }),
    ).toBeNull();
    expect(
      parseFrameMessage({
        type: 'upload',
        req: 1,
        vault_id: VAULT,
        if_match: 1,
        last_synced_at: 1,
        data: {},
      }),
    ).toBeNull();
  });

  it('only opens http(s) URLs', () => {
    for (const url of [
      'javascript:alert(1)',
      'data:text/html,x',
      'file:///etc/passwd',
      'chrome://settings',
    ]) {
      expect(parseFrameMessage({ type: 'open_url', url }), url).toBeNull();
    }
    expect(
      parseFrameMessage({ type: 'open_url', url: `https://example.com/${'a'.repeat(3000)}` }),
    ).toBeNull();
  });

  it('rejects bad ids and revisions', () => {
    expect(parseFrameMessage({ type: 'request_blob', req: 1, vault_id: '../etc' })).toBeNull();
    expect(
      parseFrameMessage({
        type: 'upload',
        req: 1,
        vault_id: VAULT,
        if_match: 0,
        last_synced_at: 1,
        data: new ArrayBuffer(1),
      }),
    ).toBeNull();
  });
});

describe('shell → frame', () => {
  it('accepts results, events and theme updates', () => {
    expect(
      parseShellMessage({ type: 'blob', req: 1, ok: true, revision: 2, data: new ArrayBuffer(4) }),
    ).not.toBeNull();
    expect(
      parseShellMessage({ type: 'blob', req: 1, ok: false, status: 404, code: 'not_found' }),
    ).not.toBeNull();
    expect(
      parseShellMessage({ type: 'upload_result', req: 1, ok: true, vault: meta }),
    ).not.toBeNull();
    expect(
      parseShellMessage({
        type: 'upload_result',
        req: 1,
        ok: false,
        status: 412,
        code: 'revision_conflict',
        current_revision: 4,
      }),
    ).not.toBeNull();
    expect(parseShellMessage({ type: 'event', data: { event: 'lock_requested' } })).not.toBeNull();
    expect(
      parseShellMessage({
        type: 'event',
        data: { event: 'vault_updated', vault_id: VAULT, revision: 9 },
      }),
    ).not.toBeNull();
    expect(
      parseShellMessage({
        type: 'theme_changed',
        theme: { dark: true, vars: { '--primary-color': '#03a9f4' } },
      }),
    ).not.toBeNull();
  });

  it('has no message that reveals, copies or exports', () => {
    for (const type of ['reveal', 'copy', 'export', 'download', 'show_password', 'unlock']) {
      expect(parseShellMessage({ type }), type).toBeNull();
    }
  });

  it('rejects unsafe theme values', () => {
    expect(
      parseShellMessage({
        type: 'theme_changed',
        theme: { dark: false, vars: { '--primary-color': 'url(https://evil.example/x.png)' } },
      }),
    ).toBeNull();
    expect(
      parseShellMessage({
        type: 'theme_changed',
        theme: { dark: false, vars: { '--evil': '#fff' } },
      }),
    ).toBeNull();
    expect(isSafeColor('rgb(3, 169, 244)')).toBe(true);
    expect(isSafeColor('#fff')).toBe(true);
    expect(isSafeColor('red')).toBe(true);
    expect(isSafeColor('red; background: url(x)')).toBe(false);
    expect(isSafeColor('expression(alert(1))')).toBe(false);
  });

  it('validates the init message and trims server metadata', () => {
    const init = {
      type: 'haskp:init',
      v: 1,
      language: 'ko',
      theme: { dark: false, vars: {} },
      vaults: [meta],
      pending: [],
    };
    expect(isInitMessage(init)).toBe(true);
    expect(isInitMessage({ ...init, v: 2 })).toBe(false);
    const plain = {
      ...meta,
      color: null,
      icon: null,
      credentials_epoch: 0,
      publish_stats: false,
      members: [],
      share: null,
    };
    // An owner that is not a Home Assistant user id is dropped, as are unknown fields.
    expect(toVaultMeta({ ...meta, owner_user_id: 'u1', sha256: 'abc' })).toEqual(plain);
    expect(
      toVaultMeta({ ...meta, color: '#112233', icon: 'mdi:home-lock', credentials_epoch: 2 }),
    ).toEqual({
      ...plain,
      color: '#112233',
      icon: 'mdi:home-lock',
      credentials_epoch: 2,
    });
    // The server's stored statistics never reach the frame through the metadata.
    expect(toVaultMeta({ ...meta, publish_stats: true, stats: { entries: 3 } } as never)).toEqual({
      ...plain,
      publish_stats: true,
    });
    expect(toVaultMeta({ ...meta, publish_stats: 'yes' })).toEqual(plain);
    // Unsafe public metadata is dropped, not passed on.
    expect(toVaultMeta({ ...meta, color: 'url(x)', icon: '<svg>' })).toEqual(plain);
    expect(toVaultMeta({ ...meta, vault_id: 'nope' })).toBeNull();
  });
});

describe('connected browsers (M2)', () => {
  const DEVICE = 'b'.repeat(32);
  const ws = (command: string, payload: Record<string, unknown>) =>
    parseFrameMessage({ type: 'ws_call', req: 9, command, payload });

  it('allows the device commands with exact payloads', () => {
    expect(ws('devices/list', {})).not.toBeNull();
    expect(ws('devices/rename', { device_id: DEVICE, name: 'Laptop' })).not.toBeNull();
    expect(ws('devices/revoke', { device_id: DEVICE })).not.toBeNull();
    expect(ws('devices/list', { extra: 1 })).toBeNull();
    expect(ws('devices/rename', { device_id: DEVICE, name: ' ' })).toBeNull();
    expect(ws('devices/rename', { device_id: DEVICE, name: 'x'.repeat(65) })).toBeNull();
    expect(ws('devices/revoke', { device_id: '../x' })).toBeNull();
    expect(ws('devices/register', { device_id: DEVICE })).toBeNull();
  });

  it('keeps only well-formed device records', () => {
    const device = {
      device_id: DEVICE,
      name: 'Chrome · Windows',
      client: 'extension',
      client_version: '0.1.0',
      created_at: '2026-12-01T00:00:00+00:00',
      last_used_at: null,
      current: false,
    };
    expect(toDeviceInfo(device)).toEqual(device);
    expect(toDeviceInfo({ ...device, refresh_token_id: 'x' })).toEqual(device);
    expect(toDeviceInfo({ ...device, device_id: 'nope' })).toBeNull();
    expect(toDeviceInfo({ ...device, current: 'yes' })).toBeNull();
    expect(toDeviceInfo(null)).toBeNull();
  });
});

describe('M3 messages', () => {
  const VAULT = 'a'.repeat(32);
  const ws = (command: string, payload: Record<string, unknown>) =>
    parseFrameMessage({ type: 'ws_call', req: 3, command, payload });

  it('allows backups, restore and public metadata with exact payloads', () => {
    expect(ws('vaults/backups', { vault_id: VAULT })).not.toBeNull();
    expect(ws('vaults/backups', { vault_id: VAULT, extra: 1 })).toBeNull();
    expect(
      ws('vaults/restore_backup', { vault_id: VAULT, revision: 3, base_revision: 7 }),
    ).not.toBeNull();
    expect(
      ws('vaults/restore_backup', { vault_id: VAULT, revision: 0, base_revision: 7 }),
    ).toBeNull();
    expect(
      ws('vaults/update', { vault_id: VAULT, color: '#abcdef', icon: 'mdi:safe' }),
    ).not.toBeNull();
    expect(ws('vaults/update', { vault_id: VAULT, color: null, icon: '' })).not.toBeNull();
    expect(ws('vaults/update', { vault_id: VAULT, color: 'red' })).toBeNull();
    expect(ws('vaults/update', { vault_id: VAULT, icon: 'javascript:x' })).toBeNull();
  });

  it('asks for a backup blob and flags a new master key on upload', () => {
    expect(
      parseFrameMessage({ type: 'request_backup', req: 1, vault_id: VAULT, revision: 4 }),
    ).not.toBeNull();
    expect(
      parseFrameMessage({ type: 'request_backup', req: 1, vault_id: VAULT, revision: -1 }),
    ).toBeNull();
    const upload = {
      type: 'upload',
      req: 2,
      vault_id: VAULT,
      if_match: 4,
      last_synced_at: 1,
      data: new ArrayBuffer(4),
    };
    expect(parseFrameMessage(upload)).not.toBeNull();
    expect(parseFrameMessage({ ...upload, credentials_changed: true })).not.toBeNull();
    expect(parseFrameMessage({ ...upload, credentials_changed: 'yes' })).toBeNull();
    // Still no room for plaintext: unknown fields are refused.
    expect(parseFrameMessage({ ...upload, password: 'x' })).toBeNull();
  });

  it('validates the extended preferences and fills defaults', () => {
    expect(isPrefs(DEFAULT_PREFS)).toBe(true);
    const m1 = {
      language: 'ko',
      auto_lock_minutes: 5,
      lock_on_hidden_minutes: -1,
      clipboard_clear_seconds: 0,
    };
    expect(toPrefs(m1)).toEqual({ ...DEFAULT_PREFS, ...m1 });
    expect(toPrefs({ ...m1, table_columns: ['title', 'nope'] })).toBeNull();
    expect(toPrefs({ ...m1, table_columns: ['title', 'title'] })).toBeNull();
    expect(toPrefs({ ...m1, generator: { ...DEFAULT_GENERATOR_PREFS, length: 999 } })).toBeNull();
    expect(
      toPrefs({ ...m1, generator: { ...DEFAULT_GENERATOR_PREFS, type: 'passphrase' } })?.generator
        .type,
    ).toBe('passphrase');
    expect(ws('prefs/set', { prefs: { show_preview: false } })).not.toBeNull();
    expect(ws('prefs/set', { prefs: { show_preview: 'no' } })).toBeNull();
  });

  it('keeps well-formed backup records only', () => {
    const backup = { revision: 3, size: 1200, created_at: '2026-12-01T00:00:00+00:00' };
    expect(toBackupInfo(backup)).toEqual(backup);
    expect(toBackupInfo({ ...backup, path: '/config/x' })).toEqual(backup);
    expect(toBackupInfo({ ...backup, revision: 0 })).toBeNull();
    expect(toBackupInfo('x')).toBeNull();
  });
});

describe('M5 messages', () => {
  const VAULT = 'a'.repeat(32);
  const CREDENTIAL = 'Q'.repeat(22);
  const B64_32 = 'A'.repeat(43) + '=';
  const ws = (command: string, payload: Record<string, unknown>) =>
    parseFrameMessage({ type: 'ws_call', req: 5, command, payload });
  const put = {
    vault_id: VAULT,
    credential_id: CREDENTIAL,
    label: 'Laptop',
    prf_salt: B64_32,
    epoch: 2,
    bundle: btoa(JSON.stringify({ v: 1, kind: 'prf' })),
  };

  it('allows the quick unlock commands with exact payloads', () => {
    expect(ws('quick_unlock/list', {})).not.toBeNull();
    expect(ws('quick_unlock/list', { vault_id: VAULT })).not.toBeNull();
    expect(ws('quick_unlock/put', put)).not.toBeNull();
    expect(
      ws('quick_unlock/delete', { vault_id: VAULT, credential_id: CREDENTIAL }),
    ).not.toBeNull();
    // A put can never carry anything but the sealed bundle: no PRF output, no key parts.
    expect(ws('quick_unlock/put', { ...put, prf_output: B64_32 })).toBeNull();
    expect(ws('quick_unlock/put', { ...put, password_hash: B64_32 })).toBeNull();
    expect(ws('quick_unlock/put', { ...put, bundle: 'not base64!' })).toBeNull();
    expect(ws('quick_unlock/put', { ...put, bundle: 'A'.repeat(4000) })).toBeNull();
    expect(ws('quick_unlock/put', { ...put, prf_salt: 'A'.repeat(44) })).toBeNull();
    expect(ws('quick_unlock/put', { ...put, epoch: -1 })).toBeNull();
    expect(ws('quick_unlock/put', { ...put, epoch: 2 ** 32 })).toBeNull();
    expect(ws('quick_unlock/put', { ...put, label: ' ' })).toBeNull();
    expect(ws('quick_unlock/put', { ...put, label: 'x'.repeat(65) })).toBeNull();
    expect(ws('quick_unlock/put', { ...put, credential_id: 'short' })).toBeNull();
    expect(ws('quick_unlock/delete', { vault_id: VAULT })).toBeNull();
  });

  it('asks the shell for WebAuthn ceremonies with exact shapes', () => {
    const create = { type: 'webauthn_create', req: 1, name: 'Personal', label: 'Laptop' };
    expect(parseFrameMessage(create)).not.toBeNull();
    expect(parseFrameMessage({ ...create, label: '' })).toBeNull();
    expect(parseFrameMessage({ ...create, password: 'x' })).toBeNull();
    const ref = { credential_id: CREDENTIAL, prf_salt: B64_32 };
    const get = { type: 'webauthn_get', req: 2, passkeys: [ref] };
    expect(parseFrameMessage(get)).not.toBeNull();
    expect(parseFrameMessage({ ...get, passkeys: [] })).toBeNull();
    expect(parseFrameMessage({ ...get, passkeys: Array(11).fill(ref) })).toBeNull();
    expect(parseFrameMessage({ ...get, passkeys: [{ ...ref, bundle: 'AAAA' }] })).toBeNull();
    expect(parseFrameMessage({ ...get, passkeys: [{ credential_id: CREDENTIAL }] })).toBeNull();
  });

  it('accepts an older server copy only for a positive revision', () => {
    const accept = { type: 'accept_revision', vault_id: VAULT, revision: 3 };
    expect(parseFrameMessage(accept)).not.toBeNull();
    expect(parseFrameMessage({ ...accept, revision: 0 })).toBeNull();
    expect(parseFrameMessage({ ...accept, vault_id: 'x' })).toBeNull();
  });

  it('passes WebAuthn results and the seen revision to the frame', () => {
    const ok = {
      type: 'webauthn_result',
      req: 1,
      ok: true,
      credential_id: CREDENTIAL,
      prf_salt: B64_32,
      prf_output: B64_32,
    };
    expect(parseShellMessage(ok)).not.toBeNull();
    expect(parseShellMessage({ ...ok, prf_output: 'A'.repeat(10) })).toBeNull();
    expect(parseShellMessage({ ...ok, extra: 1 })).toBeNull();
    expect(
      parseShellMessage({ type: 'webauthn_result', req: 1, ok: false, code: 'not_allowed' }),
    ).not.toBeNull();
    expect(
      parseShellMessage({ type: 'webauthn_result', req: 1, ok: false, code: 'x'.repeat(41) }),
    ).toBeNull();
    const blob = { type: 'blob', req: 1, ok: true, revision: 2, data: new ArrayBuffer(4) };
    expect(parseShellMessage({ ...blob, seen: 5 })).not.toBeNull();
    expect(parseShellMessage({ ...blob, seen: 0 })).toBeNull();
    expect(parseShellMessage({ ...blob, seen: '5' })).toBeNull();
  });

  it('keeps well-formed quick unlock records only', () => {
    const record = { ...put, created_at: '2026-12-03T00:00:00+00:00' };
    expect(toQuickUnlockInfo(record)).toEqual(record);
    expect(toQuickUnlockInfo({ ...record, user_id: 'u1' })).toEqual(record);
    expect(toQuickUnlockInfo({ ...record, prf_salt: 'x' })).toBeNull();
    expect(toQuickUnlockInfo({ ...record, epoch: 1.5 })).toBeNull();
    expect(toQuickUnlockInfo({ ...record, created_at: 'x'.repeat(41) })).toBeNull();
    expect(toQuickUnlockInfo([])).toBeNull();
  });
});

describe('M6 messages', () => {
  const VAULT = 'a'.repeat(32);
  const ws = (command: string, payload: Record<string, unknown>) =>
    parseFrameMessage({ type: 'ws_call', req: 9, command, payload });
  const report = {
    vault_id: VAULT,
    revision: 4,
    entries: 120,
    weak: 3,
    reused: 5,
    expired: 1,
    next_expiry: '2027-01-10T09:00:00.000Z',
  };

  it('sends only a five-digit SHA-1 prefix to the shell (HIBP k-anonymity)', () => {
    const hibp = (prefix: unknown) => parseFrameMessage({ type: 'hibp_range', req: 1, prefix });
    expect(hibp('0BEEC')).not.toBeNull();
    expect(hibp('0beec')).toBeNull();
    expect(hibp('0BEEC7')).toBeNull();
    expect(hibp('0BEE')).toBeNull();
    expect(hibp('0BEEC7B5EA3F0FDBC95D0DD47F3C5BC275DA8A33')).toBeNull();
    expect(hibp('hunter2')).toBeNull();
    expect(hibp(12345)).toBeNull();
    expect(
      parseFrameMessage({ type: 'hibp_range', req: 1, prefix: '0BEEC', password: 'x' }),
    ).toBeNull();
    expect(
      parseFrameMessage({ type: 'hibp_range', req: 1, prefix: '0BEEC', hash: 'x' }),
    ).toBeNull();
  });

  it('accepts a range body up to the size limit', () => {
    const ok = { type: 'hibp_range_result', req: 1, ok: true, body: 'A'.repeat(35) + ':1' };
    expect(parseShellMessage(ok)).not.toBeNull();
    expect(parseShellMessage({ ...ok, body: 'x'.repeat(3 * 1024 * 1024) })).toBeNull();
    expect(parseShellMessage({ ...ok, body: 5 })).toBeNull();
    expect(
      parseShellMessage({ type: 'hibp_range_result', req: 1, ok: false, code: 'rate_limited' }),
    ).not.toBeNull();
    expect(
      parseShellMessage({ type: 'hibp_range_result', req: 1, ok: false, body: 'x' }),
    ).toBeNull();
  });

  it('reports counts and the next expiry only', () => {
    expect(ws('stats/report', report)).not.toBeNull();
    expect(ws('stats/report', { ...report, next_expiry: null })).not.toBeNull();
    expect(ws('stats/report', { ...report, next_expiry: '2027-01-10' })).toBeNull();
    expect(ws('stats/report', { ...report, next_expiry: 'tomorrow' })).toBeNull();
    expect(ws('stats/report', { ...report, weak: -1 })).toBeNull();
    expect(ws('stats/report', { ...report, entries: 1.5 })).toBeNull();
    expect(ws('stats/report', { ...report, revision: 0 })).toBeNull();
    expect(ws('stats/report', { ...report, titles: ['Bank'] })).toBeNull();
    // M11: the security score, a whole number from 0 to 100, or null.
    expect(ws('stats/report', { ...report, score: 87 })).not.toBeNull();
    expect(ws('stats/report', { ...report, score: null })).not.toBeNull();
    expect(ws('stats/report', { ...report, score: 101 })).toBeNull();
    expect(ws('stats/report', { ...report, score: 50.5 })).toBeNull();
    expect(ws('stats/report', { ...report, score: '90' })).toBeNull();
    const { expired: _expired, ...missing } = report;
    expect(ws('stats/report', missing)).toBeNull();
  });

  it('lets the owner turn statistics publishing on and off', () => {
    expect(ws('vaults/update', { vault_id: VAULT, publish_stats: true })).not.toBeNull();
    expect(ws('vaults/update', { vault_id: VAULT, publish_stats: false })).not.toBeNull();
    expect(ws('vaults/update', { vault_id: VAULT, publish_stats: 'yes' })).toBeNull();
  });

  it('starts the frame in panel or card mode', () => {
    const init = {
      type: 'haskp:init',
      v: 1,
      language: 'en',
      theme: { dark: false, vars: {} },
      vaults: [],
      pending: [],
    };
    expect(isInitMessage(init)).toBe(true);
    expect(isInitMessage({ ...init, mode: 'card', vault_id: VAULT })).toBe(true);
    expect(isInitMessage({ ...init, mode: 'panel' })).toBe(true);
    expect(isInitMessage({ ...init, mode: 'editor' })).toBe(false);
    expect(isInitMessage({ ...init, mode: 'card', vault_id: '../x' })).toBe(false);
  });
});

describe('M9 messages', () => {
  const SHARED = 'c'.repeat(32);
  const OWNER = '1'.repeat(32);
  const MEMBER = '2'.repeat(32);
  const KEY_ID = '0123456789abcdef';
  const PUBLIC = 'P'.repeat(43);
  const envelope = {
    key_id: KEY_ID,
    sender_key_id: 'fedcba9876543210',
    sender_public_key: 'S'.repeat(43),
    epoch: 2,
    enc: 'E'.repeat(43),
    ct: 'C'.repeat(64),
  };
  const ws = (command: string, payload: Record<string, unknown>) =>
    parseFrameMessage({ type: 'ws_call', req: 11, command, payload });

  it('registers only the public half of a sharing key', () => {
    const set = { key_id: KEY_ID, public_key: PUBLIC, vault_id: VAULT };
    expect(ws('sharing/identity/set', set)).not.toBeNull();
    expect(ws('sharing/identity/set', { ...set, replace: true })).not.toBeNull();
    // The private half never leaves the vault (I1).
    expect(ws('sharing/identity/set', { ...set, private_key: PUBLIC })).toBeNull();
    expect(ws('sharing/identity/set', { ...set, public_key: 'P'.repeat(44) })).toBeNull();
    expect(ws('sharing/identity/set', { ...set, public_key: '+'.repeat(43) })).toBeNull();
    expect(ws('sharing/identity/set', { ...set, key_id: KEY_ID.toUpperCase() })).toBeNull();
    expect(ws('sharing/identity/set', { ...set, vault_id: '../x' })).toBeNull();
    expect(ws('sharing/identity/set', { ...set, replace: 'yes' })).toBeNull();
    const { vault_id: _vault, ...noVault } = set;
    expect(ws('sharing/identity/set', noVault)).toBeNull();
    for (const command of [
      'sharing/identity/get',
      'sharing/identity/delete',
      'sharing/directory',
    ]) {
      expect(ws(command, {}), command).not.toBeNull();
      expect(ws(command, { user_id: MEMBER }), command).toBeNull();
    }
  });

  it('adds and removes members with exact payloads', () => {
    expect(ws('vaults/members/list', { vault_id: SHARED })).not.toBeNull();
    expect(ws('vaults/members/list', {})).toBeNull();
    const add = { vault_id: SHARED, user_id: MEMBER, envelope };
    expect(ws('vaults/members/add', add)).not.toBeNull();
    // The member's copy of the key is sealed: no plain key, nothing beside the envelope.
    expect(ws('vaults/members/add', { ...add, vault_key: 'K'.repeat(43) })).toBeNull();
    for (const bad of [
      { ...envelope, key: 'K'.repeat(43) },
      { ...envelope, ct: 'C'.repeat(63) },
      { ...envelope, enc: 'E'.repeat(42) },
      { ...envelope, sender_key_id: 'x' },
      { ...envelope, epoch: -1 },
      { ...envelope, epoch: 2 ** 32 },
      { ...envelope, epoch: 1.5 },
      null,
    ]) {
      expect(ws('vaults/members/add', { ...add, envelope: bad }), JSON.stringify(bad)).toBeNull();
    }
    expect(ws('vaults/members/add', { ...add, user_id: 'alice' })).toBeNull();
    const { envelope: _envelope, ...noEnvelope } = add;
    expect(ws('vaults/members/add', noEnvelope)).toBeNull();
    expect(ws('vaults/members/remove', { vault_id: SHARED, user_id: MEMBER })).not.toBeNull();
    expect(ws('vaults/members/remove', { vault_id: SHARED, user_id: MEMBER, envelope })).toBeNull();
    expect(ws('vaults/members/remove', { vault_id: SHARED })).toBeNull();
  });

  it('sends envelopes only with the new key they seal', () => {
    const upload = {
      type: 'upload',
      req: 1,
      vault_id: SHARED,
      if_match: 3,
      last_synced_at: 1,
      data: new ArrayBuffer(8),
    };
    const envelopes = { [OWNER]: envelope, [MEMBER]: { ...envelope, key_id: 'abcdefabcdefabcd' } };
    expect(parseFrameMessage({ ...upload, credentials_changed: true, envelopes })).not.toBeNull();
    expect(parseFrameMessage({ ...upload, envelopes })).toBeNull();
    expect(parseFrameMessage({ ...upload, credentials_changed: false, envelopes })).toBeNull();
    expect(parseFrameMessage({ ...upload, credentials_changed: true, envelopes: {} })).toBeNull();
    expect(
      parseFrameMessage({ ...upload, credentials_changed: true, envelopes: { alice: envelope } }),
    ).toBeNull();
    const twelve = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [i.toString(16).padStart(32, '0'), envelope]),
    );
    expect(
      parseFrameMessage({ ...upload, credentials_changed: true, envelopes: twelve }),
    ).toBeNull();
  });

  it('creates a shared vault with its id and the owner envelope, both or neither', () => {
    const create = { type: 'create_vault', req: 2, label: 'Family', data: new ArrayBuffer(8) };
    const envelopes = { [OWNER]: envelope };
    expect(parseFrameMessage(create)).not.toBeNull();
    expect(parseFrameMessage({ ...create, vault_id: SHARED, envelopes })).not.toBeNull();
    expect(parseFrameMessage({ ...create, vault_id: SHARED })).toBeNull();
    expect(parseFrameMessage({ ...create, envelopes })).toBeNull();
    expect(parseFrameMessage({ ...create, vault_id: 'C'.repeat(32), envelopes })).toBeNull();
  });

  it("reads the viewer's share, sharing key and directory entries field by field", () => {
    expect(toShareInfo({ role: 'member', envelope, rotation_needed: false })).toEqual({
      role: 'member',
      envelope,
      rotation_needed: false,
    });
    expect(toShareInfo({ role: 'owner', envelope: null, rotation_needed: true })).toEqual({
      role: 'owner',
      envelope: null,
      rotation_needed: true,
    });
    // A damaged envelope is dropped: the vault waits until the owner seals it again.
    expect(toShareInfo({ role: 'member', envelope: { ...envelope, ct: 'x' } })).toEqual({
      role: 'member',
      envelope: null,
      rotation_needed: false,
    });
    expect(toShareInfo({ role: 'admin', envelope })).toBeNull();
    expect(toShareInfo(null)).toBeNull();
    expect(toShareInfo('member')).toBeNull();

    const identity = {
      key_id: KEY_ID,
      public_key: PUBLIC,
      vault_id: VAULT,
      created_at: '2026-12-05T00:00:00+00:00',
    };
    expect(toIdentityInfo({ ...identity, private_key: PUBLIC })).toEqual(identity);
    expect(toIdentityInfo({ ...identity, key_id: 'nope' })).toBeNull();
    expect(toIdentityInfo({ ...identity, public_key: 'P'.repeat(42) })).toBeNull();
    expect(toIdentityInfo({ ...identity, created_at: 'x'.repeat(41) })).toBeNull();
    expect(toIdentityInfo(null)).toBeNull();

    const person = { user_id: MEMBER, name: 'Bob', key_id: KEY_ID, public_key: PUBLIC };
    expect(toDirectoryUser({ ...person, is_admin: true })).toEqual(person);
    expect(toDirectoryUser({ ...person, name: 'x'.repeat(500) })?.name).toHaveLength(100);
    expect(toDirectoryUser({ ...person, name: 5 })?.name).toBe('');
    expect(toDirectoryUser({ ...person, user_id: 'bob' })).toBeNull();
    expect(toDirectoryUser({ user_id: MEMBER, name: 'Bob', key_id: KEY_ID })).toBeNull();
  });

  it('reads the members of a shared vault', () => {
    const owner = {
      user_id: OWNER,
      name: 'Alice',
      key_id: KEY_ID,
      sealed_at: '2026-12-05T00:00:00+00:00',
      identity: { key_id: KEY_ID, public_key: PUBLIC },
    };
    const waiting = { user_id: MEMBER, name: 'Bob', key_id: null, sealed_at: null, identity: null };
    const list = {
      vault_id: SHARED,
      owner,
      members: [waiting, { user_id: 'not-a-user' }],
      credentials_epoch: 3,
      rotation_needed: true,
      max_members: 10,
    };
    expect(toMembersView(list)).toEqual({ ...list, members: [waiting] });
    // A damaged current key reads as none, so the owner is never offered to seal to it.
    const damaged = { ...owner, identity: { key_id: KEY_ID, public_key: 'short' } };
    expect(toMembersView({ ...list, owner: damaged })?.owner.identity).toBeNull();
    expect(toMembersView({ ...list, max_members: 1000 })?.max_members).toBe(10);
    expect(toMembersView({ ...list, credentials_epoch: -1 })?.credentials_epoch).toBe(0);
    const { owner: _owner, ...noOwner } = list;
    expect(toMembersView(noOwner)).toBeNull();
    expect(toMembersView({ ...list, members: 'everyone' })).toBeNull();
    expect(toMembersView({ ...list, vault_id: '../x' })).toBeNull();
  });

  it("keeps the owner, the members and the viewer's share in vault metadata", () => {
    const shared = toVaultMeta({
      ...meta,
      vault_id: SHARED,
      owner_user_id: OWNER,
      members: [MEMBER, 'Bob'],
      share: { role: 'member', envelope },
    });
    expect(shared).toMatchObject({
      owner_user_id: OWNER,
      members: [MEMBER],
      share: { role: 'member', envelope, rotation_needed: false },
    });
    expect(toVaultMeta(meta)).toMatchObject({ members: [], share: null });
    expect(toVaultMeta(meta)).not.toHaveProperty('owner_user_id');
    expect(toVaultMeta({ ...meta, members: 'everyone' })).toMatchObject({ members: [] });
  });

  it('passes sharing events and the user to the frame', () => {
    const event = (data: Record<string, unknown>) => parseShellMessage({ type: 'event', data });
    expect(event({ event: 'vault_added', vault_id: SHARED })).not.toBeNull();
    expect(event({ event: 'vault_added', vault_id: 'x' })).toBeNull();
    expect(
      event({ event: 'vault_updated', vault_id: SHARED, revision: 2, meta_only: true }),
    ).not.toBeNull();
    expect(
      event({ event: 'vault_updated', vault_id: SHARED, revision: 2, meta_only: false }),
    ).toBeNull();
    const init = {
      type: 'haskp:init',
      v: 1,
      language: 'en',
      theme: { dark: false, vars: {} },
      vaults: [],
      pending: [],
    };
    expect(isInitMessage({ ...init, user_id: OWNER })).toBe(true);
    expect(isInitMessage({ ...init, user_id: 'alice' })).toBe(false);
    expect(isUserId(OWNER)).toBe(true);
    expect(isUserId('A'.repeat(32))).toBe(false);
    expect(isUserId('1'.repeat(31))).toBe(false);
  });
});
