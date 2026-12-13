/**
 * Messages between the extension's own contexts (PLAN.md §4.8):
 *
 *   popup / options ──UiRequest──▶ service worker ──EngineRequest──▶ offscreen engine
 *   offscreen engine ──EngineEvent──▶ service worker (tokens, status)
 *
 * There are no content scripts and no `externally_connectable`, so web pages
 * cannot send any of these. Every receiver still checks the sender and the
 * exact shape (unknown kinds and extra fields are dropped).
 *
 * Invariant I4: a fill request names a tab and an entry, never a URL. The
 * service worker reads the tab's URL from chrome.tabs itself. A card or
 * identity fill (M10) may also name the other sites whose frames the user
 * allowed in the popup: origins only, checked against the frames found.
 */
import { toAccountLook, type AccountLook } from '@haskp/core/theme/custom';
import { isSealedBundle, type SealedBundle } from '@haskp/core/quickunlock/format';
import { isBase64Of32, isCredentialId } from '@haskp/core/quickunlock/webauthn';
import type { Envelope } from '@haskp/core/sharing/envelope';
import type { LoginDetail, LoginSummary } from '@haskp/core/vault';
import {
  FILL_TOKENS,
  isFillToken,
  isItemType,
  type FillToken,
  type ItemType,
} from '@haskp/core/vault/item-types';
import type { ExtensionSettings } from './settings';
import { isServerOrigin, sanitizeSettings } from './settings';

// ------------------------------------------------------------------ shapes

export interface EntryInput {
  title: string;
  url: string;
  userName: string;
  password: string;
  notes: string;
}

export type CopyField = 'UserName' | 'Password';
export type TabFillMode = 'both' | 'password' | 'username';
export type LockReason = 'manual' | 'idle' | 'screen' | 'remote' | 'logout' | 'deleted';
export type SyncState = 'saved' | 'saving' | 'offline' | 'pending' | 'rolled_back';

export interface Notice {
  key: string;
  params?: Record<string, string | number>;
  tone: 'info' | 'warning' | 'error';
  /** The open vault the notice is about, when it is not the one unlocked first (M9). */
  vaultId?: string;
}

/** This user's side of a shared vault (M9), as Home Assistant lists it. */
export interface VaultShare {
  role: 'owner' | 'member';
  /** The vault key sealed to this user's sharing key; null while it waits for the owner. */
  envelope: Envelope | null;
}

export interface VaultSummary {
  vault_id: string;
  label: string;
  revision: number;
  /** Bumped by the server whenever an upload carries a new master key (voids quick unlock). */
  credentials_epoch: number;
  /** The Home Assistant user who owns the vault (M9). */
  owner_user_id?: string;
  /** Set for a shared vault: it opens with the sharing key, never with a password. */
  share?: VaultShare;
}

/**
 * Entries of every open vault reach the popup and pages (M9), and two vaults
 * may hold entries with the same uuid (a group imported from one into the
 * other). Every entry the engine names is therefore `<vault id>:<uuid>`.
 */
export function entryRef(vaultId: string, entryId: string): string {
  return `${vaultId}:${entryId}`;
}

/** The vault and entry an `entryRef` names; a bare uuid names no vault (`vaultId` null). */
export function parseEntryRef(ref: string): { vaultId: string | null; entryId: string } {
  const match = /^([0-9a-f]{32}):(.+)$/.exec(ref);
  return match ? { vaultId: match[1]!, entryId: match[2]! } : { vaultId: null, entryId: ref };
}

/** A passkey registered for quick unlock in this browser (no secrets). */
export interface QuickPasskey {
  vaultId: string;
  /** WebAuthn credential id, base64url. */
  credentialId: string;
  label: string;
  createdAt: number;
  /** PRF input of the credential, base64 (public). */
  prfSalt: string;
}

