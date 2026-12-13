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
 * - Panel quick unlock (M5, PLAN.md §4.10) is the documented exception the
 *   user opts into: WebAuthn runs in the shell (the sandboxed frame has no
 *   origin to run it), so the PRF output reaches the frame through the shell.
 * - Shared vaults (M9) add public keys and envelopes: vault keys sealed in
 *   the frame to each member's public key. They are ciphertext to the shell
 *   and to the server.
 */
import {
  APPEARANCE_CHECKS,
  DEFAULT_APPEARANCE,
  isCardLook,
  type Appearance,
  type CardLook,
} from './theme/index';
import { isCustomThemes, type CustomTheme } from './theme/custom';
import { isBase64Of32, isCredentialId } from './quickunlock/webauthn';
import { isHibpPrefix, MAX_RANGE_BYTES } from './reports/hibp-range';
import {
  isEnvelope,
  isEnvelopeMap,
  KEY_B64_RE,
  KEY_ID_RE,
  USER_ID_RE,
  type Envelope,
} from './sharing/envelope';

export type { Envelope } from './sharing/envelope';

export const PROTOCOL_VERSION = 1;

const VAULT_ID = /^[0-9a-f]{32}$/;
const DEVICE_ID = /^[0-9a-f]{32}$/;
const MAX_LABEL = 100;
const MAX_DEVICE_NAME = 64;
const MAX_URL = 2048;
const MAX_LANGUAGE = 35;
const MAX_PASSKEY_LABEL = 64;
const MAX_PASSKEYS = 10;
/** Home Assistant user names as shown next to shared vaults (M9). */
const MAX_PERSON_NAME = 100;
/** A sealed quick-unlock bundle as the server stores it (opaque base64). */
const QUICK_BUNDLE = /^[A-Za-z0-9+/]{4,2048}={0,2}$/;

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
  /** Public colour and icon shown before unlocking (`#rrggbb`, `mdi:name`). */
  color: string | null;
  icon: string | null;
  /** Bumped by the server whenever an upload carries a new master key. */
  credentials_epoch: number;
  /** The owner publishes the vault's statistics as Home Assistant sensors (M6). */
  publish_stats?: boolean;
  /** The Home Assistant user who owns the vault (M9; missing from older servers). */
  owner_user_id?: string;
  /** Users the owner shares the vault with (M9). */
  members?: string[];
  /** Set when the vault is shared (M9): this user's part in it. */
  share?: ShareInfo | null;
}

/** The viewer's part in a shared vault (M9). */
export interface ShareInfo {
  role: 'owner' | 'member';
  /** The vault key sealed to this user; null until the owner seals it to them. */
  envelope: Envelope | null;
  /** A member left: the owner's client gives the vault a new key. */
  rotation_needed: boolean;
}

/** The user's registered sharing key (`sharing/identity/get`, M9). */
export interface IdentityInfo {
  key_id: string;
  public_key: string;
  /** The user's own vault that keeps the private half. */
  vault_id: string;
  created_at: string;
}

/** Someone the user can share with (`sharing/directory`, M9). */
export interface DirectoryUser {
  user_id: string;
  name: string;
  key_id: string;
  public_key: string;
}

/** One person in a shared vault (`vaults/members/list`, M9). */
export interface MemberInfo {
  user_id: string;
  name: string;
  /** The key their copy of the vault key is sealed to (null: none). */
  key_id: string | null;
  sealed_at: string | null;
  /** Their registered sharing key now; a different key id means "seal again". */
  identity: { key_id: string; public_key: string } | null;
}

export interface MembersView {
  vault_id: string;
  owner: MemberInfo;
  members: MemberInfo[];
  credentials_epoch: number;
  rotation_needed: boolean;
  max_members: number;
}

/** A passkey registered for panel quick unlock (`quick_unlock/list`, M5). */
export interface QuickUnlockInfo {
  vault_id: string;
  credential_id: string;
  label: string;
  /** Public PRF input for this passkey (base64, 32 bytes). */
  prf_salt: string;
  /** `credentials_epoch` the bundle was sealed under. */
  epoch: number;
  /** The sealed key parts: base64 of the bundle JSON, opaque to the server. */
  bundle: string;
  created_at: string;
}

