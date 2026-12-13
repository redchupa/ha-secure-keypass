/**
 * The extension's vault engine (PLAN.md D4, §4.6, §4.8). Lives in the
 * offscreen document, the only extension context that ever holds unlocked
 * vaults. It answers the service worker with page matches, single entry
 * values and metadata, never with a whole vault.
 *
 * Several vaults are open at once (M9). The user unlocks one of their own
 * vaults with its master password, a passkey or the session PIN; new logins
 * are saved there. Its AutoOpen entries then open linked vaults, and the
 * vaults shared with the user open with the sharing key kept in their own
 * vault. Every open vault answers page lookups (KeePassXC
 * Browser_SearchInAllDatabases), so every entry the engine names is
 * `<vault id>:<uuid>`. Locking closes them all.
 *
 * Sync: every local change is saved encrypted to IndexedDB at once
 * ("pending"), then uploaded with If-Match; 412 → pull + merge → retry.
 * Offline, the pending copy waits and is merged after the next unlock or
 * reconnect, so changes are never dropped silently (PLAN.md §4.6).
 */
import type { AccountLook } from '@haskp/core/theme/custom';
import {
  credentialsFromKeyParts,
  isSealedBundle,
  isValidPin,
  keyPartsOf,
  newPinSalt,
  openKeyParts,
  pinKey,
  pinSalt,
  prfKey,
  QuickUnlockError,
  sealKeyParts,
  wipeKeyParts,
  type KeyParts,
  type SealedBundle,
} from '@haskp/core/quickunlock';
import {
  addPasskeyEntry,
  assertPasskey,
  findPasskeys,
  groupOrDefault,
  isPasskeyAlgorithm,
  isPasskeyExcluded,
  passkeyForSigning,
  passkeysForUser,
  registerPasskey,
  setEntryPasskey,
  type AssertionResponseJSON,
  type PasskeyCandidate,
  type RegistrationResponseJSON,
} from '@haskp/core/passkeys';
import {
  checkOwner,
  openVaultKey,
  readIdentity,
  readTrust,
  SharingError,
  toBase64Url,
  trustOwner,
  USER_ID_RE,
  vaultKeyPassword,
  verifyIdentity,
  type Envelope,
  type Identity,
} from '@haskp/core/sharing';
import { ServerRolledBackError, SyncClient, SyncConflictError } from '@haskp/core/sync';
import { generateTotp, secondsRemaining } from '@haskp/core/totp';
import {
  addLogin,
  allEntries,
  autoOpenTargets,
  browserEntry,
  entryMatchesPage,
  entryTotp,
  entryType,
  ensureExtensionGroup,
  ErrorCodes,
  fillValues,
  findGroup,
  findSameLogin,
  flattenGroups,
  forgetAllAccess,
  groupTree,
  isKdbxError,
  itemFillValues,
  keyFileKey,
  loginDetail,
  loginsForPages,
  makeCredentials,
  needsAccessConfirmation,
  recycleEntry,
  rememberAccess,
  saveVault,
  searchLogins,
  skipsAutoSubmit,
  typedFieldValue,
  typeFields,
  updateLogin,
  type FillToken,
  type FillValues,
  type ItemType,
  type Kdbx,
  type KdbxEntry,
  type LoginDetail,
  type LoginSummary,
  type PageMatchOptions,
} from '@haskp/core/vault';
import { DEFAULT_MATCH_SETTINGS, type MatchSettings } from '@haskp/core/urlmatch';
import type * as kdbxweb from 'kdbxweb';
import {
  base64ToBytes,
  bytesToBase64,
  entryRef,
  ExtensionError,
  parseEntryRef,
  type CopyField,
  type EngineStatus,
  type EntryInput,
  type GroupChoice,
  type ItemValues,
  type LockReason,
  type Notice,
  type QuickPasskey,
  type SealedPin,
  type SyncState,
  type TotpCode,
  type VaultSummary,
} from '../shared/messages';
import type { CachedAccount, VaultCache } from './cache';
import type { ClipboardLike } from './clipboard';
import type { ServerEvent } from './events';
import { ApiError, HttpVaultTransport, isTransient, type VaultApi, type VaultList } from './ha-api';

const PUSH_DEBOUNCE_MS = 300;
const RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 300_000];
const LOCK_WAIT_MS = 10_000;
const SEARCH_LIMIT = 50;
/** Passkeys one vault may have for quick unlock in this browser. */
export const MAX_PASSKEYS_PER_VAULT = 10;

/** Notices that outlive the vaults they are about (the unlock screen shows them too). */
const KEPT_WHEN_LOCKED = new Set([
  'sync.credentials_changed',
  'errors.vault_deleted',
  'sharing.access_ended',
  'sync.unsaved_lost',
]);

/** Notices about using shared vaults at all; they go once shared vaults open. */
const SHARING_KEY_NOTICES = ['sharing.needs_key', 'sharing.open_holder', 'sharing.key_broken'];

/** The sync state shown for several open vaults is the one that needs attention most. */
const SYNC_RANK: Record<SyncState, number> = {
  saved: 0,
  saving: 1,
  pending: 2,
  offline: 3,
  rolled_back: 4,
};

/** A passkey to make, as the service worker checked it (M8). */
export interface PasskeyRegistration {
  origin: string;
  rpId: string;
  rpName: string;
  userName: string;
  userHandle: string;
  challenge: string;
  alg: number;
  attachment: 'platform' | 'cross-platform';
  credProps: boolean;
  /** An entry holding this site's passkey for the same user (an entry ref) to overwrite. */
  entryId?: string;
  groupId?: string | null;
}

export interface EventControl {
  start(): void;
  stop(): void;
}

export interface EngineDeps {
  api: VaultApi;
  cache: VaultCache;
  /** Server events for this user's vaults; `handlers` receive them. */
  events?: (handlers: { onEvent(event: ServerEvent): void; onConnected(): void }) => EventControl;
  clipboard?: ClipboardLike;
  notify?(status: EngineStatus): void;
  /** This browser was revoked in the panel. */
  revoked?(deviceId: string): void;
  /** The session PIN must go (null: whatever vault it is for). */
  pinVoid?(vaultId: string | null): void;
  /** This browser's id in Home Assistant: groups restricted to a browser name it (M9). */
  deviceId?(): string | null;
  /** The account's look came with the vault list (M11 step 4). */
  look?(look: AccountLook): void;
  now?(): number;
  /** Delays for retries (tests use short ones). */
  retryDelaysMs?: readonly number[];
}

/**
 * How an open vault was opened: by the user (password, passkey, PIN), from
 * an AutoOpen entry, or with this user's sharing key (M9).
 */
type SessionKind = 'primary' | 'linked' | 'shared';

interface Session {
  vaultId: string;
  kind: SessionKind;
  /** This user's role in a shared vault, from the vault list when it opened. */
  shareRole: 'owner' | 'member' | null;
  label: string;
  client: SyncClient;
  credentials: kdbxweb.KdbxCredentials;
  offline: boolean;
  sync: SyncState;
  /** Unsynced changes are kept encrypted in this browser. */
  pending: boolean;
  /** Kept changes made with another key, which this one cannot open (export or discard them). */
  pendingUnreadable: boolean;
  saved: { bytes: ArrayBuffer; editVersion: number } | undefined;
  rolledBack: { server: number } | null;
  pushTimer: ReturnType<typeof setTimeout> | undefined;
  retryTimer: ReturnType<typeof setTimeout> | undefined;
  retryIndex: number;
  rescuedSeen: number;
  /** A shared vault took its key from its envelope again after it changed (once per change). */
  keyRetried: boolean;
}

/** The owner key a shared vault opened with: remembered once it opened (trust on first use). */
interface OwnerPin {
  ownerId: string;
  envelope: Envelope;
}

/** This user's sharing key, read from the open vault of theirs that keeps it. */
type SharingKey =
  | { status: 'ready'; identity: Identity; holder: Session; userId: string }
  | { status: 'no_key' }
  | { status: 'holder_closed'; label: string }
  | { status: 'broken' };

type ReadySharingKey = Extract<SharingKey, { status: 'ready' }>;