/** What the locked popup may offer besides the master password (M5). */
export interface QuickState {
  /** The vault with a session PIN and the tries left. */
  pin: { vaultId: string; attemptsLeft: number } | null;
  /** Vaults with at least one passkey registered in this browser. */
  passkeyVaults: string[];
}

/** A session PIN as the engine seals it: the bundle and the "lock all" count then. */
export interface SealedPin {
  bundle: SealedBundle;
  /** Null when Home Assistant does not count "lock all" requests (older integration). */
  lockSeq: number | null;
}

export interface EngineStatus {
  unlocked: boolean;
  /** The vault unlocked with a password, passkey or PIN: new logins are saved there. */
  vaultId: string | null;
  /** Every open vault, that one first, then linked and shared vaults it opened (M9). */
  openVaultIds: string[];
  /** Opened from the encrypted cache because Home Assistant was unreachable. */
  offline: boolean;
  sync: SyncState;
  notices: Notice[];
  entries: number;
  /** Ciphertext with local changes is waiting in this browser. */
  pending: boolean;
  /** Local changes could not be opened with the current master password. */
  pendingUnreadable: boolean;
}

export type UiStatus = 'not_configured' | 'login_needed' | 'locked' | 'ready';

export interface UiState {
  status: UiStatus;
  settings: ExtensionSettings;
  user: string | null;
  vaults: VaultSummary[];
  engine: EngineStatus | null;
  quick: QuickState;
}

/** Kinds of form a page shows in the frames the extension can reach (M10). */
export interface TabForms {
  card: boolean;
  identity: boolean;
}

export interface TabLogins {
  tabId: number;
  /** Origin of the page, from chrome.tabs (null for browser pages). */
  origin: string | null;
  /** The page is plain http. */
  insecure: boolean;
  logins: LoginSummary[];
  /** Card and identity fields on the page (no values, M10). */
  forms: TabForms;
}

/**
 * Reply to a card or identity fill (M10): the fields filled, or the other
 * sites whose frames hold some of the fields, for the user to allow first.
 */
export type ItemFillReply = { filled: number } | { confirm: string[] };

/** Values a card or identity gives a page, for the tokens asked for (M10). */
export interface ItemValues {
  type: ItemType;
  values: Partial<Record<FillToken, string>>;
}

export interface PageForm {
  url: string;
  title: string;
  userName: string;
  password: string;
}

export interface GroupChoice {
  id: string;
  /** Path below the root, e.g. "Work / Banks". */
  path: string;
}

export interface TotpCode {
  code: string;
  /** Seconds until the code changes. */
  remaining: number;
  period: number;
}

export interface IntegrationInfo {
  /** Page integration (tier 2): host access to every site granted. */
  pages: boolean;
  /** HTTP authentication permissions granted. */
  httpAuth: boolean;
}

export interface AuthGrant {
  servers: string[];
  accessToken: string;
  deviceId: string | null;
}

export type { LoginDetail, LoginSummary };

// --------------------------------------------------------------- requests

