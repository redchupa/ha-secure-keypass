/**
 * Message schema fuzzing for the shell ↔ frame boundary (M5, PLAN.md §6, I2).
 *
 * Every parser and record converter gets thousands of seeded random and
 * mutated messages:
 *
 * - it never throws, and returns null or a plain object;
 * - a prototype key name (`constructor`, `__proto__`, …) is never a message type;
 * - pass-through parsers refuse an unknown extra field or a missing required
 *   one and otherwise return exactly what they were given;
 * - converters rebuild records from known fields only, so an extra field
 *   never reaches the frame.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PREFS,
  FRAME_TO_SHELL,
  FRAME_WS_COMMANDS,
  isInitMessage,
  isReadyMessage,
  parseFrameMessage,
  parseShellMessage,
  PROTOCOL_VERSION,
  SHELL_TO_FRAME,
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
import {
  keysOf,
  mutate,
  PROTOTYPE_KEYS,
  randomObject,
  randomValue,
  rng,
  setOwn,
} from './support/fuzz';

const ROUNDS = 2000;
const VAULT = 'a'.repeat(32);
const DEVICE = 'b'.repeat(32);
const CREDENTIAL = 'Q'.repeat(22);
const B64_32 = 'A'.repeat(43) + '=';
const TIME = '2026-12-03T00:00:00+00:00';
const USER = '1'.repeat(32);
const KEY_ID = '0123456789abcdef';
const PUBLIC_KEY = 'P'.repeat(43);
const ENVELOPE = {
  key_id: KEY_ID,
  sender_key_id: 'fedcba9876543210',
  sender_public_key: 'S'.repeat(43),
  epoch: 1,
  enc: 'E'.repeat(43),
  ct: 'C'.repeat(64),
};

const KDBX = {
  version: '4.0',
  cipher: 'chacha20',
  kdf: 'argon2id',
  kdf_memory: 67108864,
  kdf_iterations: 3,
  kdf_parallelism: 2,
};
const META = {
  vault_id: VAULT,
  label: 'Personal',
  revision: 3,
  size: 1000,
  created_at: TIME,
  updated_at: TIME,
  kdbx: KDBX,
};

/** One sample per frame → shell type, required fields only. */
const FRAME_SAMPLES: Record<string, unknown>[] = [
  { type: 'request_blob', req: 1, vault_id: VAULT },
  {
    type: 'upload',
    req: 2,
    vault_id: VAULT,
    if_match: 3,
    last_synced_at: 1,
    data: new ArrayBuffer(8),
  },
  { type: 'request_backup', req: 3, vault_id: VAULT, revision: 2 },
  { type: 'create_vault', req: 4, label: 'Mine', data: new ArrayBuffer(8) },
  { type: 'ws_call', req: 5, command: 'vaults/backups', payload: { vault_id: VAULT } },
  { type: 'open_url', url: 'https://example.com/login' },
  { type: 'stash_clear', vault_id: VAULT },
  { type: 'webauthn_create', req: 6, name: 'Personal', label: 'Laptop' },
  {
    type: 'webauthn_get',
    req: 7,
    passkeys: [{ credential_id: CREDENTIAL, prf_salt: B64_32 }],
  },
  { type: 'accept_revision', vault_id: VAULT, revision: 2 },
  { type: 'hibp_range', req: 8, prefix: '0BEEC' },
  { type: 'focus_check' },
  { type: 'pong' },
];

/** One payload per allowlisted WebSocket command, required fields only. */
const WS_SAMPLES: Record<string, Record<string, unknown>> = {
  'vaults/list': {},
  'vaults/update': { vault_id: VAULT },
  'vaults/backups': { vault_id: VAULT },
  'vaults/restore_backup': { vault_id: VAULT, revision: 2, base_revision: 5 },
  'prefs/get': {},
  'prefs/set': { prefs: {} },
  lock_all: {},
  'devices/list': {},
  'devices/rename': { device_id: DEVICE, name: 'Laptop' },
  'devices/revoke': { device_id: DEVICE },
  'quick_unlock/list': {},
  'quick_unlock/put': {
    vault_id: VAULT,
    credential_id: CREDENTIAL,
    label: 'Laptop',
    prf_salt: B64_32,
    epoch: 1,
    bundle: 'AAAA',
  },
  'quick_unlock/delete': { vault_id: VAULT, credential_id: CREDENTIAL },
  'stats/report': {
    vault_id: VAULT,
    revision: 3,
    entries: 10,
    weak: 1,
    reused: 2,
    expired: 0,
    next_expiry: null,
  },
  // M9: sharing keys (public halves only), the directory and members.
  'sharing/identity/get': {},
  'sharing/identity/set': { key_id: KEY_ID, public_key: PUBLIC_KEY, vault_id: VAULT },
  'sharing/identity/delete': {},
  'sharing/directory': {},
  'vaults/members/list': { vault_id: VAULT },
  'vaults/members/add': { vault_id: VAULT, user_id: USER, envelope: ENVELOPE },
  'vaults/members/remove': { vault_id: VAULT, user_id: USER },
};

