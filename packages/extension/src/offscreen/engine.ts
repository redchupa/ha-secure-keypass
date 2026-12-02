/**
 * The extension's vault engine (PLAN.md D4, §4.6, §4.8). Lives in the
 * offscreen document, the only extension context that ever holds the
 * unlocked vault. It answers the service worker with page matches, single
 * entry values and metadata, never with the whole vault.
 *
 * Sync: every local change is saved encrypted to IndexedDB at once
 * ("pending"), then uploaded with If-Match; 412 → pull + merge → retry.
 * Offline, the pending copy waits and is merged after the next unlock or
 * reconnect, so changes are never dropped silently (PLAN.md §4.6).
 */
import { SyncClient, SyncConflictError } from '@haskp/core/sync';
import { generateTotp, secondsRemaining } from '@haskp/core/totp';
import {
  addLogin,
  entryMatchesPage,
  entryTotp,
  ErrorCodes,
  fillValues,
  findEntryById,
  findGroup,
  findSameLogin,
  flattenGroups,
  forgetAllAccess,
  groupTree,
  isKdbxError,
  keyFileKey,
  loginDetail,
  loginsForPage,
  makeCredentials,
  needsAccessConfirmation,
  recycleEntry,
  rememberAccess,
  saveVault,
  searchLogins,
  skipsAutoSubmit,
  updateLogin,
  allEntries,
  type FillValues,
  type Kdbx,
  type LoginDetail,
  type LoginSummary,
  type PageMatchOptions,
} from '@haskp/core/vault';
import { DEFAULT_MATCH_SETTINGS, type MatchSettings } from '@haskp/core/urlmatch';
import type * as kdbxweb from 'kdbxweb';
import {
  base64ToBytes,
  bytesToBase64,
  ExtensionError,
  type CopyField,
  type EngineStatus,
  type EntryInput,
  type GroupChoice,
  type LockReason,
  type Notice,
  type SyncState,
  type TotpCode,
  type VaultSummary,
} from '../shared/messages';
import type { VaultCache } from './cache';
import type { ClipboardLike } from './clipboard';
import type { ServerEvent } from './events';
import { ApiError, HttpVaultTransport, isTransient, type VaultApi } from './ha-api';

const PUSH_DEBOUNCE_MS = 300;
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 300_000];
const LOCK_WAIT_MS = 10_000;

export interface EventControl {
  start(): void;
  stop(): void;
}

export interface EngineDeps {
  api: VaultApi;
  cache: VaultCache;
  /** Server events for the open vault; `handlers` receive them. */
  events?: (handlers: { onEvent(event: ServerEvent): void; onConnected(): void }) => EventControl;
  clipboard?: ClipboardLike;
  notify?(status: EngineStatus): void;
  /** This browser was revoked in the panel. */
  revoked?(deviceId: string): void;
  deviceId?(): string | null;
  now?(): number;
  /** Delays for retries (tests use short ones). */
  retryDelaysMs?: readonly number[];
}

interface Session {
  vaultId: string;
  client: SyncClient;
  credentials: kdbxweb.KdbxCredentials;
  offline: boolean;
  events: EventControl | undefined;
}

function entryVersions(db: Kdbx): Map<string, number> {
  return new Map(allEntries(db).map((entry) => [entry.uuid.id, entry.lastModTime]));
}

/** Entries added, removed or modified between two snapshots. */
export function countChanges(before: Map<string, number>, after: Map<string, number>): number {
  let changes = 0;
  for (const [id, modified] of after) if (before.get(id) !== modified) changes++;
  for (const id of before.keys()) if (!after.has(id)) changes++;
  return changes;
}

/** Home Assistant is unreachable or failing: keep working from the cache. */
function isOfflineError(error: unknown): boolean {
  return isTransient(error);
}

/** The service worker has no sign-in anymore (revoked, token refused, logged out). */
function isSignedOut(error: unknown): boolean {
  return error instanceof ExtensionError && error.code === 'not_logged_in';
}