/** popup / options → service worker */
export type UiRequest =
  | { kind: 'state' }
  | { kind: 'tab.logins'; tabId?: number }
  | { kind: 'tab.fill'; tabId: number; entryId: string; mode?: TabFillMode }
  | { kind: 'tab.fill_totp'; tabId: number; entryId: string }
  /** M10: a card or identity into the page; `allow` lists other sites' frames the user allowed. */
  | { kind: 'tab.fill_item'; tabId: number; entryId: string; allow?: string[] }
  | { kind: 'tab.choose_fields'; tabId: number }
  | { kind: 'tab.redetect'; tabId: number }
  | { kind: 'tab.read'; tabId: number }
  | { kind: 'vault.list' }
  | { kind: 'vault.groups' }
  | {
      kind: 'vault.unlock';
      vaultId: string;
      password: string;
      /** Base64 key file chosen for this unlock (else a remembered one is used). */
      keyFile?: string;
      /** Remember the key file in this browser once it has opened the vault. */
      rememberKeyFile?: boolean;
    }
  | { kind: 'vault.key_files' }
  | { kind: 'vault.key_file_set'; vaultId: string; keyFile: string }
  | { kind: 'vault.key_file_forget'; vaultId: string }
  | { kind: 'vault.lock' }
  | { kind: 'vault.sync' }
  | { kind: 'vault.rollback'; choice: 'keep_mine' | 'use_server'; vaultId?: string }
  | { kind: 'vault.export_pending'; vaultId?: string }
  | { kind: 'vault.discard_pending'; vaultId?: string }
  | { kind: 'entry.search'; query: string; type?: ItemType }
  | { kind: 'entry.detail'; entryId: string }
  | { kind: 'entry.reveal'; entryId: string }
  | { kind: 'entry.copy'; entryId: string; field: CopyField }
  /** M10: one field of a typed item (card number, Wi-Fi password, …). */
  | { kind: 'entry.reveal_field'; entryId: string; field: string }
  | { kind: 'entry.copy_field'; entryId: string; field: string }
  | { kind: 'entry.totp'; entryId: string }
  | { kind: 'entry.copy_totp'; entryId: string }
  | { kind: 'entry.delete'; entryId: string }
  | { kind: 'entry.add'; fields: EntryInput; groupId?: string | null }
  | { kind: 'entry.update'; entryId: string; fields: Partial<EntryInput> }
  | { kind: 'entry.same'; url: string; userName: string }
  | { kind: 'notice.dismiss'; key: string; vaultId?: string }
  | { kind: 'auth.login'; server: string }
  | { kind: 'auth.paste'; server: string; token: string }
  | { kind: 'auth.logout' }
  | { kind: 'auth.info' }
  | { kind: 'settings.save'; patch: Partial<ExtensionSettings> }
  | { kind: 'integration.info' }
  | { kind: 'integration.forget_access' }
  | { kind: 'quick.list' }
  | {
      kind: 'quick.register';
      vaultId: string;
      credentialId: string;
      prfSalt: string;
      prfOutput: string;
      label: string;
    }
  | { kind: 'quick.unlock'; vaultId: string; credentialId: string; prfOutput: string }
  | { kind: 'quick.remove'; vaultId: string; credentialId: string }
  | { kind: 'pin.set'; pin: string }
  | { kind: 'pin.unlock'; vaultId: string; pin: string }
  | { kind: 'pin.clear' };