/** One sample per shell → frame type (and per ok/error branch). */
const SHELL_SAMPLES: Record<string, unknown>[] = [
  { type: 'blob', req: 1, ok: true, revision: 2, data: new ArrayBuffer(4) },
  { type: 'blob', req: 1, ok: false, status: 404, code: 'not_found' },
  { type: 'upload_result', req: 2, ok: true, vault: META },
  { type: 'upload_result', req: 2, ok: false, status: 412, code: 'revision_conflict' },
  { type: 'ws_result', req: 3, ok: true, result: { vaults: [] } },
  { type: 'ws_result', req: 3, ok: false, code: 'unauthorized' },
  { type: 'event', data: { event: 'lock_requested' } },
  { type: 'theme_changed', theme: { dark: true, vars: { '--primary-color': '#03a9f4' } } },
  { type: 'language_changed', language: 'ko' },
  {
    type: 'webauthn_result',
    req: 4,
    ok: true,
    credential_id: CREDENTIAL,
    prf_salt: B64_32,
    prf_output: B64_32,
  },
  { type: 'webauthn_result', req: 4, ok: false, code: 'not_allowed' },
  {
    type: 'hibp_range_result',
    req: 5,
    ok: true,
    body: `${'7B5EA3F0FDBC95D0DD47F3C5BC275DA8A33'}:9`,
  },
  { type: 'hibp_range_result', req: 5, ok: false, code: 'network' },
  { type: 'window_active', active: false },
  { type: 'ping' },
];

const INIT = {
  type: 'haskp:init',
  v: PROTOCOL_VERSION,
  language: 'en',
  theme: { dark: false, vars: {} },
  vaults: [META],
  pending: [],
};

interface Parser {
  name: string;
  parse: (message: unknown) => unknown;
  samples: Record<string, unknown>[];
  /** The field that names the message, if any. */
  nameField?: 'type';
  /** Converters rebuild the record from known fields instead of passing it through. */
  rebuilds?: boolean;
}

const asParser =
  (check: (value: unknown) => boolean) =>
  (value: unknown): unknown =>
    check(value) ? value : null;

const PARSERS: Parser[] = [
  {
    name: 'parseFrameMessage',
    parse: parseFrameMessage,
    samples: FRAME_SAMPLES,
    nameField: 'type',
  },
  {
    name: 'parseShellMessage',
    parse: parseShellMessage,
    samples: SHELL_SAMPLES,
    nameField: 'type',
  },
  { name: 'isInitMessage', parse: asParser(isInitMessage), samples: [INIT] },
  {
    name: 'isReadyMessage',
    parse: asParser(isReadyMessage),
    samples: [{ type: 'haskp:ready', v: PROTOCOL_VERSION }],
  },
  { name: 'toVaultMeta', parse: toVaultMeta, samples: [META], rebuilds: true },
  {
    name: 'toBackupInfo',
    parse: toBackupInfo,
    samples: [{ revision: 3, size: 1200, created_at: TIME }],
    rebuilds: true,
  },
  {
    name: 'toDeviceInfo',
    parse: toDeviceInfo,
    samples: [
      {
        device_id: DEVICE,
        name: 'Chrome',
        client: 'extension',
        client_version: '0.1.0',
        created_at: TIME,
        last_used_at: null,
        current: false,
      },
    ],
    rebuilds: true,
  },
  {
    name: 'toQuickUnlockInfo',
    parse: toQuickUnlockInfo,
    samples: [{ ...WS_SAMPLES['quick_unlock/put'], created_at: TIME }],
    rebuilds: true,
  },
  {
    name: 'toPrefs',
    parse: toPrefs,
    samples: [
      {
        language: DEFAULT_PREFS.language,
        auto_lock_minutes: 5,
        lock_on_hidden_minutes: -1,
        clipboard_clear_seconds: 30,
      },
    ],
    rebuilds: true,
  },
  // M9 records, required fields only (the converters fill in the rest).
  { name: 'toShareInfo', parse: toShareInfo, samples: [{ role: 'member' }], rebuilds: true },
  {
    name: 'toIdentityInfo',
    parse: toIdentityInfo,
    samples: [{ key_id: KEY_ID, public_key: PUBLIC_KEY, vault_id: VAULT, created_at: TIME }],
    rebuilds: true,
  },
  {
    name: 'toDirectoryUser',
    parse: toDirectoryUser,
    samples: [{ user_id: USER, key_id: KEY_ID, public_key: PUBLIC_KEY }],
    rebuilds: true,
  },
  {
    name: 'toMembersView',
    parse: toMembersView,
    samples: [{ vault_id: VAULT, owner: { user_id: USER }, members: [] }],
    rebuilds: true,
  },
];

