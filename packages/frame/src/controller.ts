/**
 * Frame state machine: create, unlock, edit, sync and lock a vault, plus the
 * M3 data management (groups, recycle bin, full entry editing, history,
 * clone, move, search, vault settings, master key, backups, import, export),
 * M5 security features (passkey quick unlock, rollback warnings across
 * sessions, emergency kit) and M6 reports (health check, HIBP, statistics,
 * browser statistics), statistics for Home Assistant sensors, custom icon
 * maintenance, the Lovelace card's read-only mode, M8 passkeys kept in
 * entries (report, `.passkey` import and export), and M9: several open
 * vaults (one shown, the others kept open), AutoOpen, shared vaults opened
 * with the user's sharing key, members and key rotation, KeeShare group
 * containers and groups restricted to one browser.
 *
 * No DOM here, so it runs under Vitest with a fake shell port. Plaintext only
 * lives in the open kdbxweb database and in values returned to the frame UI;
 * outgoing messages carry ciphertext and metadata only (invariant I2).
 */
import {
  DEFAULT_PREFS,
  isUserId,
  parsePrefsFile,
  prefsFile,
  toBackupInfo,
  toDeviceInfo,
  toDirectoryUser,
  toIdentityInfo,
  toMembersView,
  toPrefs,
  toQuickUnlockInfo,
  toVaultMeta,
  type BackupInfo,
  type DeviceInfo,
  type DirectoryUser,
  type Envelope,
  type FrameMode,
  type IdentityInfo,
  type MembersView,
  type QuickUnlockInfo,
  type InitMessage,
  type PendingStash,
  type Prefs,
  type ServerEvent,
  type VaultMeta,
} from '@haskp/core/frame-protocol';
import { passwordEntropy, qualityOf, type Quality } from '@haskp/core/generator/password';
import {
  ContainerError,
  copyIntoVault,
  exportCsv,
  exportGroupContainer,
  exportHtml,
  exportXml,
  importKdbx,
  mergeContainer,
  readContainer,
  type ContainerMergeSummary,
  type HtmlLabels,
  type ImportSummary,
} from '@haskp/core/io';
import {
  groupOrDefault,
  importedPasskeysGroup,
  importPasskeyFile,
  passkeyFileFromEntry,
  passkeyFileName,
  passkeyZip,
  serializePasskeyFile,
  type PasskeyFile,
} from '@haskp/core/passkeys';
import { resolvePlaceholders } from '@haskp/core/placeholders';
import {
  browserStatistics,
  excludeFromReports,
  expireEntries,
  healthReport,
  HIBP_PREFIX_LENGTH,
  hibpHashes,
  hibpItems,
  parseRange,
  passkeyReport,
  removeBrowserSettings,
  statsWarnings,
  securityScore,
  summaryOf,
  vaultStats,
  type SecurityScore,
  type BrowserStatsItem,
  type HealthOptions,
  type HealthReport,
  type HibpItem,
  type PasskeyReportItem,
  type StatsWarnings,
  type VaultStats,
} from '@haskp/core/reports';
import { searchEntryIds } from '@haskp/core/search';
import * as sharing from '@haskp/core/sharing';
import { entropyBits, MIN_MASTER_SCORE, passwordStrength } from '@haskp/core/strength';
import {
  bundleBase64ToBytes,
  credentialsFromKeyParts,
  isSealedBundle,
  keyPartsOf,
  openKeyParts,
  prfKey,
  QuickUnlockError,
  sealKeyParts,
  wipeKeyParts,
  type KeyParts,
  type SealedBundle,
} from '@haskp/core/quickunlock';
import { ServerRolledBackError, SyncClient, SyncConflictError } from '@haskp/core/sync';
import { generateTotp, readTotp, type TotpSettings } from '@haskp/core/totp';
import * as vault from '@haskp/core/vault';
import { themeFile, type ThemeDraft } from '@haskp/core/theme/custom';
import {
  benchmarkKdf,
  ErrorCodes,
  isHttpUrl,
  isKdbxError,
  makeCredentials,
  saveVault,
  summarizeEntries,
  type AttachmentChanges,
  type CloneOptions,
  type EntryData,
  type EntryEdit,
  type EntryFields,
  type EntrySummary,
  type GeneralSettings,
  type GroupFields,
  type GroupNode,
  type HistoryItem,
  type IconUsage,
  type Kdbx,
  type KdbxEntry,
  type KdfSettings,
  type SecurityInfo,
  type SecuritySettings,
} from '@haskp/core/vault';
import type { KdbxCredentials } from 'kdbxweb';
import type { ClipboardService } from './clipboard';
import type { KitFacts } from './emergency-kit';
import { ShellError, type ShellLink } from './shell-link';
import { PortTransport } from './transport';

export type Screen = 'create' | 'unlock' | 'unlocked';
export type Busy =
  | null
  | 'measuring'
  | 'encrypting'
  | 'uploading'
  | 'unlocking'
  | 'saving_settings'
  | 'restoring'
  | 'passkey'
  | 'sharing';
/** `paused`: the server went back in time and the user has not chosen yet. */
export type SyncStatus = 'saved' | 'saving' | 'offline' | 'stashed' | 'paused';
export type LockReason = 'manual' | 'idle' | 'hidden' | 'remote' | 'deleted';
export type ExportFormat = 'kdbx' | 'csv' | 'xml' | 'html';

export interface Notice {
  key: string;
  params?: Record<string, string | number>;
  tone: 'info' | 'warning' | 'error';
}

export interface Toast {
  key: string;
  params?: Record<string, string | number>;
}

/** The "Have I Been Pwned" check of the open vault (M6). */
export interface HibpState {
  running: boolean;
  /** Ranges answered so far, of `total` (one per distinct hash prefix). */
  done: number;
  total: number;
  /** Passwords found so far; the view turns them into rows. */
  found: number;
  /** i18n key: why the check stopped early (the results so far are kept). */
  error: string | null;
  /** When the last complete check finished. */
  checkedAt: number | null;
}

export const IDLE_HIBP: Readonly<HibpState> = Object.freeze({
  running: false,
  done: 0,
  total: 0,
  found: 0,
  error: null,
  checkedAt: null,
});

/** This user's sharing key (M9). */
export interface SharingState {
  /** This browser can make X25519 keys and Home Assistant named the user (null: not checked yet). */
  supported: boolean | null;
  /** The server's record of the key: its public half and the vault keeping the private half. */
  identity: IdentityInfo | null;
  /** The record was loaded (false: not yet, or it failed). */
  loaded: boolean;
  /** The vault keeping the key is open and holds this very key: shared vaults open without a password. */
  ready: boolean;
  /** That vault is open but its key is missing or different: set sharing up again. */
  broken: boolean;
  /** Five words naming the key, to compare with the people one shares with. */
  fingerprint: string[] | null;
}

export const NO_SHARING: Readonly<SharingState> = Object.freeze({
  supported: null,
  identity: null,
  loaded: false,
  ready: false,
  broken: false,
  fingerprint: null,
});

/** A shared vault came from an owner key other than the one accepted before (M9). */
export interface OwnerKeyChange {
  vaultId: string;
  ownerId: string;
  ownerName: string;
  /** Fingerprints of the key accepted before and of the new one. */
  before: string[];
  after: string[];
}

/** What opening the vaults an unlocked vault names (AutoOpen) did (M9). */
export interface AutoOpenOutcome {
  opened: number;
  /** Entries that name a key file: KeePassXC opens those, a browser cannot. */
  needsKeyFile: number;
  failed: number;
}

export interface FrameState {
  /** `card`: the Lovelace card's read-only view (M6). */
  mode: FrameMode;
  /** Card mode: the vault the card is set to show does not exist (any more). */
  cardVaultMissing: boolean;
  screen: Screen;
  vaults: VaultMeta[];
  selectedVaultId: string | null;
  busy: Busy;
  /** i18n key of the current form error. */
  error: string | null;
  /** Every entry, recycle bin included (flagged); views filter. */
  entries: EntrySummary[];
  groups: GroupNode | null;
  tags: string[];
  savedSearches: Record<string, string>;
  /** Custom icon id → data URL (PNG). */
  iconUrls: Record<string, string>;
  commonUserNames: string[];
  /** Security score of the open vault (M11 header band); null until computed. */
  security: SecurityScore | null;
  /** KDBX version of the open vault, e.g. 4.0 (3.1 gets an upgrade notice). */
  vaultVersion: { major: number; minor: number } | null;
  /** Entries that expired or expire soon, counted when the vault was unlocked. */
  expiringCount: number;
  sync: SyncStatus;
  notices: Notice[];
  /** In this session the server went back in time; we hold the newer copy. */
  rolledBack: { server: number; seen: number } | null;
  /** The server's copy is older than one this browser opened before (M5). */
  olderServerCopy: { server: number; seen: number } | null;
  unsavedPrompt: boolean;
  prefs: Prefs;
  pending: PendingStash[];
  unreadablePending: string[];
  haLanguage: string;
  /** Connected browsers (null until loaded). */
  devices: DeviceInfo[] | null;
  devicesError: boolean;
  /** Backup ring of the open vault (null until loaded). */
  backups: BackupInfo[] | null;
  backupsError: boolean;
  /** Passkeys for panel quick unlock, all vaults (null until loaded, M5). */
  passkeys: QuickUnlockInfo[] | null;
  passkeysError: boolean;
  /** Offer the emergency kit (right after a vault was created, M5). */
  kitOffer: boolean;
  hibp: HibpState;
  /** The browser window is the active one (M7 `hide_when_inactive`). */
  windowActive: boolean;
  /** Vaults open in this frame, the shown one first (M9). */
  openVaultIds: string[];
  /** Open vaults with changes not uploaded yet (M9). */
  unsavedVaultIds: string[];
  sharing: SharingState;
  /** People of the shown shared vault (null until loaded). */
  members: MembersView | null;
  /** i18n key: loading them failed. */
  membersError: string | null;
  /** People this user can share with (null until loaded). */
  directory: DirectoryUser[] | null;
  directoryError: boolean;
  /** Waiting for the user: a shared vault's owner key changed. */
  ownerKeyChanged: OwnerKeyChange | null;
}

export interface ControllerDeps {
  link: ShellLink;
  clipboard: ClipboardService;
  init: InitMessage;
  kdf?: () => Promise<KdfSettings>;
  download?: (name: string, data: ArrayBuffer, type?: string) => void;
  now?: () => number;
  /** How long statistics for Home Assistant wait for edits to settle (M6). */
  statsDelayMs?: number;
}

interface Session {
  vaultId: string;
  client: SyncClient;
  transport: PortTransport;
  credentials: KdbxCredentials;
  /** Merge conflicts already reported (`SyncClient.rescued` only grows). */
  rescuedSeen: number;
  /** While not shown: the server has a newer revision, pulled when shown again (M9). */
  stale: boolean;
  /** While not shown: the server went back in time (the prompt shows with the vault). */
  rolledBack: { server: number; seen: number } | null;
  /**
   * A shared vault took the key from its envelope after a key change and has
   * not synced with it yet (M9): if that key fails too, the vault closes.
   */
  keyRetried: boolean;
  /** The running answer to "the key changed"; errors meanwhile wait for it. */
  rekeying: Promise<void> | null;
}

/** The owner key a member remembers once a shared vault opened with it (M9). */
interface OwnerPin {
  ownerId: string;
  envelope: Envelope;
}

/** A shared vault's key from this user's envelope, and the owner key to remember on success. */
interface SharedKey {
  credentials: KdbxCredentials;
  pin: OwnerPin | null;
}

/** The owner key a member was shown (and may accept) for one shared vault. */
interface OwnerKeyPrompt {
  vaultId: string;
  ownerId: string;
  publicKey: string;
}

/** A sharing step that stopped; `key` is the i18n message (M9). */
class FlowError extends Error {
  constructor(readonly key: string) {
    super(key);
    this.name = 'FlowError';
  }
}

/** A member's envelope comes from another owner key than the one accepted before (M9). */
class OwnerKeyChangedError extends FlowError {
  constructor(
    readonly vaultId: string,
    readonly ownerId: string,
    readonly before: sharing.PublicKeyInfo,
    readonly envelope: Envelope,
  ) {
    super('sharing.owner_changed_title');
  }
}

/** i18n keys for sharing errors from the server and from `@haskp/core/sharing`. */
const SHARING_ERROR_KEYS: Record<string, string> = {
  no_identity: 'sharing.error_no_identity',
  identity_exists: 'sharing.error_identity_exists',
  identity_vault: 'sharing.error_identity_vault',
  identity_mismatch: 'sharing.error_identity_mismatch',
  members_changed: 'sharing.error_members_changed',
  envelopes_required: 'sharing.error_members_changed',
  stale_epoch: 'sharing.error_members_changed',
  not_shared: 'sharing.error_not_shared',
  shared_vault: 'sharing.error_shared_vault',
  vault_exists: 'errors.generic',
  unsupported: 'sharing.unsupported',
  wrong_recipient: 'sharing.error_wrong_recipient',
  envelope_failed: 'sharing.error_envelope',
  bad_record: 'sharing.error_envelope',
  owner_key_changed: 'sharing.owner_changed_title',
  not_pinned: 'sharing.error_not_pinned',
};

export function sharingErrorKey(error: unknown): string {
  if (error instanceof FlowError) return error.key;
  if (error instanceof sharing.SharingError)
    return SHARING_ERROR_KEYS[error.code] ?? 'errors.generic';
  if (error instanceof ShellError && Object.hasOwn(SHARING_ERROR_KEYS, error.code)) {
    return SHARING_ERROR_KEYS[error.code]!;
  }
  return errorKey(error);
}

const ERROR_KEYS: Record<string, string> = {
  too_large: 'errors.too_large',
  quota_exceeded: 'errors.quota_exceeded',
  rate_limited: 'errors.rate_limited',
  invalid_kdbx: 'errors.invalid_kdbx',
  not_found: 'errors.not_found',
  forbidden: 'errors.forbidden',
  revision_conflict: 'errors.revision_conflict',
  offline: 'errors.network',
  network: 'errors.network',
  timeout: 'errors.network',
  closed: 'errors.network',
};

const TRANSIENT = new Set(['offline', 'network', 'timeout', 'closed', 'rate_limited']);
/** Same limit as the server (`MAX_QUICK_UNLOCK_PER_VAULT`). */
export const MAX_PASSKEYS = 10;

/** i18n keys for quick unlock failures (WebAuthn codes come from the shell). */
const QUICK_ERROR_KEYS: Record<string, string> = {
  not_allowed: 'quick.cancelled',
  cancelled: 'quick.cancelled',
  unsupported: 'quick.unsupported',
  prf_unsupported: 'quick.prf_unsupported',
  failed: 'quick.failed',
  quota_exceeded: 'quick.limit',
  stale_epoch: 'quick.save_first',
};

export function quickErrorKey(error: unknown): string {
  if (error instanceof QuickUnlockError) {
    return error.code === 'stale' ? 'quick.stale' : 'quick.failed';
  }
  if (error instanceof ShellError && Object.hasOwn(QUICK_ERROR_KEYS, error.code)) {
    return QUICK_ERROR_KEYS[error.code]!;
  }
  return errorKey(error);
}

/** Bundles travel as base64 of their JSON (opaque to the server). */
export function encodeBundle(bundle: SealedBundle): string {
  return btoa(JSON.stringify(bundle));
}

export function decodeBundle(text: string): SealedBundle {
  let value: unknown;
  try {
    value = JSON.parse(atob(text));
  } catch {
    throw new QuickUnlockError('bad_bundle');
  }
  if (!isSealedBundle(value) || value.kind !== 'prf') throw new QuickUnlockError('bad_bundle');
  return value;
}
const PUSH_DEBOUNCE_MS = 300;
/** Statistics for Home Assistant wait until edits settle (M6). */
export const STATS_DEBOUNCE_MS = 3_000;
/** The security score waits this long after the last change (M11). */
export const SCORE_DEBOUNCE_MS = 400;
/** HIBP ranges asked at once. */
export const HIBP_CONCURRENCY = 4;
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 300_000];
const IDLE_CHECK_MS = 10_000;

export function errorKey(error: unknown): string {
  if (error instanceof ShellError) return ERROR_KEYS[error.code] ?? 'errors.generic';
  return 'errors.generic';
}