/** service worker → offscreen engine */
export type EngineRequest =
  | { op: 'status' }
  | { op: 'vaults'; refresh: boolean }
  | { op: 'unlock'; vaultId: string; password: string; keyFile?: string; rememberKeyFile?: boolean }
  | { op: 'key_files' }
  | { op: 'key_file_set'; vaultId: string; keyFile: string }
  | { op: 'key_file_forget'; vaultId: string }
  | { op: 'lock'; reason: LockReason }
  | { op: 'sync' }
  | { op: 'rollback'; choice: 'keep_mine' | 'use_server'; vaultId?: string }
  | { op: 'export_pending'; vaultId?: string }
  | { op: 'discard_pending'; vaultId?: string }
  | { op: 'logins'; url: string; formUrl?: string; httpAuth?: boolean }
  | { op: 'fill_values'; entryId: string; url: string; formUrl?: string; httpAuth?: boolean }
  /** M10: a card's or identity's values for these tokens; no tokens: only its type. */
  | { op: 'item_values'; entryId: string; tokens: FillToken[] }
  | { op: 'totp'; entryId: string; url?: string; formUrl?: string }
  | { op: 'copy_totp'; entryId: string; clearAfterSeconds: number }
  | { op: 'access'; entryId: string; url: string; formUrl?: string }
  | { op: 'remember_access'; entryId: string; url: string; allow: boolean }
  | { op: 'forget_access' }
  | { op: 'compare'; entryId: string; password: string }
  | { op: 'skip_submit'; entryId: string }
  | { op: 'groups' }
  | { op: 'delete'; entryId: string }
  | { op: 'search'; query: string; type?: ItemType }
  | { op: 'detail'; entryId: string }
  | { op: 'reveal'; entryId: string }
  | { op: 'copy'; entryId: string; field: CopyField; clearAfterSeconds: number }
  | { op: 'reveal_field'; entryId: string; field: string }
  | { op: 'copy_field'; entryId: string; field: string; clearAfterSeconds: number }
  | { op: 'add'; fields: EntryInput; groupId?: string | null; icon?: string }
  | { op: 'update'; entryId: string; fields: Partial<EntryInput> }
  | { op: 'same'; url: string; userName: string }
  | { op: 'dismiss'; key: string; vaultId?: string }
  | {
      op: 'configure';
      matchScheme: boolean;
      bestMatchOnly?: boolean;
      allowExpired?: boolean;
      /** Logins of every open vault, not just the one unlocked first (M9). */
      searchAll?: boolean;
    }
  | { op: 'forget' }
  | { op: 'quick_list' }
  | {
      op: 'quick_register';
      vaultId: string;
      credentialId: string;
      prfSalt: string;
      prfOutput: string;
      label: string;
    }
  | { op: 'quick_unlock'; vaultId: string; credentialId: string; prfOutput: string }
  | { op: 'quick_remove'; vaultId: string; credentialId: string }
  | { op: 'pin_seal'; pin: string }
  | {
      op: 'pin_unlock';
      vaultId: string;
      pin: string;
      bundle: SealedBundle;
      lockSeq: number | null;
    }
  // M8 passkeys: the service worker has checked the request and computed the origin (I4).
  | { op: 'passkey_candidates'; rpId: string; allow?: string[] }
  | { op: 'passkey_excluded'; rpId: string; ids: string[] }
  | { op: 'passkey_same_user'; rpId: string; userHandle: string }
  | {
      op: 'passkey_register';
      origin: string;
      rpId: string;
      rpName: string;
      userName: string;
      userHandle: string;
      challenge: string;
      alg: number;
      attachment: 'platform' | 'cross-platform';
      credProps: boolean;
      /** Overwrite the passkey of this entry, else make a new entry in `groupId`. */
      entryId?: string;
      groupId?: string | null;
    }
  | { op: 'passkey_assert'; entryId: string; origin: string; rpId: string; challenge: string };

/** offscreen engine → service worker */
export type EngineEvent =
  | { kind: 'engine.token'; force: boolean }
  | { kind: 'engine.unauthorized' }
  | { kind: 'engine.revoked'; deviceId: string }
  | { kind: 'engine.changed'; status: EngineStatus }
  /** The session PIN must go (remote lock, new master key, vault deleted); null = any vault. */
  | { kind: 'engine.pin_void'; vaultId: string | null }
  /** The browser's light or dark mode, which the service worker cannot see (M7). */
  | { kind: 'engine.scheme'; dark: boolean }
  /** M11 step 4: the account's look, from the vault list. */
  | { kind: 'engine.look'; look: AccountLook };

// ------------------------------------------------------------- validation

type Check = (value: unknown) => boolean;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text =
  (max: number): Check =>
  (value) =>
    typeof value === 'string' && value.length <= max;
const nonEmpty =
  (max: number): Check =>
  (value) =>
    typeof value === 'string' && value.length > 0 && value.length <= max;
const isTabId: Check = (value) => Number.isSafeInteger(value) && (value as number) >= 0;
const isVaultId: Check = (value) => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
const isEntryId: Check = nonEmpty(64);
const isField: Check = (value) => value === 'UserName' || value === 'Password';
const isChoice: Check = (value) => value === 'keep_mine' || value === 'use_server';
const isTabFillMode: Check = (value) =>
  value === 'both' || value === 'password' || value === 'username';
const isGroupIdOrNull: Check = (value) =>
  value === null || (typeof value === 'string' && /^[A-Za-z0-9+/]{22}==$/.test(value));