/** One file of the server's backup ring (`vaults/backups`). */
export interface BackupInfo {
  revision: number;
  size: number;
  created_at: string;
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

/** Entry table columns (KeePassXC EntryModel), in their default order. */
export const TABLE_COLUMNS = [
  'group',
  'title',
  'userName',
  'password',
  'url',
  'notes',
  'tags',
  'expires',
  'created',
  'modified',
  'accessed',
  'attachments',
  'size',
  'totp',
  'strength',
] as const;
export type TableColumn = (typeof TABLE_COLUMNS)[number];

/** Generator settings the panel remembers (KeePassXC PasswordGenerator_*). */
export interface GeneratorPrefs {
  type: 'password' | 'passphrase';
  length: number;
  lower: boolean;
  upper: boolean;
  numbers: boolean;
  special: boolean;
  eascii: boolean;
  advanced: boolean;
  braces: boolean;
  punctuation: boolean;
  quotes: boolean;
  dashes: boolean;
  math: boolean;
  logograms: boolean;
  additional: string;
  excluded: string;
  exclude_look_alike: boolean;
  every_group: boolean;
  word_count: number;
  separator: string;
  word_case: 'lower' | 'upper' | 'title' | 'mixed';
}

export const DEFAULT_GENERATOR_PREFS: Readonly<GeneratorPrefs> = Object.freeze({
  type: 'password',
  length: 20,
  lower: true,
  upper: true,
  numbers: true,
  special: true,
  eascii: false,
  advanced: false,
  braces: false,
  punctuation: false,
  quotes: false,
  dashes: false,
  math: false,
  logograms: false,
  additional: '',
  excluded: '',
  exclude_look_alike: true,
  every_group: true,
  word_count: 7,
  separator: ' ',
  word_case: 'lower',
});

/** Panel settings; the appearance ones (M11) are in `theme/`. */
export interface Prefs extends Appearance {
  language: string;
  auto_lock_minutes: number;
  lock_on_hidden_minutes: number;
  clipboard_clear_seconds: number;
  table_columns: TableColumn[];
  show_preview: boolean;
  hide_usernames: boolean;
  hide_notes: boolean;
  hide_password_preview: boolean;
  hide_totp_preview: boolean;
  copy_on_double_click: boolean;
  confirm_recycle: boolean;
  /** 0 = never clear the search box. */
  clear_search_minutes: number;
  /** Show entries expiring within this many days after unlocking; -1 = off. */
  expiring_days: number;
  autogenerate_password: boolean;
  autocomplete_usernames: boolean;
  generator: GeneratorPrefs;
  /** Tighter rows and controls (KeePassXC `GUI_CompactMode`, M7). */
  compact: boolean;
  /** Cover the vault while the browser window is not the active one (M7). */
  hide_when_inactive: boolean;
  /** M11 "My themes" (at most ten; "Reset" does not touch them). */
  custom_themes: CustomTheme[];
}

export const DEFAULT_PREFS: Readonly<Prefs> = Object.freeze({
  language: 'auto',
  auto_lock_minutes: 15,
  lock_on_hidden_minutes: 5,
  clipboard_clear_seconds: 10,
  table_columns: ['created', 'title', 'url', 'userName', 'password'] as TableColumn[],
  show_preview: true,
  hide_usernames: false,
  hide_notes: false,
  hide_password_preview: true,
  hide_totp_preview: false,
  copy_on_double_click: false,
  confirm_recycle: true,
  clear_search_minutes: 0,
  expiring_days: 3,
  autogenerate_password: true,
  autocomplete_usernames: true,
  generator: { ...DEFAULT_GENERATOR_PREFS },
  compact: false,
  hide_when_inactive: false,
  custom_themes: [],
  ...DEFAULT_APPEARANCE,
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

/** `card`: the Lovelace card's read-only view of one vault (M6). */
export type FrameMode = 'panel' | 'card';

export interface InitMessage {
  type: 'haskp:init';
  v: typeof PROTOCOL_VERSION;
  language: string;
  theme: ThemeInfo;
  vaults: VaultMeta[];
  pending: PendingStash[];
  /** Missing means `panel` (M1–M5 shells). */
  mode?: FrameMode;
  /** Card mode: the vault the card shows (the first one when missing). */
  vault_id?: string;
  /** The Home Assistant user (M9: envelopes name the user they are sealed to). */
  user_id?: string;
  /**
   * The address this Home Assistant is open at (`location.origin` of the
   * panel, M11): the first-run guide offers to copy it for the extension.
   */
  ha_url?: string;
  /** Card mode: the card's own theme and density (M11 step 4). */
  look?: CardLook;
}

// ------------------------------------------------------- frame → shell

/** WebSocket commands the frame may ask the shell to run. */
export const FRAME_WS_COMMANDS = [
  'vaults/list',
  'vaults/update',
  'vaults/backups',
  'vaults/restore_backup',
  'prefs/get',
  'prefs/set',
  'lock_all',
  'devices/list',
  'devices/rename',
  'devices/revoke',
  'quick_unlock/list',
  'quick_unlock/put',
  'quick_unlock/delete',
  'stats/report',
  // M9: sharing keys, the directory and members of shared vaults.
  'sharing/identity/get',
  'sharing/identity/set',
  'sharing/identity/delete',
  'sharing/directory',
  'vaults/members/list',
  'vaults/members/add',
  'vaults/members/remove',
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
      /** The ciphertext carries a new master key (server bumps credentials_epoch). */
      credentials_changed?: boolean;
      /** A shared vault's new key, sealed to the owner and each member (M9). */
      envelopes?: Record<string, Envelope>;
    }
  | { type: 'request_backup'; req: number; vault_id: string; revision: number }
  | {
      type: 'create_vault';
      req: number;
      label: string;
      data: ArrayBuffer;
      /**
       * A new shared vault (M9): the id the frame chose and the vault key
       * sealed to the owner for that id. Both or neither.
       */
      vault_id?: string;
      envelopes?: Record<string, Envelope>;
    }
  | { type: 'ws_call'; req: number; command: FrameWsCommand; payload: Record<string, unknown> }
  | { type: 'open_url'; url: string }
  | { type: 'stash_clear'; vault_id: string }
  /** Panel quick unlock: register a passkey with the PRF extension (M5). */
  | { type: 'webauthn_create'; req: number; name: string; label: string }
  /** Panel quick unlock: ask a registered passkey for its PRF output (M5). */
  | {
      type: 'webauthn_get';
      req: number;
      passkeys: { credential_id: string; prf_salt: string }[];
    }
  /** The user accepted an older server copy: this browser forgets the newer revision (M5). */
  | { type: 'accept_revision'; vault_id: string; revision: number }
  /** HIBP k-anonymity: the first five hex digits of a password's SHA-1, nothing else (M6). */
  | { type: 'hibp_range'; req: number; prefix: string }
  /** The frame lost focus: is the browser window still the active one? (M7) */
  | { type: 'focus_check' }
  | { type: 'pong' };

export type FrameToShellType = FrameToShell['type'];
export const FRAME_TO_SHELL: readonly FrameToShellType[] = [
  'request_blob',
  'request_backup',
  'upload',
  'create_vault',
  'ws_call',
  'open_url',
  'stash_clear',
  'webauthn_create',
  'webauthn_get',
  'accept_revision',
  'hibp_range',
  'focus_check',
  'pong',
];

// ------------------------------------------------------- shell → frame

export type ServerEvent =
  /** `meta_only`: members or envelopes changed, not the vault body (M9). */
  | { event: 'vault_updated'; vault_id: string; revision: number; meta_only?: boolean }
  | { event: 'vault_deleted'; vault_id: string }
  /** Someone shared a vault with this user (M9). */
  | { event: 'vault_added'; vault_id: string }
  | { event: 'lock_requested' }
  | { event: 'prefs_updated'; prefs: Prefs }
  /** A browser of this user was just connected (M11 first-run guide). */
  | { event: 'device_added'; device_id: string };

export type ShellToFrame =
  | {
      type: 'blob';
      req: number;
      ok: true;
      revision: number;
      data: ArrayBuffer;
      /** This browser saw a newer revision before (the server rolled back, M5). */
      seen?: number;
    }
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
  | {
      type: 'webauthn_result';
      req: number;
      ok: true;
      credential_id: string;
      prf_salt: string;
      /** PRF output (base64, 32 bytes): the quick-unlock key material. */
      prf_output: string;
    }
  | { type: 'webauthn_result'; req: number; ok: false; code: string }
  /** The public suffix list of one HIBP range, well-formed lines only (M6). */
  | { type: 'hibp_range_result'; req: number; ok: true; body: string }
  | { type: 'hibp_range_result'; req: number; ok: false; code: string }
  /** Whether the browser window is the active one, for `hide_when_inactive` (M7). */
  | { type: 'window_active'; active: boolean }
  | { type: 'ping' };

export type ShellToFrameType = ShellToFrame['type'];
export const SHELL_TO_FRAME: readonly ShellToFrameType[] = [
  'blob',
  'upload_result',
  'ws_result',
  'event',
  'theme_changed',
  'language_changed',
  'webauthn_result',
  'hibp_range_result',
  'window_active',
  'ping',
];

// ------------------------------------------------------------ validators

type Shape = Record<string, (value: unknown) => boolean>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isInt = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;
const isPositiveInt = (value: unknown): boolean => isInt(value) && (value as number) >= 1;
const isTime = (value: unknown): boolean => typeof value === 'number' && Number.isFinite(value);
export const isVaultId = (value: unknown): boolean =>
  typeof value === 'string' && VAULT_ID.test(value);
const isBuffer = (value: unknown): boolean => value instanceof ArrayBuffer;
const isBool = (value: unknown): boolean => typeof value === 'boolean';
const isString = (max: number) => (value: unknown) =>
  typeof value === 'string' && value.length <= max;
const isLabel = (value: unknown): boolean =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_LABEL;
export const isDeviceId = (value: unknown): value is string =>
  typeof value === 'string' && DEVICE_ID.test(value);
const isDeviceName = (value: unknown): boolean =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_DEVICE_NAME;
const isOptionalColor = (value: unknown): boolean =>
  value === null || value === '' || (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value));
const isOptionalIcon = (value: unknown): boolean =>
  value === null ||
  value === '' ||
  (typeof value === 'string' && /^mdi:[a-z0-9-]{1,64}$/.test(value));
const isPasskeyLabel = (value: unknown): boolean =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_PASSKEY_LABEL;
const isEpoch = (value: unknown): boolean => isInt(value) && (value as number) <= 0xffffffff;
const isQuickBundle = (value: unknown): boolean =>
  typeof value === 'string' && QUICK_BUNDLE.test(value);
const isLanguage = (value: unknown): boolean =>
  typeof value === 'string' && /^(auto|[a-z]{2,3}(-[a-z0-9]{2,8})*)$/i.test(value);
/** A statistics count (M6): a whole number, far above any real vault. */
const isCount = (value: unknown): boolean =>
  Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 10_000_000;
const isKeyId = (value: unknown): boolean => typeof value === 'string' && KEY_ID_RE.test(value);
const isPublicKey = (value: unknown): boolean =>
  typeof value === 'string' && KEY_B64_RE.test(value);
export const isUserId = (value: unknown): boolean =>
  typeof value === 'string' && USER_ID_RE.test(value);
/** `Date.prototype.toISOString()` output (UTC). */
const isIsoTime = (value: unknown): boolean =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(value);

/** An http(s) origin with nothing after it, e.g. `https://ha.example.com:8123`. */
export function isOriginString(value: unknown): value is string {
  if (!isHttpUrlString(value)) return false;
  return new URL(value).origin === value;
}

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

const intIn = (min: number, max: number) => (v: unknown) =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;

const GENERATOR_SHAPE: Shape = {
  type: (v) => v === 'password' || v === 'passphrase',
  length: intIn(1, 128),
  lower: isBool,
  upper: isBool,
  numbers: isBool,
  special: isBool,
  eascii: isBool,
  advanced: isBool,
  braces: isBool,
  punctuation: isBool,
  quotes: isBool,
  dashes: isBool,
  math: isBool,
  logograms: isBool,
  additional: isString(128),
  excluded: isString(128),
  exclude_look_alike: isBool,
  every_group: isBool,
  word_count: intIn(1, 40),
  separator: isString(8),
  word_case: (v) => v === 'lower' || v === 'upper' || v === 'title' || v === 'mixed',
};

const isColumns = (v: unknown): boolean =>
  Array.isArray(v) &&
  v.length >= 1 &&
  v.length <= TABLE_COLUMNS.length &&
  new Set(v).size === v.length &&
  v.every((c) => (TABLE_COLUMNS as readonly unknown[]).includes(c));

/** The preferences of M1 (always present). */
const PREFS_BASE: Shape = {
  language: isLanguage,
  auto_lock_minutes: intIn(1, 240),
  lock_on_hidden_minutes: intIn(-1, 120),
  clipboard_clear_seconds: intIn(0, 600),
};

/** Added in M3; optional so an older server's prefs still load. */
const PREFS_EXTRA: Shape = {
  table_columns: isColumns,
  show_preview: isBool,
  hide_usernames: isBool,
  hide_notes: isBool,
  hide_password_preview: isBool,
  hide_totp_preview: isBool,
  copy_on_double_click: isBool,
  confirm_recycle: isBool,
  clear_search_minutes: intIn(0, 1440),
  expiring_days: intIn(-1, 365),
  autogenerate_password: isBool,
  autocomplete_usernames: isBool,
  generator: (v) => matches(v, GENERATOR_SHAPE),
  // M7.
  compact: isBool,
  hide_when_inactive: isBool,
  // M11.
  ...APPEARANCE_CHECKS,
  custom_themes: isCustomThemes,
};

const PREFS_SHAPE: Shape = { ...PREFS_BASE, ...PREFS_EXTRA };

export function isPrefs(value: unknown): value is Prefs {
  return matches(value, PREFS_BASE, PREFS_EXTRA);
}

/** Valid prefs from the server with defaults for anything missing. */
export function toPrefs(value: unknown): Prefs | null {
  if (!isPrefs(value)) return null;
  const prefs = value as Partial<Prefs>;
  return {
    ...DEFAULT_PREFS,
    ...prefs,
    table_columns: [...(prefs.table_columns ?? DEFAULT_PREFS.table_columns)],
    sidebar_sections: [...(prefs.sidebar_sections ?? DEFAULT_PREFS.sidebar_sections)],
    custom_themes: [...(prefs.custom_themes ?? [])],
    generator: { ...DEFAULT_GENERATOR_PREFS, ...prefs.generator },
  };
}

// ------------------------------------------------------ settings file (M7)

/** The panel's settings as a file (KeePassXC `Config::importSettings`): no secrets. */
export const PREFS_FILE_FORMAT = 'ha-secure-keypass/panel-settings';
export const PREFS_FILE_VERSION = 1;
/** A settings file is a few kilobytes; anything far bigger is not one. */
export const PREFS_FILE_MAX_BYTES = 64 * 1024;

export function prefsFile(prefs: Prefs): string {
  return `${JSON.stringify(
    { format: PREFS_FILE_FORMAT, version: PREFS_FILE_VERSION, prefs },
    null,
    2,
  )}
`;
}

/**
 * The settings in a file from `prefsFile`: known keys with valid values
 * only, so a file from a newer version still brings what this one knows.
 * Null when the text is not such a file or holds nothing usable.
 */
export function parsePrefsFile(text: string): Partial<Prefs> | null {
  if (text.length > PREFS_FILE_MAX_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isObject(parsed) ||
    parsed.format !== PREFS_FILE_FORMAT ||
    !Number.isSafeInteger(parsed.version) ||
    (parsed.version as number) < 1 ||
    !isObject(parsed.prefs)
  ) {
    return null;
  }
  const source = parsed.prefs;
  const picked: Record<string, unknown> = {};
  for (const [key, check] of Object.entries(PREFS_SHAPE)) {
    if (Object.hasOwn(source, key) && check(source[key])) picked[key] = source[key];
  }
  return Object.keys(picked).length > 0 ? (picked as Partial<Prefs>) : null;
}

const WS_PAYLOADS: Record<FrameWsCommand, (payload: unknown) => boolean> = {
  'vaults/list': (p) => matches(p, {}),
  'vaults/update': (p) =>
    matches(
      p,
      { vault_id: isVaultId },
      { label: isLabel, color: isOptionalColor, icon: isOptionalIcon, publish_stats: isBool },
    ),
  'vaults/backups': (p) => matches(p, { vault_id: isVaultId }),
  'vaults/restore_backup': (p) =>
    matches(p, { vault_id: isVaultId, revision: isPositiveInt, base_revision: isPositiveInt }),
  'prefs/get': (p) => matches(p, {}),
  'prefs/set': (p) => matches(p, { prefs: (prefs) => matches(prefs, {}, PREFS_SHAPE) }),
  lock_all: (p) => matches(p, {}),
  'devices/list': (p) => matches(p, {}),
  'devices/rename': (p) => matches(p, { device_id: isDeviceId, name: isDeviceName }),
  'devices/revoke': (p) => matches(p, { device_id: isDeviceId }),
  'quick_unlock/list': (p) => matches(p, {}, { vault_id: isVaultId }),
  'quick_unlock/put': (p) =>
    matches(p, {
      vault_id: isVaultId,
      credential_id: isCredentialId,
      label: isPasskeyLabel,
      prf_salt: isBase64Of32,
      epoch: isEpoch,
      bundle: isQuickBundle,
    }),
  'quick_unlock/delete': (p) => matches(p, { vault_id: isVaultId, credential_id: isCredentialId }),
  // Counts and the next expiry only: never titles, URLs or values (I6).
  'stats/report': (p) =>
    matches(
      p,
      {
        vault_id: isVaultId,
        revision: isPositiveInt,
        entries: isCount,
        weak: isCount,
        reused: isCount,
        expired: isCount,
        next_expiry: (v) => v === null || isIsoTime(v),
      },
      {
        // M11: the header band's security score, 0–100 (a number, not an entry).
        score: (v) =>
          v === null || (Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= 100),
      },
    ),
  'sharing/identity/get': (p) => matches(p, {}),
  // Public halves only: the private key never leaves the vault (I1).
  'sharing/identity/set': (p) =>
    matches(
      p,
      { key_id: isKeyId, public_key: isPublicKey, vault_id: isVaultId },
      { replace: isBool },
    ),
  'sharing/identity/delete': (p) => matches(p, {}),
  'sharing/directory': (p) => matches(p, {}),
  'vaults/members/list': (p) => matches(p, { vault_id: isVaultId }),
  'vaults/members/add': (p) =>
    matches(p, { vault_id: isVaultId, user_id: isUserId, envelope: isEnvelope }),
  'vaults/members/remove': (p) => matches(p, { vault_id: isVaultId, user_id: isUserId }),
};

const isPasskeyRef = (value: unknown): boolean =>
  matches(value, { credential_id: isCredentialId, prf_salt: isBase64Of32 });

const FRAME_SHAPES: Record<FrameToShellType, (message: unknown) => boolean> = {
  request_blob: (m) => matches(m, { type: isString(20), req: isInt, vault_id: isVaultId }),
  upload: (m) =>
    matches(
      m,
      {
        type: isString(20),
        req: isInt,
        vault_id: isVaultId,
        if_match: isPositiveInt,
        last_synced_at: isTime,
        data: isBuffer,
      },
      { credentials_changed: isBool, envelopes: isEnvelopeMap },
    ) &&
    // Envelopes only travel with the new key they seal (the server agrees).
    (!Object.hasOwn(m as object, 'envelopes') ||
      (m as { credentials_changed?: unknown }).credentials_changed === true),
  request_backup: (m) =>
    matches(m, { type: isString(20), req: isInt, vault_id: isVaultId, revision: isPositiveInt }),
  create_vault: (m) =>
    matches(
      m,
      { type: isString(20), req: isInt, label: isLabel, data: isBuffer },
      { vault_id: isVaultId, envelopes: isEnvelopeMap },
    ) && Object.hasOwn(m as object, 'vault_id') === Object.hasOwn(m as object, 'envelopes'),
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
  webauthn_create: (m) =>
    matches(m, { type: isString(20), req: isInt, name: isLabel, label: isPasskeyLabel }),
  webauthn_get: (m) =>
    matches(m, {
      type: isString(20),
      req: isInt,
      passkeys: (list) =>
        Array.isArray(list) &&
        list.length > 0 &&
        list.length <= MAX_PASSKEYS &&
        list.every(isPasskeyRef),
    }),
  accept_revision: (m) =>
    matches(m, { type: isString(20), vault_id: isVaultId, revision: isPositiveInt }),
  hibp_range: (m) => matches(m, { type: isString(20), req: isInt, prefix: isHibpPrefix }),
  focus_check: (m) => matches(m, { type: isString(20) }),
  pong: (m) => matches(m, { type: isString(20) }),
};

/** Shell side: returns the message if it is an allowed, well-formed frame message. */
export function parseFrameMessage(data: unknown): FrameToShell | null {
  if (!isObject(data) || typeof data.type !== 'string') return null;
  // Own keys only: `constructor`, `toString` and friends are not message types.
  if (!Object.hasOwn(FRAME_SHAPES, data.type)) return null;
  return FRAME_SHAPES[data.type as FrameToShellType](data) ? (data as FrameToShell) : null;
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
  const raw = value as unknown as Record<string, unknown>;
  return {
    vault_id,
    label,
    revision,
    size,
    created_at,
    updated_at,
    kdbx,
    color: isOptionalColor(raw.color) && raw.color ? (raw.color as string) : null,
    icon: isOptionalIcon(raw.icon) && raw.icon ? (raw.icon as string) : null,
    credentials_epoch: isInt(raw.credentials_epoch) ? (raw.credentials_epoch as number) : 0,
    publish_stats: raw.publish_stats === true,
    ...(isUserId(raw.owner_user_id) ? { owner_user_id: raw.owner_user_id as string } : {}),
    members: Array.isArray(raw.members) ? raw.members.filter(isUserId) : [],
    share: toShareInfo(raw.share),
  };
}

/** The viewer's sharing record of a vault, or null when the vault is not shared. */
export function toShareInfo(value: unknown): ShareInfo | null {
  if (!isObject(value)) return null;
  const { role, envelope, rotation_needed } = value;
  if (role !== 'owner' && role !== 'member') return null;
  return {
    role,
    envelope: isEnvelope(envelope) ? envelope : null,
    rotation_needed: rotation_needed === true,
  };
}

/** The sharing key record from `sharing/identity/get` (null when there is none). */
export function toIdentityInfo(value: unknown): IdentityInfo | null {
  if (!isObject(value)) return null;
  const { key_id, public_key, vault_id, created_at } = value;
  if (
    !isKeyId(key_id) ||
    !isPublicKey(public_key) ||
    !isVaultId(vault_id) ||
    typeof created_at !== 'string' ||
    created_at.length > 40
  ) {
    return null;
  }
  return {
    key_id: key_id as string,
    public_key: public_key as string,
    vault_id: vault_id as string,
    created_at,
  };
}

const personName = (value: unknown): string =>
  typeof value === 'string' ? value.slice(0, MAX_PERSON_NAME) : '';

/** A person from `sharing/directory`. */
export function toDirectoryUser(value: unknown): DirectoryUser | null {
  if (!isObject(value)) return null;
  const { user_id, name, key_id, public_key } = value;
  if (!isUserId(user_id) || !isKeyId(key_id) || !isPublicKey(public_key)) return null;
  return {
    user_id: user_id as string,
    name: personName(name),
    key_id: key_id as string,
    public_key: public_key as string,
  };
}

function toMemberInfo(value: unknown): MemberInfo | null {
  if (!isObject(value)) return null;
  const { user_id, name, key_id, sealed_at, identity } = value;
  if (!isUserId(user_id)) return null;
  const current = isObject(identity) ? identity : null;
  return {
    user_id: user_id as string,
    name: personName(name),
    key_id: isKeyId(key_id) ? (key_id as string) : null,
    sealed_at: typeof sealed_at === 'string' && sealed_at.length <= 40 ? sealed_at : null,
    identity:
      current && isKeyId(current.key_id) && isPublicKey(current.public_key)
        ? { key_id: current.key_id as string, public_key: current.public_key as string }
        : null,
  };
}

/** The owner and members of a shared vault from `vaults/members/list`. */
export function toMembersView(value: unknown): MembersView | null {
  if (!isObject(value)) return null;
  const owner = toMemberInfo(value.owner);
  if (!isVaultId(value.vault_id) || !owner || !Array.isArray(value.members)) return null;
  return {
    vault_id: value.vault_id as string,
    owner,
    members: value.members.map(toMemberInfo).filter((m): m is MemberInfo => m !== null),
    credentials_epoch: isInt(value.credentials_epoch) ? (value.credentials_epoch as number) : 0,
    rotation_needed: value.rotation_needed === true,
    max_members: intIn(0, 100)(value.max_members) ? (value.max_members as number) : 10,
  };
}

/** Keeps well-formed backup entries from `vaults/backups`. */
export function toBackupInfo(value: unknown): BackupInfo | null {
  if (!isObject(value)) return null;
  const { revision, size, created_at } = value;
  if (
    !isPositiveInt(revision) ||
    !isInt(size) ||
    typeof created_at !== 'string' ||
    created_at.length > 40
  ) {
    return null;
  }
  return { revision: revision as number, size: size as number, created_at };
}

/** Keeps well-formed quick-unlock records from `quick_unlock/list`. */
export function toQuickUnlockInfo(value: unknown): QuickUnlockInfo | null {
  if (!isObject(value)) return null;
  const { vault_id, credential_id, label, prf_salt, epoch, bundle, created_at } = value;
  if (
    !isVaultId(vault_id) ||
    !isCredentialId(credential_id) ||
    !isPasskeyLabel(label) ||
    !isBase64Of32(prf_salt) ||
    !isEpoch(epoch) ||
    !isQuickBundle(bundle) ||
    typeof created_at !== 'string' ||
    created_at.length > 40
  ) {
    return null;
  }
  return {
    vault_id: vault_id as string,
    credential_id,
    label: label as string,
    prf_salt,
    epoch: epoch as number,
    bundle: bundle as string,
    created_at,
  };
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
      return (
        isVaultId(value.vault_id) &&
        isPositiveInt(value.revision) &&
        (value.meta_only === undefined || value.meta_only === true)
      );
    case 'vault_deleted':
    case 'vault_added':
      return isVaultId(value.vault_id);
    case 'lock_requested':
      return true;
    case 'prefs_updated':
      return isPrefs(value.prefs);
    case 'device_added':
      return isDeviceId(value.device_id);
    default:
      return false;
  }
}

const SHELL_SHAPES: Record<ShellToFrameType, (message: Record<string, unknown>) => boolean> = {
  blob: (m) =>
    m.ok === true
      ? matches(
          m,
          {
            type: isString(20),
            req: isInt,
            ok: isBool,
            revision: isPositiveInt,
            data: isBuffer,
          },
          { seen: isPositiveInt },
        )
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
  webauthn_result: (m) =>
    m.ok === true
      ? matches(m, {
          type: isString(20),
          req: isInt,
          ok: isBool,
          credential_id: isCredentialId,
          prf_salt: isBase64Of32,
          prf_output: isBase64Of32,
        })
      : matches(m, { type: isString(20), req: isInt, ok: isBool, code: isString(40) }),
  hibp_range_result: (m) =>
    m.ok === true
      ? matches(m, { type: isString(20), req: isInt, ok: isBool, body: isString(MAX_RANGE_BYTES) })
      : matches(m, { type: isString(20), req: isInt, ok: isBool, code: isString(40) }),
  window_active: (m) => matches(m, { type: isString(20), active: isBool }),
  ping: (m) => matches(m, { type: isString(20) }),
};

/** Frame side: returns the message if it is an allowed, well-formed shell message. */
export function parseShellMessage(data: unknown): ShellToFrame | null {
  if (!isObject(data) || typeof data.type !== 'string') return null;
  if (!Object.hasOwn(SHELL_SHAPES, data.type)) return null;
  return SHELL_SHAPES[data.type as ShellToFrameType](data)
    ? (data as unknown as ShellToFrame)
    : null;
}

export function isReadyMessage(data: unknown): data is ReadyMessage {
  return matches(data, {
    type: (t) => t === 'haskp:ready',
    v: (v) => v === PROTOCOL_VERSION,
  });
}

export function isInitMessage(data: unknown): data is InitMessage {
  return matches(
    data,
    {
      type: (t) => t === 'haskp:init',
      v: (v) => v === PROTOCOL_VERSION,
      language: isString(MAX_LANGUAGE),
      theme: isThemeInfo,
      vaults: (list) => Array.isArray(list) && list.every(isVaultMeta),
      pending: (list) => Array.isArray(list) && list.every(isPending),
    },
    {
      mode: (m) => m === 'panel' || m === 'card',
      vault_id: isVaultId,
      user_id: isUserId,
      ha_url: isOriginString,
      look: isCardLook,
    },
  );
}
