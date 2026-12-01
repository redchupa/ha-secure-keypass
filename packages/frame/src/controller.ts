/**
 * Frame state machine: create, unlock, edit, sync and lock a vault.
 *
 * No DOM here, so it runs under Vitest with a fake shell port. Plaintext only
 * lives in the open kdbxweb database and in values returned to the frame UI;
 * outgoing messages carry ciphertext and metadata only (invariant I2).
 */
import {
  DEFAULT_PREFS,
  isPrefs,
  toDeviceInfo,
  toVaultMeta,
  type DeviceInfo,
  type InitMessage,
  type PendingStash,
  type Prefs,
  type ServerEvent,
  type VaultMeta,
} from '@haskp/core/frame-protocol';
import { MIN_MASTER_SCORE, passwordStrength } from '@haskp/core/strength';
import { SyncClient, SyncConflictError } from '@haskp/core/sync';
import {
  benchmarkKdf,
  createEntry,
  createVault,
  deleteEntry,
  entryField,
  ErrorCodes,
  isHttpUrl,
  isKdbxError,
  makeCredentials,
  saveVault,
  summarizeEntries,
  updateEntry,
  type EntryFields,
  type EntrySummary,
  type KdfSettings,
} from '@haskp/core/vault';
import type { ClipboardService } from './clipboard';
import { ShellError, type ShellLink } from './shell-link';
import { PortTransport } from './transport';

export type Screen = 'create' | 'unlock' | 'unlocked';
export type Busy = null | 'measuring' | 'encrypting' | 'uploading' | 'unlocking';
export type SyncStatus = 'saved' | 'saving' | 'offline' | 'stashed';
export type LockReason = 'manual' | 'idle' | 'hidden' | 'remote' | 'deleted';

export interface Notice {
  key: string;
  params?: Record<string, string | number>;
  tone: 'info' | 'warning' | 'error';
}

export interface Toast {
  key: string;
  params?: Record<string, string | number>;
}

export interface FrameState {
  screen: Screen;
  vaults: VaultMeta[];
  selectedVaultId: string | null;
  busy: Busy;
  /** i18n key of the current form error. */
  error: string | null;
  entries: EntrySummary[];
  sync: SyncStatus;
  notices: Notice[];
  rolledBack: { server: number; seen: number } | null;
  unsavedPrompt: boolean;
  prefs: Prefs;
  pending: PendingStash[];
  unreadablePending: string[];
  haLanguage: string;
  /** Connected browsers (null until loaded). */
  devices: DeviceInfo[] | null;
  devicesError: boolean;
}

export interface ControllerDeps {
  link: ShellLink;
  clipboard: ClipboardService;
  init: InitMessage;
  kdf?: () => Promise<KdfSettings>;
  download?: (name: string, data: ArrayBuffer) => void;
  now?: () => number;
}

interface Session {
  vaultId: string;
  client: SyncClient;
  password: string;
}

const ERROR_KEYS: Record<string, string> = {
  too_large: 'errors.too_large',
  quota_exceeded: 'errors.quota_exceeded',
  rate_limited: 'errors.rate_limited',
  invalid_kdbx: 'errors.invalid_kdbx',
  not_found: 'errors.not_found',
  forbidden: 'errors.forbidden',
  offline: 'errors.network',
  network: 'errors.network',
  timeout: 'errors.network',
  closed: 'errors.network',
};

const TRANSIENT = new Set(['offline', 'network', 'timeout', 'closed', 'rate_limited']);
const PUSH_DEBOUNCE_MS = 300;
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 300_000];
const IDLE_CHECK_MS = 10_000;

export function errorKey(error: unknown): string {
  if (error instanceof ShellError) return ERROR_KEYS[error.code] ?? 'errors.generic';
  return 'errors.generic';
}

export function strengthOf(password: string, label = ''): { score: number; acceptable: boolean } {
  const { score } = passwordStrength(password, label ? [label] : []);
  return { score, acceptable: score >= MIN_MASTER_SCORE };
}

export class FrameController {
  readonly #link: ShellLink;
  readonly #clipboard: ClipboardService;
  readonly #kdf: () => Promise<KdfSettings>;
  readonly #download: (name: string, data: ArrayBuffer) => void;
  readonly #now: () => number;
  readonly #listeners = new Set<() => void>();
  readonly #toastListeners = new Set<(toast: Toast) => void>();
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