/** A PNG icon for a new entry, base64 (the tab's icon, M4). */
const isIcon: Check = (value) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 200_000 &&
  /^[A-Za-z0-9+/]+={0,2}$/.test(value);
const isBoolean: Check = (value) => typeof value === 'boolean';
const isPasskeyLabel: Check = nonEmpty(64);
/** PIN text as typed; strength rules are checked where it is used. */
const isPin: Check = nonEmpty(64);
const isLockSeq: Check = (value) =>
  value === null || (Number.isSafeInteger(value) && (value as number) >= 0);
// M8 passkeys (limits as in passkey-messages.ts).
const isBase64Url =
  (min: number, max: number): Check =>
  (value) =>
    typeof value === 'string' &&
    value.length >= min &&
    value.length <= max &&
    /^[A-Za-z0-9_-]*$/.test(value);
const isRpId: Check = (value) =>
  typeof value === 'string' && /^[a-z0-9.-]{1,253}$/.test(value) && !value.startsWith('.');
const isPageOrigin: Check = (value) => {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value;
  } catch {
    return false;
  }
};
const isChallenge: Check = isBase64Url(16, 4096);
// M10 item types.
const isType: Check = isItemType;
/** A typed item's field name (`card_number`, `identity_email`, `Password`); the engine allows only its type's fields. */
const isTypedField: Check = (value) =>
  typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value);
const isFillTokens: Check = (value) =>
  Array.isArray(value) && value.length <= FILL_TOKENS.length && value.every(isFillToken);
/** Other sites the user allowed for one fill: page origins, a short list. */
const isOriginList: Check = (value) =>
  Array.isArray(value) && value.length > 0 && value.length <= 20 && value.every(isPageOrigin);
const isUserHandle: Check = isBase64Url(1, 86);
const isCredentialIds: Check = (value) =>
  Array.isArray(value) && value.length <= 256 && value.every(isBase64Url(1, 1366));
const isPasskeyAlg: Check = (value) => value === -7 || value === -8 || value === -257;
const isAttachment: Check = (value) => value === 'platform' || value === 'cross-platform';

/**
 * Largest key file accepted. KeePassXC takes any file as a key file; real
 * ones are a few hundred bytes, an old-style photo a few megabytes.
 */
export const KEY_FILE_MAX_BYTES = 10 * 1024 * 1024;
const isBase64 =
  (maxBytes: number): Check =>
  (value) =>
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= Math.ceil(maxBytes / 3) * 4 &&
    value.length % 4 === 0 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value);
const isKeyFile: Check = isBase64(KEY_FILE_MAX_BYTES);

