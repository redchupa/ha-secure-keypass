/**
 * Shell ↔ frame protocol (PLAN.md §4.7, docs/PROTOCOL.md).
 *
 * 1. The frame posts `haskp:ready` to its parent window.
 * 2. The shell checks the source and the opaque origin, then answers once with
 *    `haskp:init` and a MessagePort. Everything after that uses the port.
 *
 * Both sides validate every message against the schemas below and drop the
 * rest (invariant I2):
 * - frame → shell carries ciphertext, ids, revisions, allowlisted WebSocket
 *   calls and preferences, never plaintext vault data. The one deliberate
 *   exception is `open_url`, sent only when the user clicks an entry's link.
 * - shell → frame carries server data and events. No shell message can make
 *   the frame reveal, copy or export a secret; those start from user input in
 *   the frame.
 */
export const PROTOCOL_VERSION = 1;

const VAULT_ID = /^[0-9a-f]{32}$/;
const DEVICE_ID = /^[0-9a-f]{32}$/;
const MAX_LABEL = 100;
const MAX_DEVICE_NAME = 64;
const MAX_URL = 2048;
const MAX_LANGUAGE = 35;

// ------------------------------------------------------------------- shared

export interface KdbxInfo {
  version: string;
  cipher: string;
  kdf: string;
  kdf_memory: number | null;
  kdf_iterations: number | null;
  kdf_parallelism: number | null;
}

/** Server metadata of one vault (no secrets). */
export interface VaultMeta {
  vault_id: string;
  label: string;
  revision: number;
  size: number;
  created_at: string;
  updated_at: string;
  kdbx: KdbxInfo;
}

/** Ciphertext the shell kept because an upload could not reach the server. */
export interface PendingStash {
  vault_id: string;
  base_revision: number;
  last_synced_at: number;
  stashed_at: number;
  data: ArrayBuffer;
}

export interface ThemeInfo {
  dark: boolean;
  /** Allowlisted CSS custom properties with validated color values. */
  vars: Record<string, string>;
}

export interface Prefs {
  language: string;
  auto_lock_minutes: number;
  lock_on_hidden_minutes: number;
  clipboard_clear_seconds: number;
}

export const DEFAULT_PREFS: Readonly<Prefs> = Object.freeze({
  language: 'auto',
  auto_lock_minutes: 15,
  lock_on_hidden_minutes: 5,
  clipboard_clear_seconds: 10,
});

/** Theme variables the shell may forward. */
export const THEME_VARS = [
  '--primary-color',
  '--accent-color',
  '--primary-text-color',
  '--secondary-text-color',
  '--text-primary-color',
  '--disabled-text-color',
  '--divider-color',
  '--error-color',
  '--warning-color',
  '--success-color',
  '--card-background-color',
  '--primary-background-color',
  '--secondary-background-color',
] as const;

