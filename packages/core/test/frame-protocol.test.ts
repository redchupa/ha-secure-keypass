/** Message validation on both sides of the shell ↔ frame boundary (I2). */
import { describe, expect, it } from 'vitest';
import {
  isInitMessage,
  isSafeColor,
  parseFrameMessage,
  parseShellMessage,
  toDeviceInfo,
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
    expect(toVaultMeta({ ...meta, owner_user_id: 'u1', sha256: 'abc' })).toEqual(meta);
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