/** Exactly these keys (optional ones may be missing), each value valid. */
export function matches(
  value: unknown,
  required: Record<string, Check>,
  optional: Record<string, Check> = {},
): boolean {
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

export const ENTRY_LIMITS = {
  title: 500,
  url: 2048,
  userName: 500,
  password: 4096,
  notes: 10_000,
} as const;
const ENTRY_SHAPE: Record<keyof EntryInput, Check> = {
  title: text(ENTRY_LIMITS.title),
  url: text(ENTRY_LIMITS.url),
  userName: text(ENTRY_LIMITS.userName),
  password: text(ENTRY_LIMITS.password),
  notes: text(ENTRY_LIMITS.notes),
};
const isEntryInput: Check = (value) => matches(value, ENTRY_SHAPE);
const isEntryPatch: Check = (value) => matches(value, {}, ENTRY_SHAPE);
// Site rules and custom fields can be long lists; the sanitizer bounds them.
const isSettingsPatch: Check = (value) =>
  isObject(value) &&
  Object.keys(value).every((key) => key in sanitizeSettings({})) &&
  JSON.stringify(value).length < 400_000;

const UI_SHAPES: Record<UiRequest['kind'], [Record<string, Check>, Record<string, Check>?]> = {
  state: [{}],
  'tab.logins': [{}, { tabId: isTabId }],
  'tab.fill': [{ tabId: isTabId, entryId: isEntryId }, { mode: isTabFillMode }],
  'tab.fill_totp': [{ tabId: isTabId, entryId: isEntryId }],
  'tab.fill_item': [{ tabId: isTabId, entryId: isEntryId }, { allow: isOriginList }],
  'tab.choose_fields': [{ tabId: isTabId }],
  'tab.redetect': [{ tabId: isTabId }],
  'tab.read': [{ tabId: isTabId }],
  'vault.list': [{}],
  'vault.groups': [{}],
  'vault.unlock': [
    { vaultId: isVaultId, password: text(4096) },
    { keyFile: isKeyFile, rememberKeyFile: isBoolean },
  ],
  'vault.key_files': [{}],
  'vault.key_file_set': [{ vaultId: isVaultId, keyFile: isKeyFile }],
  'vault.key_file_forget': [{ vaultId: isVaultId }],
  'vault.lock': [{}],
  'vault.sync': [{}],
  'vault.rollback': [{ choice: isChoice }, { vaultId: isVaultId }],
  'vault.export_pending': [{}, { vaultId: isVaultId }],
  'vault.discard_pending': [{}, { vaultId: isVaultId }],
  'entry.search': [{ query: text(200) }, { type: isType }],
  'entry.detail': [{ entryId: isEntryId }],
  'entry.reveal': [{ entryId: isEntryId }],
  'entry.copy': [{ entryId: isEntryId, field: isField }],
  'entry.reveal_field': [{ entryId: isEntryId, field: isTypedField }],
  'entry.copy_field': [{ entryId: isEntryId, field: isTypedField }],
  'entry.totp': [{ entryId: isEntryId }],
  'entry.copy_totp': [{ entryId: isEntryId }],
  'entry.delete': [{ entryId: isEntryId }],
  'entry.add': [{ fields: isEntryInput }, { groupId: isGroupIdOrNull }],
  'entry.update': [{ entryId: isEntryId, fields: isEntryPatch }],
  'entry.same': [{ url: text(ENTRY_LIMITS.url), userName: text(ENTRY_LIMITS.userName) }],
  'notice.dismiss': [{ key: nonEmpty(80) }, { vaultId: isVaultId }],
  'auth.login': [{ server: isServerOrigin }],
  'auth.paste': [{ server: isServerOrigin, token: nonEmpty(2048) }],
  'auth.logout': [{}],
  'auth.info': [{}],
  'settings.save': [{ patch: isSettingsPatch }],
  'integration.info': [{}],
  'integration.forget_access': [{}],
  'quick.list': [{}],
  'quick.register': [
    {
      vaultId: isVaultId,
      credentialId: isCredentialId,
      prfSalt: isBase64Of32,
      prfOutput: isBase64Of32,
      label: isPasskeyLabel,
    },
  ],
  'quick.unlock': [{ vaultId: isVaultId, credentialId: isCredentialId, prfOutput: isBase64Of32 }],
  'quick.remove': [{ vaultId: isVaultId, credentialId: isCredentialId }],
  'pin.set': [{ pin: isPin }],
  'pin.unlock': [{ vaultId: isVaultId, pin: isPin }],
  'pin.clear': [{}],
};

/** Own property only: `toString`, `__proto__` and friends are not message kinds. */
export function shapeOf<T>(table: Record<string, T>, name: unknown): T | undefined {
  return typeof name === 'string' && Object.hasOwn(table, name) ? table[name] : undefined;
}

/** Service worker side: a well-formed UI request (with `to` removed), else null. */
export function parseUiRequest(message: unknown): UiRequest | null {
  if (!isObject(message) || message.to !== 'background' || typeof message.kind !== 'string')
    return null;
  const shape = shapeOf(UI_SHAPES, message.kind);
  if (!shape) return null;
  const { to: _to, ...rest } = message;
  return matches(rest, { kind: () => true, ...shape[0] }, shape[1])
    ? (rest as unknown as UiRequest)
    : null;
}

const ENGINE_SHAPES: Record<EngineRequest['op'], [Record<string, Check>, Record<string, Check>?]> =
  {
    status: [{}],
    vaults: [{ refresh: isBoolean }],
    unlock: [
      { vaultId: isVaultId, password: text(4096) },
      { keyFile: isKeyFile, rememberKeyFile: isBoolean },
    ],
    key_files: [{}],
    key_file_set: [{ vaultId: isVaultId, keyFile: isKeyFile }],
    key_file_forget: [{ vaultId: isVaultId }],
    lock: [{ reason: text(20) }],
    sync: [{}],
    rollback: [{ choice: isChoice }, { vaultId: isVaultId }],
    export_pending: [{}, { vaultId: isVaultId }],
    discard_pending: [{}, { vaultId: isVaultId }],
    logins: [{ url: text(8192) }, { formUrl: text(8192), httpAuth: isBoolean }],
    fill_values: [
      { entryId: isEntryId, url: text(8192) },
      { formUrl: text(8192), httpAuth: isBoolean },
    ],
    item_values: [{ entryId: isEntryId, tokens: isFillTokens }],
    totp: [{ entryId: isEntryId }, { url: text(8192), formUrl: text(8192) }],
    copy_totp: [{ entryId: isEntryId, clearAfterSeconds: (v) => Number.isSafeInteger(v) }],
    access: [{ entryId: isEntryId, url: text(8192) }, { formUrl: text(8192) }],
    remember_access: [{ entryId: isEntryId, url: text(8192), allow: isBoolean }],
    forget_access: [{}],
    compare: [{ entryId: isEntryId, password: text(ENTRY_LIMITS.password) }],
    skip_submit: [{ entryId: isEntryId }],
    groups: [{}],
    delete: [{ entryId: isEntryId }],
    search: [{ query: text(200) }, { type: isType }],
    detail: [{ entryId: isEntryId }],
    reveal: [{ entryId: isEntryId }],
    copy: [
      { entryId: isEntryId, field: isField, clearAfterSeconds: (v) => Number.isSafeInteger(v) },
    ],
    reveal_field: [{ entryId: isEntryId, field: isTypedField }],
    copy_field: [
      {
        entryId: isEntryId,
        field: isTypedField,
        clearAfterSeconds: (v) => Number.isSafeInteger(v),
      },
    ],
    add: [{ fields: isEntryInput }, { groupId: isGroupIdOrNull, icon: isIcon }],
    update: [{ entryId: isEntryId, fields: isEntryPatch }],
    same: [{ url: text(ENTRY_LIMITS.url), userName: text(ENTRY_LIMITS.userName) }],
    dismiss: [{ key: nonEmpty(80) }, { vaultId: isVaultId }],
    configure: [
      { matchScheme: isBoolean },
      { bestMatchOnly: isBoolean, allowExpired: isBoolean, searchAll: isBoolean },
    ],
    forget: [{}],
    quick_list: [{}],
    quick_register: [
      {
        vaultId: isVaultId,
        credentialId: isCredentialId,
        prfSalt: isBase64Of32,
        prfOutput: isBase64Of32,
        label: isPasskeyLabel,
      },
    ],
    quick_unlock: [{ vaultId: isVaultId, credentialId: isCredentialId, prfOutput: isBase64Of32 }],
    quick_remove: [{ vaultId: isVaultId, credentialId: isCredentialId }],
    pin_seal: [{ pin: isPin }],
    pin_unlock: [{ vaultId: isVaultId, pin: isPin, bundle: isSealedBundle, lockSeq: isLockSeq }],
    passkey_candidates: [{ rpId: isRpId }, { allow: isCredentialIds }],
    passkey_excluded: [{ rpId: isRpId, ids: isCredentialIds }],
    passkey_same_user: [{ rpId: isRpId, userHandle: isUserHandle }],
    passkey_register: [
      {
        origin: isPageOrigin,
        rpId: isRpId,
        rpName: text(1024),
        userName: text(1024),
        userHandle: isUserHandle,
        challenge: isChallenge,
        alg: isPasskeyAlg,
        attachment: isAttachment,
        credProps: isBoolean,
      },
      { entryId: isEntryId, groupId: isGroupIdOrNull },
    ],
    passkey_assert: [
      { entryId: isEntryId, origin: isPageOrigin, rpId: isRpId, challenge: isChallenge },
    ],
  };

/** Offscreen side: a well-formed engine request, else null. */
export function parseEngineRequest(message: unknown): EngineRequest | null {
  if (!isObject(message) || message.to !== 'offscreen' || !isObject(message.request)) return null;
  const request = message.request;
  const shape = shapeOf(ENGINE_SHAPES, request.op);
  return shape && matches(request, { op: () => true, ...shape[0] }, shape[1])
    ? (request as unknown as EngineRequest)
    : null;
}

/** Service worker side: a well-formed engine event, else null. */
export function parseEngineEvent(message: unknown): EngineEvent | null {
  if (!isObject(message) || message.to !== 'background') return null;
  switch (message.kind) {
    case 'engine.token':
      return matches(message, {
        to: () => true,
        kind: () => true,
        force: (v) => typeof v === 'boolean',
      })
        ? { kind: 'engine.token', force: message.force as boolean }
        : null;
    case 'engine.unauthorized':
      return matches(message, { to: () => true, kind: () => true })
        ? { kind: 'engine.unauthorized' }
        : null;
    case 'engine.revoked':
      return matches(message, { to: () => true, kind: () => true, deviceId: isVaultId })
        ? { kind: 'engine.revoked', deviceId: message.deviceId as string }
        : null;
    case 'engine.changed':
      return matches(message, { to: () => true, kind: () => true, status: isObject })
        ? { kind: 'engine.changed', status: message.status as unknown as EngineStatus }
        : null;
    case 'engine.pin_void':
      return matches(message, {
        to: () => true,
        kind: () => true,
        vaultId: (v) => v === null || isVaultId(v),
      })
        ? { kind: 'engine.pin_void', vaultId: message.vaultId as string | null }
        : null;
    case 'engine.scheme':
      return matches(message, {
        to: () => true,
        kind: () => true,
        dark: (v) => typeof v === 'boolean',
      })
        ? { kind: 'engine.scheme', dark: message.dark as boolean }
        : null;
    case 'engine.look': {
      const look = matches(message, { to: () => true, kind: () => true, look: () => true })
        ? toAccountLook(message.look)
        : null;
      return look ? { kind: 'engine.look', look } : null;
    }
    default:
      return null;
  }
}

// ------------------------------------------------------------------ bytes

/** Runtime messages are JSON: binary data (key files, kept changes) travels as base64. */
export function bytesToBase64(buffer: ArrayBuffer): string {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

// ------------------------------------------------------------------ errors

export interface ErrorReply {
  error: string;
}

export function isErrorReply(value: unknown): value is ErrorReply {
  return isObject(value) && typeof value.error === 'string' && Object.keys(value).length === 1;
}

/** Error codes travel as stable strings (`offline`, `wrong_password`, …), never secrets. */
export class ExtensionError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'ExtensionError';
    this.code = code;
  }
}

export function errorCode(error: unknown): string {
  if (error instanceof ExtensionError) return error.code;
  if (isObject(error) && typeof error.code === 'string' && /^[a-z_]{1,40}$/.test(error.code))
    return error.code;
  return 'generic';
}

type WithoutTo<T> = T extends unknown ? Omit<T, 'to'> : never;

/** Sends a request from an extension page to the service worker. */
export async function askBackground<T>(message: WithoutTo<UiRequest>): Promise<T> {
  const reply: unknown = await chrome.runtime.sendMessage({ to: 'background', ...message });
  if (isErrorReply(reply)) throw new ExtensionError(reply.error);
  return reply as T;
}