const COLOR_VALUE =
  /^(#[0-9a-f]{3,8}|rgba?\(\s*[\d.\s,%/]+\)|hsla?\(\s*[\d.\s,%/deg]+\)|[a-z]{3,20})$/i;

export function isSafeColor(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length <= 64 && COLOR_VALUE.test(trimmed) && !/url|expression/i.test(trimmed);
}

// ------------------------------------------------------------- handshake

export interface ReadyMessage {
  type: 'haskp:ready';
  v: typeof PROTOCOL_VERSION;
}

export interface InitMessage {
  type: 'haskp:init';
  v: typeof PROTOCOL_VERSION;
  language: string;
  theme: ThemeInfo;
  vaults: VaultMeta[];
  pending: PendingStash[];
}

// ------------------------------------------------------- frame → shell

/** WebSocket commands the frame may ask the shell to run. */
export const FRAME_WS_COMMANDS = [
  'vaults/list',
  'vaults/update',
  'prefs/get',
  'prefs/set',
  'lock_all',
  'devices/list',
  'devices/rename',
  'devices/revoke',
] as const;
export type FrameWsCommand = (typeof FRAME_WS_COMMANDS)[number];

export type FrameToShell =
  | { type: 'request_blob'; req: number; vault_id: string }
  | {
      type: 'upload';
      req: number;
      vault_id: string;
      if_match: number;
      last_synced_at: number;
      data: ArrayBuffer;
    }
  | { type: 'create_vault'; req: number; label: string; data: ArrayBuffer }
  | { type: 'ws_call'; req: number; command: FrameWsCommand; payload: Record<string, unknown> }
  | { type: 'open_url'; url: string }
  | { type: 'stash_clear'; vault_id: string }
  | { type: 'pong' };

export type FrameToShellType = FrameToShell['type'];
export const FRAME_TO_SHELL: readonly FrameToShellType[] = [
  'request_blob',
  'upload',
  'create_vault',
  'ws_call',
  'open_url',
  'stash_clear',
  'pong',
];

// ------------------------------------------------------- shell → frame

export type ServerEvent =
  | { event: 'vault_updated'; vault_id: string; revision: number }
  | { event: 'vault_deleted'; vault_id: string }
  | { event: 'lock_requested' }
  | { event: 'prefs_updated'; prefs: Prefs };

export type ShellToFrame =
  | { type: 'blob'; req: number; ok: true; revision: number; data: ArrayBuffer }
  | { type: 'blob'; req: number; ok: false; status: number; code: string }
  | { type: 'upload_result'; req: number; ok: true; vault: VaultMeta }
  | {
      type: 'upload_result';
      req: number;
      ok: false;
      status: number;
      code: string;
      current_revision?: number;
      stashed?: boolean;
    }
  | { type: 'ws_result'; req: number; ok: true; result: unknown }
  | { type: 'ws_result'; req: number; ok: false; code: string }
  | { type: 'event'; data: ServerEvent }
  | { type: 'theme_changed'; theme: ThemeInfo }
  | { type: 'language_changed'; language: string }
  | { type: 'ping' };

export type ShellToFrameType = ShellToFrame['type'];
export const SHELL_TO_FRAME: readonly ShellToFrameType[] = [
  'blob',
  'upload_result',
  'ws_result',
  'event',
  'theme_changed',
  'language_changed',
  'ping',
];

// ------------------------------------------------------------ validators

type Shape = Record<string, (value: unknown) => boolean>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isInt = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;
const isPositiveInt = (value: unknown): boolean => isInt(value) && (value as number) >= 1;
const isTime = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value);
const isVaultId = (value: unknown): boolean => typeof value === 'string' && VAULT_ID.test(value);
const isBuffer = (value: unknown): boolean => value instanceof ArrayBuffer;
const isBool = (value: unknown): boolean => typeof value === 'boolean';
const isString = (max: number) => (value: unknown) =>
  typeof value === 'string' && value.length <= max;
const isLabel = (value: unknown): boolean =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_LABEL;
const isDeviceId = (value: unknown): boolean => typeof value === 'string' && DEVICE_ID.test(value);
const isDeviceName = (value: unknown): boolean =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_DEVICE_NAME;
const isLanguage = (value: unknown): boolean =>
  typeof value === 'string' && /^(auto|[a-z]{2,3}(-[a-z0-9]{2,8})*)$/i.test(value);

export function isHttpUrlString(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > MAX_URL) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

/** Exactly the listed keys (optional ones may be missing), each value valid. */
function matches(value: unknown, required: Shape, optional: Shape = {}): boolean {
  if (!isObject(value)) return false;
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(required, key) && !Object.hasOwn(optional, key)) return false;
  }
  for (const [key, check] of Object.entries(required)) {
    if (!Object.hasOwn(value, key) || !check(value[key])) return false;
  }
  for (const [key, check] of Object.entries(optional)) {
    if (Object.hasOwn(value, key) && !check(value[key])) return false;
  }
  return true;
}

const PREFS_SHAPE: Shape = {
  language: isLanguage,
  auto_lock_minutes: (v) => isInt(v) && (v as number) >= 1 && (v as number) <= 240,
  lock_on_hidden_minutes: (v) =>
    Number.isSafeInteger(v) && (v as number) >= -1 && (v as number) <= 120,
  clipboard_clear_seconds: (v) => isInt(v) && (v as number) <= 600,
};