/** A shared vault comes from another owner key than the one accepted before: the panel asks. */
class OwnerKeyChangedError extends Error {
  constructor() {
    super('owner key changed');
    this.name = 'OwnerKeyChangedError';
  }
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

function toPasskey(record: {
  vaultId: string;
  credentialId: string;
  label: string;
  createdAt: number;
  prfSalt: string;
}): QuickPasskey {
  const { vaultId, credentialId, label, createdAt, prfSalt } = record;
  return { vaultId, credentialId, label, createdAt, prfSalt };
}

/** The key-file part of the composite key; a malformed key file is the user's to fix. */
async function keyOf(keyFile: ArrayBuffer): Promise<ArrayBuffer> {
  try {
    return await keyFileKey(keyFile);
  } catch {
    throw new ExtensionError('key_file_invalid');
  }
}

function worstSync(sessions: Iterable<Session>): SyncState {
  let worst: SyncState = 'saved';
  for (const session of sessions) {
    if (SYNC_RANK[session.sync] > SYNC_RANK[worst]) worst = session.sync;
  }
  return worst;
}

/** What the user is told when a shared vault does not open. */
function sharedFailureKey(error: unknown): string {
  if (error instanceof OwnerKeyChangedError) return 'sharing.owner_changed_card';
  if (error instanceof SharingError) {
    if (error.code === 'wrong_recipient') return 'sharing.error_wrong_recipient';
    if (error.code === 'unsupported') return 'sharing.unsupported';
  }
  return 'sharing.error_envelope';
}

export class VaultEngine {
  readonly #deps: EngineDeps;
  readonly #now: () => number;
  readonly #retryDelays: readonly number[];
  /** Open vaults, the one the user unlocked first (insertion order). */
  readonly #sessions = new Map<string, Session>();
  #primary: Session | null = null;
  #lastVaultId: string | null = null;
  /** Locked: what the vault unlocked last left behind (shown on the unlock screen). */
  #lockedPending = false;
  #lockedPendingUnreadable = false;
  /** Bumped by every unlock and lock: background work of an earlier unlock stops. */
  #generation = 0;
  /** A lock is waiting for running work: background opens of this unlock stop early. */
  #stopping = -1;
  #events: EventControl | undefined;
  /**
   * The "lock all" count when the vaults were unlocked (null: not known yet,
   * the first one seen is taken). A different count locks them.
   */
  #unlockLockSeq: number | null = null;
  #notices: Notice[] = [];
  #settings: MatchSettings = { ...DEFAULT_MATCH_SETTINGS };
  /** Logins of every open vault, not just the one unlocked first (M9). */
  #searchAll = true;
  #queue: Promise<unknown> = Promise.resolve();
  /** The last "lock all" count seen from Home Assistant (kept in the cache). */
  #lockSeq: number | null = null;
  #lockSeqLoaded = false;
  /** The vault list last seen (from Home Assistant or the cache). */
  #vaultList: VaultSummary[] | null = null;
  /** The signed-in user and their sharing key record (undefined: not read yet). */
  #account: CachedAccount | null | undefined;

  constructor(deps: EngineDeps) {
    this.#deps = deps;
    this.#now = deps.now ?? Date.now;
    this.#retryDelays = deps.retryDelaysMs ?? RETRY_DELAYS_MS;
    void this.#knownLockSeq();
  }

  // ----------------------------------------------------------- plumbing

  status(): EngineStatus {
    const primary = this.#primary;
    const sessions = [...this.#sessions.values()];
    return {
      unlocked: primary !== null,
      vaultId: primary?.vaultId ?? this.#lastVaultId,
      openVaultIds: sessions.map((session) => session.vaultId),
      offline: sessions.some((session) => session.offline),
      sync: primary ? worstSync(sessions) : this.#lockedPending ? 'pending' : 'saved',
      notices: [...this.#notices],
      entries: sessions.reduce((sum, session) => sum + allEntries(session.client.db).length, 0),
      pending: primary ? sessions.some((session) => session.pending) : this.#lockedPending,
      pendingUnreadable: primary ? primary.pendingUnreadable : this.#lockedPendingUnreadable,
    };
  }

  #changed(): void {
    this.#deps.notify?.(this.status());
  }

  #setSync(session: Session, sync: SyncState): void {
    if (session.sync === sync) return;
    session.sync = sync;
    this.#changed();
  }