/** i18n key for a failed HIBP range (codes from the shell's hibp-proxy.ts). */
export function hibpErrorKey(error: unknown): string {
  const code = error instanceof ShellError ? error.code : '';
  if (code === 'rate_limited') return 'reports.hibp_error_rate_limited';
  if (['network', 'timeout', 'offline', 'closed'].includes(code)) {
    return 'reports.hibp_error_network';
  }
  return 'reports.hibp_error_failed';
}

export function strengthOf(password: string, label = ''): { score: number; acceptable: boolean } {
  const { score } = passwordStrength(password, label ? [label] : []);
  return { score, acceptable: score >= MIN_MASTER_SCORE };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function toBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Constant-time comparison of two composite key hashes. */
function sameBytes(a: ArrayBuffer, b: ArrayBuffer): boolean {
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

export class FrameController {
  readonly #link: ShellLink;
  readonly #clipboard: ClipboardService;
  readonly #kdf: () => Promise<KdfSettings>;
  readonly #download: (name: string, data: ArrayBuffer, type?: string) => void;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  readonly #toastListeners = new Set<(toast: Toast) => void>();
  readonly #iconCache = new Map<string, string>();
  readonly #qualityCache = new Map<string, Quality>();
  /** zxcvbn entropy per entry, for the reports (M6); edits drop their entries. */
  readonly #entropyCache = new Map<string, { stamp: string; bits: number }>();
  #state: FrameState;
  /** The vault shown. */
  #session: Session | null = null;
  /** The other open vaults, kept open in the background (M9). */
  readonly #parked = new Map<string, Session>();
  /** This user's Home Assistant id ('' when the shell did not say: no sharing). */
  readonly #userId: string;
  /** The Home Assistant address the panel is open at (M11 first-run guide), or ''. */
  readonly haUrl: string;
  /** The private sharing key, while the vault keeping it is open (M9). */
  #identity: sharing.Identity | null = null;
  /** Shared vaults getting a new key right now, and how that ends. */
  readonly #rotations = new Map<string, Promise<string | null>>();
  /** The changed owner key shown to the user, bound to the exact key (M9). */
  #ownerKeyPrompt: OwnerKeyPrompt | null = null;
  /** While opening after the user accepted a changed owner key: that key. */
  #acceptedOwnerKey: OwnerKeyPrompt | null = null;
  /**
   * The key a shared vault's changes were kept under when its key changed and
   * the new one could not be used yet (M9): the user never knew that key, so
   * the kept changes open with it once the vault opens again. Memory only,
   * forgotten when the vaults lock.
   */
  readonly #stashKeys = new Map<string, KdbxCredentials>();
  #queue: Promise<unknown> = Promise.resolve();
  #pushTimer: ReturnType<typeof setTimeout> | undefined;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #retryIndex = 0;
  #hiddenTimer: ReturnType<typeof setTimeout> | undefined;
  #idleTimer: ReturnType<typeof setInterval> | undefined;
  #lastActivity: number;
  #statsTimer: ReturnType<typeof setTimeout> | undefined;
  #scoreTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #statsDelayMs: number;
  /** The last statistics sent for the open vault (only changes are sent). */
  #lastStats = '';
  /** Full SHA-1 → count of the passwords found by the last HIBP check. */
  #hibpFound = new Map<string, number>();
  /** Bumped to stop a running HIBP check. */
  #hibpRun = 0;

  constructor(deps: ControllerDeps) {
    this.#link = deps.link;
    this.#clipboard = deps.clipboard;
    this.#kdf = deps.kdf ?? (async () => (await benchmarkKdf()).settings);
    this.#download = deps.download ?? (() => undefined);
    this.#now = deps.now ?? Date.now;
    this.#statsDelayMs = deps.statsDelayMs ?? STATS_DEBOUNCE_MS;
    this.#lastActivity = this.#now();
    this.#userId = deps.init.user_id ?? '';
    this.haUrl = deps.init.ha_url ?? '';
    const vaults = deps.init.vaults.map(toVaultMeta).filter((v): v is VaultMeta => v !== null);
    const mode: FrameMode = deps.init.mode === 'card' ? 'card' : 'panel';
    const pinned = mode === 'card' ? deps.init.vault_id : undefined;
    this.pinnedVaultId = pinned ?? null;
    const cardVaultMissing =
      pinned !== undefined && !vaults.some((vault) => vault.vault_id === pinned);
    this.#state = {
      mode,
      cardVaultMissing,
      screen: vaults.length > 0 ? 'unlock' : 'create',
      vaults,
      selectedVaultId: pinned ?? vaults[0]?.vault_id ?? null,
      busy: null,
      error: null,
      entries: [],
      groups: null,
      tags: [],
      savedSearches: {},
      iconUrls: {},
      commonUserNames: [],
      security: null,
      vaultVersion: null,
      expiringCount: 0,
      sync: 'saved',
      notices: [],
      rolledBack: null,
      olderServerCopy: null,
      unsavedPrompt: false,
      prefs: { ...DEFAULT_PREFS, generator: { ...DEFAULT_PREFS.generator } },
      pending: [...deps.init.pending],
      unreadablePending: [],
      haLanguage: deps.init.language,
      devices: null,
      devicesError: false,
      backups: null,
      backupsError: false,
      passkeys: null,
      passkeysError: false,
      kitOffer: false,
      hibp: { ...IDLE_HIBP },
      windowActive: true,
      openVaultIds: [],
      unsavedVaultIds: [],
      sharing: { ...NO_SHARING },
      members: null,
      membersError: null,
      directory: null,
      directoryError: false,
      ownerKeyChanged: null,
    };
  }

  /** Card mode: the vault the card's configuration names (null: the first one). */
  readonly pinnedVaultId: string | null;

  /** The card shows one vault, read-only (M6). */
  get readOnly(): boolean {
    return this.#state.mode === 'card';
  }

  // ------------------------------------------------------------ plumbing

  get state(): FrameState {
    return this.#state;
  }

  get unlocked(): boolean {
    return this.#session !== null;
  }

  /** Language the UI should use: the preference, or Home Assistant's. */
  get language(): string {
    return this.#state.prefs.language === 'auto'
      ? this.#state.haLanguage
      : this.#state.prefs.language;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  onToast(listener: (toast: Toast) => void): () => void {
    this.#toastListeners.add(listener);
    return () => this.#toastListeners.delete(listener);
  }

  #set(patch: Partial<FrameState>): void {
    this.#state = { ...this.#state, ...patch };
    this.#listeners.forEach((listener) => listener());
  }

  #toast(key: string, params?: Record<string, string | number>): void {
    const toast: Toast = params ? { key, params } : { key };
    this.#toastListeners.forEach((listener) => listener(toast));
  }

  toast(key: string, params?: Record<string, string | number>): void {
    this.#toast(key, params);
  }

  #notice(notice: Notice): void {
    const others = this.#state.notices.filter((existing) => existing.key !== notice.key);
    this.#set({ notices: [...others, notice] });
  }

  dismissNotice(key: string): void {
    this.#set({ notices: this.#state.notices.filter((notice) => notice.key !== key) });
  }

  /** Serialises operations on the sync client (pull and push never overlap). */
  #enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async start(): Promise<void> {
    this.#link.listen({
      event: (event) => void this.#onServerEvent(event),
      language: (language) => this.#set({ haLanguage: language }),
      windowActive: (active) => this.#setWindowActive(active),
    });
    try {
      const result = (await this.#link.ws('prefs/get')) as { prefs?: unknown };
      const prefs = toPrefs(result.prefs);
      if (prefs) this.#set({ prefs });
    } catch {
      // Defaults are fine; preferences are a convenience.
    }
    await this.loadPasskeys();
    await this.loadSharing();
    this.#idleTimer = setInterval(() => this.checkIdle(), IDLE_CHECK_MS);
  }

  dispose(): void {
    clearInterval(this.#idleTimer);
    this.#teardown();
  }

  // ------------------------------------------------------------ screens

  showCreate(): void {
    this.#set({ screen: 'create', error: null });
  }

  /** The unlock screen; with vaults open it offers the first one not open yet (M9). */
  showUnlock(): void {
    if (this.#state.vaults.length === 0) return;
    const open = new Set(this.#state.openVaultIds);
    const closed = this.#state.vaults.find((vault) => !open.has(vault.vault_id));
    this.#set({
      screen: 'unlock',
      error: null,
      ...(open.size > 0 && closed ? { selectedVaultId: closed.vault_id } : {}),
    });
  }

  /** Back from the unlock or create screen to the vault shown before (M9). */
  backToVault(): void {
    const session = this.#session;
    if (session) this.#set({ screen: 'unlocked', selectedVaultId: session.vaultId, error: null });
  }

  selectVault(vaultId: string): void {
    if (this.#state.cardVaultMissing) return;
    if (this.#state.vaults.some((vault) => vault.vault_id === vaultId)) {
      this.#set({ selectedVaultId: vaultId, error: null });
    }
  }

  // ------------------------------------------------------------ open vaults (M9)

  #meta(vaultId: string): VaultMeta | undefined {
    return this.#state.vaults.find((vault) => vault.vault_id === vaultId);
  }

  #sessionOf(vaultId: string): Session | undefined {
    return this.#session?.vaultId === vaultId ? this.#session : this.#parked.get(vaultId);
  }

  /** The open vaults, the shown one first. */
  #sessions(): Session[] {
    return [...(this.#session ? [this.#session] : []), ...this.#parked.values()];
  }

  isOpen(vaultId: string): boolean {
    return this.#sessionOf(vaultId) !== undefined;
  }

  #syncOpenIds(): void {
    const sessions = this.#sessions();
    const open = sessions.map((session) => session.vaultId);
    const unsaved = sessions.filter((s) => s.client.dirty).map((s) => s.vaultId);
    const same = (a: string[], b: string[]) =>
      a.length === b.length && a.every((id, i) => id === b[i]);
    if (same(open, this.#state.openVaultIds) && same(unsaved, this.#state.unsavedVaultIds)) return;
    this.#set({ openVaultIds: open, unsavedVaultIds: unsaved });
  }

  /** Is this vault shared (it opens with sharing keys, not a password)? */
  isShared(vaultId: string | null): boolean {
    return Boolean(vaultId && this.#meta(vaultId)?.share);
  }

  /** The vault whose password (or passkey) opens this one: a shared vault opens through the vault keeping the sharing key. */
  unlockTarget(vaultId: string | null): string | null {
    if (!vaultId || !this.isShared(vaultId)) return vaultId;
    return this.#state.sharing.identity?.vault_id ?? null;
  }

  /** Shows an open vault; the one shown before stays open in the background. */
  async switchVault(vaultId: string): Promise<boolean> {
    const session = this.#sessionOf(vaultId);
    if (!session) return false;
    if (session !== this.#session) {
      await this.flush();
      this.#show(session);
    } else {
      this.backToVault();
    }
    this.touch();
    return true;
  }

  /** Makes a session the shown one, keeping the shown one open in the background. */
  #show(session: Session): void {
    const previous = this.#session;
    if (previous && previous !== session) {
      previous.rolledBack = this.#state.rolledBack;
      this.#parked.set(previous.vaultId, previous);
    }
    this.#parked.delete(session.vaultId);
    this.#session = session;
    this.#clearVaultView();
    this.#set({
      screen: 'unlocked',
      selectedVaultId: session.vaultId,
      busy: null,
      error: null,
      sync: session.rolledBack ? 'paused' : 'saved',
      rolledBack: session.rolledBack,
    });
    session.rolledBack = null;
    this.#noteOlderCopy(session.transport, session.client.revisionSeen);
    this.#refresh();
    this.#syncOpenIds();
    if (session.stale) {
      session.stale = false;
      void this.#enqueue(() => this.#pullSession(session));
    }
    if (this.#sessions().some((open) => open.client.dirty)) this.#schedulePush(0);
  }

  /** A new session object for an opened (or just created) vault. */
  #newSession(
    vaultId: string,
    client: SyncClient,
    transport: PortTransport,
    credentials: KdbxCredentials,
  ): Session {
    return {
      vaultId,
      client,
      transport,
      credentials,
      rescuedSeen: 0,
      stale: false,
      rolledBack: null,
      keyRetried: false,
      rekeying: null,
    };
  }

  /** Forgets what the views showed of the previous vault (caches, reports, timers). */
  #clearVaultView(): void {
    clearTimeout(this.#pushTimer);
    clearTimeout(this.#statsTimer);
    clearTimeout(this.#scoreTimer);
    this.#qualityCache.clear();
    this.#entropyCache.clear();
    this.#iconCache.clear();
    this.#lastStats = '';
    this.#hibpRun++;
    this.#hibpFound = new Map();
    this.#set({
      entries: [],
      groups: null,
      tags: [],
      savedSearches: {},
      iconUrls: {},
      commonUserNames: [],
      security: null,
      vaultVersion: null,
      expiringCount: 0,
      backups: null,
      rolledBack: null,
      olderServerCopy: null,
      kitOffer: false,
      unsavedPrompt: false,
      hibp: { ...IDLE_HIBP },
      members: null,
      membersError: null,
    });
  }

  /**
   * Closes one vault (deleted, removed from a share, or its key changed):
   * another open vault is shown instead, or the unlock screen.
   */
  #closeSession(session: Session): void {
    if (this.#session === session) {
      this.#session = null;
      this.#clearVaultView();
      const next = this.#parked.values().next().value;
      if (next) {
        this.#show(next);
      } else {
        clearTimeout(this.#retryTimer);
        this.#retryIndex = 0;
        this.#set({
          screen: this.#state.vaults.length > 0 ? 'unlock' : 'create',
          sync: 'saved',
          busy: null,
        });
      }
    } else {
      this.#parked.delete(session.vaultId);
    }
    if (session.vaultId === this.#state.sharing.identity?.vault_id) {
      this.#identity = null;
      this.#setSharing({ ready: false, broken: false });
    }
    this.#syncOpenIds();
  }

  // ------------------------------------------------------------ create

  async createVault(
    label: string,
    password: string,
    confirm: string,
    understood: boolean,
    keyFile?: ArrayBuffer,
  ): Promise<boolean> {
    const cleanLabel = label.replace(/\s+/g, ' ').trim();
    const error = !cleanLabel
      ? 'create.name_required'
      : password !== confirm
        ? 'create.mismatch'
        : !strengthOf(password, cleanLabel).acceptable
          ? 'create.too_weak'
          : !understood
            ? 'create.understand_required'
            : null;
    if (error) {
      this.#set({ error });
      return false;
    }
    try {
      this.#set({ busy: 'measuring', error: null });
      const kdf = await this.#kdf();
      this.#set({ busy: 'encrypting' });
      const db = vault.createVault({
        name: cleanLabel,
        password,
        kdf,
        ...(keyFile ? { keyFile } : {}),
      });
      const bytes = await saveVault(db);
      this.#set({ busy: 'uploading' });
      const meta = await this.#link.createVault(cleanLabel, bytes);
      this.#adoptCreated(meta, db, makeCredentials(password, keyFile));
      this.#set({ kitOffer: true });
      return true;
    } catch (caught) {
      this.#set({ busy: null, error: errorKey(caught) });
      return false;
    }
  }

  /** Shows a vault this frame just created and uploaded (the one shown before stays open). */
  #adoptCreated(meta: VaultMeta, db: Kdbx, credentials: KdbxCredentials): Session {
    const transport = this.#transport(meta.vault_id);
    const client = SyncClient.adopt(transport, credentials, db, meta.revision);
    const session = this.#newSession(meta.vault_id, client, transport, credentials);
    this.#set({
      vaults: [...this.#state.vaults.filter((v) => v.vault_id !== meta.vault_id), meta],
    });
    this.#show(session);
    this.touch();
    return session;
  }

  // ------------------------------------------------------------ unlock

  /**
   * Unlocks a vault with its master key. A shared vault opens with this
   * user's sharing key instead: the password is then the one of the vault
   * keeping that key, which opens too (M9). Vaults already open stay open.
   */
  async unlock(vaultId: string, password: string, keyFile?: ArrayBuffer): Promise<boolean> {
    const target = this.unlockTarget(vaultId);
    if (!this.#meta(vaultId)) return false;
    this.#set({ busy: 'unlocking', error: null, selectedVaultId: vaultId });
    if (!target || !this.#meta(target)) {
      this.#set({ busy: null, error: 'sharing.needs_key' });
      return false;
    }
    const credentials = makeCredentials(password, keyFile);
    if (target === vaultId) {
      const outcome = await this.#openSession(vaultId, credentials, 'unlock.wrong_password', true);
      if (outcome === 'ok') await this.#processAutoOpen(vaultId);
      return outcome === 'ok';
    }
    return this.#unlockThrough(vaultId, () =>
      this.#openSession(target, credentials, 'unlock.wrong_password', false),
    );
  }

  /**
   * Opens a shared vault after the vault keeping the sharing key: `openHolder`
   * opens that one (password or passkey) when it is not open yet.
   */
  async #unlockThrough(
    vaultId: string,
    openHolder: () => Promise<'ok' | 'wrong_key' | 'failed'>,
  ): Promise<boolean> {
    const holderId = this.#state.sharing.identity?.vault_id;
    if (holderId && !this.isOpen(holderId)) {
      if ((await openHolder()) !== 'ok') return false;
      await this.#processAutoOpen(holderId);
    }
    if (!this.#identity) {
      this.#set({
        busy: null,
        error: this.#state.sharing.broken ? 'sharing.key_broken' : 'sharing.needs_key',
      });
      return false;
    }
    return (await this.#openShared(vaultId, true)) === 'ok';
  }

  /** Opens a shared vault with the sharing key (the vault keeping it is open). */
  async openSharedVault(vaultId: string): Promise<boolean> {
    if (!this.isShared(vaultId)) return false;
    if (this.isOpen(vaultId)) return this.switchVault(vaultId);
    this.#set({ busy: 'unlocking', error: null, selectedVaultId: vaultId });
    return this.#unlockThrough(vaultId, async () => 'failed');
  }

  /**
   * Opens a vault with credentials; on failure sets `error` (the given key
   * for a wrong key). `show` makes it the shown vault; otherwise it opens in
   * the background (AutoOpen, the vault keeping the sharing key).
   */
  async #openSession(
    vaultId: string,
    credentials: KdbxCredentials,
    wrongKeyError: string,
    show: boolean,
  ): Promise<'ok' | 'wrong_key' | 'failed'> {
    const open = this.#sessionOf(vaultId);
    if (open) {
      if (show) this.#show(open);
      return 'ok';
    }
    const transport = this.#transport(vaultId);
    let client: SyncClient;
    try {
      client = await SyncClient.open(transport, credentials);
    } catch (caught) {
      const wrongKey = isKdbxError(caught, ErrorCodes.InvalidKey);
      const error = wrongKey
        ? wrongKeyError
        : isKdbxError(caught)
          ? 'unlock.corrupt'
          : errorKey(caught);
      this.#set({ busy: null, error });
      return wrongKey ? 'wrong_key' : 'failed';
    }
    // Opened meanwhile (two quick clicks): keep the first.
    if (this.#sessionOf(vaultId)) return 'ok';
    const session = this.#newSession(vaultId, client, transport, credentials);
    this.#set({
      notices: this.#state.notices.filter((n) => n.key !== 'sync.credentials_changed'),
    });
    if (show) {
      if (this.#session) await this.flush();
      this.#show(session);
      this.#countExpiring();
    } else {
      this.#parked.set(vaultId, session);
      this.#set({ busy: null });
      this.#syncOpenIds();
    }
    this.touch();
    await this.#mergePending(session);
    if (vaultId === this.#state.sharing.identity?.vault_id) await this.#checkIdentity();
    this.#rotateIfNeeded(session);
    return 'ok';
  }

  /** After a download: warn while the server's copy is older than one seen before (M5). */
  #noteOlderCopy(transport: PortTransport, revision: number): void {
    const seen = transport.olderThanSeen;
    this.#set({ olderServerCopy: seen !== undefined ? { server: revision, seen } : null });
  }

  /** KeePassXC shows expired and soon-expiring entries after unlocking. */
  #countExpiring(): void {
    const days = this.#state.prefs.expiring_days;
    if (days < 0) {
      this.#set({ expiringCount: 0 });
      return;
    }
    const limit = this.#now() + days * 86_400_000;
    const count = this.#state.entries.filter(
      (entry) => !entry.inRecycleBin && entry.expires && (entry.expiryTime ?? Infinity) < limit,
    ).length;
    this.#set({ expiringCount: count });
  }

  dismissExpiring(): void {
    this.#set({ expiringCount: 0 });
  }

  /** Merges ciphertext kept from an earlier session that could not be uploaded. */
  async #mergePending(session: Session): Promise<void> {
    const vaultId = session.vaultId;
    const stash = this.#state.pending.find((item) => item.vault_id === vaultId);
    if (!stash) return;
    let restored: SyncClient;
    try {
      restored = await this.#restoreStash(session, stash);
    } catch (caught) {
      if (isKdbxError(caught)) {
        this.#set({ unreadablePending: [...new Set([...this.#state.unreadablePending, vaultId])] });
      }
      return;
    }
    session.client = restored;
    let rolledBack = false;
    await this.#enqueue(async () => {
      try {
        if ((await restored.pull()) === 'server_rolled_back') {
          // The kept changes are newer than the server: the user chooses (PLAN.md §4.6).
          const latest = await session.transport.latestRevision();
          this.#rolledBack(session, { server: latest, seen: restored.revisionSeen });
          rolledBack = true;
        }
      } catch {
        // Offline: keep the restored state dirty; push retries later.
      }
    });
    if (this.#session === session) this.#refresh();
    this.#set({ pending: this.#state.pending.filter((item) => item !== stash) });
    this.#stashKeys.delete(vaultId);
    this.#syncOpenIds();
    if (!rolledBack) this.#schedulePush(0);
  }

  /**
   * Opens kept changes with the vault's key, or with the key they were kept
   * under in this frame (a shared vault got a new key meanwhile, M9); those
   * then merge with, and upload under, the vault's current key.
   */
  async #restoreStash(session: Session, stash: PendingStash): Promise<SyncClient> {
    const snapshot = {
      revisionSeen: stash.base_revision,
      dirty: true,
      lastSyncedAt: stash.last_synced_at,
      editState: {},
    };
    try {
      return await SyncClient.restore(
        session.transport,
        session.credentials,
        stash.data.slice(0),
        snapshot,
      );
    } catch (caught) {
      const earlier = this.#stashKeys.get(session.vaultId);
      if (!earlier || !isKdbxError(caught, ErrorCodes.InvalidKey)) throw caught;
      const restored = await SyncClient.restore(
        session.transport,
        earlier,
        stash.data.slice(0),
        snapshot,
      );
      restored.useServerCredentials(session.credentials);
      return restored;
    }
  }

  /** The server went back in time for this vault: nothing is uploaded until the user chooses. */
  #rolledBack(session: Session, info: { server: number; seen: number }): void {
    if (this.#session === session) this.#set({ rolledBack: info, sync: 'paused' });
    else session.rolledBack = info;
  }

  downloadPending(vaultId: string): void {
    const stash = this.#state.pending.find((item) => item.vault_id === vaultId);
    if (!stash) return;
    const label = this.#labelOf(vaultId);
    this.#download(`${label} (unsaved ${isoDate(stash.stashed_at)}).kdbx`, stash.data.slice(0));
  }

  discardPending(vaultId: string): void {
    this.#set({
      pending: this.#state.pending.filter((item) => item.vault_id !== vaultId),
      unreadablePending: this.#state.unreadablePending.filter((id) => id !== vaultId),
    });
    this.#link.clearStash(vaultId);
  }

  // ------------------------------------------------------------ derived state

  #requireSession(): Session {
    if (!this.#session) throw new Error('vault is locked');
    return this.#session;
  }

  get #db(): Kdbx {
    return this.#requireSession().client.db;
  }

  #iconUrls(db: Kdbx): Record<string, string> {
    const urls: Record<string, string> = {};
    for (const [id, icon] of db.meta.customIcons) {
      let url = this.#iconCache.get(id);
      if (!url) {
        url = `data:image/png;base64,${bytesToBase64(new Uint8Array(icon.data))}`;
        this.#iconCache.set(id, url);
      }
      urls[id] = url;
    }
    return urls;
  }

  /** Recomputes everything the views show from the open database. */
  #refresh(): void {
    const session = this.#session;
    if (!session) return;
    const db = session.client.db;
    this.#set({
      entries: summarizeEntries(db, { includeRecycleBin: true, now: this.#now() }),
      groups: vault.groupTree(db),
      tags: vault.allTags(db),
      savedSearches: vault.savedSearches(db),
      iconUrls: this.#iconUrls(db),
      commonUserNames: vault.commonUserNames(db),
      vaultVersion: { major: db.versionMajor, minor: db.versionMinor },
    });
    this.#scheduleStats();
    this.#scheduleScore();
  }

  /**
   * The header band's security score (M11). zxcvbn per entry costs time on a
   * large vault, so it runs once the changes settle; entropy is cached per
   * entry and modification time.
   */
  #scheduleScore(): void {
    clearTimeout(this.#scoreTimer);
    const session = this.#session;
    if (!session) return;
    this.#scoreTimer = setTimeout(() => {
      if (this.#session !== session) return;
      this.#set({ security: securityScore(session.client.db, this.#reportOptions()) });
    }, SCORE_DEBOUNCE_MS);
  }

  /** After a local change (entry ids name what changed here, for merges). */
  #changed(ids: Iterable<string> = []): void {
    // The card never edits: its views offer no changes, and none may sneak in.
    if (this.readOnly) throw new Error('read-only frame');
    const session = this.#requireSession();
    const list = [...ids];
    list.forEach((id) => this.#entropyCache.delete(id));
    session.client.markDirty(list);
    this.#refresh();
    this.#syncOpenIds();
    this.#schedulePush(PUSH_DEBOUNCE_MS);
    this.touch();
  }

  // ------------------------------------------------------------ entries (M1 API)

  validateEntry(fields: Partial<EntryFields>): string | null {
    return (fields.title ?? '').trim() || (fields.url ?? '').trim()
      ? null
      : 'entry.need_title_or_url';
  }

  addEntry(fields: EntryFields): string | null {
    if (this.validateEntry(fields)) return null;
    const id = vault.createEntry(this.#db, fields);
    this.#changed([id]);
    return id;
  }

  updateEntry(id: string, fields: Partial<EntryFields>): boolean {
    if (!vault.updateEntry(this.#db, id, fields)) return false;
    this.#changed([id]);
    return true;
  }

  /** Recycle bin first; permanent from inside the bin or when it is off. */
  deleteEntry(id: string): boolean {
    const { recycled, deleted } = this.deleteEntries([id]);
    return recycled + deleted > 0;
  }

  deleteEntries(ids: string[]): { recycled: number; deleted: number } {
    const result = vault.deleteEntries(this.#db, ids);
    if (result.recycled + result.deleted > 0) this.#changed(ids);
    return result;
  }

  deletesPermanently(id: string): boolean {
    return vault.deletesPermanently(this.#db, id);
  }

  /** Plaintext for the frame UI only (reveal button, edit dialog). */
  readField(id: string, field: 'UserName' | 'Password' | 'URL'): string {
    this.touch();
    return vault.entryField(this.#db, id, field);
  }

  /** A custom attribute as stored, for showing a concealed field after a click (M10). */
  readAttribute(id: string, name: string): string {
    this.touch();
    const entry = vault.findAnyEntry(this.#db, id);
    return entry && entry.fields.has(name) ? vault.fieldValue(entry, name) : '';
  }

  readNotes(id: string): string {
    return this.#state.entries.find((entry) => entry.id === id)?.notes ?? '';
  }

  /** A field with placeholders and references resolved (what gets copied or opened). */
  resolvedField(id: string, field: string): string {
    const entry = vault.findAnyEntry(this.#db, id);
    if (!entry) return '';
    return resolvePlaceholders(this.#db, entry, vault.fieldValue(entry, field));
  }

  async copyField(id: string, field: 'UserName' | 'Password' | 'URL'): Promise<boolean> {
    this.touch();
    const ok = await this.copyText(this.resolvedField(id, field), field === 'Password');
    if (ok) this.markUsed(id);
    return ok;
  }

  /**
   * Records a use of an entry (copy, reveal): KeePass's access time and
   * usage count, for "Recent". Not an edit: the vault is not marked changed
   * and nothing is uploaded for it (M11; PLAN.md M11 step 2).
   */
  markUsed(id: string): void {
    if (this.readOnly || !this.#session) return;
    const entry = vault.findAnyEntry(this.#db, id);
    if (!entry) return;
    vault.touchEntry(entry, new Date(this.#now()));
    this.#refresh();
  }

  /** Marks or unmarks a favourite (`HASKP_FAVORITE`, kept by KeePassXC). */
  setFavorite(id: string, favorite: boolean): boolean {
    if (this.readOnly || !this.#session) return false;
    const entry = vault.findAnyEntry(this.#db, id);
    if (!entry || !vault.setFavorite(entry, favorite)) return false;
    this.#changed([id]);
    return true;
  }

  /** When the copied secret leaves the clipboard (ms), or null. */
  get clipboardClearAt(): number | null {
    return this.#clipboard.clearAt;
  }

  onClipboardChange(listener: () => void): () => void {
    return this.#clipboard.onChange(listener);
  }

  /** "Clear now" on the countdown. */
  async clearClipboard(): Promise<void> {
    await this.#clipboard.clear();
  }

  /** Copies a custom attribute (protected ones clear like passwords). */
  async copyAttribute(id: string, name: string): Promise<boolean> {
    const entry = vault.findAnyEntry(this.#db, id);
    if (!entry || !entry.fields.has(name)) return false;
    const protectedValue = entry.fields.get(name);
    const sensitive = typeof protectedValue !== 'string';
    return this.copyText(
      resolvePlaceholders(this.#db, entry, vault.fieldValue(entry, name)),
      sensitive,
    );
  }

  /** Copies text the user picked inside the frame; secrets are cleared later. */
  async copyText(value: string, sensitive: boolean): Promise<boolean> {
    const seconds = sensitive ? this.#state.prefs.clipboard_clear_seconds : 0;
    const ok = await this.#clipboard.copy(value, seconds);
    if (!ok) this.#toast('clipboard.failed');
    // M11: the countdown beside the toast says when it clears; say it once.
    else this.#toast('clipboard.copied_no_clear');
    return ok;
  }

  /** A fixed address of this project (the store page, M11); only after a user click. */
  openExternal(url: string): void {
    if (isHttpUrl(url)) this.#link.openUrl(url);
  }

  /** Opens the entry's address in a new tab; only after a user click. */
  openUrl(id: string): boolean {
    const url = this.resolvedField(id, 'URL');
    // `haskp://vault/<id>` names another vault on this Home Assistant (M9).
    const linked = vault.parseVaultUrl(url);
    if (linked) return !this.readOnly && this.openVaultLink(linked);
    if (!isHttpUrl(url)) return false;
    this.#link.openUrl(url);
    return true;
  }

  // ------------------------------------------------------------ entries (M3)

  readEntry(id: string): EntryData | null {
    this.touch();
    return vault.readEntry(this.#db, id);
  }

  validateEdit(edit: Partial<EntryEdit>): string | null {
    if (!(edit.title ?? '').trim() && !(edit.url ?? '').trim()) return 'entry.need_title_or_url';
    const error = vault.validateEdit(edit);
    return error ? `entry.${error}` : null;
  }

  /** Creates (id null) or saves an entry with every editor field and attachment change. */
  async saveFullEntry(
    id: string | null,
    groupId: string | null,
    edit: EntryEdit,
    attachments?: AttachmentChanges,
  ): Promise<string | null> {
    if (this.validateEdit(edit)) return null;
    const db = this.#db;
    const target = id ?? (await vault.createFullEntry(db, groupId, edit, attachments));
    if (id && !(await vault.saveEntry(db, id, edit, attachments))) return null;
    this.#changed([target]);
    return target;
  }

  attachment(id: string, name: string): Uint8Array | null {
    return vault.attachmentData(this.#db, id, name);
  }

  saveAttachment(id: string, name: string, data?: Uint8Array): void {
    const bytes = data ?? this.attachment(id, name);
    if (bytes) this.#download(name, toBuffer(bytes));
  }

  /** Saves bytes made inside the frame (a new key file) as a download. */
  saveFile(name: string, data: Uint8Array): void {
    this.#download(name, toBuffer(data));
  }

  history(id: string): HistoryItem[] {
    return vault.entryHistory(this.#db, id);
  }

  historyItem(id: string, index: number): EntryData | null {
    return vault.readHistoryItem(this.#db, id, index);
  }

  restoreHistory(id: string, index: number): boolean {
    if (!vault.restoreHistoryItem(this.#db, id, index)) return false;
    this.#changed([id]);
    return true;
  }

  deleteHistory(id: string, index: number): boolean {
    if (!vault.deleteHistoryItem(this.#db, id, index)) return false;
    this.#changed([id]);
    return true;
  }

  clearHistory(id: string): boolean {
    if (!vault.clearHistory(this.#db, id)) return false;
    this.#changed([id]);
    return true;
  }

  cloneEntry(id: string, options: CloneOptions): string | null {
    const copy = vault.cloneEntry(this.#db, id, options);
    if (copy) this.#changed([copy]);
    return copy;
  }

  moveEntries(ids: string[], groupId: string): number {
    const moved = vault.moveEntries(this.#db, ids, groupId);
    if (moved > 0) this.#changed(ids);
    return moved;
  }

  restoreFromRecycleBin(id: string): boolean {
    if (!vault.restoreFromRecycleBin(this.#db, id)) return false;
    this.#changed([id]);
    return true;
  }

  emptyRecycleBin(): number {
    const ids = this.#state.entries.filter((e) => e.inRecycleBin).map((e) => e.id);
    const count = vault.emptyRecycleBin(this.#db);
    if (count > 0) this.#changed(ids);
    return count;
  }

  renameTag(from: string, to: string): number {
    if (!to.trim() || from === to) return 0;
    const ids = this.#state.entries.filter((e) => e.tags.includes(from)).map((e) => e.id);
    const count = vault.renameTag(this.#db, from, to);
    if (count > 0) this.#changed(ids);
    return count;
  }

  /** KeePassXC password quality of an entry (cached per modification). */
  passwordQuality(id: string): Quality | null {
    const summary = this.#state.entries.find((entry) => entry.id === id);
    if (!summary || !summary.hasPassword) return null;
    const key = `${id}:${summary.modified}`;
    let quality = this.#qualityCache.get(key);
    if (!quality) {
      quality = qualityOf(passwordEntropy(this.resolvedField(id, 'Password')));
      this.#qualityCache.set(key, quality);
    }
    return quality;
  }

  // ------------------------------------------------------------ TOTP

  totpSettings(id: string): TotpSettings | null {
    const entry = vault.findAnyEntry(this.#db, id);
    if (!entry) return null;
    return readTotp((name) => (entry.fields.has(name) ? vault.fieldValue(entry, name) : undefined));
  }

  async totpCode(id: string): Promise<string | null> {
    const settings = this.totpSettings(id);
    if (!settings) return null;
    try {
      return await generateTotp(settings, Math.floor(this.#now() / 1000));
    } catch {
      return null;
    }
  }

  async copyTotp(id: string): Promise<boolean> {
    const code = await this.totpCode(id);
    const ok = code ? await this.copyText(code, true) : false;
    if (ok) this.markUsed(id);
    return ok;
  }

  // ------------------------------------------------------------ groups

  createGroup(parentId: string | null, fields: Partial<GroupFields>): string | null {
    if (!fields.name?.trim()) return null;
    const id = vault.createGroup(this.#db, parentId, { ...fields, name: fields.name.trim() });
    this.#changed();
    return id;
  }

  updateGroup(id: string, fields: Partial<GroupFields>): boolean {
    if (fields.name !== undefined && !fields.name.trim()) return false;
    if (!vault.updateGroup(this.#db, id, fields)) return false;
    this.#changed();
    return true;
  }

  moveGroup(id: string, targetId: string): boolean {
    const ids = this.#entriesBelow(id);
    if (!vault.moveGroup(this.#db, id, targetId)) return false;
    this.#changed(ids);
    return true;
  }

  canMoveGroup(id: string, targetId: string): boolean {
    return vault.canMoveGroup(this.#db, id, targetId);
  }

  deleteGroup(id: string): boolean {
    const ids = this.#entriesBelow(id);
    if (!vault.deleteGroup(this.#db, id)) return false;
    this.#changed(ids);
    return true;
  }

  #entriesBelow(groupId: string): string[] {
    const group = vault.findGroup(this.#db, groupId);
    return group ? [...group.allEntries()].map((entry) => entry.uuid.id) : [];
  }

  // ------------------------------------------------------------ search

  /** Entry ids matching a KeePassXC search (null query = everything). */
  search(
    query: string,
    options: { caseSensitive?: boolean; groupId?: string | null; forceSearch?: boolean } = {},
  ): Set<string> {
    return searchEntryIds(this.#db, query, { ...options, now: this.#now() });
  }

  saveSearch(name: string, query: string): boolean {
    if (!name.trim()) return false;
    vault.saveSearch(this.#db, name, query);
    this.#changed();
    return true;
  }

  deleteSavedSearch(name: string): boolean {
    if (!vault.deleteSavedSearch(this.#db, name)) return false;
    this.#changed();
    return true;
  }

  addCustomIcon(png: Uint8Array): string {
    const id = vault.addCustomIcon(this.#db, png);
    this.#refresh();
    return id;
  }

  // ------------------------------------------------------------ vault settings

  generalSettings(): GeneralSettings {
    return vault.readGeneralSettings(this.#db);
  }

  applyGeneralSettings(settings: Partial<GeneralSettings>): void {
    vault.applyGeneralSettings(this.#db, settings);
    this.#changed();
    this.#toast('settings.saved');
  }

  securitySettings(): SecurityInfo {
    return vault.readSecurity(this.#db);
  }

  /** Suggests Argon2 settings that take about a second on this device. */
  async benchmark(): Promise<KdfSettings> {
    return this.#kdf();
  }

  applySecurity(settings: SecuritySettings): string | null {
    const error = vault.validateSecurity(settings);
    if (error) return `vault_settings.${error}`;
    vault.applySecurity(this.#db, settings);
    this.#changed();
    this.#toast('settings.saved');
    return null;
  }

  upgradeFormat(settings: SecuritySettings): string | null {
    const error = vault.validateSecurity(settings);
    if (error) return `vault_settings.${error}`;
    vault.upgradeFormat(this.#db, settings);
    this.#changed();
    this.#toast('vault_settings.upgraded');
    return null;
  }

  /**
   * New master key. The current key must be given again (an unlocked screen
   * left alone must not be enough to take the vault over). The next upload
   * tells the server, which bumps `credentials_epoch`.
   */
  async changeMasterKey(
    current: { password: string; keyFile?: ArrayBuffer },
    next: { password: string; confirm: string; keyFile?: ArrayBuffer | null },
  ): Promise<string | null> {
    const session = this.#requireSession();
    // A shared vault's key is a random vault key sealed to its people (M9).
    if (this.isShared(session.vaultId)) return 'sharing.no_master_key';
    const check = makeCredentials(current.password, current.keyFile);
    const [given, actual] = await Promise.all([
      check.getHash(),
      session.client.db.credentials.getHash(),
    ]);
    if (!sameBytes(given, actual)) return 'master_key.wrong_current';
    if (next.password !== next.confirm) return 'create.mismatch';
    if (!strengthOf(next.password, this.#labelOf(session.vaultId)).acceptable) {
      return 'create.too_weak';
    }
    this.#set({ busy: 'saving_settings' });
    try {
      const credentials = await vault.changeMasterKey(
        session.client.db,
        next.password,
        next.keyFile ?? undefined,
      );
      session.client.changeCredentials(credentials);
      session.transport.credentialsChanged = true;
      session.credentials = credentials;
      this.#refresh();
      await this.flush();
    } finally {
      this.#set({ busy: null });
    }
    this.#toast('master_key.changed');
    return null;
  }

  /** The vault's public label, colour and icon on the server, and statistics publishing (M6). */
  async updateVaultMeta(patch: {
    label?: string;
    color?: string | null;
    icon?: string | null;
    publish_stats?: boolean;
  }): Promise<boolean> {
    const session = this.#requireSession();
    try {
      const result = await this.#link.ws('vaults/update', { vault_id: session.vaultId, ...patch });
      const meta = toVaultMeta(result);
      if (meta) {
        this.#set({
          vaults: this.#state.vaults.map((v) => (v.vault_id === meta.vault_id ? meta : v)),
        });
      }
      if (patch.publish_stats) {
        this.#lastStats = '';
        this.#scheduleStats(0);
      }
      this.#toast('settings.saved');
      return true;
    } catch (caught) {
      this.#notice({ key: errorKey(caught), tone: 'error' });
      return false;
    }
  }

  // ------------------------------------------------------------ reports (M6)

  /**
   * zxcvbn entropy of an entry's password, cached per modification. Edits
   * here drop the entry (`#changed`); a merged remote edit changes the stamp.
   */
  #entropy(entry: KdbxEntry, password: string): number {
    const id = entry.uuid.id;
    const stamp = `${entry.times.lastModTime?.getTime() ?? 0}:${password.length}`;
    const cached = this.#entropyCache.get(id);
    if (cached?.stamp === stamp) return cached.bits;
    const bits = entropyBits(password);
    this.#entropyCache.set(id, { stamp, bits });
    return bits;
  }

  #reportOptions(): HealthOptions {
    return { now: this.#now(), entropy: (entry, password) => this.#entropy(entry, password) };
  }

  /** KeePassXC "Health Check": weak, reused and expiring passwords, worst first. */
  healthReport(): HealthReport {
    this.touch();
    return healthReport(this.#db, this.#reportOptions());
  }

  /** KeePassXC "Statistics", with the server revision and whether local changes wait. */
  statistics(): { stats: VaultStats; warnings: StatsWarnings; revision: number; unsaved: boolean } {
    this.touch();
    const client = this.#session!.client;
    const stats = vaultStats(client.db, this.#reportOptions());
    return {
      stats,
      warnings: statsWarnings(stats),
      revision: client.revisionSeen,
      unsaved: client.dirty,
    };
  }

  /** KeePassXC "Browser Statistics": URLs and remembered allow/deny decisions. */
  browserStatistics(): BrowserStatsItem[] {
    this.touch();
    return browserStatistics(this.#db, this.#now());
  }

  /** Report actions: exclude from (or include in) reports. */
  setExcludedFromReports(ids: string[], excluded: boolean): number {
    if (this.readOnly) return 0;
    const changed = excludeFromReports(this.#db, ids, excluded);
    if (changed.length > 0) this.#changed(changed);
    return changed.length;
  }

  /** Report action "Expire entries": they expire now. */
  expireNow(ids: string[]): number {
    if (this.readOnly) return 0;
    const changed = expireEntries(this.#db, ids, this.#now());
    if (changed.length > 0) this.#changed(changed);
    return changed.length;
  }

  /** Browser statistics action: forget the remembered allow/deny decisions. */
  forgetBrowserDecisions(ids: string[]): number {
    if (this.readOnly) return 0;
    const changed = removeBrowserSettings(this.#db, ids);
    if (changed.length > 0) this.#changed(changed);
    return changed.length;
  }

  // ------------------------------------------------------------ passkeys in entries (M8)

  /** KeePassXC's passkeys report: live entries that hold a passkey private key. */
  passkeyReport(): PasskeyReportItem[] {
    this.touch();
    return passkeyReport(this.#db, this.#now());
  }

  /**
   * Downloads the passkeys of these entries as KeePassXC `.passkey` files:
   * one file for one entry, a zip for several. The card never exports.
   * Returns how many passkeys were written.
   */
  exportPasskeyFiles(ids: string[]): number {
    if (this.readOnly) return 0;
    const db = this.#db;
    const files: { title: string; file: PasskeyFile }[] = [];
    for (const id of new Set(ids)) {
      const entry = vault.findAnyEntry(db, id);
      const file = entry ? passkeyFileFromEntry(entry) : null;
      if (entry && file) files.push({ title: vault.fieldValue(entry, 'Title'), file });
    }
    if (files.length === 1) {
      const [{ title, file }] = files as [{ title: string; file: PasskeyFile }];
      this.saveFile(passkeyFileName(title), new TextEncoder().encode(serializePasskeyFile(file)));
    } else if (files.length > 1) {
      this.saveFile(
        `${this.#labelOf(this.#requireSession().vaultId)} passkeys.zip`,
        passkeyZip(files),
      );
    }
    this.touch();
    return files.length;
  }

  /**
   * Imports `.passkey` files (PasskeyImporter): each as a new entry in the
   * group (KeePassXC's "Imported Passkeys" group when none is chosen or it is
   * gone), or a single file onto an existing live entry, keeping that
   * entry's previous state in its history. Returns the entries changed.
   */
  importPasskeyFiles(
    files: readonly PasskeyFile[],
    target: { groupId: string | null } | { entryId: string },
  ): string[] {
    if (this.readOnly || files.length === 0) return [];
    const db = this.#db;
    let ids: string[];
    if ('entryId' in target) {
      const entry = vault.findEntryById(db, target.entryId);
      if (!entry || files.length !== 1) return [];
      ids = [importPasskeyFile(db, files[0]!, { entry })];
    } else {
      const group = groupOrDefault(db, target.groupId, () => importedPasskeysGroup(db));
      ids = files.map((file) => importPasskeyFile(db, file, { group }));
    }
    this.#changed(ids);
    return ids;
  }

  #setHibp(patch: Partial<HibpState>): void {
    this.#set({ hibp: { ...this.#state.hibp, ...patch } });
  }

  /**
   * Checks every distinct password against Have I Been Pwned. Only the first
   * five hex digits of each SHA-1 reach the shell (`hibp_range`); the full
   * hashes and the passwords stay here. Stops at the first failed range and
   * keeps what was found so far.
   */
  async checkHibp(): Promise<void> {
    const session = this.#session;
    if (!session || this.readOnly || this.#state.hibp.running) return;
    this.touch();
    const run = ++this.#hibpRun;
    this.#setHibp({ ...IDLE_HIBP, running: true });
    const byPrefix = await hibpHashes(session.client.db);
    if (run !== this.#hibpRun) return;
    const prefixes = [...byPrefix.keys()];
    this.#hibpFound = new Map();
    this.#setHibp({ total: prefixes.length });
    let next = 0;
    let error: string | null = null;
    const worker = async (): Promise<void> => {
      while (run === this.#hibpRun && error === null && next < prefixes.length) {
        const prefix = prefixes[next++]!;
        let body: string;
        try {
          body = await this.#link.hibpRange(prefix);
        } catch (caught) {
          error ??= hibpErrorKey(caught);
          return;
        }
        if (run !== this.#hibpRun) return;
        const range = parseRange(body);
        for (const hash of byPrefix.get(prefix) ?? []) {
          const count = range.get(hash.slice(HIBP_PREFIX_LENGTH));
          if (count) this.#hibpFound.set(hash, count);
        }
        this.#setHibp({ done: this.#state.hibp.done + 1, found: this.#hibpFound.size });
      }
    };
    const workers = Math.min(HIBP_CONCURRENCY, prefixes.length);
    await Promise.all(Array.from({ length: workers }, worker));
    if (run !== this.#hibpRun) return;
    this.#setHibp({ running: false, error, checkedAt: error === null ? this.#now() : null });
  }

  /** Stops a running check; what was found so far stays. */
  stopHibp(): void {
    if (!this.#state.hibp.running) return;
    this.#hibpRun++;
    this.#setHibp({ running: false, error: 'reports.hibp_stopped' });
  }

  /** The HIBP rows, rebuilt from the vault (edits since the check show up). */
  async hibpReport(): Promise<HibpItem[]> {
    if (!this.#session || this.#hibpFound.size === 0) return [];
    return hibpItems(this.#db, this.#hibpFound);
  }

  /**
   * Sends the open vault's statistics to Home Assistant when its owner
   * publishes them: counts and the next expiry only (I6), for the revision
   * they describe, and only when they changed.
   */
  #scheduleStats(delay = this.#statsDelayMs): void {
    clearTimeout(this.#statsTimer);
    const session = this.#session;
    if (!session || this.readOnly) return;
    const meta = this.#state.vaults.find((item) => item.vault_id === session.vaultId);
    if (!meta?.publish_stats) return;
    this.#statsTimer = setTimeout(() => void this.#reportStats(), delay);
  }

  async #reportStats(): Promise<void> {
    const session = this.#session;
    // Local changes first go up; the statistics then follow the new revision.
    if (!session || session.client.dirty) return;
    const options = this.#reportOptions();
    const summary = summaryOf(vaultStats(session.client.db, options));
    const payload = {
      vault_id: session.vaultId,
      revision: session.client.revisionSeen,
      ...summary,
      // M11: the score sensor (the same number as the header band).
      score: securityScore(session.client.db, options).score,
    };
    const key = JSON.stringify(payload);
    if (key === this.#lastStats) return;
    try {
      await this.#link.ws('stats/report', payload);
      if (this.#session === session) this.#lastStats = key;
    } catch {
      // Best effort: the next change or unlock reports again.
    }
  }

  // ------------------------------------------------------------ maintenance (M6)

  /** Custom icons and where they are used (vault settings › Maintenance). */
  customIconUsage(): IconUsage[] {
    return vault.customIconUsage(this.#db);
  }

  /** Deletes custom icons; their users get the default icon back. */
  removeCustomIcons(ids: string[]): number {
    if (this.readOnly) return 0;
    const db = this.#db;
    const before = db.meta.customIcons.size;
    const changed = vault.removeCustomIcons(db, ids, new Date(this.#now()));
    const removed = before - db.meta.customIcons.size;
    if (removed > 0) {
      ids.forEach((id) => this.#iconCache.delete(id));
      this.#changed(changed);
    }
    return removed;
  }

  /** Deletes the custom icons no entry or group uses. */
  purgeUnusedIcons(): number {
    if (this.readOnly) return 0;
    const removed = vault.purgeUnusedCustomIcons(this.#db, new Date(this.#now()));
    if (removed > 0) {
      this.#iconCache.clear();
      this.#changed();
    }
    return removed;
  }

  // ------------------------------------------------------------ backups

  async loadBackups(): Promise<void> {
    const session = this.#requireSession();
    try {
      const result = (await this.#link.ws('vaults/backups', { vault_id: session.vaultId })) as {
        backups?: unknown;
      };
      const backups = Array.isArray(result.backups)
        ? result.backups.map(toBackupInfo).filter((b): b is BackupInfo => b !== null)
        : [];
      backups.sort((a, b) => b.revision - a.revision);
      this.#set({ backups, backupsError: false });
    } catch {
      this.#set({ backupsError: true });
    }
  }

  /** Saves one backup as an encrypted .kdbx file. */
  async downloadBackup(revision: number): Promise<boolean> {
    const session = this.#requireSession();
    try {
      const { data } = await this.#link.requestBackup(session.vaultId, revision);
      this.#download(`${this.#labelOf(session.vaultId)} (revision ${revision}).kdbx`, data);
      return true;
    } catch (caught) {
      this.#notice({ key: errorKey(caught), tone: 'error' });
      return false;
    }
  }

  /** Does a backup open with the current master key? (Asked before restoring.) */
  async backupUsesCurrentKey(revision: number): Promise<boolean | null> {
    const session = this.#requireSession();
    try {
      const { data } = await this.#link.requestBackup(session.vaultId, revision);
      await vault.openVault(data, session.credentials);
      return true;
    } catch (caught) {
      if (isKdbxError(caught, ErrorCodes.InvalidKey)) return false;
      if (isKdbxError(caught)) return null;
      throw caught;
    }
  }

  /**
   * Makes a backup the newest revision on the server. Local changes are
   * uploaded first; the restored copy then replaces the open one.
   */
  async restoreBackup(revision: number): Promise<boolean> {
    const session = this.#requireSession();
    this.#set({ busy: 'restoring' });
    try {
      await this.flush();
      if (session.client.dirty) {
        this.#notice({ key: 'backups.restore_unsaved', tone: 'warning' });
        return false;
      }
      await this.#link.ws('vaults/restore_backup', {
        vault_id: session.vaultId,
        revision,
        base_revision: session.client.revisionSeen,
      });
      await this.#enqueue(() => this.#pull());
      await this.loadBackups();
      this.#toast('backups.restored', { revision });
      return true;
    } catch (caught) {
      this.#notice({ key: errorKey(caught), tone: 'error' });
      return false;
    } finally {
      this.#set({ busy: null });
    }
  }

  // ------------------------------------------------------------ import, export

  /** Copies an imported database into the open vault as one new group. */
  importDatabase(source: Kdbx, targetGroupId: string | null, rootName?: string): ImportSummary {
    const summary = copyIntoVault(this.#db, targetGroupId, source, rootName);
    const group = vault.findGroup(this.#db, summary.groupId);
    this.#changed(group ? [...group.allEntries()].map((entry) => entry.uuid.id) : []);
    return summary;
  }

  /**
   * Uploads a KDBX file as a vault of its own, unchanged (it keeps its own
   * master key). The file is opened first so a typo does not create a vault
   * nobody can unlock.
   */
  async uploadAsNewVault(
    label: string,
    data: ArrayBuffer,
    password: string,
    keyFile?: ArrayBuffer,
  ): Promise<string | null> {
    const cleanLabel = label.replace(/\s+/g, ' ').trim();
    if (!cleanLabel) return 'create.name_required';
    try {
      await importKdbx(data.slice(0), password, keyFile);
    } catch (caught) {
      return isKdbxError(caught, ErrorCodes.InvalidKey)
        ? 'unlock.wrong_password'
        : 'import.error_invalid_kdbx';
    }
    try {
      const meta = await this.#link.createVault(cleanLabel, data.slice(0));
      this.#set({ vaults: [...this.#state.vaults, meta] });
      this.#toast('import.uploaded', { label: cleanLabel });
      return null;
    } catch (caught) {
      return errorKey(caught);
    }
  }

  /** Writes an export inside the frame (plaintext never reaches the shell). */
  async exportVault(format: ExportFormat, htmlLabels?: HtmlLabels): Promise<void> {
    const session = this.#requireSession();
    const db = session.client.db;
    const base = `${this.#labelOf(session.vaultId)} (${isoDate(this.#now())})`;
    const text = (value: string) => toBuffer(new TextEncoder().encode(value));
    switch (format) {
      case 'kdbx':
        this.#download(`${base}.kdbx`, await this.#enqueue(() => saveVault(db)));
        return;
      case 'csv':
        this.#download(`${base}.csv`, text(exportCsv(db)), 'text/csv;charset=utf-8');
        return;
      case 'xml':
        this.#download(
          `${base}.xml`,
          text(await this.#enqueue(() => exportXml(db))),
          'application/xml',
        );
        return;
      case 'html':
        this.#download(`${base}.html`, text(exportHtml(db, htmlLabels)), 'text/html;charset=utf-8');
        return;
    }
  }

  // ------------------------------------------------------------ sync

  #transport(vaultId: string): PortTransport {
    return new PortTransport(
      this.#link,
      vaultId,
      () => this.#sessionOf(vaultId)?.client.lastSyncedAt ?? this.#now(),
    );
  }

  #schedulePush(delay: number): void {
    clearTimeout(this.#pushTimer);
    this.#pushTimer = setTimeout(() => void this.flush(), delay);
  }

  #scheduleRetry(): void {
    clearTimeout(this.#retryTimer);
    const delay = RETRY_DELAYS_MS[Math.min(this.#retryIndex, RETRY_DELAYS_MS.length - 1)] ?? 60_000;
    this.#retryIndex++;
    this.#retryTimer = setTimeout(() => void this.flush(), delay);
  }

  retrySync(): Promise<void> {
    this.#retryIndex = 0;
    return this.flush();
  }

  /** Uploads local changes now (merging first if the server moved on). */
  flush(): Promise<void> {
    clearTimeout(this.#pushTimer);
    if (this.readOnly) return Promise.resolve();
    return this.#enqueue(() => this.#push());
  }

  /** Uploads the shown vault, then the other open vaults that have changes (M9). */
  async #push(): Promise<void> {
    const session = this.#session;
    if (session?.client.dirty) await this.#pushShown(session);
    for (const parked of [...this.#parked.values()]) {
      if (parked.client.dirty && !parked.rolledBack) await this.#pushQuietly(parked);
    }
    this.#syncOpenIds();
  }

  async #pushShown(session: Session): Promise<void> {
    this.#set({ sync: 'saving' });
    const before = summarizeEntries(session.client.db, { includeRecycleBin: true });
    try {
      await session.client.push();
      this.#retryIndex = 0;
      clearTimeout(this.#retryTimer);
      this.#set({ sync: 'saved' });
      this.#afterRemoteChange(session, before);
      this.#vaultUploaded(session);
      // The statistics wait for the upload: they name the revision they describe.
      this.#scheduleStats();
    } catch (caught) {
      this.#handleSyncError(caught, session);
    }
  }

  /** A vault in the background: no notices now, problems show when it is shown again. */
  async #pushQuietly(session: Session): Promise<void> {
    try {
      await session.client.push();
      this.#vaultUploaded(session);
    } catch (caught) {
      this.#handleSyncError(caught, session);
    }
  }

  /** After an upload: the server's metadata of the vault (a new key epoch, for one). */
  #vaultUploaded(session: Session): void {
    session.keyRetried = false;
    const meta = session.transport.lastMeta;
    if (!meta || meta.vault_id !== session.vaultId) return;
    session.transport.lastMeta = undefined;
    this.#set({ vaults: this.#state.vaults.map((v) => (v.vault_id === meta.vault_id ? meta : v)) });
  }

  #handleSyncError(caught: unknown, session: Session): void {
    const shown = this.#session === session;
    if (isKdbxError(caught, ErrorCodes.InvalidKey)) {
      void this.#credentialsChanged(session);
      return;
    }
    if (caught instanceof ServerRolledBackError) {
      // Nothing is uploaded over an older server copy until the user chooses.
      if (shown) clearTimeout(this.#retryTimer);
      this.#rolledBack(session, { server: caught.server, seen: caught.seen });
      return;
    }
    if (
      caught instanceof ShellError &&
      (caught.code === 'not_found' ||
        (caught.code === 'forbidden' && this.#meta(session.vaultId)?.share?.role === 'member'))
    ) {
      // Deleted, or this user was removed from the share (the event may have been missed).
      this.#vaultGone(session);
      return;
    }
    if (!shown) {
      // Retried with the next upload; shown with the vault.
      session.stale = true;
      this.#scheduleRetry();
      return;
    }
    if (caught instanceof SyncConflictError) {
      this.#set({ sync: 'offline' });
      this.#scheduleRetry();
      return;
    }
    if (caught instanceof ShellError) {
      if (caught.stashed) {
        this.#set({ sync: 'stashed' });
        this.#scheduleRetry();
        return;
      }
      if (TRANSIENT.has(caught.code) || caught.status >= 500 || caught.status === 0) {
        this.#set({ sync: 'offline' });
        this.#scheduleRetry();
        return;
      }
    }
    this.#set({ sync: 'offline' });
    this.#notice({ key: sharingErrorKey(caught), tone: 'error' });
  }

  /**
   * The server's copy no longer opens with this vault's key. A shared vault
   * got a new key from its owner: its envelope gives the key again (M9).
   * Otherwise another device changed the master key: keep our state as
   * pending and close the vault.
   */
  #credentialsChanged(session: Session): Promise<void> {
    // One answer at a time per vault: an upload and a pull may both hit the new key.
    session.rekeying ??= this.#credentialsChangedNow(session).finally(() => {
      session.rekeying = null;
    });
    return session.rekeying;
  }

  async #credentialsChangedNow(session: Session): Promise<void> {
    let ownerChange: OwnerKeyChangedError | null = null;
    // Once per change: a key from the envelope that does not open the vault either closes it.
    if (this.isShared(session.vaultId) && this.#identity && !session.keyRetried) {
      session.keyRetried = true;
      try {
        const key = await this.#sharedCredentials(session.vaultId);
        if (this.#sessionOf(session.vaultId) !== session) return;
        session.client.useServerCredentials(key.credentials);
        session.credentials = key.credentials;
        const pulled = await this.#enqueue(() => this.#pullSession(session));
        if (pulled === 'ok' && this.#sessionOf(session.vaultId) === session) {
          this.#pinOwner(key.pin);
        }
        // Offline: the vault stays open and tries this key at the next sync.
        if (pulled !== 'wrong_key') return;
      } catch (caught) {
        // The vault closes below; opening it again explains what is wrong.
        if (caught instanceof OwnerKeyChangedError) ownerChange = caught;
      }
    }
    if (this.#sessionOf(session.vaultId) !== session) return;
    if (session.client.dirty) {
      const credentials = session.client.db.credentials;
      await this.#keepAsPending(session);
      // The kept copy is encrypted with the key the local database had.
      if (this.isShared(session.vaultId)) this.#stashKeys.set(session.vaultId, credentials);
      if (this.#sessionOf(session.vaultId) !== session) return;
    }
    this.#closeSession(session);
    // A changed owner key has its own prompt, shown once the vault is closed.
    if (ownerChange) await this.#ownerKeyChanged(ownerChange);
    else this.#notice({ key: 'sync.credentials_changed', tone: 'warning' });
  }

  /**
   * The vault was deleted, or this user was removed from it (M9): it closes at
   * once and leaves the list. Changes not uploaded yet cannot be any more:
   * the user is told, never left to wonder.
   */
  #vaultGone(session: Session, meta = this.#meta(session.vaultId)): void {
    const unsaved = session.client.dirty;
    const vaults = this.#state.vaults.filter((v) => v.vault_id !== session.vaultId);
    this.#set({ vaults });
    this.#closeSession(session);
    if (this.#state.selectedVaultId === session.vaultId) {
      this.#set({ selectedVaultId: this.#session?.vaultId ?? vaults[0]?.vault_id ?? null });
    }
    const key = meta?.share?.role === 'member' ? 'sharing.access_ended' : 'errors.vault_deleted';
    if (this.#session) this.#notice({ key, tone: 'warning' });
    else this.#set({ error: key });
    if (unsaved) this.#notice({ key: 'sync.unsaved_lost', tone: 'warning' });
    this.#toast('vault.locked_toast');
  }

  #afterRemoteChange(session: Session, before: EntrySummary[]): void {
    if (this.#session !== session) return;
    this.#refresh();
    const changes = countChanges(before, this.#state.entries);
    if (changes > 0) this.#notice({ key: 'sync.merged', params: { count: changes }, tone: 'info' });
    if (session.client.rescued.length > session.rescuedSeen) {
      session.rescuedSeen = session.client.rescued.length;
      this.#notice({ key: 'sync.conflicts', tone: 'warning' });
    }
  }

  async #onServerEvent(event: ServerEvent): Promise<void> {
    switch (event.event) {
      case 'lock_requested':
        await this.lock('remote');
        return;
      case 'prefs_updated': {
        const prefs = toPrefs(event.prefs);
        if (prefs) this.#set({ prefs });
        return;
      }
      case 'device_added':
        // A browser was just connected (M11): the first-run guide says so.
        if (!this.readOnly) await this.loadDevices();
        return;
      case 'vault_added': {
        // Someone shared a vault with this user (M9).
        await this.#reloadVaults();
        const meta = this.#meta(event.vault_id);
        if (meta && !this.readOnly) {
          this.#notice({ key: 'sharing.vault_added', params: { label: meta.label }, tone: 'info' });
        }
        return;
      }
      case 'vault_deleted': {
        // A member hears this when removed from a share, too (M9).
        const gone = this.#meta(event.vault_id);
        this.#set({ vaults: this.#state.vaults.filter((v) => v.vault_id !== event.vault_id) });
        if (this.pinnedVaultId === event.vault_id) this.#set({ cardVaultMissing: true });
        const session = this.#sessionOf(event.vault_id);
        if (session) this.#vaultGone(session, gone);
        if (this.#state.vaults.length === 0 && !this.#session) this.#set({ screen: 'create' });
        else if (this.#state.selectedVaultId === event.vault_id) {
          this.#set({
            selectedVaultId: this.#session?.vaultId ?? this.#state.vaults[0]?.vault_id ?? null,
          });
        }
        return;
      }
      case 'vault_updated': {
        if (event.meta_only) {
          // Members or envelopes changed, not the file (M9).
          await this.#reloadVaults();
          if (this.#state.members?.vault_id === event.vault_id) await this.loadMembers();
          const session = this.#sessionOf(event.vault_id);
          if (session) this.#rotateIfNeeded(session);
          return;
        }
        this.#set({
          vaults: this.#state.vaults.map((vault) =>
            vault.vault_id === event.vault_id ? { ...vault, revision: event.revision } : vault,
          ),
        });
        const session = this.#sessionOf(event.vault_id);
        if (!session || event.revision === session.client.revisionSeen) return;
        if (session !== this.#session) {
          session.stale = true;
          return;
        }
        await this.#enqueue(() => this.#pullSession(session));
        return;
      }
    }
  }

  /** The vault list again, from the server (members and shares change it, M9). */
  async #reloadVaults(): Promise<void> {
    try {
      const result = (await this.#link.ws('vaults/list')) as { vaults?: unknown[] };
      const vaults = (result.vaults ?? [])
        .map(toVaultMeta)
        .filter((item): item is VaultMeta => item !== null);
      const selected = this.#state.selectedVaultId;
      this.#set({
        vaults,
        selectedVaultId:
          selected && vaults.some((v) => v.vault_id === selected)
            ? selected
            : (this.#session?.vaultId ?? vaults[0]?.vault_id ?? null),
      });
      if (this.pinnedVaultId) {
        this.#set({ cardVaultMissing: !vaults.some((v) => v.vault_id === this.pinnedVaultId) });
      }
    } catch {
      // The next event or unlock reloads it.
    }
  }

  async #pull(): Promise<void> {
    if (this.#session) await this.#pullSession(this.#session);
  }

  /** Pulls one open vault; how that went (a failure is handled here). */
  async #pullSession(session: Session): Promise<'ok' | 'wrong_key' | 'failed'> {
    if (this.#sessionOf(session.vaultId) !== session) return 'failed';
    const before = summarizeEntries(session.client.db, { includeRecycleBin: true });
    try {
      const outcome = await session.client.pull();
      if (outcome === 'server_rolled_back') {
        const latest = await session.transport.latestRevision();
        this.#rolledBack(session, { server: latest, seen: session.client.revisionSeen });
        return 'failed';
      }
      session.keyRetried = false;
      if (outcome === 'unchanged') return 'ok';
      if (this.#session === session) {
        this.#noteOlderCopy(session.transport, session.client.revisionSeen);
      }
      this.#afterRemoteChange(session, before);
      if (session.vaultId === this.#state.sharing.identity?.vault_id) await this.#checkIdentity();
      if (session.client.dirty) this.#schedulePush(0);
      return 'ok';
    } catch (caught) {
      this.#handleSyncError(caught, session);
      return isKdbxError(caught, ErrorCodes.InvalidKey) ? 'wrong_key' : 'failed';
    }
  }

  /** Rollback answer: overwrite the older server copy with what we have. */
  async keepMine(): Promise<void> {
    const session = this.#session;
    const rolledBack = this.#state.rolledBack;
    if (!session || !rolledBack) return;
    session.client.revisionSeen = rolledBack.server;
    session.client.markDirty();
    this.#set({ rolledBack: null, sync: 'saving' });
    await this.flush();
    // Our copy is on the server again: its revision is the newest one now.
    if (!session.client.dirty) this.#acceptCurrent(session);
  }

  /** Rollback answer: drop local state and load the server copy. */
  async useServer(): Promise<void> {
    const session = this.#session;
    if (!session || !this.#state.rolledBack) return;
    try {
      session.client = await SyncClient.open(session.transport, session.credentials);
      this.#set({ rolledBack: null, sync: 'saved' });
      this.#acceptCurrent(session);
      this.#refresh();
    } catch (caught) {
      this.#handleSyncError(caught, session);
    }
  }

  /** The user keeps working with the older server copy (cross-session warning). */
  acceptOlderCopy(): void {
    const session = this.#session;
    if (!session || !this.#state.olderServerCopy) return;
    this.#acceptCurrent(session);
  }

  #acceptCurrent(session: Session): void {
    this.#link.acceptRevision(session.vaultId, session.client.revisionSeen);
    this.#set({ olderServerCopy: null });
  }

  // ------------------------------------------------------------ quick unlock (M5)

  /** Passkeys of every vault this user can open (the server drops void ones). */
  async loadPasskeys(): Promise<void> {
    try {
      const result = (await this.#link.ws('quick_unlock/list')) as { passkeys?: unknown };
      const passkeys = Array.isArray(result.passkeys)
        ? result.passkeys.map(toQuickUnlockInfo).filter((p): p is QuickUnlockInfo => p !== null)
        : [];
      this.#set({ passkeys, passkeysError: false });
    } catch {
      this.#set({ passkeysError: true });
    }
  }

  passkeysFor(vaultId: string | null): QuickUnlockInfo[] {
    return (this.#state.passkeys ?? []).filter((passkey) => passkey.vault_id === vaultId);
  }

  /** The server's current metadata of a vault (`credentials_epoch` may have moved on). */
  async #freshMeta(vaultId: string): Promise<VaultMeta> {
    const result = (await this.#link.ws('vaults/list')) as { vaults?: unknown[] };
    const meta = (result.vaults ?? [])
      .map(toVaultMeta)
      .find((item): item is VaultMeta => item?.vault_id === vaultId);
    if (!meta) throw new ShellError('not_found', 404);
    this.#set({ vaults: this.#state.vaults.map((v) => (v.vault_id === vaultId ? meta : v)) });
    return meta;
  }

  /**
   * Registers a passkey for the open vault (PLAN.md §4.10). The shell runs
   * WebAuthn and hands back the PRF output; the frame seals the composite
   * key parts with it, and only the sealed bundle goes to the server.
   */
  async registerPasskey(label: string): Promise<string | null> {
    const session = this.#requireSession();
    // A shared vault's key changes whenever a member leaves (M9): a passkey
    // for the vault keeping the sharing key opens it instead.
    if (this.isShared(session.vaultId)) return 'sharing.no_quick_unlock';
    const cleanLabel = label.replace(/\s+/g, ' ').trim().slice(0, 64);
    if (!cleanLabel) return 'quick.label_required';
    if (this.passkeysFor(session.vaultId).length >= MAX_PASSKEYS) return 'quick.limit';
    this.#set({ busy: 'passkey' });
    try {
      // A new master key must be on the server first, or the bundle would
      // carry the new key under the old epoch.
      await this.flush();
      if (session.client.dirty || session.transport.credentialsChanged) return 'quick.save_first';
      const meta = await this.#freshMeta(session.vaultId);
      const reply = await this.#link.webauthnCreate(meta.label, cleanLabel);
      const prfOutput = bundleBase64ToBytes(reply.prf_output);
      let parts: KeyParts | null = null;
      try {
        const key = await prfKey(prfOutput, session.vaultId);
        parts = await keyPartsOf(session.client.db.credentials);
        const sealed = await sealKeyParts(parts, key, {
          kind: 'prf',
          vaultId: session.vaultId,
          epoch: meta.credentials_epoch,
        });
        await this.#link.ws('quick_unlock/put', {
          vault_id: session.vaultId,
          credential_id: reply.credential_id,
          label: cleanLabel,
          prf_salt: reply.prf_salt,
          epoch: meta.credentials_epoch,
          bundle: encodeBundle(sealed),
        });
      } finally {
        prfOutput.fill(0);
        if (parts) wipeKeyParts(parts);
      }
      await this.loadPasskeys();
      this.#toast('quick.registered');
      return null;
    } catch (caught) {
      return quickErrorKey(caught);
    } finally {
      this.#set({ busy: null });
    }
  }

  async removePasskey(vaultId: string, credentialId: string): Promise<boolean> {
    try {
      await this.#link.ws('quick_unlock/delete', {
        vault_id: vaultId,
        credential_id: credentialId,
      });
      await this.loadPasskeys();
      this.#toast('quick.removed');
      return true;
    } catch (caught) {
      this.#notice({ key: errorKey(caught), tone: 'error' });
      return false;
    }
  }

  /** A passkey whose bundle no longer opens the vault is removed for good. */
  async #dropPasskey(vaultId: string, credentialId: string): Promise<void> {
    this.#set({
      passkeys: (this.#state.passkeys ?? []).filter(
        (p) => !(p.vault_id === vaultId && p.credential_id === credentialId),
      ),
    });
    try {
      await this.#link.ws('quick_unlock/delete', {
        vault_id: vaultId,
        credential_id: credentialId,
      });
    } catch {
      // Offline: the server drops it with the next master key change anyway.
    }
  }

  /**
   * Unlocks with a registered passkey instead of the master password (M5).
   * For a shared vault the passkey opens the vault keeping the sharing key (M9).
   */
  async unlockWithPasskey(vaultId: string): Promise<boolean> {
    const target = this.unlockTarget(vaultId);
    if (!this.#meta(vaultId)) return false;
    this.#set({ busy: 'unlocking', error: null, selectedVaultId: vaultId });
    if (!target || !this.#meta(target)) {
      this.#set({ busy: null, error: 'sharing.needs_key' });
      return false;
    }
    if (target !== vaultId) {
      return this.#unlockThrough(vaultId, () => this.#openWithPasskey(target, false));
    }
    const outcome = await this.#openWithPasskey(vaultId, true);
    if (outcome === 'ok') await this.#processAutoOpen(vaultId);
    return outcome === 'ok';
  }

  async #openWithPasskey(vaultId: string, show: boolean): Promise<'ok' | 'wrong_key' | 'failed'> {
    let used: QuickUnlockInfo | undefined;
    let credentials: KdbxCredentials;
    try {
      await this.loadPasskeys();
      const passkeys = this.passkeysFor(vaultId);
      if (passkeys.length === 0) throw new QuickUnlockError('stale');
      const meta = await this.#freshMeta(vaultId);
      const reply = await this.#link.webauthnGet(
        passkeys.map(({ credential_id, prf_salt }) => ({ credential_id, prf_salt })),
      );
      used = passkeys.find((passkey) => passkey.credential_id === reply.credential_id);
      if (!used) throw new QuickUnlockError('bad_bundle');
      const bundle = decodeBundle(used.bundle);
      const prfOutput = bundleBase64ToBytes(reply.prf_output);
      try {
        const key = await prfKey(prfOutput, vaultId);
        const parts = await openKeyParts(bundle, key, vaultId, meta.credentials_epoch);
        try {
          credentials = await credentialsFromKeyParts(parts);
        } finally {
          wipeKeyParts(parts);
        }
      } finally {
        prfOutput.fill(0);
      }
    } catch (caught) {
      if (used && caught instanceof QuickUnlockError && caught.code === 'stale') {
        await this.#dropPasskey(vaultId, used.credential_id);
      }
      this.#set({ busy: null, error: quickErrorKey(caught) });
      return 'failed';
    }
    const outcome = await this.#openSession(vaultId, credentials, 'quick.stale', show);
    // The key changed without a new epoch (e.g. an older backup restored).
    if (outcome === 'wrong_key') await this.#dropPasskey(vaultId, used.credential_id);
    return outcome;
  }

  // ------------------------------------------------------------ emergency kit (M5)

  /** What the emergency kit of the open vault shows (never a secret). */
  emergencyKitFacts(): KitFacts {
    const session = this.#requireSession();
    const meta = this.#state.vaults.find((v) => v.vault_id === session.vaultId);
    return {
      vaultLabel: meta?.label ?? '',
      vaultId: session.vaultId,
      date: isoDate(this.#now()),
      keyFile: Boolean(session.client.db.credentials.keyFileHash),
    };
  }

  /** Saves the kit as an HTML file inside the frame. */
  downloadEmergencyKit(documentHtml: string): void {
    const session = this.#requireSession();
    this.#download(
      `${this.#labelOf(session.vaultId)} - emergency kit.html`,
      toBuffer(new TextEncoder().encode(documentHtml)),
      'text/html',
    );
  }

  dismissKitOffer(): void {
    this.#set({ kitOffer: false });
  }

  /** The first-run guide's "Emergency kit" (M11): the same dialog again. */
  offerKit(): void {
    if (!this.readOnly && this.#session) this.#set({ kitOffer: true });
  }

  // ------------------------------------------------------------ AutoOpen (M9)

  /**
   * Opens, in the background, the vaults an unlocked vault names in its
   * "AutoOpen" group, and the vaults those name in turn (KeePassXC
   * processAutoOpen). A shared vault opens with the sharing key. The card
   * shows one vault and opens none.
   */
  async #processAutoOpen(vaultId: string): Promise<AutoOpenOutcome> {
    const outcome: AutoOpenOutcome = { opened: 0, needsKeyFile: 0, failed: 0 };
    if (this.readOnly) return outcome;
    const queue = [vaultId];
    const seen = new Set(queue);
    // Named with a key file only: a later entry with a password may still open it.
    const keyFileOnly = new Set<string>();
    while (queue.length > 0) {
      const session = this.#sessionOf(queue.shift()!);
      if (!session) continue;
      for (const target of vault.autoOpenTargets(session.client.db)) {
        if (seen.has(target.vaultId) || this.isOpen(target.vaultId)) continue;
        if (this.#meta(target.vaultId) && !this.isShared(target.vaultId) && target.needsKeyFile) {
          keyFileOnly.add(target.vaultId);
          continue;
        }
        seen.add(target.vaultId);
        if (!this.#meta(target.vaultId)) {
          outcome.failed++;
        } else if (this.isShared(target.vaultId)) {
          if ((await this.#openShared(target.vaultId, false)) === 'ok') outcome.opened++;
          else outcome.failed++;
        } else {
          const credentials = makeCredentials(target.password);
          const result = await this.#openSession(target.vaultId, credentials, '', false);
          if (result === 'ok') {
            outcome.opened++;
            queue.push(target.vaultId);
          } else {
            outcome.failed++;
          }
        }
      }
    }
    outcome.needsKeyFile = [...keyFileOnly].filter((id) => !this.isOpen(id)).length;
    // A background failure is not the unlock form's error.
    if (outcome.failed + outcome.needsKeyFile > 0) this.#set({ error: null, busy: null });
    if (outcome.failed > 0) {
      this.#notice({ key: 'autoopen.failed', params: { count: outcome.failed }, tone: 'warning' });
    }
    if (outcome.needsKeyFile > 0) {
      this.#notice({
        key: 'autoopen.key_file',
        params: { count: outcome.needsKeyFile },
        tone: 'warning',
      });
    }
    return outcome;
  }

  /**
   * Follows a `haskp://vault/<id>` link (an entry's URL, M9): shows that
   * vault when it is open, else offers it on the unlock screen.
   */
  openVaultLink(vaultId: string): boolean {
    if (!this.#meta(vaultId)) {
      this.#toast('autoopen.not_found');
      return false;
    }
    if (this.isOpen(vaultId)) {
      void this.switchVault(vaultId);
      return true;
    }
    if (this.isShared(vaultId) && this.#identity) {
      void this.openSharedVault(vaultId);
      return true;
    }
    this.#set({ screen: 'unlock', selectedVaultId: vaultId, error: null });
    return true;
  }

  // ------------------------------------------------------------ sharing (M9)

  #setSharing(patch: Partial<SharingState>): void {
    this.#set({ sharing: { ...this.#state.sharing, ...patch } });
  }

  /** The open vault keeping this user's sharing key, if it is open. */
  #holder(): Session | undefined {
    const vaultId = this.#state.sharing.identity?.vault_id;
    return vaultId ? this.#sessionOf(vaultId) : undefined;
  }

  /** The server's record of this user's sharing key, checked against the vault keeping it. */
  async loadSharing(): Promise<void> {
    let supported = this.#state.sharing.supported;
    if (supported === null) supported = this.#userId !== '' && (await sharing.sharingAvailable());
    try {
      const result = (await this.#link.ws('sharing/identity/get')) as { identity?: unknown };
      const identity = result.identity == null ? null : toIdentityInfo(result.identity);
      this.#setSharing({ supported, identity, loaded: true });
    } catch {
      this.#setSharing({ supported, loaded: false });
    }
    await this.#checkIdentity();
  }

  /**
   * Reads the private sharing key from the vault keeping it, when that vault
   * is open, and accepts it only if it is the key the server lists.
   */
  async #checkIdentity(): Promise<void> {
    const record = this.#state.sharing.identity;
    const holder = this.#holder();
    let identity: sharing.Identity | null = null;
    if (record && holder) {
      const stored = sharing.readIdentity(holder.client.db);
      if (
        stored &&
        stored.keyId === record.key_id &&
        sharing.toBase64Url(stored.publicKey) === record.public_key &&
        (await sharing.verifyIdentity(stored))
      ) {
        identity = stored;
      }
    }
    this.#identity = identity;
    const fingerprint =
      record && this.#userId
        ? await sharing.fingerprint(this.#userId, sharing.fromBase64Url(record.public_key))
        : null;
    this.#setSharing({
      ready: identity !== null,
      broken: Boolean(record && holder && !identity),
      fingerprint,
    });
  }

  /** Five words naming someone's sharing key (to compare out of band). */
  async fingerprintOf(userId: string, publicKey: string): Promise<string[]> {
    try {
      return await sharing.fingerprint(userId, sharing.fromBase64Url(publicKey));
    } catch {
      return [];
    }
  }

  /**
   * The key the shown shared vault really uses for a person, whose words the
   * people list shows. The owner's is the key that sealed this member's vault
   * key (the one they accepted), or this user's own key when they are the
   * owner; a member's is the key the vault pinned when they were added
   * (`HASKP_SHARE`). Never the server's listing alone: a server that listed
   * the real key while sealing with its own would pass a comparison of the
   * listed one. Null when the vault does not say (the caller shows the
   * listing, marked as such).
   */
  sealedKeyOf(userId: string): string | null {
    const session = this.#session;
    const meta = session ? this.#meta(session.vaultId) : undefined;
    if (!session || !meta?.share) return null;
    if (userId === meta.owner_user_id) {
      if (meta.share.role === 'owner') {
        return this.#identity && userId === this.#userId
          ? sharing.toBase64Url(this.#identity.publicKey)
          : null;
      }
      const holder = this.#holder();
      const accepted = holder ? sharing.readTrust(holder.client.db)[userId] : undefined;
      return accepted?.public_key ?? meta.share.envelope?.sender_public_key ?? null;
    }
    return sharing.readShare(session.client.db)?.members[userId]?.public_key ?? null;
  }

  /**
   * Makes a sharing key and keeps its private half in the shown vault, which
   * must be the user's own and not shared. The key reaches the server only
   * after the vault holding it is saved. A key that cannot be used any more
   * (its vault damaged) is replaced: shared vaults then need to seal their
   * keys to the new one again.
   */
  async setUpSharing(): Promise<string | null> {
    const session = this.#requireSession();
    const meta = this.#meta(session.vaultId);
    if (this.readOnly || !this.#state.sharing.supported) return 'sharing.unsupported';
    if (!meta || meta.share) return 'sharing.error_shared_vault';
    if (meta.owner_user_id !== undefined && meta.owner_user_id !== this.#userId) {
      return 'errors.forbidden';
    }
    const current = this.#state.sharing.identity;
    if (current && !this.#state.sharing.broken) return 'sharing.error_identity_exists';
    this.#set({ busy: 'sharing' });
    try {
      const identity = await sharing.createIdentity(new Date(this.#now()));
      sharing.writeIdentity(session.client.db, identity);
      this.#changed();
      await this.flush();
      if (session.client.dirty) return 'sharing.save_first';
      await this.#link.ws('sharing/identity/set', {
        ...sharing.publicInfo(identity),
        vault_id: session.vaultId,
        ...(current ? { replace: true } : {}),
      });
      await this.loadSharing();
      this.#toast('sharing.set_up');
      return null;
    } catch (caught) {
      return sharingErrorKey(caught);
    } finally {
      this.#set({ busy: null });
    }
  }

  /** Forgets the sharing key; only while the user has no shared vault. */
  async stopSharing(): Promise<string | null> {
    if (this.readOnly) return 'errors.generic';
    if (this.#state.vaults.some((vault) => vault.share)) return 'sharing.stop_has_shared';
    this.#set({ busy: 'sharing' });
    try {
      await this.#link.ws('sharing/identity/delete');
      const holder = this.#holder();
      if (holder && sharing.readIdentity(holder.client.db)) {
        sharing.removeIdentity(holder.client.db);
        this.#markDirty(holder);
      }
      this.#identity = null;
      this.#setSharing({ identity: null, ready: false, broken: false, fingerprint: null });
      this.#toast('sharing.stopped');
      return null;
    } catch (caught) {
      return sharingErrorKey(caught);
    } finally {
      this.#set({ busy: null });
    }
  }

  /** A change made here to an open vault that may not be the shown one. */
  #markDirty(session: Session): void {
    session.client.markDirty([]);
    if (this.#session === session) this.#refresh();
    this.#syncOpenIds();
    this.#schedulePush(PUSH_DEBOUNCE_MS);
  }

  /**
   * The credentials of a shared vault: its key, unsealed with this user's
   * sharing key. A member checks that the envelope comes from the owner key
   * they accepted before (the first one is accepted and remembered in the
   * vault keeping the sharing key).
   */
  async #sharedCredentials(vaultId: string): Promise<SharedKey> {
    const identity = this.#identity;
    const holder = this.#holder();
    if (!identity || !holder) throw new FlowError('sharing.needs_key');
    const meta = await this.#freshMeta(vaultId);
    const envelope = meta.share?.envelope;
    if (!meta.share || !envelope) throw new FlowError('sharing.error_no_envelope');
    const ownerId = meta.owner_user_id ?? '';
    let pin: OwnerPin | null = null;
    if (meta.share.role === 'owner') {
      // The owner seals their own envelope: one from any other key is not theirs.
      if (envelope.sender_key_id !== identity.keyId) throw new FlowError('sharing.error_envelope');
    } else {
      if (!isUserId(ownerId)) throw new FlowError('sharing.error_envelope');
      const trust = sharing.readTrust(holder.client.db);
      const check = sharing.checkOwner(trust, identity, ownerId, envelope);
      const accepted = this.#acceptedOwnerKey;
      const acceptedNow =
        check === 'changed' &&
        accepted?.vaultId === vaultId &&
        accepted.ownerId === ownerId &&
        accepted.publicKey === envelope.sender_public_key;
      if (check === 'changed' && !acceptedNow) {
        throw new OwnerKeyChangedError(vaultId, ownerId, trust[ownerId]!, envelope);
      }
      // Remembered once the vault opened with it (a key that opens nothing is
      // never trusted); the card never writes.
      if ((check === 'new' || acceptedNow) && !this.readOnly) pin = { ownerId, envelope };
    }
    const vaultKey = await sharing.openVaultKey({
      envelope,
      vaultId,
      userId: this.#userId,
      identity,
    });
    try {
      return { credentials: makeCredentials(sharing.vaultKeyPassword(vaultKey)), pin };
    } finally {
      vaultKey.fill(0);
    }
  }

  /** Remembers the owner key a shared vault just opened with, in the vault keeping the sharing key. */
  #pinOwner(pin: OwnerPin | null): void {
    const holder = this.#holder();
    if (!pin || !holder || this.readOnly) return;
    sharing.trustOwner(holder.client.db, pin.ownerId, pin.envelope);
    this.#markDirty(holder);
  }

  /** Shows the changed owner key, bound to exactly the key shown. */
  async #ownerKeyChanged(change: OwnerKeyChangedError): Promise<void> {
    const { vaultId, ownerId, before, envelope } = change;
    let ownerName = '';
    try {
      ownerName =
        toMembersView(await this.#link.ws('vaults/members/list', { vault_id: vaultId }))?.owner
          .name ?? '';
    } catch {
      // The prompt shows the fingerprints either way.
    }
    this.#ownerKeyPrompt = { vaultId, ownerId, publicKey: envelope.sender_public_key };
    this.#set({
      ownerKeyChanged: {
        vaultId,
        ownerId,
        ownerName,
        before: await this.fingerprintOf(ownerId, before.public_key),
        after: await this.fingerprintOf(ownerId, envelope.sender_public_key),
      },
    });
  }

  /**
   * The user compared the new owner key and accepts it: the vault opens with
   * exactly that key (an envelope swapped meanwhile asks again), and the key
   * is remembered only if the vault opens.
   */
  async acceptOwnerKey(): Promise<boolean> {
    const prompt = this.#ownerKeyPrompt;
    this.#ownerKeyPrompt = null;
    this.#set({ ownerKeyChanged: null });
    if (!prompt || this.readOnly) return false;
    this.#acceptedOwnerKey = prompt;
    try {
      return await this.openSharedVault(prompt.vaultId);
    } finally {
      this.#acceptedOwnerKey = null;
    }
  }

  dismissOwnerKeyChange(): void {
    this.#ownerKeyPrompt = null;
    this.#set({ ownerKeyChanged: null, busy: null });
  }

  async #openShared(vaultId: string, show: boolean): Promise<'ok' | 'wrong_key' | 'failed'> {
    let key: SharedKey;
    try {
      key = await this.#sharedCredentials(vaultId);
    } catch (caught) {
      if (caught instanceof OwnerKeyChangedError) await this.#ownerKeyChanged(caught);
      this.#set({ busy: null, error: sharingErrorKey(caught) });
      return 'failed';
    }
    const outcome = await this.#openSession(
      vaultId,
      key.credentials,
      'sharing.error_envelope',
      show,
    );
    if (outcome === 'ok') this.#pinOwner(key.pin);
    return outcome;
  }

  /** The current key of a shared vault, from this user's own envelope. */
  async #vaultKeyOf(meta: VaultMeta, identity: sharing.Identity): Promise<Uint8Array<ArrayBuffer>> {
    const envelope = meta.share?.envelope;
    if (!envelope) throw new FlowError('sharing.error_no_envelope');
    return sharing.openVaultKey({
      envelope,
      vaultId: meta.vault_id,
      userId: this.#userId,
      identity,
    });
  }

  /**
   * A new shared vault (its owner is this user): a random vault key as its
   * master password, sealed to the owner's sharing key. Its id is chosen
   * here because the envelope names the vault it opens.
   */
  async createSharedVault(label: string): Promise<string | null> {
    const cleanLabel = label.replace(/\s+/g, ' ').trim();
    if (!cleanLabel) return 'create.name_required';
    const identity = this.#identity;
    if (this.readOnly || !identity) return 'sharing.needs_key';
    this.#set({ busy: 'sharing' });
    const vaultKey = sharing.newVaultKey();
    try {
      const vaultId = randomVaultId();
      const owner = { user_id: this.#userId, ...sharing.publicInfo(identity) };
      const password = sharing.vaultKeyPassword(vaultKey);
      const db = vault.createVault({ name: cleanLabel, password, kdf: await this.#kdf() });
      sharing.writeShare(db, { v: 1, vault_id: vaultId, owner, members: {} });
      const envelope = await sharing.sealVaultKey({
        vaultKey,
        vaultId,
        epoch: 0,
        recipient: owner,
        sender: identity,
      });
      const bytes = await saveVault(db);
      const meta = await this.#link.createVault(cleanLabel, bytes, {
        vaultId,
        envelopes: { [this.#userId]: envelope },
      });
      if (this.#session) await this.flush();
      this.#adoptCreated(meta, db, makeCredentials(password));
      this.#toast('sharing.created', { label: cleanLabel });
      return null;
    } catch (caught) {
      return sharingErrorKey(caught);
    } finally {
      vaultKey.fill(0);
      this.#set({ busy: null });
    }
  }

  /**
   * Shares the shown vault: it gets a random vault key sealed to the owner,
   * so it opens with the sharing key from now on (the old master password
   * and its passkeys stop working). Not the vault keeping the sharing key.
   */
  async shareVault(): Promise<string | null> {
    const session = this.#requireSession();
    const meta = this.#meta(session.vaultId);
    if (this.readOnly || !meta) return 'errors.generic';
    if (meta.share) return 'sharing.already_shared';
    if (meta.owner_user_id !== undefined && meta.owner_user_id !== this.#userId) {
      return 'errors.forbidden';
    }
    if (session.vaultId === this.#state.sharing.identity?.vault_id) {
      return 'sharing.error_identity_vault';
    }
    if (!this.#identity) return 'sharing.needs_key';
    this.#set({ busy: 'sharing' });
    try {
      const error = await this.#rekey(session);
      if (!error) this.#toast('sharing.converted');
      return error;
    } finally {
      this.#set({ busy: null });
    }
  }

  /** Gives the shown shared vault a new key now (the owner). */
  async rotateKey(): Promise<string | null> {
    const session = this.#requireSession();
    if (this.#meta(session.vaultId)?.share?.role !== 'owner') return 'errors.forbidden';
    this.#set({ busy: 'sharing' });
    try {
      const error = await this.#rekey(session);
      if (!error) this.#toast('sharing.rotated');
      return error;
    } finally {
      this.#set({ busy: null });
    }
  }

  /** A member left or was removed: the owner's open vault gets a new key. */
  #rotateIfNeeded(session: Session): void {
    const share = this.#meta(session.vaultId)?.share;
    if (this.readOnly || !this.#identity || share?.role !== 'owner' || !share.rotation_needed) {
      return;
    }
    void this.#rekey(session).then((error) => {
      if (error) this.#notice({ key: 'sharing.rotate_failed', tone: 'warning' });
    });
  }

  /** One rotation per vault at a time; a second request joins the running one. */
  #rekey(session: Session): Promise<string | null> {
    const running = this.#rotations.get(session.vaultId);
    if (running) return running;
    const run = this.#rekeyNow(session).finally(() => this.#rotations.delete(session.vaultId));
    this.#rotations.set(session.vaultId, run);
    return run;
  }

  /**
   * A new random vault key, sealed to the owner and to every current member
   * at the key each was pinned with (never a key fresh from the server), and
   * uploaded at once. If the upload fails the vault keeps its key; a change
   * of members meanwhile is retried once.
   */
  async #rekeyNow(session: Session): Promise<string | null> {
    const identity = this.#identity;
    if (!identity) return 'sharing.needs_key';
    try {
      await this.flush();
      if (session.client.dirty) return 'sharing.save_first';
      for (let attempt = 1; ; attempt++) {
        const meta = await this.#freshMeta(session.vaultId);
        const members = (meta.members ?? []).filter((id) => id !== this.#userId);
        const db = session.client.db;
        const share = sharing.readShare(db);
        const previous = session.credentials;
        const vaultKey = sharing.newVaultKey();
        let credentials: KdbxCredentials;
        try {
          session.transport.envelopes = await sharing.sealForMembers({
            vaultKey,
            vaultId: session.vaultId,
            epoch: meta.credentials_epoch + 1,
            ownerId: this.#userId,
            owner: identity,
            memberIds: members,
            share,
          });
          credentials = await vault.changeMasterKey(db, sharing.vaultKeyPassword(vaultKey));
        } finally {
          vaultKey.fill(0);
        }
        sharing.writeShare(
          db,
          sharing.shareAfterRotation(session.vaultId, this.#userId, identity, members, share),
        );
        session.client.changeCredentials(credentials);
        session.transport.credentialsChanged = true;
        let failure: unknown = null;
        await this.#enqueue(async () => {
          try {
            await session.client.push();
          } catch (caught) {
            failure = caught ?? new Error('upload failed');
          }
        });
        if (failure === null) {
          session.credentials = credentials;
          this.#vaultUploaded(session);
          if (this.#session === session) this.#refresh();
          this.#syncOpenIds();
          void this.loadPasskeys();
          if (this.#state.members?.vault_id === session.vaultId) void this.loadMembers();
          return null;
        }
        // Not uploaded: the vault keeps its key (the next upload uses it).
        session.transport.credentialsChanged = false;
        session.transport.envelopes = undefined;
        session.client.useServerCredentials(previous);
        const code = failure instanceof ShellError ? failure.code : '';
        if (attempt < 2 && (code === 'members_changed' || code === 'stale_epoch')) continue;
        if (isKdbxError(failure, ErrorCodes.InvalidKey)) void this.#credentialsChanged(session);
        return sharingErrorKey(failure);
      }
    } catch (caught) {
      session.transport.envelopes = undefined;
      return sharingErrorKey(caught);
    }
  }

  /** People of the shown shared vault and the keys their envelopes are sealed to. */
  async loadMembers(): Promise<void> {
    const session = this.#session;
    if (!session || !this.isShared(session.vaultId)) {
      this.#set({ members: null, membersError: null });
      return;
    }
    try {
      const members = toMembersView(
        await this.#link.ws('vaults/members/list', { vault_id: session.vaultId }),
      );
      if (this.#session !== session) return;
      this.#set({ members, membersError: members ? null : 'errors.generic' });
    } catch (caught) {
      if (this.#session === session) this.#set({ membersError: sharingErrorKey(caught) });
    }
  }

  /** People with a sharing key this user can add. */
  async loadDirectory(): Promise<void> {
    try {
      const result = (await this.#link.ws('sharing/directory')) as { users?: unknown };
      const directory = Array.isArray(result.users)
        ? result.users.map(toDirectoryUser).filter((u): u is DirectoryUser => u !== null)
        : [];
      this.#set({ directory, directoryError: false });
    } catch {
      this.#set({ directoryError: true });
    }
  }

  /**
   * Shares the shown vault with someone (or seals it to their new key): their
   * key is pinned in the vault first, then the current vault key is sealed
   * to it. Compare the fingerprint with them before.
   */
  async addMember(userId: string): Promise<string | null> {
    const session = this.#requireSession();
    const identity = this.#identity;
    if (this.readOnly || !identity) return 'sharing.needs_key';
    if (this.#meta(session.vaultId)?.share?.role !== 'owner') return 'errors.forbidden';
    const person = this.#state.directory?.find((item) => item.user_id === userId);
    if (!person) return 'sharing.person_missing';
    this.#set({ busy: 'sharing' });
    try {
      const db = session.client.db;
      const pin = { key_id: person.key_id, public_key: person.public_key };
      const share = sharing.readShare(db) ?? {
        v: 1 as const,
        vault_id: session.vaultId,
        owner: { user_id: this.#userId, ...sharing.publicInfo(identity) },
        members: {},
      };
      const pinned = share.members[userId];
      if (pinned?.key_id !== pin.key_id || pinned.public_key !== pin.public_key) {
        sharing.writeShare(db, { ...share, members: { ...share.members, [userId]: pin } });
        this.#changed();
      }
      await this.flush();
      if (session.client.dirty) return 'sharing.save_first';
      const meta = await this.#freshMeta(session.vaultId);
      const vaultKey = await this.#vaultKeyOf(meta, identity);
      try {
        const envelope = await sharing.sealVaultKey({
          vaultKey,
          vaultId: session.vaultId,
          epoch: meta.credentials_epoch,
          recipient: { user_id: userId, ...pin },
          sender: identity,
        });
        await this.#link.ws('vaults/members/add', {
          vault_id: session.vaultId,
          user_id: userId,
          envelope,
        });
      } finally {
        vaultKey.fill(0);
      }
      await this.#reloadVaults();
      await this.loadMembers();
      this.#toast('sharing.member_added', { name: person.name });
      return null;
    } catch (caught) {
      return sharingErrorKey(caught);
    } finally {
      this.#set({ busy: null });
    }
  }

  /**
   * Removes someone from the shown shared vault (the owner). The server
   * refuses them at once; the vault then gets a new key they never had. A
   * failed rotation is retried the next time the owner opens the vault.
   */
  async removeMember(userId: string): Promise<string | null> {
    const session = this.#requireSession();
    if (this.#meta(session.vaultId)?.share?.role !== 'owner') return 'errors.forbidden';
    this.#set({ busy: 'sharing' });
    try {
      await this.#link.ws('vaults/members/remove', { vault_id: session.vaultId, user_id: userId });
      await this.#reloadVaults();
      const error = await this.#rekey(session);
      if (error) this.#notice({ key: 'sharing.rotate_failed', tone: 'warning' });
      await this.loadMembers();
      this.#toast('sharing.member_removed');
      return null;
    } catch (caught) {
      return sharingErrorKey(caught);
    } finally {
      this.#set({ busy: null });
    }
  }

  /** A member leaves the shown shared vault; it closes (its changes are saved first). */
  async leaveVault(): Promise<string | null> {
    const session = this.#requireSession();
    if (this.#meta(session.vaultId)?.share?.role !== 'member') return 'errors.forbidden';
    await this.flush();
    if (session.client.dirty) return 'sharing.save_first';
    try {
      await this.#link.ws('vaults/members/remove', {
        vault_id: session.vaultId,
        user_id: this.#userId,
      });
    } catch (caught) {
      return sharingErrorKey(caught);
    }
    this.#set({ vaults: this.#state.vaults.filter((v) => v.vault_id !== session.vaultId) });
    this.#closeSession(session);
    this.#toast('sharing.left');
    return null;
  }

  /** Does this user own a shared vault, or belong to one? (Stopping sharing waits for none.) */
  get hasSharedVaults(): boolean {
    return this.#state.vaults.some((vault) => vault.share);
  }

  /** Whose vault this is: this user's own (or an older server that does not say). */
  ownsVault(vaultId: string | null): boolean {
    const owner = vaultId ? this.#meta(vaultId)?.owner_user_id : undefined;
    return owner === undefined || owner === this.#userId;
  }

  // ------------------------------------------------------------ group containers (M9)

  /**
   * Saves a group as a KeeShare container: a separate `.kdbx` with its own
   * password, which KeePassXC imports (KeeShare) or opens.
   */
  async exportGroupContainer(
    groupId: string,
    password: string,
    confirm: string,
  ): Promise<string | null> {
    if (this.readOnly) return 'errors.generic';
    if (password !== confirm) return 'create.mismatch';
    if (!strengthOf(password).acceptable) return 'create.too_weak';
    const db = this.#db;
    const group = vault.findGroup(db, groupId);
    if (!group) return 'errors.generic';
    try {
      const data = await exportGroupContainer(db, groupId, { password, kdf: await this.#kdf() });
      this.#download(`${safeFileName(group.name ?? 'group')}.kdbx`, data);
      this.touch();
      return null;
    } catch {
      return 'errors.generic';
    }
  }

  /**
   * Merges a KeeShare container (`.kdbx` or `.kdbx.share`) into a group:
   * entries and groups matched by UUID, deletions applied (KeePassXC import).
   */
  async importGroupContainer(
    file: ArrayBuffer,
    password: string,
    groupId: string,
  ): Promise<ContainerMergeSummary | string> {
    if (this.readOnly) return 'errors.generic';
    try {
      const source = await readContainer(new Uint8Array(file), password);
      const summary = mergeContainer(this.#db, groupId, source);
      this.#changed(summary.entryIds);
      return summary;
    } catch (caught) {
      if (caught instanceof ContainerError) {
        return caught.code === 'too_large' ? 'errors.too_large' : 'keeshare.not_container';
      }
      if (isKdbxError(caught, ErrorCodes.InvalidKey)) return 'unlock.wrong_password';
      if (isKdbxError(caught)) return 'import.error_invalid_kdbx';
      return 'errors.generic';
    }
  }

  // ------------------------------------------------------------ prefs

  async savePrefs(patch: Partial<Prefs>, quiet = false): Promise<boolean> {
    try {
      const result = (await this.#link.ws('prefs/set', { prefs: patch })) as { prefs?: unknown };
      const prefs = toPrefs(result.prefs);
      if (prefs) this.#set({ prefs });
      if (!quiet) this.#toast('settings.saved');
      return true;
    } catch (caught) {
      this.#notice({ key: errorKey(caught), tone: 'error' });
      return false;
    }
  }

  /**
   * Appearance (M11): shown at once, then saved. While a colour is being
   * picked the view follows without saving (`save: false`); a save that
   * fails puts those settings back.
   */
  async setAppearance(patch: Partial<Prefs>, save = true): Promise<boolean> {
    const before = this.#state.prefs;
    this.#set({ prefs: { ...before, ...patch } });
    if (!save) return true;
    const ok = await this.savePrefs(patch, true);
    if (!ok) {
      const restore = Object.fromEntries(
        Object.keys(patch).map((key) => [key, before[key as keyof Prefs]]),
      );
      this.#set({ prefs: { ...this.#state.prefs, ...restore } });
    }
    return ok;
  }

  /** Saves one of "My themes" as a file (M11). Colours and a name only. */
  exportTheme(theme: ThemeDraft): void {
    const bytes = new TextEncoder().encode(themeFile(theme));
    const safe = theme.name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '') || 'theme';
    this.#download(`${safe}.haskp-theme.json`, toBuffer(bytes), 'application/json');
  }

  /** Saves the panel settings as a file (M7). They hold no secrets. */
  exportPrefs(): void {
    const bytes = new TextEncoder().encode(prefsFile(this.#state.prefs));
    this.#download('ha-secure-keypass-settings.json', toBuffer(bytes), 'application/json');
  }

  /** Applies a settings file from `exportPrefs`; the server checks every value again. */
  async importPrefs(text: string): Promise<boolean> {
    const patch = parsePrefsFile(text);
    if (!patch) {
      this.#notice({ key: 'settings.import_invalid', tone: 'error' });
      return false;
    }
    const ok = await this.savePrefs(patch, true);
    if (ok) this.#toast('settings.imported', { count: Object.keys(patch).length });
    return ok;
  }

  // ------------------------------------------------------------ devices

  /** Browsers connected as this user (PLAN.md §4.9). */
  async loadDevices(): Promise<void> {
    try {
      const result = (await this.#link.ws('devices/list')) as { devices?: unknown };
      const devices = Array.isArray(result.devices)
        ? result.devices.map(toDeviceInfo).filter((d): d is DeviceInfo => d !== null)
        : [];
      this.#set({ devices, devicesError: false });
    } catch {
      this.#set({ devicesError: true });
    }
  }

  async renameDevice(deviceId: string, name: string): Promise<boolean> {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 64);
    if (!clean) return false;
    try {
      await this.#link.ws('devices/rename', { device_id: deviceId, name: clean });
      await this.loadDevices();
      return true;
    } catch (caught) {
      this.#notice({ key: errorKey(caught), tone: 'error' });
      return false;
    }
  }

  /** Signs the browser out of Home Assistant (its refresh token is deleted). */
  async revokeDevice(deviceId: string): Promise<boolean> {
    try {
      await this.#link.ws('devices/revoke', { device_id: deviceId });
      this.#toast('devices.revoked');
      await this.loadDevices();
      return true;
    } catch (caught) {
      this.#notice({ key: errorKey(caught), tone: 'error' });
      return false;
    }
  }

  async lockEverywhere(): Promise<void> {
    try {
      await this.#link.ws('lock_all');
    } catch {
      // The local lock below still happens.
    }
    await this.lock('remote');
  }

  // ------------------------------------------------------------ locking

  /** Records user activity (pointer, keyboard) for the idle timer. */
  touch(): void {
    this.#lastActivity = this.#now();
  }

  /** Locks after the idle limit; run by an interval (public for tests). */
  checkIdle(): void {
    if (!this.#session && this.#parked.size === 0) return;
    const limit = this.#state.prefs.auto_lock_minutes * 60_000;
    if (this.#now() - this.#lastActivity >= limit) void this.lock('idle');
  }

  /** Called by the UI on visibility changes. */
  setHidden(hidden: boolean): void {
    clearTimeout(this.#hiddenTimer);
    if (!hidden) {
      void this.#clipboard.retryPendingClear();
      this.#link.checkFocus();
      return;
    }
    this.#setWindowActive(false);
    const minutes = this.#state.prefs.lock_on_hidden_minutes;
    if (minutes === 0) void this.lock('hidden');
    else if (minutes > 0)
      this.#hiddenTimer = setTimeout(() => void this.lock('hidden'), minutes * 60_000);
  }

  /**
   * The frame got or lost focus. Focus here means the window is active; on
   * losing it only the shell can tell whether focus went to Home Assistant
   * or to another window (M7 `hide_when_inactive`).
   */
  setFrameFocus(focused: boolean): void {
    if (focused) this.#setWindowActive(true);
    else this.#link.checkFocus();
  }

  #setWindowActive(active: boolean): void {
    if (this.#state.windowActive !== active) this.#set({ windowActive: active });
  }

  /** Cover the vault now: the preference is on and the window is not active. */
  get covered(): boolean {
    return (
      this.#state.prefs.hide_when_inactive &&
      !this.#state.windowActive &&
      this.#state.screen === 'unlocked'
    );
  }

  /**
   * Locks the vault. Unsaved changes are never dropped silently (PLAN.md §4.6):
   * a manual lock asks first, automatic locks keep the ciphertext as pending.
   */
  async lock(reason: LockReason): Promise<boolean> {
    const sessions = this.#sessions();
    if (sessions.length === 0) return true;
    // Every open vault locks together (M9), as KeePassXC's "lock all databases".
    if (reason !== 'deleted' && sessions.some((s) => s.client.dirty)) await this.flush();
    const unsaved = sessions.filter(
      (s) =>
        s.client.dirty &&
        reason !== 'deleted' &&
        !(s === this.#session && this.#state.sync === 'stashed'),
    );
    if (unsaved.length > 0) {
      if (reason === 'manual') {
        this.#syncOpenIds();
        this.#set({ unsavedPrompt: true });
        return false;
      }
      for (const session of unsaved) await this.#keepAsPending(session);
    }
    const selected = this.#session?.vaultId ?? this.#state.selectedVaultId;
    this.#teardown();
    this.#set({
      screen: this.#state.vaults.length > 0 ? 'unlock' : 'create',
      selectedVaultId: selected,
      error: reason === 'deleted' ? 'errors.vault_deleted' : null,
    });
    this.#toast('vault.locked_toast');
    return true;
  }

  /** "Lock anyway" in the unsaved-changes dialog: the user chose to discard. */
  discardAndLock(): void {
    const selected = this.#session?.vaultId ?? this.#state.selectedVaultId;
    this.#teardown();
    this.#set({ screen: 'unlock', selectedVaultId: selected });
    this.#toast('vault.locked_toast');
  }

  cancelLock(): void {
    this.#set({ unsavedPrompt: false });
  }

  /** Saves the current (encrypted) vault as a file inside the frame. */
  async downloadCopy(): Promise<void> {
    const session = this.#session;
    if (!session) return;
    const data = await this.#enqueue(() => saveVault(session.client.db));
    this.#download(`${this.#labelOf(session.vaultId)} (${isoDate(this.#now())}).kdbx`, data);
  }

  async #keepAsPending(session: Session): Promise<void> {
    // After any upload in flight: kdbxweb cannot save one database twice at once.
    const data = await this.#enqueue(() => saveVault(session.client.db));
    const stash: PendingStash = {
      vault_id: session.vaultId,
      base_revision: session.client.revisionSeen,
      last_synced_at: session.client.lastSyncedAt,
      stashed_at: this.#now(),
      data,
    };
    this.#set({
      pending: [...this.#state.pending.filter((p) => p.vault_id !== session.vaultId), stash],
    });
  }

  /** Closes every open vault and forgets the sharing key. */
  #teardown(): void {
    clearTimeout(this.#retryTimer);
    clearTimeout(this.#hiddenTimer);
    this.#clearVaultView();
    this.#session = null;
    this.#parked.clear();
    this.#identity = null;
    this.#rotations.clear();
    this.#ownerKeyPrompt = null;
    this.#acceptedOwnerKey = null;
    this.#stashKeys.clear();
    this.#retryIndex = 0;
    this.#set({
      sync: 'saved',
      busy: null,
      openVaultIds: [],
      unsavedVaultIds: [],
      directory: null,
      ownerKeyChanged: null,
      sharing: { ...this.#state.sharing, ready: false, broken: false },
    });
  }

  #labelOf(vaultId: string): string {
    const label = this.#state.vaults.find((vault) => vault.vault_id === vaultId)?.label ?? 'vault';
    return label.replace(/[\\/:*?"<>|]+/g, '_');
  }
}

function isoDate(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

/** A file name without characters that file systems refuse. */
function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'vault';
}

/** A new vault id (32 hex digits, as the server makes them). */
function randomVaultId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** Entries added, removed or modified between two summaries. */
export function countChanges(before: EntrySummary[], after: EntrySummary[]): number {
  const previous = new Map(before.map((entry) => [entry.id, entry.modified]));
  let changes = 0;
  for (const entry of after) {
    const modified = previous.get(entry.id);
    if (modified === undefined || modified !== entry.modified) changes++;
    previous.delete(entry.id);
  }
  return changes + previous.size;
}