export function isPrefs(value: unknown): value is Prefs {
  return matches(value, PREFS_SHAPE);
}

const WS_PAYLOADS: Record<FrameWsCommand, (payload: unknown) => boolean> = {
  'vaults/list': (p) => matches(p, {}),
  'vaults/update': (p) => matches(p, { vault_id: isVaultId }, { label: isLabel }),
  'prefs/get': (p) => matches(p, {}),
  'prefs/set': (p) => matches(p, { prefs: (prefs) => matches(prefs, {}, PREFS_SHAPE) }),
  lock_all: (p) => matches(p, {}),
  'devices/list': (p) => matches(p, {}),
  'devices/rename': (p) => matches(p, { device_id: isDeviceId, name: isDeviceName }),
  'devices/revoke': (p) => matches(p, { device_id: isDeviceId }),
};

const FRAME_SHAPES: Record<FrameToShellType, (message: unknown) => boolean> = {
  request_blob: (m) => matches(m, { type: isString(20), req: isInt, vault_id: isVaultId }),
  upload: (m) =>
    matches(m, {
      type: isString(20),
      req: isInt,
      vault_id: isVaultId,
      if_match: isPositiveInt,
      last_synced_at: isTime,
      data: isBuffer,
    }),
  create_vault: (m) =>
    matches(m, { type: isString(20), req: isInt, label: isLabel, data: isBuffer }),
  ws_call: (m) =>
    matches(m, {
      type: isString(20),
      req: isInt,
      command: (c) => (FRAME_WS_COMMANDS as readonly unknown[]).includes(c),
      payload: isObject,
    }) &&
    WS_PAYLOADS[(m as { command: FrameWsCommand }).command]((m as { payload: unknown }).payload),
  open_url: (m) => matches(m, { type: isString(20), url: isHttpUrlString }),
  stash_clear: (m) => matches(m, { type: isString(20), vault_id: isVaultId }),
  pong: (m) => matches(m, { type: isString(20) }),
};

/** Shell side: returns the message if it is an allowed, well-formed frame message. */
export function parseFrameMessage(data: unknown): FrameToShell | null {
  if (!isObject(data) || typeof data.type !== 'string') return null;
  const check = FRAME_SHAPES[data.type as FrameToShellType] as
    ((message: unknown) => boolean) | undefined;
  return check?.(data) ? (data as FrameToShell) : null;
}

const KDBX_SHAPE: Shape = {
  version: isString(10),
  cipher: isString(20),
  kdf: isString(20),
  kdf_memory: (v) => v === null || isInt(v),
  kdf_iterations: (v) => v === null || isInt(v),
  kdf_parallelism: (v) => v === null || isInt(v),
};

export function isVaultMeta(value: unknown): value is VaultMeta {
  if (!isObject(value)) return false;
  return (
    isVaultId(value.vault_id) &&
    typeof value.label === 'string' &&
    value.label.length <= MAX_LABEL &&
    isPositiveInt(value.revision) &&
    isInt(value.size) &&
    typeof value.created_at === 'string' &&
    typeof value.updated_at === 'string' &&
    matches(value.kdbx, KDBX_SHAPE)
  );
}

/** Keeps only the metadata fields the frame needs (servers may add more). */
export function toVaultMeta(value: unknown): VaultMeta | null {
  if (!isVaultMeta(value)) return null;
  const { vault_id, label, revision, size, created_at, updated_at, kdbx } = value;
  return { vault_id, label, revision, size, created_at, updated_at, kdbx };
}

/** A connected browser as listed by `devices/list` (no tokens). */
export interface DeviceInfo {
  device_id: string;
  name: string;
  client: string;
  client_version: string | null;
  created_at: string;
  last_used_at: string | null;
  current: boolean;
}

const isOptionalString = (max: number) => (value: unknown) =>
  value === null || (typeof value === 'string' && value.length <= max);

