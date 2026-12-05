/**
 * Frame state machine: create, unlock, edit, sync and lock a vault, plus the
 * M3 data management (groups, recycle bin, full entry editing, history,
 * clone, move, search, vault settings, master key, backups, import, export),
 * M5 security features (passkey quick unlock, rollback warnings across
 * sessions, emergency kit) and M6 reports (health check, HIBP, statistics,
 * browser statistics), statistics for Home Assistant sensors, custom icon
 * maintenance, the Lovelace card's read-only mode, and M8 passkeys kept in
 * entries (report, `.passkey` import and export).
 *
 * No DOM here, so it runs under Vitest with a fake shell port. Plaintext only
 * lives in the open kdbxweb database and in values returned to the frame UI;
 * outgoing messages carry ciphertext and metadata only (invariant I2).
 */
import {
  DEFAULT_PREFS,
  parsePrefsFile,
  prefsFile,
  toBackupInfo,
  toDeviceInfo,
  toPrefs,
  toQuickUnlockInfo,
  toVaultMeta,
  type BackupInfo,
  type DeviceInfo,
  type FrameMode,
  type QuickUnlockInfo,
  type InitMessage,
  type PendingStash,
  type Prefs,
  type ServerEvent,
  type VaultMeta,
} from '@haskp/core/frame-protocol';
import { passwordEntropy, qualityOf, type Quality } from '@haskp/core/generator/password';
import {
  copyIntoVault,
  exportCsv,
  exportHtml,
  exportXml,
  importKdbx,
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
  summaryOf,
  vaultStats,
  type BrowserStatsItem,
  type HealthOptions,
  type HealthReport,
  type HibpItem,
  type PasskeyReportItem,
  type StatsWarnings,
  type VaultStats,
} from '@haskp/core/reports';
import { searchEntryIds } from '@haskp/core/search';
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
  | 'passkey';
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
  #session: Session | null = null;
  #queue: Promise<unknown> = Promise.resolve();
  #pushTimer: ReturnType<typeof setTimeout> | undefined;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #retryIndex = 0;
  #hiddenTimer: ReturnType<typeof setTimeout> | undefined;
  #idleTimer: ReturnType<typeof setInterval> | undefined;
  #lastActivity: number;
  #rescuedSeen = 0;
  #statsTimer: ReturnType<typeof setTimeout> | undefined;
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

  showUnlock(): void {
    if (this.#state.vaults.length > 0) this.#set({ screen: 'unlock', error: null });
  }

  selectVault(vaultId: string): void {
    if (this.#state.cardVaultMissing) return;
    if (this.#state.vaults.some((vault) => vault.vault_id === vaultId)) {
      this.#set({ selectedVaultId: vaultId, error: null });
    }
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
      const credentials = makeCredentials(password, keyFile);
      const transport = this.#transport(meta.vault_id);
      const client = SyncClient.adopt(transport, credentials, db, meta.revision);
      this.#session = { vaultId: meta.vault_id, client, transport, credentials };
      this.#rescuedSeen = 0;
      this.#set({
        vaults: [...this.#state.vaults, meta],
        selectedVaultId: meta.vault_id,
        screen: 'unlocked',
        busy: null,
        sync: 'saved',
        kitOffer: true,
      });
      this.#refresh();
      this.touch();
      return true;
    } catch (caught) {
      this.#set({ busy: null, error: errorKey(caught) });
      return false;
    }
  }

  // ------------------------------------------------------------ unlock

  async unlock(vaultId: string, password: string, keyFile?: ArrayBuffer): Promise<boolean> {
    if (!this.#state.vaults.some((vault) => vault.vault_id === vaultId)) return false;
    this.#set({ busy: 'unlocking', error: null, selectedVaultId: vaultId });
    const credentials = makeCredentials(password, keyFile);
    return (await this.#openSession(vaultId, credentials, 'unlock.wrong_password')) === 'ok';
  }

  /** Opens a vault with credentials; on failure sets `error` (the given key for a wrong key). */
  async #openSession(
    vaultId: string,
    credentials: KdbxCredentials,
    wrongKeyError: string,
  ): Promise<'ok' | 'wrong_key' | 'failed'> {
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
    this.#session = { vaultId, client, transport, credentials };
    this.#rescuedSeen = 0;
    this.#set({
      screen: 'unlocked',
      busy: null,
      sync: 'saved',
      backups: null,
      notices: this.#state.notices.filter((n) => n.key !== 'sync.credentials_changed'),
    });
    this.#noteOlderCopy(transport, client.revisionSeen);
    this.#refresh();
    this.#countExpiring();
    this.touch();
    await this.#mergePending(vaultId, credentials);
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
  async #mergePending(vaultId: string, credentials: KdbxCredentials): Promise<void> {
    const stash = this.#state.pending.find((item) => item.vault_id === vaultId);
    const session = this.#session;
    if (!stash || !session) return;
    let restored: SyncClient;
    try {
      restored = await SyncClient.restore(session.transport, credentials, stash.data.slice(0), {
        revisionSeen: stash.base_revision,
        dirty: true,
        lastSyncedAt: stash.last_synced_at,
        editState: {},
      });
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
          this.#set({
            rolledBack: { server: latest, seen: restored.revisionSeen },
            sync: 'paused',
          });
          rolledBack = true;
        }
      } catch {
        // Offline: keep the restored state dirty; push retries later.
      }
    });
    this.#refresh();
    this.#set({ pending: this.#state.pending.filter((item) => item !== stash) });
    if (!rolledBack) this.#schedulePush(0);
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
    return this.copyText(this.resolvedField(id, field), field === 'Password');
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
    else if (seconds > 0) this.#toast('clipboard.copied', { seconds });
    else this.#toast('clipboard.copied_no_clear');
    return ok;
  }

  /** Opens the entry's address in a new tab; only after a user click. */
  openUrl(id: string): boolean {
    const url = this.resolvedField(id, 'URL');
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
    return code ? this.copyText(code, true) : false;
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
    const summary = summaryOf(vaultStats(session.client.db, this.#reportOptions()));
    const payload = {
      vault_id: session.vaultId,
      revision: session.client.revisionSeen,
      ...summary,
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
        this.#download(`${base}.kdbx`, await saveVault(db));
        return;
      case 'csv':
        this.#download(`${base}.csv`, text(exportCsv(db)), 'text/csv;charset=utf-8');
        return;
      case 'xml':
        this.#download(`${base}.xml`, text(await exportXml(db)), 'application/xml');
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
      () => this.#session?.client.lastSyncedAt ?? this.#now(),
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

  async #push(): Promise<void> {
    const session = this.#session;
    if (!session || !session.client.dirty) return;
    this.#set({ sync: 'saving' });
    const before = summarizeEntries(session.client.db, { includeRecycleBin: true });
    try {
      await session.client.push();
      this.#retryIndex = 0;
      clearTimeout(this.#retryTimer);
      this.#set({ sync: 'saved' });
      this.#afterRemoteChange(before);
      // The statistics wait for the upload: they name the revision they describe.
      this.#scheduleStats();
    } catch (caught) {
      this.#handleSyncError(caught);
    }
  }

  #handleSyncError(caught: unknown): void {
    if (isKdbxError(caught, ErrorCodes.InvalidKey)) {
      void this.#credentialsChanged();
      return;
    }
    if (caught instanceof ServerRolledBackError) {
      // Nothing is uploaded over an older server copy until the user chooses.
      clearTimeout(this.#retryTimer);
      this.#set({ rolledBack: { server: caught.server, seen: caught.seen }, sync: 'paused' });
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
      if (caught.code === 'not_found') {
        void this.lock('deleted');
        return;
      }
    }
    this.#set({ sync: 'offline' });
    this.#notice({ key: errorKey(caught), tone: 'error' });
  }

  /** Another device changed the master key: keep our state as pending and lock. */
  async #credentialsChanged(): Promise<void> {
    const session = this.#session;
    if (!session) return;
    await this.#keepAsPending(session);
    this.#teardown();
    this.#set({ screen: 'unlock' });
    this.#notice({ key: 'sync.credentials_changed', tone: 'warning' });
  }

  #afterRemoteChange(before: EntrySummary[]): void {
    const session = this.#session;
    if (!session) return;
    this.#refresh();
    const changes = countChanges(before, this.#state.entries);
    if (changes > 0) this.#notice({ key: 'sync.merged', params: { count: changes }, tone: 'info' });
    if (session.client.rescued.length > this.#rescuedSeen) {
      this.#rescuedSeen = session.client.rescued.length;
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
      case 'vault_deleted': {
        this.#set({ vaults: this.#state.vaults.filter((v) => v.vault_id !== event.vault_id) });
        if (this.pinnedVaultId === event.vault_id) this.#set({ cardVaultMissing: true });
        if (this.#session?.vaultId === event.vault_id) await this.lock('deleted');
        if (this.#state.vaults.length === 0) this.#set({ screen: 'create' });
        return;
      }
      case 'vault_updated': {
        this.#set({
          vaults: this.#state.vaults.map((vault) =>
            vault.vault_id === event.vault_id ? { ...vault, revision: event.revision } : vault,
          ),
        });
        const session = this.#session;
        if (!session || session.vaultId !== event.vault_id) return;
        if (event.revision === session.client.revisionSeen) return;
        await this.#enqueue(() => this.#pull());
        return;
      }
    }
  }

  async #pull(): Promise<void> {
    const session = this.#session;
    if (!session) return;
    const before = summarizeEntries(session.client.db, { includeRecycleBin: true });
    try {
      const outcome = await session.client.pull();
      if (outcome === 'server_rolled_back') {
        const latest = await session.transport.latestRevision();
        this.#set({
          rolledBack: { server: latest, seen: session.client.revisionSeen },
          sync: 'paused',
        });
        return;
      }
      if (outcome === 'unchanged') return;
      this.#noteOlderCopy(session.transport, session.client.revisionSeen);
      this.#afterRemoteChange(before);
      if (session.client.dirty) this.#schedulePush(0);
    } catch (caught) {
      this.#handleSyncError(caught);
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
      this.#handleSyncError(caught);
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

  /** Unlocks with a registered passkey instead of the master password (M5). */
  async unlockWithPasskey(vaultId: string): Promise<boolean> {
    if (!this.#state.vaults.some((vault) => vault.vault_id === vaultId)) return false;
    this.#set({ busy: 'unlocking', error: null, selectedVaultId: vaultId });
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
      return false;
    }
    const outcome = await this.#openSession(vaultId, credentials, 'quick.stale');
    // The key changed without a new epoch (e.g. an older backup restored).
    if (outcome === 'wrong_key') await this.#dropPasskey(vaultId, used.credential_id);
    return outcome === 'ok';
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
    if (!this.#session) return;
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
    const session = this.#session;
    if (!session) return true;
    if (session.client.dirty && reason !== 'deleted') await this.flush();
    if (session.client.dirty && this.#state.sync !== 'stashed' && reason !== 'deleted') {
      if (reason === 'manual') {
        this.#set({ unsavedPrompt: true });
        return false;
      }
      await this.#keepAsPending(session);
    }
    this.#teardown();
    this.#set({
      screen: this.#state.vaults.length > 0 ? 'unlock' : 'create',
      error: reason === 'deleted' ? 'errors.vault_deleted' : null,
    });
    this.#toast('vault.locked_toast');
    return true;
  }

  /** "Lock anyway" in the unsaved-changes dialog: the user chose to discard. */
  discardAndLock(): void {
    this.#teardown();
    this.#set({ screen: 'unlock' });
    this.#toast('vault.locked_toast');
  }

  cancelLock(): void {
    this.#set({ unsavedPrompt: false });
  }

  /** Saves the current (encrypted) vault as a file inside the frame. */
  async downloadCopy(): Promise<void> {
    const session = this.#session;
    if (!session) return;
    const data = await saveVault(session.client.db);
    this.#download(`${this.#labelOf(session.vaultId)} (${isoDate(this.#now())}).kdbx`, data);
  }

  async #keepAsPending(session: Session): Promise<void> {
    const data = await saveVault(session.client.db);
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

  #teardown(): void {
    clearTimeout(this.#pushTimer);
    clearTimeout(this.#retryTimer);
    clearTimeout(this.#hiddenTimer);
    clearTimeout(this.#statsTimer);
    this.#session = null;
    this.#retryIndex = 0;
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
      vaultVersion: null,
      expiringCount: 0,
      backups: null,
      rolledBack: null,
      olderServerCopy: null,
      kitOffer: false,
      unsavedPrompt: false,
      sync: 'saved',
      busy: null,
      hibp: { ...IDLE_HIBP },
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