/** Keys a rebuilt record may have: the samples' own, plus defaults the converter fills in. */
function allowedKeys(parser: Parser): Set<string> {
  const keys = new Set(parser.samples.flatMap((sample) => Object.keys(sample)));
  const defaults: Record<string, string[]> = {
    toVaultMeta: [
      'color',
      'icon',
      'credentials_epoch',
      'publish_stats',
      'owner_user_id',
      'members',
      'share',
    ],
    toShareInfo: ['envelope', 'rotation_needed'],
    toDirectoryUser: ['name'],
    toMembersView: ['credentials_epoch', 'rotation_needed', 'max_members'],
  };
  (defaults[parser.name] ?? []).forEach((k) => keys.add(k));
  if (parser.name === 'toPrefs') Object.keys(DEFAULT_PREFS).forEach((k) => keys.add(k));
  return keys;
}

describe('shell ↔ frame schema fuzzing (M5)', () => {
  it('has a sample for every message type and WebSocket command', () => {
    expect(new Set(FRAME_SAMPLES.map((sample) => sample.type))).toEqual(new Set(FRAME_TO_SHELL));
    expect(new Set(SHELL_SAMPLES.map((sample) => sample.type))).toEqual(new Set(SHELL_TO_FRAME));
    expect(new Set(Object.keys(WS_SAMPLES))).toEqual(new Set(FRAME_WS_COMMANDS));
  });

  it.each(PARSERS)('$name accepts its valid samples', ({ parse, samples }) => {
    for (const sample of samples) expect(parse(sample), JSON.stringify(sample)).not.toBeNull();
  });

  it.each(PARSERS.filter((parser) => parser.nameField))(
    '$name never treats a prototype key as a message type',
    ({ parse, samples }) => {
      for (const sample of samples) {
        for (const name of PROTOTYPE_KEYS) {
          const copy = structuredClone(sample);
          setOwn(copy, 'type', name);
          expect(parse(copy), `type=${name}`).toBeNull();
        }
      }
    },
  );

  it.each(PARSERS)('$name survives random messages', ({ name, parse, samples }) => {
    const keys = [...keysOf(samples), 'type', 'ok', 'req', 'data', 'payload', 'command'];
    const random = rng(0xc0ffee + name.length);
    for (let round = 0; round < ROUNDS; round++) {
      const message =
        round % 3 === 0
          ? randomValue(random, keys)
          : {
              ...randomObject(random, keys),
              ...(round % 3 === 1 ? { type: (samples[round % samples.length] ?? {}).type } : {}),
            };
      let result: unknown;
      expect(() => (result = parse(message)), `round ${round}`).not.toThrow();
      expect(result === null || (typeof result === 'object' && !Array.isArray(result))).toBe(true);
    }
  });

  it.each(PARSERS)('$name refuses mutated messages with an extra or missing field', (parser) => {
    const { name, parse, samples, rebuilds } = parser;
    const keys = keysOf(samples);
    const allowed = allowedKeys(parser);
    const random = rng(0xbeef + name.length);
    for (let round = 0; round < ROUNDS; round++) {
      const sample = samples[round % samples.length]!;
      const mutation = mutate(random, sample, keys);
      let result: unknown;
      expect(() => (result = parse(mutation.value)), `round ${round}`).not.toThrow();
      if (mutation.kind === 'drop') expect(result, `drop ${mutation.key}`).toBeNull();
      if (mutation.kind === 'extra' && !rebuilds) {
        expect(result, `extra ${mutation.key} in round ${round}`).toBeNull();
      }
      if (result === null) continue;
      if (rebuilds) {
        // Rebuilt from known fields only: nothing unknown reaches the frame.
        for (const key of Object.keys(result as object)) expect(allowed).toContain(key);
      } else {
        // Passed through unchanged: nothing added, nothing coerced.
        expect(result).toBe(mutation.value);
      }
    }
  });

  it('refuses mutated WebSocket payloads with an extra or missing field', () => {
    const keys = keysOf(Object.values(WS_SAMPLES));
    const random = rng(0x5eed);
    for (const [command, payload] of Object.entries(WS_SAMPLES)) {
      for (let round = 0; round < 300; round++) {
        const mutation = mutate(random, payload, keys);
        const message = { type: 'ws_call', req: 1, command, payload: mutation.value };
        let result: unknown;
        expect(() => (result = parseFrameMessage(message)), `${command} ${round}`).not.toThrow();
        if (mutation.kind === 'extra') {
          expect(result, `${command}: extra ${mutation.key}`).toBeNull();
        }
        if (mutation.kind === 'drop') expect(result, `${command}: drop ${mutation.key}`).toBeNull();
        if (result !== null) expect(result).toBe(message);
      }
    }
  });
});