/** Keeps only well-formed device records with the fields the frame shows. */
export function toDeviceInfo(value: unknown): DeviceInfo | null {
  if (!isObject(value)) return null;
  const { device_id, name, client, client_version, created_at, last_used_at, current } = value;
  if (
    !isDeviceId(device_id) ||
    typeof name !== 'string' ||
    name.length > MAX_DEVICE_NAME ||
    typeof client !== 'string' ||
    client.length > 20 ||
    !isOptionalString(32)(client_version) ||
    typeof created_at !== 'string' ||
    created_at.length > 40 ||
    !isOptionalString(40)(last_used_at) ||
    typeof current !== 'boolean'
  ) {
    return null;
  }
  return {
    device_id: device_id as string,
    name,
    client,
    client_version: client_version as string | null,
    created_at,
    last_used_at: last_used_at as string | null,
    current,
  };
}

export function isThemeInfo(value: unknown): value is ThemeInfo {
  if (!matches(value, { dark: isBool, vars: isObject })) return false;
  const vars = (value as ThemeInfo).vars;
  return Object.entries(vars).every(
    ([name, color]) =>
      (THEME_VARS as readonly string[]).includes(name) &&
      typeof color === 'string' &&
      isSafeColor(color),
  );
}

const isPending = (value: unknown): boolean =>
  matches(value, {
    vault_id: isVaultId,
    base_revision: isPositiveInt,
    last_synced_at: isTime,
    stashed_at: isTime,
    data: isBuffer,
  });

function isServerEvent(value: unknown): value is ServerEvent {
  if (!isObject(value)) return false;
  switch (value.event) {
    case 'vault_updated':
      return isVaultId(value.vault_id) && isPositiveInt(value.revision);
    case 'vault_deleted':
      return isVaultId(value.vault_id);
    case 'lock_requested':
      return true;
    case 'prefs_updated':
      return isPrefs(value.prefs);
    default:
      return false;
  }
}

const SHELL_SHAPES: Record<ShellToFrameType, (message: Record<string, unknown>) => boolean> = {
  blob: (m) =>
    m.ok === true
      ? matches(m, {
          type: isString(20),
          req: isInt,
          ok: isBool,
          revision: isPositiveInt,
          data: isBuffer,
        })
      : matches(m, {
          type: isString(20),
          req: isInt,
          ok: isBool,
          status: isInt,
          code: isString(40),
        }),
  upload_result: (m) =>
    m.ok === true
      ? matches(m, { type: isString(20), req: isInt, ok: isBool, vault: isVaultMeta })
      : matches(
          m,
          { type: isString(20), req: isInt, ok: isBool, status: isInt, code: isString(40) },
          { current_revision: isPositiveInt, stashed: isBool },
        ),
  ws_result: (m) =>
    m.ok === true
      ? matches(m, { type: isString(20), req: isInt, ok: isBool, result: () => true })
      : matches(m, { type: isString(20), req: isInt, ok: isBool, code: isString(60) }),
  event: (m) => matches(m, { type: isString(20), data: isServerEvent }),
  theme_changed: (m) => matches(m, { type: isString(20), theme: isThemeInfo }),
  language_changed: (m) => matches(m, { type: isString(20), language: isString(MAX_LANGUAGE) }),
  ping: (m) => matches(m, { type: isString(20) }),
};

/** Frame side: returns the message if it is an allowed, well-formed shell message. */
export function parseShellMessage(data: unknown): ShellToFrame | null {
  if (!isObject(data) || typeof data.type !== 'string') return null;
  const check = SHELL_SHAPES[data.type as ShellToFrameType] as
    ((message: Record<string, unknown>) => boolean) | undefined;
  return check?.(data) ? (data as unknown as ShellToFrame) : null;
}

export function isReadyMessage(data: unknown): data is ReadyMessage {
  return matches(data, {
    type: (t) => t === 'haskp:ready',
    v: (v) => v === PROTOCOL_VERSION,
  });
}

export function isInitMessage(data: unknown): data is InitMessage {
  return matches(data, {
    type: (t) => t === 'haskp:init',
    v: (v) => v === PROTOCOL_VERSION,
    language: isString(MAX_LANGUAGE),
    theme: isThemeInfo,
    vaults: (list) => Array.isArray(list) && list.every(isVaultMeta),
    pending: (list) => Array.isArray(list) && list.every(isPending),
  });
}