  constructor(deps: ControllerDeps) {
    this.#link = deps.link;
    this.#clipboard = deps.clipboard;
    this.#kdf = deps.kdf ?? (async () => (await benchmarkKdf()).settings);
    this.#download = deps.download ?? (() => undefined);
    this.#now = deps.now ?? Date.now;
    this.#lastActivity = this.#now();
    const vaults = deps.init.vaults.map(toVaultMeta).filter((v): v is VaultMeta => v !== null);
    this.#state = {
      screen: vaults.length > 0 ? 'unlock' : 'create',
      vaults,
      selectedVaultId: vaults[0]?.vault_id ?? null,
      busy: null,
      error: null,
      entries: [],
      sync: 'saved',
      notices: [],
      rolledBack: null,
      unsavedPrompt: false,
      prefs: { ...DEFAULT_PREFS },
      pending: [...deps.init.pending],
      unreadablePending: [],
      haLanguage: deps.init.language,
      devices: null,
      devicesError: false,
    };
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
    });
    try {
      const result = (await this.#link.ws('prefs/get')) as { prefs?: unknown };
      if (isPrefs(result.prefs)) this.#set({ prefs: result.prefs });
    } catch {
      // Defaults are fine; preferences are a convenience.
    }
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
      const db = createVault({ name: cleanLabel, password, kdf });
      const bytes = await saveVault(db);
      this.#set({ busy: 'uploading' });
      const meta = await this.#link.createVault(cleanLabel, bytes);
      const credentials = makeCredentials(password);
      const transport = this.#transport(meta.vault_id);
      const client = SyncClient.adopt(transport, credentials, db, meta.revision);
      this.#session = { vaultId: meta.vault_id, client, password };
      this.#rescuedSeen = 0;
      this.#set({
        vaults: [...this.#state.vaults, meta],
        selectedVaultId: meta.vault_id,
        screen: 'unlocked',
        busy: null,
        sync: 'saved',
        entries: summarizeEntries(db),
      });
      this.touch();
      return true;
    } catch (caught) {
      this.#set({ busy: null, error: errorKey(caught) });
      return false;
    }
  }

  // ------------------------------------------------------------ unlock

  async unlock(vaultId: string, password: string): Promise<boolean> {
    if (!this.#state.vaults.some((vault) => vault.vault_id === vaultId)) return false;
    this.#set({ busy: 'unlocking', error: null, selectedVaultId: vaultId });
    const credentials = makeCredentials(password);
    let client: SyncClient;
    try {
      client = await SyncClient.open(this.#transport(vaultId), credentials);
    } catch (caught) {
      const error = isKdbxError(caught, ErrorCodes.InvalidKey)
        ? 'unlock.wrong_password'
        : isKdbxError(caught)
          ? 'unlock.corrupt'
          : errorKey(caught);
      this.#set({ busy: null, error });
      return false;
    }
    this.#session = { vaultId, client, password };
    this.#rescuedSeen = 0;
    this.#set({
      screen: 'unlocked',
      busy: null,
      sync: 'saved',
      entries: summarizeEntries(client.db),
      notices: this.#state.notices.filter((n) => n.key !== 'sync.credentials_changed'),
    });
    this.touch();
    await this.#mergePending(vaultId, password);
    return true;
  }

  /** Merges ciphertext kept from an earlier session that could not be uploaded. */
  async #mergePending(vaultId: string, password: string): Promise<void> {
    const stash = this.#state.pending.find((item) => item.vault_id === vaultId);
    const session = this.#session;
    if (!stash || !session) return;
    let restored: SyncClient;
    try {
      restored = await SyncClient.restore(
        this.#transport(vaultId),
        makeCredentials(password),
        stash.data.slice(0),
        {
          revisionSeen: stash.base_revision,
          dirty: true,
          lastSyncedAt: stash.last_synced_at,
          editState: {},
        },
      );
    } catch (caught) {
      if (isKdbxError(caught)) {
        this.#set({ unreadablePending: [...new Set([...this.#state.unreadablePending, vaultId])] });
      }
      return;
    }
    session.client = restored;
    await this.#enqueue(async () => {
      try {
        await restored.pull();
      } catch {
        // Offline: keep the restored state dirty; push retries later.
      }
    });
    this.#refreshEntries();
    this.#set({ pending: this.#state.pending.filter((item) => item !== stash) });
    this.#schedulePush(0);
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

  // ------------------------------------------------------------ entries

  #requireSession(): Session {
    if (!this.#session) throw new Error('vault is locked');
    return this.#session;
  }

  #refreshEntries(): void {
    const session = this.#session;
    if (session) this.#set({ entries: summarizeEntries(session.client.db) });
  }

  /** After a local change to entry `id` (named so merges know what changed here). */
  #changed(id: string): void {
    const session = this.#requireSession();
    session.client.markDirty([id]);
    this.#refreshEntries();
    this.#schedulePush(PUSH_DEBOUNCE_MS);
    this.touch();
  }

  validateEntry(fields: Partial<EntryFields>): string | null {
    return (fields.title ?? '').trim() || (fields.url ?? '').trim()
      ? null
      : 'entry.need_title_or_url';
  }

  addEntry(fields: EntryFields): string | null {
    const session = this.#requireSession();
    if (this.validateEntry(fields)) return null;
    const id = createEntry(session.client.db, fields);
    this.#changed(id);
    return id;
  }

  updateEntry(id: string, fields: Partial<EntryFields>): boolean {
    const session = this.#requireSession();
    if (!updateEntry(session.client.db, id, fields)) return false;
    this.#changed(id);
    return true;
  }

  deleteEntry(id: string): boolean {
    const session = this.#requireSession();
    if (!deleteEntry(session.client.db, id)) return false;
    this.#changed(id);
    return true;
  }

  /** Plaintext for the frame UI only (reveal button, edit dialog). */
  readField(id: string, field: 'UserName' | 'Password' | 'URL'): string {
    this.touch();
    return entryField(this.#requireSession().client.db, id, field);
  }

  readNotes(id: string): string {
    return this.#state.entries.find((entry) => entry.id === id)?.notes ?? '';
  }

  async copyField(id: string, field: 'UserName' | 'Password'): Promise<boolean> {
    const value = this.readField(id, field);
    const seconds = field === 'Password' ? this.#state.prefs.clipboard_clear_seconds : 0;
    const ok = await this.#clipboard.copy(value, seconds);
    if (!ok) this.#toast('clipboard.failed');
    else if (seconds > 0) this.#toast('clipboard.copied', { seconds });
    else this.#toast('clipboard.copied_no_clear');
    return ok;
  }

  /** Opens the entry's address in a new tab; only after a user click. */
  openUrl(id: string): boolean {
    const url = this.readField(id, 'URL');
    if (!isHttpUrl(url)) return false;
    this.#link.openUrl(url);
    return true;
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
    return this.#enqueue(() => this.#push());
  }

  async #push(): Promise<void> {
    const session = this.#session;
    if (!session || !session.client.dirty) return;
    this.#set({ sync: 'saving' });
    const before = summarizeEntries(session.client.db);
    try {
      await session.client.push();
      this.#retryIndex = 0;
      clearTimeout(this.#retryTimer);
      this.#set({ sync: 'saved' });
      this.#afterRemoteChange(before);
    } catch (caught) {
      this.#handleSyncError(caught);
    }
  }

  #handleSyncError(caught: unknown): void {
    if (isKdbxError(caught, ErrorCodes.InvalidKey)) {
      void this.#credentialsChanged();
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
    const after = summarizeEntries(session.client.db);
    this.#set({ entries: after });
    const changes = countChanges(before, after);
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
      case 'prefs_updated':
        this.#set({ prefs: event.prefs });
        return;
      case 'vault_deleted': {
        this.#set({ vaults: this.#state.vaults.filter((v) => v.vault_id !== event.vault_id) });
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
    const before = summarizeEntries(session.client.db);
    try {
      const outcome = await session.client.pull();
      if (outcome === 'server_rolled_back') {
        const latest = await this.#transport(session.vaultId).latestRevision();
        this.#set({ rolledBack: { server: latest, seen: session.client.revisionSeen } });
        return;
      }
      if (outcome === 'unchanged') return;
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
    this.#set({ rolledBack: null });
    await this.flush();
  }

  /** Rollback answer: drop local state and load the server copy. */
  async useServer(): Promise<void> {
    const session = this.#session;
    if (!session || !this.#state.rolledBack) return;
    try {
      session.client = await SyncClient.open(
        this.#transport(session.vaultId),
        makeCredentials(session.password),
      );
      this.#set({ rolledBack: null, sync: 'saved' });
      this.#refreshEntries();
    } catch (caught) {
      this.#handleSyncError(caught);
    }
  }

  // ------------------------------------------------------------ prefs

  async savePrefs(patch: Partial<Prefs>): Promise<boolean> {
    try {
      const result = (await this.#link.ws('prefs/set', { prefs: patch })) as { prefs?: unknown };
      if (isPrefs(result.prefs)) this.#set({ prefs: result.prefs });
      this.#toast('settings.saved');
      return true;
    } catch (caught) {
      this.#notice({ key: errorKey(caught), tone: 'error' });
      return false;
    }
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
      return;
    }
    const minutes = this.#state.prefs.lock_on_hidden_minutes;
    if (minutes === 0) void this.lock('hidden');
    else if (minutes > 0)
      this.#hiddenTimer = setTimeout(() => void this.lock('hidden'), minutes * 60_000);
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
    this.#session = null;
    this.#retryIndex = 0;
    this.#set({
      entries: [],
      rolledBack: null,
      unsavedPrompt: false,
      sync: 'saved',
      busy: null,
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