  #notice(notice: Notice): void {
    this.#notices = [
      ...this.#notices.filter((n) => n.key !== notice.key || n.vaultId !== notice.vaultId),
      notice,
    ];
    this.#changed();
  }

  /** A notice about one open vault; one other than the vault unlocked first is named. */
  #sessionNotice(
    session: Session,
    key: string,
    tone: Notice['tone'],
    params: Record<string, string | number> = {},
  ): void {
    if (session === this.#primary) {
      this.#notice({ key, tone, ...(Object.keys(params).length > 0 ? { params } : {}) });
    } else {
      this.#notice({
        key,
        tone,
        vaultId: session.vaultId,
        params: { ...params, vault: session.label },
      });
    }
  }

  /** The vault id notices about this session carry (none for the vault unlocked first). */
  #noticeVault(session: Session): string | undefined {
    return session === this.#primary ? undefined : session.vaultId;
  }

  dismiss(key: string, vaultId?: string): void {
    this.#notices = this.#notices.filter((n) => n.key !== key || n.vaultId !== vaultId);
    this.#changed();
  }

  configure(
    matchScheme: boolean,
    bestMatchOnly?: boolean,
    allowExpired?: boolean,
    searchAll?: boolean,
  ): void {
    this.#settings = {
      ...this.#settings,
      matchScheme,
      ...(bestMatchOnly === undefined ? {} : { bestMatchOnly }),
      ...(allowExpired === undefined ? {} : { allowExpired }),
    };
    if (searchAll !== undefined) this.#searchAll = searchAll;
  }

  /** Serialises everything that touches a database or the server. */
  #enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  /** Settles once queued work (background opens, saves, uploads) is done. */
  async whenIdle(): Promise<void> {
    let queue: Promise<unknown>;
    do {
      queue = this.#queue;
      await queue;
    } while (queue !== this.#queue);
  }

  #require(): Session {
    if (!this.#primary) throw new ExtensionError('locked');
    return this.#primary;
  }

  /** Background work of `generation` may go on (no lock or newer unlock since). */
  #live(generation: number): boolean {
    return (
      generation === this.#generation && this.#stopping !== generation && this.#primary !== null
    );
  }

  #isOpen(session: Session): boolean {
    return this.#sessions.get(session.vaultId) === session;
  }

  #transport(vaultId: string): HttpVaultTransport {
    return new HttpVaultTransport(this.#deps.api, this.#deps.cache, vaultId, this.#now, (list) =>
      this.#noteList(list),
    );
  }

  /** This browser's id, for groups restricted to one browser (KeePassXC BrowserRestrictKey). */
  #browserKey(): string | undefined {
    return this.#deps.deviceId?.() ?? undefined;
  }

  /** Open vaults whose logins answer lookups: all of them, or the first one only. */
  #searchable(): Session[] {
    const primary = this.#require();
    return this.#searchAll ? [...this.#sessions.values()] : [primary];
  }

  // ------------------------------------------------------------- vaults

  /** Vault list from Home Assistant (or the cached list when offline / not refreshing). */
  async vaults(refresh = true): Promise<VaultSummary[]> {
    if (!refresh) return this.#list();
    try {
      const list = await this.#deps.api.listVaults();
      await this.#noteList(list);
      return list.vaults;
    } catch (error) {
      if (isOfflineError(error)) return this.#list();
      throw error;
    }
  }

  /** The vault list last seen, from the cache after a restart. */
  async #list(): Promise<VaultSummary[]> {
    this.#vaultList ??= await this.#deps.cache.getVaultList();
    return this.#vaultList;
  }

  async #listed(vaultId: string): Promise<VaultSummary | undefined> {
    return (await this.#list()).find((vault) => vault.vault_id === vaultId);
  }

  async #loadAccount(): Promise<CachedAccount | null> {
    if (this.#account === undefined) {
      this.#account = (await this.#deps.cache.getAccount().catch(() => undefined)) ?? null;
    }
    return this.#account;
  }

  /**
   * A fresh vault list from Home Assistant (asked for directly or while
   * syncing): the "lock all" count, the user and their sharing key, and
   * vaults that are gone (deleted, or this user was taken out of a share).
   */
  async #noteList(list: VaultList): Promise<void> {
    if (list.lockSeq !== null) this.#noteLockSeq(list.lockSeq);
    if (list.look) this.#deps.look?.(list.look);
    this.#vaultList = list.vaults;
    await this.#deps.cache.putVaultList(list.vaults);
    if (typeof list.userId === 'string' && USER_ID_RE.test(list.userId)) {
      const account: CachedAccount = { userId: list.userId, identity: list.identity ?? null };
      this.#account = account;
      await this.#deps.cache.putAccount(account);
    }
    await this.#pruneQuick(list.vaults);
    for (const session of [...this.#sessions.values()]) {
      const listed = list.vaults.find((vault) => vault.vault_id === session.vaultId);
      if (listed) session.label = listed.label;
      else this.#goneLater(session);
    }
  }

  /** Closes a vault Home Assistant no longer lists, once the running work is done. */
  #goneLater(session: Session): void {
    void this.#enqueue(async () => {
      if (this.#isOpen(session)) await this.#vaultGone(session);
    });
  }

  /** A shared vault cannot be unlocked with a password: it opens with the sharing key. */
  async #refuseShared(vaultId: string): Promise<void> {
    if ((await this.#listed(vaultId))?.share) throw new ExtensionError('shared_vault');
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
      await this.#refuseShared(vaultId);
      if (this.#primary) await this.#teardownAll('manual');
      const key = keyFile ? await keyOf(keyFile) : await this.#deps.cache.getKeyFile(vaultId);
      const status = await this.#openPrimary(vaultId, makeCredentials(password, key));
      // The chosen key file opened the vault: only now is it worth keeping.
      if (keyFile && key && rememberKeyFile) await this.#deps.cache.putKeyFile(vaultId, key);
      return status;
    });
  }

  /**
   * Opens the vault the user unlocks (password, quick unlock), then, in the
   * background, the vaults it links to and the vaults shared with the user.
   * Runs inside the queue.
   */
  async #openPrimary(vaultId: string, credentials: kdbxweb.KdbxCredentials): Promise<EngineStatus> {
    if (this.#primary) await this.#teardownAll('manual');
    const { session, rolledBack } = await this.#openSession(vaultId, credentials, 'primary');
    if (!session.offline) await this.vaults().catch(() => undefined);
    // Every "lock all" counted so far came before this unlock; a later one
    // (even one missed while offline) locks it.
    this.#unlockLockSeq = await this.#knownLockSeq();
    const generation = ++this.#generation;
    session.label = (await this.#listed(vaultId))?.label ?? session.label;
    this.#sessions.set(vaultId, session);
    this.#primary = session;
    this.#lastVaultId = vaultId;
    this.#notices = this.#notices.filter((n) => n.key !== 'sync.credentials_changed');
    this.#startEvents(generation);
    this.#adopted(session, rolledBack);
    void this.#enqueue(() => this.#openLinked(generation));
    return this.status();
  }

  /**
   * Opens one vault: the kept changes when there are any, else the server's
   * copy, else (offline) the cached copy. Throws `ExtensionError`.
   */
  async #openSession(
    vaultId: string,
    credentials: kdbxweb.KdbxCredentials,
    kind: SessionKind,
  ): Promise<{ session: Session; rolledBack: ServerRolledBackError | null }> {
    const transport = this.#transport(vaultId);
    const pending = await this.#deps.cache.getPending(vaultId);
    let pendingUnreadable = false;
    let client: SyncClient | undefined;
    let offline = false;
    let rolledBack: ServerRolledBackError | null = null;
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
        // Wrong password, or the key changed since these changes were made.
      }
    }
    if (!client) {
      try {
        client = await SyncClient.open(transport, credentials);
      } catch (error) {
        if (isKdbxError(error, ErrorCodes.InvalidKey)) throw new ExtensionError('wrong_password');
        if (isKdbxError(error)) throw new ExtensionError('corrupt');
        if (error instanceof ApiError && error.code === 'not_found') {
          await this.#forgetVault(vaultId, false);
          throw new ExtensionError('not_found');
        }
        if (error instanceof ApiError && error.code === 'forbidden' && kind === 'shared') {
          // Taken out of the shared vault: its copy here must go too.
          await this.#forgetVault(vaultId, true);
          throw new ExtensionError('not_found');
        }
        if (error instanceof ServerRolledBackError) rolledBack = error;
        else if (!isOfflineError(error)) throw error;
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
        // Rolled back: work from the newer cached copy until the user chooses.
        offline = rolledBack === null;
      }
      // The key opens the vault but not the kept changes: they were made
      // with an older key. Keep them for export.
      if (pending) pendingUnreadable = true;
    }
    const listed = await this.#listed(vaultId);
    const session: Session = {
      vaultId,
      kind,
      shareRole: listed?.share?.role ?? null,
      label: listed?.label ?? '',
      client,
      credentials,
      offline,
      sync: client.dirty ? 'pending' : 'saved',
      pending: pending !== undefined,
      pendingUnreadable,
      saved: undefined,
      rolledBack: null,
      pushTimer: undefined,
      retryTimer: undefined,
      retryIndex: 0,
      rescuedSeen: 0,
      keyRetried: false,
    };
    return { session, rolledBack };
  }

  /** A session just added to the open vaults: what its opening found, then sync. */
  #adopted(session: Session, rolledBack: ServerRolledBackError | null): void {
    if (session.pendingUnreadable) {
      this.#sessionNotice(session, 'unlock.pending_unreadable', 'warning');
    }
    if (rolledBack) this.#markRolledBack(session, rolledBack.server, rolledBack.seen);
    else if (session.client.dirty) this.#schedulePush(session, 0);
    this.#changed();
  }

  /** Opens a linked or shared vault next to the unlocked one. Runs inside the queue. */
  async #openSecondary(
    vaultId: string,
    credentials: kdbxweb.KdbxCredentials,
    kind: 'linked' | 'shared',
    generation: number,
  ): Promise<'ok' | 'wrong_key' | 'failed'> {
    if (!this.#live(generation) || this.#sessions.has(vaultId)) return 'failed';
    let opened;
    try {
      opened = await this.#openSession(vaultId, credentials, kind);
    } catch (error) {
      return error instanceof ExtensionError && error.code === 'wrong_password'
        ? 'wrong_key'
        : 'failed';
    }
    // Locked (or unlocked again) meanwhile: this vault belongs to no unlock.
    if (!this.#live(generation) || this.#sessions.has(vaultId)) return 'failed';
    this.#sessions.set(vaultId, opened.session);
    this.#notices = this.#notices.filter((n) => n.vaultId !== vaultId);
    this.#adopted(opened.session, opened.rolledBack);
    return 'ok';
  }

  /** The vaults opened next to the unlocked one: AutoOpen first, then shared vaults. */
  async #openLinked(generation: number): Promise<void> {
    if (!this.#live(generation)) return;
    await this.#autoOpen(generation);
    await this.#openShared(generation);
  }

  /**
   * Opens the vaults the unlocked vault names in its "AutoOpen" group, and
   * the vaults those name in turn (KeePassXC processAutoOpen, M9). An entry
   * naming a key file uses the key file this browser remembers for that
   * vault. Shared vaults open with the sharing key instead (below).
   */
  async #autoOpen(generation: number): Promise<void> {
    const primary = this.#primary;
    if (!primary) return;
    const queue = [primary.vaultId];
    const seen = new Set(queue);
    // Named with a key file this browser does not have: a later entry may still open it.
    const keyFileMissing = new Set<string>();
    let failed = 0;
    while (queue.length > 0) {
      const session = this.#sessions.get(queue.shift()!);
      if (!session) continue;
      for (const target of autoOpenTargets(session.client.db)) {
        if (!this.#live(generation)) return;
        if (seen.has(target.vaultId) || this.#sessions.has(target.vaultId)) continue;
        const listed = await this.#listed(target.vaultId);
        if (!listed) {
          // Not on this Home Assistant, or not this user's.
          seen.add(target.vaultId);
          failed++;
          continue;
        }
        if (listed.share) continue;
        let key: ArrayBuffer | undefined;
        if (target.needsKeyFile) {
          key = await this.#deps.cache.getKeyFile(target.vaultId);
          if (!key) {
            keyFileMissing.add(target.vaultId);
            continue;
          }
        }
        seen.add(target.vaultId);
        const credentials = makeCredentials(target.password, key);
        const outcome = await this.#openSecondary(
          target.vaultId,
          credentials,
          'linked',
          generation,
        );
        if (outcome === 'ok') queue.push(target.vaultId);
        else if (this.#live(generation)) failed++;
      }
    }
    if (!this.#live(generation)) return;
    const needsKeyFile = [...keyFileMissing].filter((id) => !this.#sessions.has(id)).length;
    if (failed > 0) {
      this.#notice({ key: 'autoopen.failed', params: { count: failed }, tone: 'warning' });
    }
    if (needsKeyFile > 0) {
      this.#notice({ key: 'autoopen.key_file', params: { count: needsKeyFile }, tone: 'warning' });
    }
  }

  // ------------------------------------------------------- shared vaults (M9)

  /**
   * This user's sharing key, from their open vault that keeps it. It counts
   * only if it is the key Home Assistant lists for them and its halves
   * belong together.
   */
  async #sharingKey(): Promise<SharingKey> {
    const account = await this.#loadAccount();
    const record = account?.identity;
    if (!account || !record) return { status: 'no_key' };
    const holder = this.#sessions.get(record.vault_id);
    if (!holder) {
      const listed = await this.#listed(record.vault_id);
      return listed ? { status: 'holder_closed', label: listed.label } : { status: 'no_key' };
    }
    const stored = readIdentity(holder.client.db);
    if (
      !stored ||
      stored.keyId !== record.key_id ||
      toBase64Url(stored.publicKey) !== record.public_key ||
      !(await verifyIdentity(stored))
    ) {
      return { status: 'broken' };
    }
    return { status: 'ready', identity: stored, holder, userId: account.userId };
  }

  /**
   * A shared vault's key, unsealed from this user's envelope. A member
   * checks that the envelope comes from the owner key they accepted before;
   * the first one is accepted and remembered once the vault opens with it
   * (trust on first use, in the vault keeping the sharing key). A changed
   * owner key is the panel's to show; the extension never accepts one.
   */
  async #sharedCredentials(
    vault: VaultSummary,
    key: ReadySharingKey,
  ): Promise<{ credentials: kdbxweb.KdbxCredentials; pin: OwnerPin | null }> {
    const envelope = vault.share?.envelope;
    if (!vault.share || !envelope) throw new SharingError('bad_record');
    let pin: OwnerPin | null = null;
    if (vault.share.role === 'owner') {
      // The owner seals their own envelope: one from any other key is not theirs.
      if (envelope.sender_key_id !== key.identity.keyId) throw new SharingError('envelope_failed');
    } else {
      const ownerId = vault.owner_user_id ?? '';
      if (!USER_ID_RE.test(ownerId)) throw new SharingError('envelope_failed');
      const check = checkOwner(readTrust(key.holder.client.db), key.identity, ownerId, envelope);
      if (check === 'changed') throw new OwnerKeyChangedError();
      if (check === 'new') pin = { ownerId, envelope };
    }
    const vaultKey = await openVaultKey({
      envelope,
      vaultId: vault.vault_id,
      userId: key.userId,
      identity: key.identity,
    });
    try {
      return { credentials: makeCredentials(vaultKeyPassword(vaultKey)), pin };
    } finally {
      vaultKey.fill(0);
    }
  }

  /** Remembers the owner key a shared vault just opened with, in the vault keeping the sharing key. */
  async #pinOwner(pin: OwnerPin | null, holder: Session): Promise<void> {
    if (!pin || !this.#isOpen(holder)) return;
    trustOwner(holder.client.db, pin.ownerId, pin.envelope);
    await this.#markChanged(holder, []);
  }

  /** Opens every shared vault with an envelope for this user that is not open yet. */
  async #openShared(generation: number): Promise<void> {
    if (!this.#live(generation)) return;
    const shared = (await this.#list()).filter(
      (vault) => vault.share?.envelope && !this.#sessions.has(vault.vault_id),
    );
    if (shared.length === 0) return;
    const key = await this.#sharingKey();
    if (!this.#live(generation)) return;
    if (key.status !== 'ready') {
      if (key.status === 'holder_closed') {
        this.#notice({ key: 'sharing.open_holder', params: { label: key.label }, tone: 'info' });
      } else if (key.status === 'broken') {
        this.#notice({ key: 'sharing.key_broken', tone: 'warning' });
      } else {
        this.#notice({ key: 'sharing.needs_key', tone: 'info' });
      }
      return;
    }
    this.#notices = this.#notices.filter((n) => !SHARING_KEY_NOTICES.includes(n.key));
    this.#changed();
    for (const vault of shared) {
      if (!this.#live(generation)) return;
      if (this.#sessions.has(vault.vault_id)) continue;
      const label = { vault: vault.label };
      let opening;
      try {
        opening = await this.#sharedCredentials(vault, key);
      } catch (error) {
        this.#notice({
          key: sharedFailureKey(error),
          vaultId: vault.vault_id,
          params: label,
          tone: 'warning',
        });
        continue;
      }
      const outcome = await this.#openSecondary(
        vault.vault_id,
        opening.credentials,
        'shared',
        generation,
      );
      if (outcome === 'ok') {
        await this.#pinOwner(opening.pin, key.holder);
      } else if (outcome === 'wrong_key') {
        this.#notice({
          key: 'sharing.error_envelope',
          vaultId: vault.vault_id,
          params: label,
          tone: 'warning',
        });
      }
    }
  }

  /**
   * The server's copy of a shared vault no longer opens with its key: the
   * owner gave it a new one. The envelope gives the key again (once per
   * change); then the vault is pulled with it.
   */
  async #rekeyShared(session: Session): Promise<'rekeyed' | 'owner_changed' | 'failed'> {
    session.keyRetried = true;
    await this.vaults().catch(() => undefined);
    if (!this.#isOpen(session)) return 'rekeyed';
    const vault = await this.#listed(session.vaultId);
    if (!vault?.share?.envelope) return 'failed';
    const key = await this.#sharingKey();
    if (key.status !== 'ready') return 'failed';
    let opening;
    try {
      opening = await this.#sharedCredentials(vault, key);
    } catch (error) {
      return error instanceof OwnerKeyChangedError ? 'owner_changed' : 'failed';
    }
    session.client.useServerCredentials(opening.credentials);
    session.credentials = opening.credentials;
    // A key that does not open it either closes the vault (keyRetried).
    await this.#pull(session);
    if (this.#isOpen(session) && !session.keyRetried) await this.#pinOwner(opening.pin, key.holder);
    return 'rekeyed';
  }

  // --------------------------------------------------------------- lock

  lock(reason: LockReason): Promise<EngineStatus> {
    return this.#lockAfterWork(reason, null);
  }

  /**
   * Locks once running work settles. With `generation`, only that unlock
   * (a newer one stays open); without, whatever is open by then.
   */
  async #lockAfterWork(reason: LockReason, generation: number | null): Promise<EngineStatus> {
    if (generation !== null && generation !== this.#generation) return this.status();
    // Background opens stop at their next step; a running save or upload finishes (bounded).
    this.#stopping = this.#generation;
    await Promise.race([this.#queue, new Promise((resolve) => setTimeout(resolve, LOCK_WAIT_MS))]);
    if (this.#primary && (generation === null || generation === this.#generation)) {
      await this.#teardownAll(reason);
    }
    return this.status();
  }

  // ------------------------------------------------------- "lock all" count

  /** The last count seen from Home Assistant, from the cache after a restart. */
  async #knownLockSeq(): Promise<number | null> {
    if (!this.#lockSeqLoaded) {
      const stored = await this.#deps.cache.getLockSeq().catch(() => undefined);
      if (!this.#lockSeqLoaded) {
        this.#lockSeq = stored ?? null;
        this.#lockSeqLoaded = true;
      }
    }
    return this.#lockSeq;
  }

  /**
   * A "lock all" count from Home Assistant (vault list, event stream). It
   * moves only when "lock all" runs. If it moved since the vaults were
   * unlocked, a request was missed while this browser was not subscribed
   * (offline, reconnecting, just unlocked): lock now and drop the session
   * PIN, as for a live request. While locked, a PIN is left for its next
   * try, which refuses it and says why (`pin_lock_all`). Never waits for
   * the lock: this may run inside the queue, which locking waits for.
   */
  #noteLockSeq(lockSeq: number): void {
    this.#lockSeqLoaded = true;
    if (lockSeq !== this.#lockSeq) {
      this.#lockSeq = lockSeq;
      void this.#deps.cache.putLockSeq(lockSeq).catch(() => undefined);
    }
    if (!this.#primary) return;
    if (this.#unlockLockSeq === null) {
      this.#unlockLockSeq = lockSeq;
      return;
    }
    if (this.#unlockLockSeq === lockSeq) return;
    this.#deps.pinVoid?.(null);
    void this.#lockAfterWork('remote', this.#generation);
  }

  #stopTimers(session: Session): void {
    clearTimeout(session.pushTimer);
    clearTimeout(session.retryTimer);
    session.retryIndex = 0;
  }

  /** Closes every open vault (`_reason` names why, for the reader). */
  async #teardownAll(_reason: LockReason): Promise<void> {
    const primary = this.#primary;
    if (!primary) return;
    this.#generation++;
    this.#events?.stop();
    this.#events = undefined;
    const sessions = [...this.#sessions.values()];
    for (const session of sessions) this.#stopTimers(session);
    for (const session of sessions) {
      // Normally saved after every change already; make sure the latest state is kept.
      if (session.client.dirty) await this.#persistPending(session).catch(() => undefined);
    }
    this.#sessions.clear();
    this.#primary = null;
    this.#unlockLockSeq = null;
    this.#lastVaultId = primary.vaultId;
    this.#lockedPending = primary.pending;
    this.#lockedPendingUnreadable = primary.pendingUnreadable;
    this.#notices = this.#notices.filter((n) => KEPT_WHEN_LOCKED.has(n.key));
    this.#changed();
  }

  /** Closes one vault opened next to the unlocked one. */
  #closeSession(session: Session): void {
    this.#stopTimers(session);
    this.#sessions.delete(session.vaultId);
    this.#notices = this.#notices.filter((n) => n.vaultId !== session.vaultId);
    this.#changed();
  }

  /** Forgets what this browser keeps of a vault that is gone. */
  async #forgetVault(vaultId: string, dropPending: boolean): Promise<void> {
    await this.#deps.cache.deleteVault(vaultId).catch(() => undefined);
    if (dropPending) await this.#deps.cache.deletePending(vaultId).catch(() => undefined);
    await this.#deps.cache.deleteKeyFile(vaultId).catch(() => undefined);
    await this.#voidQuick(vaultId);
  }

  /**
   * The vault was deleted, or this user was taken out of it (M9): it closes
   * at once. Changes not uploaded yet cannot be any more, and the user is
   * told so, never left to wonder. The vault unlocked first takes the
   * others with it.
   */
  async #vaultGone(session: Session): Promise<void> {
    if (!this.#isOpen(session)) return;
    const unsaved = session.client.dirty || session.pending;
    const key = session.shareRole === 'member' ? 'sharing.access_ended' : 'errors.vault_deleted';
    if (session === this.#primary) {
      await this.#teardownAll('deleted');
      await this.#forgetVault(session.vaultId, true);
      this.#lockedPending = false;
      this.#lockedPendingUnreadable = false;
      this.#notice({ key, tone: 'error' });
      if (unsaved) this.#notice({ key: 'sync.unsaved_lost', tone: 'warning' });
      return;
    }
    this.#closeSession(session);
    await this.#forgetVault(session.vaultId, true);
    this.#notice({
      key,
      tone: 'warning',
      vaultId: session.vaultId,
      params: { vault: session.label },
    });
    if (unsaved) {
      this.#notice({
        key: 'sync.unsaved_lost',
        tone: 'warning',
        vaultId: session.vaultId,
        params: { vault: session.label },
      });
    }
  }

  /**
   * The server's copy no longer opens with this vault's key: another device
   * changed it (or a shared vault's owner, and its envelope did not help).
   * Our state stays as pending and the vault closes; the vault unlocked
   * first takes the others with it, and its quick unlock goes.
   */
  async #keyChanged(session: Session, ownerChanged: boolean): Promise<void> {
    if (session.client.dirty) await this.#persistPending(session).catch(() => undefined);
    if (session === this.#primary) {
      await this.#voidQuick(session.vaultId);
      this.#notice({ key: 'sync.credentials_changed', tone: 'warning' });
      await this.#teardownAll('remote');
      return;
    }
    this.#closeSession(session);
    this.#notice({
      key: ownerChanged ? 'sharing.owner_changed_card' : 'sync.credentials_changed',
      tone: 'warning',
      vaultId: session.vaultId,
      params: { vault: session.label },
    });
  }

  // ------------------------------------------------------- quick unlock

  /** Passkeys registered in this browser (metadata only). */
  async quickList(): Promise<QuickPasskey[]> {
    return (await this.#deps.cache.listQuick())
      .map(toPasskey)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  /** The vault's `credentials_epoch` (refreshed from the server when asked and reachable). */
  async #epochOf(vaultId: string, refresh: boolean): Promise<number> {
    let list: VaultSummary[];
    try {
      list = await this.vaults(refresh);
    } catch (error) {
      if (isSignedOut(error)) throw error;
      list = await this.#deps.cache.getVaultList();
    }
    const vault = list.find((item) => item.vault_id === vaultId);
    if (!vault) throw new ExtensionError('not_found');
    return vault.credentials_epoch;
  }

  /** Drops passkeys whose bundle is from an older master key or a removed vault. */
  async #pruneQuick(vaults: VaultSummary[]): Promise<void> {
    const epochs = new Map(vaults.map((vault) => [vault.vault_id, vault.credentials_epoch]));
    for (const record of await this.#deps.cache.listQuick()) {
      if (epochs.get(record.vaultId) !== record.bundle.epoch) {
        await this.#deps.cache.deleteQuick(record.vaultId, record.credentialId);
      }
    }
  }

  /** The master key of `vaultId` changed or the vault is gone: forget its quick unlock. */
  async #voidQuick(vaultId: string): Promise<void> {
    await this.#deps.cache.deleteQuick(vaultId).catch(() => undefined);
    this.#deps.pinVoid?.(vaultId);
  }

  /**
   * Registers a passkey for the unlocked vault: its PRF output seals the
   * composite key parts in this browser (PLAN.md §4.10).
   */
  quickRegister(
    vaultId: string,
    credentialId: string,
    prfSalt: string,
    prfOutput: Uint8Array,
    label: string,
  ): Promise<QuickPasskey[]> {
    return this.#enqueue(async () => {
      try {
        const session = this.#require();
        if (session.vaultId !== vaultId) throw new ExtensionError('locked');
        const existing = (await this.#deps.cache.listQuick()).filter(
          (record) => record.vaultId === vaultId && record.credentialId !== credentialId,
        );
        if (existing.length >= MAX_PASSKEYS_PER_VAULT) throw new ExtensionError('quick_limit');
        const epoch = await this.#epochOf(vaultId, !session.offline);
        const parts = await keyPartsOf(session.credentials);
        try {
          const bundle = await sealKeyParts(parts, await prfKey(prfOutput, vaultId), {
            kind: 'prf',
            vaultId,
            epoch,
          });
          await this.#deps.cache.putQuick({
            vaultId,
            credentialId,
            label,
            createdAt: this.#now(),
            prfSalt,
            bundle,
          });
        } finally {
          wipeKeyParts(parts);
        }
      } finally {
        prfOutput.fill(0);
      }
      return this.quickList();
    });
  }

  async quickRemove(vaultId: string, credentialId: string): Promise<QuickPasskey[]> {
    await this.#deps.cache.deleteQuick(vaultId, credentialId);
    return this.quickList();
  }

  /** Unlocks with a passkey's PRF output. */
  quickUnlock(vaultId: string, credentialId: string, prfOutput: Uint8Array): Promise<EngineStatus> {
    return this.#enqueue(async () => {
      let parts: KeyParts;
      try {
        await this.#refuseShared(vaultId);
        const record = await this.#deps.cache.getQuick(vaultId, credentialId);
        if (!record) throw new ExtensionError('quick_unknown');
        const epoch = await this.#epochOf(vaultId, true);
        try {
          parts = await openKeyParts(
            record.bundle,
            await prfKey(prfOutput, vaultId),
            vaultId,
            epoch,
          );
        } catch (error) {
          if (!(error instanceof QuickUnlockError)) throw error;
          if (error.code === 'wrong_key') throw new ExtensionError('quick_failed');
          // Older master key (or a damaged record): this passkey has to be set up again.
          await this.#deps.cache.deleteQuick(vaultId, credentialId);
          throw new ExtensionError('quick_stale');
        }
      } finally {
        prfOutput.fill(0);
      }
      return this.#openWithParts(vaultId, parts);
    });
  }

  /**
   * Seals the unlocked vault's key parts with a PIN for this browser
   * session. The "lock all" count goes with it: after another "lock all"
   * the PIN no longer opens the vault, even if this browser missed the
   * request.
   */
  pinSeal(pin: string): Promise<SealedPin> {
    return this.#enqueue(async () => {
      const session = this.#require();
      if (!isValidPin(pin)) throw new ExtensionError('pin_invalid');
      // A missed "lock all" is about to lock the vaults.
      if (this.#unlockLockSeq !== this.#lockSeq) throw new ExtensionError('locked');
      const epoch = await this.#epochOf(session.vaultId, false);
      const parts = await keyPartsOf(session.credentials);
      const salt = newPinSalt();
      try {
        const bundle = await sealKeyParts(parts, await pinKey(pin, salt), {
          kind: 'pin',
          vaultId: session.vaultId,
          epoch,
          salt,
        });
        return { bundle, lockSeq: this.#unlockLockSeq };
      } finally {
        wipeKeyParts(parts);
      }
    });
  }

  /** Unlocks with the session PIN bundle (and its "lock all" count) the service worker keeps. */
  pinUnlock(
    vaultId: string,
    pin: string,
    bundle: SealedBundle,
    lockSeq: number | null,
  ): Promise<EngineStatus> {
    return this.#enqueue(async () => {
      if (!isSealedBundle(bundle) || bundle.kind !== 'pin' || bundle.vault_id !== vaultId) {
        throw new ExtensionError('pin_unavailable');
      }
      await this.#refuseShared(vaultId);
      const epoch = await this.#epochOf(vaultId, true);
      // "Lock all" since the PIN was set: the master password (or a passkey)
      // is needed. Offline, this holds for every request seen so far.
      const known = await this.#knownLockSeq();
      if (known !== null && known !== lockSeq) throw new ExtensionError('pin_lock_all');
      let parts: KeyParts;
      try {
        if (!isValidPin(pin)) throw new QuickUnlockError('bad_pin');
        parts = await openKeyParts(bundle, await pinKey(pin, pinSalt(bundle)), vaultId, epoch);
      } catch (error) {
        if (!(error instanceof QuickUnlockError)) throw error;
        if (error.code === 'wrong_key' || error.code === 'bad_pin') {
          throw new ExtensionError('pin_wrong');
        }
        throw new ExtensionError('quick_stale');
      }
      return this.#openWithParts(vaultId, parts);
    });
  }

  async #openWithParts(vaultId: string, parts: KeyParts): Promise<EngineStatus> {
    const credentials = await credentialsFromKeyParts(parts);
    wipeKeyParts(parts);
    try {
      return await this.#openPrimary(vaultId, credentials);
    } catch (error) {
      if (error instanceof ExtensionError && error.code === 'wrong_password') {
        // The master key changed without the server telling us (another
        // client): the bundle is useless now.
        await this.#voidQuick(vaultId);
        throw new ExtensionError('quick_stale');
      }
      throw error;
    }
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
    await this.#deps.cache.clearQuick();
    // The count, the user and their sharing key are per Home Assistant user:
    // the next sign-in starts afresh.
    this.#lockSeq = null;
    this.#lockSeqLoaded = true;
    await this.#deps.cache.putLockSeq(null);
    this.#account = null;
    await this.#deps.cache.putAccount(null);
    this.#vaultList = null;
    this.#lastVaultId = null;
    this.#notices = [];
    this.#changed();
  }

  // ------------------------------------------------------------- reads

  /**
   * The open vault and entry an entry ref names (a bare uuid: the vault
   * unlocked first). Entries restricted to another browser are not there.
   */
  #entryOf(ref: string): { session: Session; entryId: string; entry: KdbxEntry } {
    const primary = this.#require();
    const { vaultId, entryId } = parseEntryRef(ref);
    const session = vaultId === null ? primary : this.#sessions.get(vaultId);
    if (!session || !this.#searchable().includes(session)) throw new ExtensionError('not_found');
    const entry = browserEntry(session.client.db, entryId, this.#browserKey());
    if (!entry) throw new ExtensionError('not_found');
    return { session, entryId, entry };
  }

  #withRef<T extends { id: string }>(session: Session, item: T): T {
    return { ...item, id: entryRef(session.vaultId, item.id) };
  }

  /** Logins for a page from the open vaults, best match first across all of them. */
  logins(url: string, options: PageMatchOptions = {}): LoginSummary[] {
    const sessions = this.#searchable();
    const vaults = sessions.map((session) => ({ vaultId: session.vaultId, db: session.client.db }));
    const browserKey = this.#browserKey();
    return loginsForPages(vaults, url, this.#settings, {
      ...options,
      ...(browserKey === undefined ? {} : { browserKey }),
    }).map(({ vaultId, login }) => ({ ...login, id: entryRef(vaultId, login.id) }));
  }

  /** Does the entry apply to the page? Checked again right before its values leave (I3, I4). */
  #matchesPage(
    session: Session,
    entryId: string,
    url: string,
    options: PageMatchOptions = {},
  ): boolean {
    const browserKey = this.#browserKey();
    return entryMatchesPage(session.client.db, entryId, url, this.#settings, {
      ...options,
      ...(browserKey === undefined ? {} : { browserKey }),
    });
  }

  /** One entry's values for filling, only if it applies to the page (I3, I4). */
  fillValues(ref: string, url: string, options: PageMatchOptions = {}): FillValues {
    const { session, entryId } = this.#entryOf(ref);
    if (!this.#matchesPage(session, entryId, url, options))
      throw new ExtensionError('not_matching');
    const values = fillValues(session.client.db, entryId);
    if (!values) throw new ExtensionError('not_found');
    return values;
  }

  /**
   * The current TOTP code of an entry. With a page URL (filling) the entry
   * must apply to the page; without one (the popup's details) it must exist.
   */
  async totp(ref: string, url?: string, formUrl?: string): Promise<TotpCode> {
    const { session, entryId, entry } = this.#entryOf(ref);
    if (
      url !== undefined &&
      !this.#matchesPage(session, entryId, url, formUrl ? { formUrl } : {})
    ) {
      throw new ExtensionError('not_matching');
    }
    const settings = entryTotp(entry);
    if (!settings) throw new ExtensionError('no_totp');
    const now = this.#now();
    return {
      code: await generateTotp(settings, Math.floor(now / 1000)),
      remaining: secondsRemaining(settings.period, now),
      period: settings.period,
    };
  }

  async copyTotp(ref: string, clearAfterSeconds: number): Promise<{ copied: boolean }> {
    const { code } = await this.totp(ref);
    return { copied: (await this.#deps.clipboard?.copy(code, clearAfterSeconds)) ?? false };
  }

  /** KeePassXC access check: `allowed` when remembered for the page's host. */
  access(ref: string, url: string, formUrl?: string): 'allowed' | 'unknown' {
    const { session, entryId } = this.#entryOf(ref);
    return needsAccessConfirmation(session.client.db, entryId, url, formUrl)
      ? 'unknown'
      : 'allowed';
  }

  /** The password the page sent equals the entry's (no save offer). */
  compare(ref: string, password: string): { same: boolean } {
    const { session, entryId } = this.#entryOf(ref);
    const values = fillValues(session.client.db, entryId);
    if (!values) throw new ExtensionError('not_found');
    return { same: values.password === password };
  }

  skipSubmit(ref: string): { skip: boolean } {
    const { session, entryId } = this.#entryOf(ref);
    return { skip: skipsAutoSubmit(session.client.db, entryId) };
  }

  /** Groups of the unlocked vault a login can be saved to (outside the recycle bin). */
  groups(): GroupChoice[] {
    return flattenGroups(groupTree(this.#require().client.db))
      .filter((node) => !node.isRecycleBin && !node.inRecycleBin)
      .map((node) => ({ id: node.id, path: node.path.join(' / ') }));
  }

  /**
   * Entries whose title, user name, URL or notes (or a typed item's list
   * line) contain every word, no secrets. With a type only that kind (M10).
   */
  search(query: string, type?: ItemType): LoginSummary[] {
    const browserKey = this.#browserKey();
    return this.#searchable()
      .flatMap((session) =>
        searchLogins(session.client.db, query, SEARCH_LIMIT, browserKey, type).map((login) =>
          this.#withRef(session, login),
        ),
      )
      .sort((a, b) => a.title.localeCompare(b.title))
      .slice(0, SEARCH_LIMIT);
  }

  detail(ref: string): LoginDetail {
    const { session, entryId } = this.#entryOf(ref);
    const detail = loginDetail(session.client.db, entryId);
    if (!detail) throw new ExtensionError('not_found');
    return this.#withRef(session, detail);
  }

  reveal(ref: string): string {
    const { session, entryId } = this.#entryOf(ref);
    const values = fillValues(session.client.db, entryId);
    if (!values) throw new ExtensionError('not_found');
    return values.password;
  }

  async copy(
    ref: string,
    field: CopyField,
    clearAfterSeconds: number,
  ): Promise<{ copied: boolean }> {
    const { session, entryId } = this.#entryOf(ref);
    const values = fillValues(session.client.db, entryId);
    if (!values) throw new ExtensionError('not_found');
    const text = field === 'Password' ? values.password : values.userName;
    const seconds = field === 'Password' ? clearAfterSeconds : 0;
    return { copied: (await this.#deps.clipboard?.copy(text, seconds)) ?? false };
  }

  /**
   * A card's or identity's values for a page, only for the tokens asked for
   * (M10, I3). With no tokens only the type comes back: the service worker
   * learns which of the page's fields the item is for before any value leaves.
   */
  itemValues(ref: string, tokens: readonly FillToken[]): ItemValues {
    const { session, entry } = this.#entryOf(ref);
    const type = entryType(entry);
    if (tokens.length === 0) return { type, values: {} };
    const values = itemFillValues(session.client.db, entry, tokens);
    if (!values) throw new ExtensionError('not_fillable');
    return { type, values };
  }

  /** One field of a typed item, for the popup's reveal button (M10). */
  revealField(ref: string, field: string): string {
    const { session, entry } = this.#entryOf(ref);
    const value = typedFieldValue(session.client.db, entry, field);
    if (value === null) throw new ExtensionError('not_found');
    return value;
  }

  /** Copies one field of a typed item; concealed ones are cleared like passwords. */
  async copyField(
    ref: string,
    field: string,
    clearAfterSeconds: number,
  ): Promise<{ copied: boolean }> {
    const { entry } = this.#entryOf(ref);
    const value = this.revealField(ref, field);
    const concealed = typeFields(entryType(entry)).some(
      (item) => item.name === field && item.kind === 'concealed',
    );
    return {
      copied: (await this.#deps.clipboard?.copy(value, concealed ? clearAfterSeconds : 0)) ?? false,
    };
  }

  /** An existing login for this URL and user name in the open vaults (update instead of a duplicate). */
  same(url: string, userName: string): { entryId: string | null } {
    const browserKey = this.#browserKey();
    for (const session of this.#searchable()) {
      const found = findSameLogin(session.client.db, url, userName, browserKey);
      if (found) return { entryId: entryRef(session.vaultId, found) };
    }
    return { entryId: null };
  }

  // ------------------------------------------------------------ writes

  /**
   * Adds a login to the unlocked vault, to `groupId` or the extension
   * group. `icon` is a PNG (base64) stored as the entry's custom icon (the
   * tab's icon, M4).
   */
  add(fields: EntryInput, groupId?: string | null, icon?: string): Promise<{ entryId: string }> {
    if (!fields.title.trim() && !fields.url.trim()) throw new ExtensionError('need_title_or_url');
    return this.#mutate(
      () => this.#require(),
      (db) => {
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
      },
    );
  }

  /** To the recycle bin of the entry's vault (or deleted, when the bin is off). */
  delete(ref: string): Promise<{ entryId: string }> {
    return this.#mutateEntry(ref, (db, entry, entryId) => {
      recycleEntry(db, entry);
      return { entryId };
    });
  }

  /** Remembers "allow" or "deny" for the page's host in the entry (KeePassXC format). */
  rememberAccess(ref: string, url: string, allow: boolean): Promise<{ entryId: string }> {
    return this.#mutateEntry(ref, (db, _entry, entryId) => {
      if (!rememberAccess(db, entryId, url, allow)) throw new ExtensionError('not_found');
      return { entryId };
    });
  }

  /** Forgets every remembered allow/deny decision of the open vaults. */
  forgetAccess(): Promise<{ count: number }> {
    return this.#enqueue(async () => {
      this.#require();
      let count = 0;
      for (const session of [...this.#sessions.values()]) {
        const db = session.client.db;
        const changed = allEntries(db)
          .filter((entry) => entry.customData?.has('KeePassXC-Browser Settings'))
          .map((entry) => entry.uuid.id);
        const forgotten = forgetAllAccess(db);
        if (forgotten === 0) continue;
        count += forgotten;
        await this.#markChanged(session, changed);
      }
      return { count };
    });
  }

  update(ref: string, fields: Partial<EntryInput>): Promise<{ entryId: string }> {
    return this.#mutateEntry(ref, (db, _entry, entryId) => {
      if (!updateLogin(db, entryId, fields)) throw new ExtensionError('not_found');
      return { entryId };
    });
  }

  // ---------------------------------------------------------- passkeys (M8)

  /** This site's passkeys for a sign-in, from the open vaults (no secrets). */
  passkeyCandidates(rpId: string, allow?: string[]): PasskeyCandidate[] {
    const browserKey = this.#browserKey();
    return this.#searchable().flatMap((session) =>
      findPasskeys(session.client.db, rpId, allow)
        .filter((candidate) => browserEntry(session.client.db, candidate.entryId, browserKey))
        .map((candidate) => ({
          ...candidate,
          entryId: entryRef(session.vaultId, candidate.entryId),
        })),
    );
  }

  /** Whether an open vault holds one of the credentials a page excludes. */
  passkeyExcluded(rpId: string, ids: string[]): { excluded: boolean } {
    this.#require();
    return {
      excluded: [...this.#sessions.values()].some((session) =>
        isPasskeyExcluded(session.client.db, rpId, ids),
      ),
    };
  }

  /** Entries with a passkey of this site for the same user (to overwrite). */
  passkeySameUser(rpId: string, userHandle: string): PasskeyCandidate[] {
    const browserKey = this.#browserKey();
    return this.#searchable().flatMap((session) =>
      passkeysForUser(session.client.db, rpId, userHandle)
        .filter((candidate) => browserEntry(session.client.db, candidate.entryId, browserKey))
        .map((candidate) => ({
          ...candidate,
          entryId: entryRef(session.vaultId, candidate.entryId),
        })),
    );
  }

  /**
   * Makes a passkey and keeps it: onto `entryId` (an entry holding this
   * site's passkey for the same user, in whichever open vault) or in a new
   * entry of the unlocked vault, in `groupId` (the extension's group when
   * none). The response goes back only after the vault holds the key, saved
   * encrypted in this browser and queued for upload, so a site never gets a
   * passkey the vault does not keep.
   */
  async passkeyRegister(request: PasskeyRegistration): Promise<RegistrationResponseJSON> {
    this.#require();
    if (!isPasskeyAlgorithm(request.alg)) throw new ExtensionError('invalid_request');
    const target = request.entryId ? this.#entryOf(request.entryId) : null;
    const created = await registerPasskey({
      origin: request.origin,
      rpId: request.rpId,
      challenge: request.challenge,
      alg: request.alg,
      attachment: request.attachment,
      credProps: request.credProps,
    });
    const passkey = {
      rpId: request.rpId,
      username: request.userName,
      credentialId: created.credentialId,
      userHandle: request.userHandle,
      privateKeyPem: created.privateKeyPem,
      backupEligible: true,
      backupState: true,
    };
    if (target) {
      await this.#mutate(
        () => target.session,
        (db) => {
          // Checked again: the vault may have changed while the key was made.
          const sameUser = passkeysForUser(db, request.rpId, request.userHandle);
          const entry = sameUser.some((item) => item.entryId === target.entryId)
            ? browserEntry(db, target.entryId, this.#browserKey())
            : undefined;
          if (!entry) throw new ExtensionError('not_found');
          setEntryPasskey(db, entry, passkey);
          return { entryId: target.entryId };
        },
      );
    } else {
      await this.#mutate(
        () => this.#require(),
        (db) => {
          const group = groupOrDefault(db, request.groupId, () => ensureExtensionGroup(db));
          return {
            entryId: addPasskeyEntry(db, group, {
              url: request.origin,
              rpName: request.rpName,
              passkey,
            }),
          };
        },
      );
    }
    return created.response;
  }

  /** Signs a sign-in with an entry's passkey for this RP. */
  async passkeyAssert(
    ref: string,
    origin: string,
    rpId: string,
    challenge: string,
  ): Promise<AssertionResponseJSON> {
    const { session, entryId } = this.#entryOf(ref);
    const passkey = passkeyForSigning(session.client.db, entryId, rpId);
    if (!passkey) throw new ExtensionError('not_found');
    return assertPasskey({ origin, rpId, challenge }, passkey);
  }

  /**
   * A change to one open vault (`pick` chooses it inside the queue); the
   * entry id `change` returns comes back as an entry ref.
   */
  #mutate<T extends { entryId: string; changed?: string[] }>(
    pick: () => Session,
    change: (db: Kdbx) => T,
  ): Promise<T> {
    return this.#enqueue(async () => {
      const session = pick();
      if (!this.#isOpen(session)) throw new ExtensionError('locked');
      const result = change(session.client.db);
      await this.#markChanged(session, result.changed ?? [result.entryId]);
      return { ...result, entryId: entryRef(session.vaultId, result.entryId) };
    });
  }

  /** A change to the entry a ref names, in its own vault. */
  #mutateEntry(
    ref: string,
    change: (db: Kdbx, entry: KdbxEntry, entryId: string) => { entryId: string },
  ): Promise<{ entryId: string }> {
    return this.#enqueue(async () => {
      const { session, entry, entryId } = this.#entryOf(ref);
      const result = change(session.client.db, entry, entryId);
      await this.#markChanged(session, [result.entryId]);
      return { entryId: entryRef(session.vaultId, result.entryId) };
    });
  }

  /** Records a local change: kept encrypted at once, uploaded shortly. Runs inside the queue. */
  async #markChanged(session: Session, entryIds: string[]): Promise<void> {
    session.client.markDirty(entryIds);
    await this.#persistPending(session);
    this.#setSync(session, 'pending');
    this.#schedulePush(session, PUSH_DEBOUNCE_MS);
    this.#changed();
  }

  async #persistPending(session: Session): Promise<void> {
    const editVersion = session.client.editVersion;
    const bytes = await saveVault(session.client.db);
    session.saved = { bytes, editVersion };
    await this.#deps.cache.putPending({
      vaultId: session.vaultId,
      data: bytes.slice(0),
      snapshot: session.client.snapshot(),
      savedAt: this.#now(),
    });
    session.pending = true;
  }

  // -------------------------------------------------------------- sync

  #schedulePush(session: Session, delay: number): void {
    clearTimeout(session.pushTimer);
    session.pushTimer = setTimeout(() => void this.#syncSession(session), delay);
  }

  #scheduleRetry(session: Session): void {
    clearTimeout(session.retryTimer);
    const delay =
      this.#retryDelays[Math.min(session.retryIndex, this.#retryDelays.length - 1)] ?? 60_000;
    session.retryIndex++;
    session.retryTimer = setTimeout(() => void this.#syncSession(session), delay);
  }

  /** Uploads local changes of every open vault now (merging first if the server moved on). */
  sync(): Promise<EngineStatus> {
    for (const session of this.#sessions.values()) clearTimeout(session.pushTimer);
    return this.#enqueue(async () => {
      for (const session of [...this.#sessions.values()]) await this.#syncNow(session);
      return this.status();
    });
  }

  #syncSession(session: Session): Promise<void> {
    clearTimeout(session.pushTimer);
    return this.#enqueue(() => this.#syncNow(session));
  }

  /** Runs inside the queue. */
  async #syncNow(session: Session): Promise<void> {
    if (!this.#isOpen(session) || session.rolledBack) return;
    if (session.client.dirty) await this.#push(session);
    else await this.#pull(session);
  }

  async #push(session: Session): Promise<void> {
    this.#setSync(session, 'saving');
    const before = entryVersions(session.client.db);
    try {
      await session.client.push(3, session.saved);
      session.offline = false;
      session.keyRetried = false;
      session.retryIndex = 0;
      clearTimeout(session.retryTimer);
      if (session.client.dirty) {
        // Edited while uploading: keep the newer state and go again.
        await this.#persistPending(session);
        this.#schedulePush(session, 0);
      } else {
        await this.#deps.cache.deletePending(session.vaultId);
        session.pending = false;
        session.saved = undefined;
      }
      this.#setSync(session, session.client.dirty ? 'pending' : 'saved');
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
        this.#markRolledBack(session, server, session.client.revisionSeen);
        return;
      }
      if (outcome === 'unchanged') {
        this.#setSync(session, 'saved');
        return;
      }
      session.keyRetried = false;
      if (session.client.dirty) {
        await this.#persistPending(session);
        this.#schedulePush(session, 0);
      }
      this.#afterRemoteChange(session, before);
      this.#setSync(session, session.client.dirty ? 'pending' : 'saved');
      // The vault keeping the sharing key changed elsewhere (an owner key
      // accepted in the panel, say): shared vaults that did not open may now.
      if (session.vaultId === (await this.#loadAccount())?.identity?.vault_id) {
        const generation = this.#generation;
        void this.#enqueue(() => this.#openShared(generation));
      }
    } catch (error) {
      await this.#handleSyncError(session, error);
    }
  }

  #afterRemoteChange(session: Session, before: Map<string, number>): void {
    const changes = countChanges(before, entryVersions(session.client.db));
    if (changes > 0 && session.sync !== 'saving') {
      this.#sessionNotice(session, 'sync.merged', 'info', { count: changes });
    }
    if (session.client.rescued.length > session.rescuedSeen) {
      session.rescuedSeen = session.client.rescued.length;
      this.#sessionNotice(session, 'sync.conflicts', 'warning');
    }
    this.#changed();
  }

  #markRolledBack(session: Session, server: number, seen: number): void {
    session.rolledBack = { server };
    this.#setSync(session, 'rolled_back');
    this.#sessionNotice(session, 'sync.rolled_back', 'warning', { server, seen });
  }

  async #handleSyncError(session: Session, error: unknown): Promise<void> {
    if (!this.#isOpen(session)) return;
    if (error instanceof ServerRolledBackError) {
      // Our upload met an older server copy: keep the changes, ask the user.
      if (session.client.dirty) await this.#persistPending(session).catch(() => undefined);
      this.#markRolledBack(session, error.server, error.seen);
      return;
    }
    if (isKdbxError(error, ErrorCodes.InvalidKey)) {
      // Re-encrypted elsewhere. A shared vault's envelope may hold the new key.
      let outcome: 'rekeyed' | 'owner_changed' | 'failed' = 'failed';
      if (session.kind === 'shared' && !session.keyRetried)
        outcome = await this.#rekeyShared(session);
      if (outcome !== 'rekeyed' && this.#isOpen(session)) {
        await this.#keyChanged(session, outcome === 'owner_changed');
      }
      return;
    }
    if (error instanceof ApiError && error.code === 'not_found') {
      await this.#vaultGone(session);
      return;
    }
    if (error instanceof ApiError && error.code === 'forbidden' && session.kind === 'shared') {
      // Taken out of the shared vault? Then Home Assistant no longer lists it.
      const listed = await this.vaults().then(
        (vaults) => vaults.some((vault) => vault.vault_id === session.vaultId),
        () => true,
      );
      if (!listed) {
        await this.#vaultGone(session);
        return;
      }
    }
    if (isSignedOut(error)) {
      // An open vault must not outlive the sign-in. Unsynced changes stay in
      // the encrypted pending copy and are merged after the next sign-in.
      await this.#teardownAll('logout');
      return;
    }
    session.offline = session.offline || isOfflineError(error);
    if (error instanceof SyncConflictError || isOfflineError(error)) {
      this.#setSync(session, session.client.dirty ? 'pending' : 'offline');
      this.#scheduleRetry(session);
      return;
    }
    this.#setSync(session, session.client.dirty ? 'pending' : 'offline');
    this.#sessionNotice(session, errorNoticeKey(error), 'error');
    this.#scheduleRetry(session);
  }

  /** The open vault an action names (none: the vault unlocked first). */
  #target(vaultId: string | undefined): Session | undefined {
    return vaultId === undefined ? (this.#primary ?? undefined) : this.#sessions.get(vaultId);
  }

  /** Answer to "the server has an older version": keep ours or take theirs. */
  rollback(choice: 'keep_mine' | 'use_server', vaultId?: string): Promise<EngineStatus> {
    return this.#enqueue(async () => {
      this.#require();
      const session = this.#target(vaultId);
      if (!session) throw new ExtensionError('not_found');
      const rolledBack = session.rolledBack;
      if (!rolledBack) return this.status();
      session.rolledBack = null;
      this.dismiss('sync.rolled_back', this.#noticeVault(session));
      if (choice === 'keep_mine') {
        session.client.revisionSeen = rolledBack.server;
        session.client.markDirty();
        await this.#persistPending(session);
        this.#schedulePush(session, 0);
      } else {
        // The cached copy is what refuses an older download: the user chose.
        await this.#deps.cache.deleteVault(session.vaultId);
        session.client = await SyncClient.open(
          this.#transport(session.vaultId),
          session.credentials,
        );
        await this.#deps.cache.deletePending(session.vaultId);
        session.pending = false;
        session.saved = undefined;
        this.#setSync(session, 'saved');
      }
      this.#changed();
      return this.status();
    });
  }

  /** Kept changes as a KDBX file (base64) the user can save and open in KeePassXC. */
  async exportPending(vaultId?: string): Promise<{ name: string; base64: string } | null> {
    const target = vaultId ?? this.#primary?.vaultId ?? this.#lastVaultId;
    if (!target) return null;
    const pending = await this.#deps.cache.getPending(target);
    if (!pending) return null;
    const date = new Date(pending.savedAt).toISOString().slice(0, 10);
    return {
      name: `HA Secure KeyPass (unsaved ${date}).kdbx`,
      base64: bytesToBase64(pending.data),
    };
  }

  /** Only after the user confirmed: drop kept changes that cannot be merged. */
  async discardPending(vaultId?: string): Promise<EngineStatus> {
    const target = vaultId ?? this.#primary?.vaultId ?? this.#lastVaultId;
    const session = target ? this.#sessions.get(target) : undefined;
    if (target && !session?.client.dirty) {
      await this.#deps.cache.deletePending(target);
      if (session) session.pending = false;
      else if (target === this.#lastVaultId) this.#lockedPending = false;
    }
    if (session) session.pendingUnreadable = false;
    else this.#lockedPendingUnreadable = false;
    this.dismiss('unlock.pending_unreadable', session ? this.#noticeVault(session) : undefined);
    return this.status();
  }

  // ------------------------------------------------------------ events

  /** One event stream per unlock: it carries the events of every vault of this user. */
  #startEvents(generation: number): void {
    if (!this.#deps.events) return;
    const events = this.#deps.events({
      onEvent: (event) => {
        if (generation === this.#generation) void this.#onServerEvent(event, generation);
      },
      onConnected: () => {
        // Catch up on anything missed while disconnected.
        if (generation === this.#generation) void this.sync();
      },
    });
    this.#events = events;
    events.start();
  }

  async #onServerEvent(event: ServerEvent, generation: number): Promise<void> {
    switch (event.event) {
      case 'lock_requested':
        // "Lock all" (panel, HA service): the next unlock needs the master
        // password or a passkey, not the session PIN.
        if (event.lock_seq !== undefined) {
          this.#lockSeq = event.lock_seq;
          this.#lockSeqLoaded = true;
          void this.#deps.cache.putLockSeq(event.lock_seq).catch(() => undefined);
        }
        this.#deps.pinVoid?.(null);
        await this.lock('remote');
        return;
      case 'lock_state':
        // First event of every subscription: catches a request missed meanwhile.
        this.#noteLockSeq(event.lock_seq);
        return;
      case 'device_revoked':
        if (event.device_id === this.#deps.deviceId?.()) {
          this.#deps.revoked?.(event.device_id);
          await this.lock('logout');
        }
        return;
      case 'vault_deleted': {
        // A member hears this when taken out of a shared vault, too (M9).
        const session = this.#sessions.get(event.vault_id);
        if (session) {
          await this.#enqueue(() => this.#vaultGone(session));
        } else {
          await this.vaults().catch(() => undefined);
        }
        return;
      }
      case 'vault_added':
        // Someone shared a vault with this user (M9): it opens with the sharing key.
        await this.#enqueue(async () => {
          await this.vaults().catch(() => undefined);
          const vault = await this.#listed(event.vault_id);
          if (vault && this.#live(generation)) {
            this.#notice({
              key: 'sharing.vault_added',
              params: { label: vault.label },
              tone: 'info',
            });
          }
          await this.#openShared(generation);
        });
        return;
      case 'vault_updated': {
        const session = this.#sessions.get(event.vault_id);
        if (session) {
          if (event.revision !== session.client.revisionSeen) await this.#syncSession(session);
          return;
        }
        // A shared vault that did not open (its envelope was sealed again, say).
        const vault = await this.#listed(event.vault_id);
        if (vault && !vault.share) return;
        await this.#enqueue(async () => {
          await this.vaults().catch(() => undefined);
          await this.#openShared(generation);
        });
        return;
      }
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