/** The key-file part of the composite key; a malformed key file is the user's to fix. */
async function keyOf(keyFile: ArrayBuffer): Promise<ArrayBuffer> {
  try {
    return await keyFileKey(keyFile);
  } catch {
    throw new ExtensionError('key_file_invalid');
  }
}

export class VaultEngine {
  readonly #deps: EngineDeps;
  readonly #now: () => number;
  readonly #retryDelays: readonly number[];
  #session: Session | null = null;
  #lastVaultId: string | null = null;
  #sync: SyncState = 'saved';
  #notices: Notice[] = [];
  #pending = false;
  #pendingUnreadable = false;
  #saved: { bytes: ArrayBuffer; editVersion: number } | undefined;
  #rolledBack: { server: number } | null = null;
  #settings: MatchSettings = { ...DEFAULT_MATCH_SETTINGS };
  #queue: Promise<unknown> = Promise.resolve();
  #pushTimer: ReturnType<typeof setTimeout> | undefined;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  #retryIndex = 0;
  #rescuedSeen = 0;

  constructor(deps: EngineDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#retryDelays = deps.retryDelaysMs ?? RETRY_DELAYS_MS;
  }

  // ----------------------------------------------------------- plumbing

  status(): EngineStatus {
    const session = this.#session;
    return {
      unlocked: session !== null,
      vaultId: session?.vaultId ?? this.#lastVaultId,
      offline: session?.offline ?? false,
      sync: this.#sync,
      notices: [...this.#notices],
      entries: session ? allEntries(session.client.db).length : 0,
      pending: this.#pending,
      pendingUnreadable: this.#pendingUnreadable,
    };
  }

  #changed(): void {
    this.#deps.notify?.(this.status());
  }

  #setSync(sync: SyncState): void {
    if (this.#sync === sync) return;
    this.#sync = sync;
    this.#changed();
  }

  #notice(notice: Notice): void {
    this.#notices = [...this.#notices.filter((n) => n.key !== notice.key), notice];
    this.#changed();
  }

  dismiss(key: string): void {
    this.#notices = this.#notices.filter((notice) => notice.key !== key);
    this.#changed();
  }

  configure(matchScheme: boolean, bestMatchOnly?: boolean, allowExpired?: boolean): void {
    this.#settings = {
      ...this.#settings,
      matchScheme,
      ...(bestMatchOnly === undefined ? {} : { bestMatchOnly }),
      ...(allowExpired === undefined ? {} : { allowExpired }),
    };
  }

  /** Serialises everything that touches the database or the server. */
  #enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  #require(): Session {
    if (!this.#session) throw new ExtensionError('locked');
    return this.#session;
  }

  #transport(vaultId: string): HttpVaultTransport {
    return new HttpVaultTransport(this.#deps.api, this.#deps.cache, vaultId, this.#now);
  }

  // ------------------------------------------------------------- vaults

  /** Vault list from Home Assistant (or the cached list when offline / not refreshing). */
  async vaults(refresh = true): Promise<VaultSummary[]> {
    if (!refresh) return this.#deps.cache.getVaultList();
    try {
      const vaults = await this.#deps.api.listVaults();
      await this.#deps.cache.putVaultList(vaults);
      return vaults;
    } catch (error) {
      if (isOfflineError(error)) return this.#deps.cache.getVaultList();
      throw error;
    }
  }

  // ------------------------------------------------------------- unlock

  /**
   * Opens a vault. `keyFile` is a key file chosen for this unlock; without
   * one, the key file remembered for this vault (if any) is used.
   * `rememberKeyFile` keeps the chosen one in this browser once it has
   * opened the vault.
   */
  unlock(
    vaultId: string,
    password: string,
    keyFile?: ArrayBuffer,
    rememberKeyFile = false,
  ): Promise<EngineStatus> {
    return this.#enqueue(async () => {
      if (this.#session) await this.#teardown('manual');
      const key = keyFile ? await keyOf(keyFile) : await this.#deps.cache.getKeyFile(vaultId);
      const credentials = makeCredentials(password, key);
      const transport = this.#transport(vaultId);
      const pending = await this.#deps.cache.getPending(vaultId);
      this.#pending = pending !== undefined;
      this.#pendingUnreadable = false;

      let client: SyncClient | undefined;
      let offline = false;
      if (pending) {
        try {
          client = await SyncClient.restore(
            transport,
            credentials,
            pending.data.slice(0),
            pending.snapshot,
          );
        } catch (error) {
          if (!isKdbxError(error)) throw error;
          // Wrong password, or the master key changed since these changes were made.
        }
      }
      if (!client) {
        try {
          client = await SyncClient.open(transport, credentials);
        } catch (error) {
          if (isKdbxError(error, ErrorCodes.InvalidKey)) throw new ExtensionError('wrong_password');
          if (isKdbxError(error)) throw new ExtensionError('corrupt');
          if (error instanceof ApiError && error.code === 'not_found') {
            await this.#deps.cache.deleteVault(vaultId);
            await this.#deps.cache.deleteKeyFile(vaultId);
            throw new ExtensionError('not_found');
          }
          if (!isOfflineError(error)) throw error;
          const cached = await this.#deps.cache.getVault(vaultId);
          if (!cached) throw new ExtensionError('offline_no_cache');
          try {
            client = await SyncClient.restore(transport, credentials, cached.data, {
              revisionSeen: cached.revision,
              dirty: false,
              lastSyncedAt: cached.cachedAt,
              editState: {},
            });
          } catch (restoreError) {
            if (isKdbxError(restoreError, ErrorCodes.InvalidKey))
              throw new ExtensionError('wrong_password');
            throw new ExtensionError('corrupt');
          }
          offline = true;
        }
        // The password opens the vault but not the kept changes: they were
        // made with an older master key. Keep them for export.
        if (pending) this.#pendingUnreadable = true;
      }

      // The chosen key file opened the vault: only now is it worth keeping.
      if (keyFile && key && rememberKeyFile) await this.#deps.cache.putKeyFile(vaultId, key);
      if (!offline) await this.vaults().catch(() => undefined);
      this.#session = { vaultId, client, credentials, offline, events: undefined };
      this.#lastVaultId = vaultId;
      this.#rescuedSeen = 0;
      this.#rolledBack = null;
      this.#notices = this.#notices.filter((n) => n.key !== 'sync.credentials_changed');
      if (this.#pendingUnreadable) {
        this.#notice({ key: 'unlock.pending_unreadable', tone: 'warning' });
      }
      this.#sync = client.dirty ? 'pending' : 'saved';
      this.#startEvents(this.#session);
      if (client.dirty) this.#schedulePush(0);
      this.#changed();
      return this.status();
    });
  }

  // --------------------------------------------------------------- lock

  lock(reason: LockReason): Promise<EngineStatus> {
    return (async () => {
      // Let a running save or upload finish first (bounded).
      await Promise.race([
        this.#queue,
        new Promise((resolve) => setTimeout(resolve, LOCK_WAIT_MS)),
      ]);
      if (this.#session) await this.#teardown(reason);
      return this.status();
    })();
  }

  async #teardown(reason: LockReason): Promise<void> {
    const session = this.#session;
    if (!session) return;
    clearTimeout(this.#pushTimer);
    clearTimeout(this.#retryTimer);
    this.#retryIndex = 0;
    session.events?.stop();
    if (session.client.dirty) {
      // Normally saved after every change already; make sure the latest state is kept.
      await this.#persistPending(session).catch(() => undefined);
    }
    this.#session = null;
    this.#saved = undefined;
    this.#rolledBack = null;
    this.#sync = this.#pending ? 'pending' : 'saved';
    this.#notices = this.#notices.filter(
      (n) => n.key === 'sync.credentials_changed' || n.key === 'errors.vault_deleted',
    );
    if (reason === 'deleted')
      this.#notices = [...this.#notices, { key: 'errors.vault_deleted', tone: 'error' }];
    this.#changed();
  }

  // ---------------------------------------------------------- key files

  /** Vaults whose key file this browser remembers. */
  keyFiles(): Promise<string[]> {
    return this.#deps.cache.keyFileVaults();
  }

  /** Remembers a key file for a vault (options page); checked at the next unlock. */
  async setKeyFile(vaultId: string, keyFile: ArrayBuffer): Promise<string[]> {
    await this.#deps.cache.putKeyFile(vaultId, await keyOf(keyFile));
    return this.keyFiles();
  }

  async forgetKeyFile(vaultId: string): Promise<string[]> {
    await this.#deps.cache.deleteKeyFile(vaultId);
    return this.keyFiles();
  }

  /** Logout: lock, drop cached ciphertext without unsynced changes, forget key files. */
  async forget(): Promise<void> {
    await this.lock('logout');
    await this.#deps.cache.clearSynced();
    await this.#deps.cache.clearKeyFiles();
    this.#lastVaultId = null;
    this.#notices = [];
    this.#changed();
  }

  // ------------------------------------------------------------- reads

  logins(url: string, options: PageMatchOptions = {}): LoginSummary[] {
    return loginsForPage(this.#require().client.db, url, this.#settings, options);
  }

  /** One entry's values for filling, only if it applies to the page (I3, I4). */
  fillValues(entryId: string, url: string, options: PageMatchOptions = {}): FillValues {
    const db = this.#require().client.db;
    if (!entryMatchesPage(db, entryId, url, this.#settings, options))
      throw new ExtensionError('not_matching');
    const values = fillValues(db, entryId);
    if (!values) throw new ExtensionError('not_found');
    return values;
  }

  /**
   * The current TOTP code of an entry. With a page URL (filling) the entry
   * must apply to the page; without one (the popup's details) it must exist.
   */
  async totp(entryId: string, url?: string, formUrl?: string): Promise<TotpCode> {
    const db = this.#require().client.db;
    if (
      url !== undefined &&
      !entryMatchesPage(db, entryId, url, this.#settings, formUrl ? { formUrl } : {})
    ) {
      throw new ExtensionError('not_matching');
    }
    const entry = findEntryById(db, entryId);
    if (!entry) throw new ExtensionError('not_found');
    const settings = entryTotp(entry);
    if (!settings) throw new ExtensionError('no_totp');
    const now = this.#now();
    return {
      code: await generateTotp(settings, Math.floor(now / 1000)),
      remaining: secondsRemaining(settings.period, now),
      period: settings.period,
    };
  }

  async copyTotp(entryId: string, clearAfterSeconds: number): Promise<{ copied: boolean }> {
    const { code } = await this.totp(entryId);
    return { copied: this.#deps.clipboard?.copy(code, clearAfterSeconds) ?? false };
  }

  /** KeePassXC access check: `allowed` when remembered for the page's host. */
  access(entryId: string, url: string, formUrl?: string): 'allowed' | 'unknown' {
    const db = this.#require().client.db;
    return needsAccessConfirmation(db, entryId, url, formUrl) ? 'unknown' : 'allowed';
  }

  /** The password the page sent equals the entry's (no save offer). */
  compare(entryId: string, password: string): { same: boolean } {
    const values = fillValues(this.#require().client.db, entryId);
    if (!values) throw new ExtensionError('not_found');
    return { same: values.password === password };
  }

  skipSubmit(entryId: string): { skip: boolean } {
    return { skip: skipsAutoSubmit(this.#require().client.db, entryId) };
  }

  /** Groups a login can be saved to (outside the recycle bin), with their paths. */
  groups(): GroupChoice[] {
    return flattenGroups(groupTree(this.#require().client.db))
      .filter((node) => !node.isRecycleBin && !node.inRecycleBin)
      .map((node) => ({ id: node.id, path: node.path.join(' / ') }));
  }

  search(query: string): LoginSummary[] {
    return searchLogins(this.#require().client.db, query);
  }

  detail(entryId: string): LoginDetail {
    const detail = loginDetail(this.#require().client.db, entryId);
    if (!detail) throw new ExtensionError('not_found');
    return detail;
  }

  reveal(entryId: string): string {
    const values = fillValues(this.#require().client.db, entryId);
    if (!values) throw new ExtensionError('not_found');
    return values.password;
  }

  copy(entryId: string, field: CopyField, clearAfterSeconds: number): { copied: boolean } {
    const values = fillValues(this.#require().client.db, entryId);
    if (!values) throw new ExtensionError('not_found');
    const text = field === 'Password' ? values.password : values.userName;
    const seconds = field === 'Password' ? clearAfterSeconds : 0;
    return { copied: this.#deps.clipboard?.copy(text, seconds) ?? false };
  }

  same(url: string, userName: string): { entryId: string | null } {
    return { entryId: findSameLogin(this.#require().client.db, url, userName) };
  }

  // ------------------------------------------------------------ writes

  /**
   * Adds a login, to `groupId` or the extension group. `icon` is a PNG
   * (base64) stored as the entry's custom icon (the tab's icon, M4).
   */
  add(fields: EntryInput, groupId?: string | null, icon?: string): Promise<{ entryId: string }> {
    if (!fields.title.trim() && !fields.url.trim()) throw new ExtensionError('need_title_or_url');
    return this.#mutate((db) => {
      let group;
      if (groupId) {
        group = findGroup(db, groupId);
        const node = group && flattenGroups(groupTree(db)).find((n) => n.id === groupId);
        if (!group || !node || node.isRecycleBin || node.inRecycleBin) {
          throw new ExtensionError('not_found');
        }
      }
      const png = icon ? new Uint8Array(base64ToBytes(icon)) : undefined;
      return { entryId: addLogin(db, fields, group, png) };
    });
  }

  /** To the recycle bin (or deleted, when the bin is off). */
  delete(entryId: string): Promise<{ entryId: string }> {
    return this.#mutate((db) => {
      const entry = findEntryById(db, entryId);
      if (!entry) throw new ExtensionError('not_found');
      recycleEntry(db, entry);
      return { entryId };
    });
  }

  /** Remembers "allow" or "deny" for the page's host in the entry (KeePassXC format). */
  rememberAccess(entryId: string, url: string, allow: boolean): Promise<{ entryId: string }> {
    return this.#mutate((db) => {
      if (!rememberAccess(db, entryId, url, allow)) throw new ExtensionError('not_found');
      return { entryId };
    });
  }

  /** Forgets every remembered allow/deny decision of the vault. */
  forgetAccess(): Promise<{ entryId: string; count: number }> {
    return this.#mutate((db) => {
      const changed: string[] = [];
      for (const entry of allEntries(db)) {
        if (entry.customData?.has('KeePassXC-Browser Settings')) changed.push(entry.uuid.id);
      }
      const count = forgetAllAccess(db);
      return { entryId: changed[0] ?? '', count, changed };
    });
  }

  update(entryId: string, fields: Partial<EntryInput>): Promise<{ entryId: string }> {
    return this.#mutate((db) => {
      if (!updateLogin(db, entryId, fields)) throw new ExtensionError('not_found');
      return { entryId };
    });
  }

  #mutate<T extends { entryId: string; changed?: string[] }>(change: (db: Kdbx) => T): Promise<T> {
    return this.#enqueue(async () => {
      const session = this.#require();
      const result = change(session.client.db);
      session.client.markDirty(result.changed ?? [result.entryId]);
      await this.#persistPending(session);
      this.#setSync('pending');
      this.#schedulePush(PUSH_DEBOUNCE_MS);
      this.#changed();
      return result;
    });
  }

  async #persistPending(session: Session): Promise<void> {
    const editVersion = session.client.editVersion;
    const bytes = await saveVault(session.client.db);
    this.#saved = { bytes, editVersion };
    await this.#deps.cache.putPending({
      vaultId: session.vaultId,
      data: bytes.slice(0),
      snapshot: session.client.snapshot(),
      savedAt: this.#now(),
    });
    this.#pending = true;
  }

  // -------------------------------------------------------------- sync

  #schedulePush(delay: number): void {
    clearTimeout(this.#pushTimer);
    this.#pushTimer = setTimeout(() => void this.sync(), delay);
  }

  #scheduleRetry(): void {
    clearTimeout(this.#retryTimer);
    const delay =
      this.#retryDelays[Math.min(this.#retryIndex, this.#retryDelays.length - 1)] ?? 60_000;
    this.#retryIndex++;
    this.#retryTimer = setTimeout(() => void this.sync(), delay);
  }

  /** Uploads local changes now (merging first if the server moved on). */
  sync(): Promise<EngineStatus> {
    clearTimeout(this.#pushTimer);
    return this.#enqueue(async () => {
      const session = this.#session;
      if (!session || this.#rolledBack) return this.status();
      if (session.client.dirty) await this.#push(session);
      else await this.#pull(session);
      return this.status();
    });
  }

  async #push(session: Session): Promise<void> {
    this.#setSync('saving');
    const before = entryVersions(session.client.db);
    try {
      const saved = this.#saved;
      await session.client.push(3, saved);
      session.offline = false;
      this.#retryIndex = 0;
      clearTimeout(this.#retryTimer);
      if (session.client.dirty) {
        // Edited while uploading: keep the newer state and go again.
        await this.#persistPending(session);
        this.#schedulePush(0);
      } else {
        await this.#deps.cache.deletePending(session.vaultId);
        this.#pending = false;
        this.#saved = undefined;
      }
      this.#setSync(session.client.dirty ? 'pending' : 'saved');
      this.#afterRemoteChange(session, before);
    } catch (error) {
      await this.#handleSyncError(session, error);
    }
  }

  async #pull(session: Session): Promise<void> {
    const before = entryVersions(session.client.db);
    try {
      const outcome = await session.client.pull();
      session.offline = false;
      if (outcome === 'server_rolled_back') {
        const server = await this.#transport(session.vaultId).latestRevision();
        this.#rolledBack = { server };
        this.#setSync('rolled_back');
        this.#notice({
          key: 'sync.rolled_back',
          params: { server, seen: session.client.revisionSeen },
          tone: 'warning',
        });
        return;
      }
      if (outcome === 'unchanged') {
        this.#setSync('saved');
        return;
      }
      if (session.client.dirty) {
        await this.#persistPending(session);
        this.#schedulePush(0);
      }
      this.#afterRemoteChange(session, before);
      this.#setSync(session.client.dirty ? 'pending' : 'saved');
    } catch (error) {
      await this.#handleSyncError(session, error);
    }
  }

  #afterRemoteChange(session: Session, before: Map<string, number>): void {
    const changes = countChanges(before, entryVersions(session.client.db));
    if (changes > 0 && this.#sync !== 'saving') {
      this.#notice({ key: 'sync.merged', params: { count: changes }, tone: 'info' });
    }
    if (session.client.rescued.length > this.#rescuedSeen) {
      this.#rescuedSeen = session.client.rescued.length;
      this.#notice({ key: 'sync.conflicts', tone: 'warning' });
    }
    this.#changed();
  }

  async #handleSyncError(session: Session, error: unknown): Promise<void> {
    if (isKdbxError(error, ErrorCodes.InvalidKey)) {
      // Re-encrypted on another device: keep our state as pending and lock.
      if (session.client.dirty) await this.#persistPending(session).catch(() => undefined);
      this.#notice({ key: 'sync.credentials_changed', tone: 'warning' });
      await this.#teardown('remote');
      return;
    }
    if (error instanceof ApiError && error.code === 'not_found') {
      await this.#deps.cache.deleteVault(session.vaultId);
      await this.#teardown('deleted');
      return;
    }
    if (isSignedOut(error)) {
      // An open vault must not outlive the sign-in. Unsynced changes stay in
      // the encrypted pending copy and are merged after the next sign-in.
      await this.#teardown('logout');
      return;
    }
    session.offline = session.offline || isOfflineError(error);
    if (error instanceof SyncConflictError || isOfflineError(error)) {
      this.#setSync(session.client.dirty ? 'pending' : 'offline');
      this.#scheduleRetry();
      return;
    }
    this.#setSync(session.client.dirty ? 'pending' : 'offline');
    this.#notice({ key: errorNoticeKey(error), tone: 'error' });
    this.#scheduleRetry();
  }

  /** Answer to "the server has an older version": keep ours or take theirs. */
  rollback(choice: 'keep_mine' | 'use_server'): Promise<EngineStatus> {
    return this.#enqueue(async () => {
      const session = this.#require();
      const rolledBack = this.#rolledBack;
      if (!rolledBack) return this.status();
      this.#rolledBack = null;
      this.dismiss('sync.rolled_back');
      if (choice === 'keep_mine') {
        session.client.revisionSeen = rolledBack.server;
        session.client.markDirty();
        await this.#persistPending(session);
        this.#schedulePush(0);
      } else {
        session.client = await SyncClient.open(
          this.#transport(session.vaultId),
          session.credentials,
        );
        await this.#deps.cache.deletePending(session.vaultId);
        this.#pending = false;
        this.#saved = undefined;
        this.#setSync('saved');
      }
      this.#changed();
      return this.status();
    });
  }

  /** Kept changes as a KDBX file (base64) the user can save and open in KeePassXC. */
  async exportPending(): Promise<{ name: string; base64: string } | null> {
    const vaultId = this.#session?.vaultId ?? this.#lastVaultId;
    if (!vaultId) return null;
    const pending = await this.#deps.cache.getPending(vaultId);
    if (!pending) return null;
    const date = new Date(pending.savedAt).toISOString().slice(0, 10);
    return {
      name: `HA Secure KeyPass (unsaved ${date}).kdbx`,
      base64: bytesToBase64(pending.data),
    };
  }

  /** Only after the user confirmed: drop kept changes that cannot be merged. */
  async discardPending(): Promise<EngineStatus> {
    const vaultId = this.#session?.vaultId ?? this.#lastVaultId;
    if (vaultId && !this.#session?.client.dirty) {
      await this.#deps.cache.deletePending(vaultId);
      this.#pending = false;
    }
    this.#pendingUnreadable = false;
    this.dismiss('unlock.pending_unreadable');
    return this.status();
  }

  // ------------------------------------------------------------ events

  #startEvents(session: Session): void {
    if (!this.#deps.events) return;
    session.events = this.#deps.events({
      onEvent: (event) => void this.#onServerEvent(event),
      onConnected: () => {
        // Catch up on anything missed while disconnected.
        if (this.#session === session) void this.sync();
      },
    });
    session.events.start();
  }

  async #onServerEvent(event: ServerEvent): Promise<void> {
    const session = this.#session;
    switch (event.event) {
      case 'lock_requested':
        await this.lock('remote');
        return;
      case 'device_revoked':
        if (event.device_id === this.#deps.deviceId?.()) {
          this.#deps.revoked?.(event.device_id);
          await this.lock('logout');
        }
        return;
      case 'vault_deleted':
        if (session?.vaultId === event.vault_id) {
          await this.#enqueue(async () => {
            await this.#deps.cache.deleteVault(event.vault_id);
            await this.#teardown('deleted');
          });
        }
        return;
      case 'vault_updated':
        if (session?.vaultId === event.vault_id && event.revision !== session.client.revisionSeen) {
          await this.sync();
        }
        return;
    }
  }
}

function errorNoticeKey(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'too_large':
      case 'quota_exceeded':
      case 'rate_limited':
      case 'invalid_kdbx':
      case 'forbidden':
        return `errors.${error.code}`;
      case 'unauthorized':
        return 'ext.errors.unauthorized';
      default:
    }
  }
  return 'errors.generic';
}
