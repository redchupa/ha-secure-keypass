/**
 * File-level sync with optimistic locking and client-side merge (PLAN.md D5, §4.6).
 *
 *   pull: newer revision on the server → replace (clean) or merge (dirty)
 *   push: upload with If-Match: <revision_seen>; on 412 pull+merge and retry
 *
 * The server is the single central replica, which is the condition kdbxweb's
 * merge needs for correct history merging.
 */
import * as kdbxweb from 'kdbxweb';
import { openVault, saveVault, type Kdbx, type KdbxEntry, type KdbxGroup } from '../vault/kdbx';

export type UploadResult =
  | { ok: true; revision: number }
  | { ok: false; reason: 'revision_conflict'; currentRevision: number };

/** Transport to the server's blob endpoints (GET/PUT /vaults/{id}/blob). */
export interface VaultTransport {
  latestRevision(): Promise<number>;
  download(): Promise<{ revision: number; data: ArrayBuffer }>;
  upload(data: ArrayBuffer, ifMatchRevision: number): Promise<UploadResult>;
}

export type PullOutcome = 'unchanged' | 'replaced' | 'merged' | 'server_rolled_back';

/** What a client persists next to its cached ciphertext to survive restarts while offline. */
export interface SyncSnapshot {
  revisionSeen: number;
  dirty: boolean;
  lastSyncedAt: number;
  editState: kdbxweb.KdbxEditState;
  /** Ids of entries changed locally since the last sync (ids only, no content). */
  editedIds?: string[];
  /** Some change was recorded without ids: fall back to modification times. */
  editedUnknown?: boolean;
}

export class SyncConflictError extends Error {
  constructor(attempts: number) {
    super(`upload still conflicting after ${attempts} attempts`);
    this.name = 'SyncConflictError';
  }
}

/**
 * The server has an older revision than this client has seen (HA restored
 * from a backup, or a rollback). Nothing is uploaded or replaced until the
 * user chooses (PLAN.md §4.3 "롤백", §4.6).
 */
export class ServerRolledBackError extends Error {
  constructor(
    readonly server: number,
    readonly seen: number,
  ) {
    super(`server revision ${server} is older than the revision ${seen} seen here`);
    this.name = 'ServerRolledBackError';
  }
}

export const CONFLICT_GROUP_NAME = 'Sync conflicts';

export class SyncClient {
  #transport: VaultTransport;
  #credentials: kdbxweb.KdbxCredentials;
  #dirty = false;
  /** Bumped by every markDirty(); a push only cleans the edits it saved. */
  #editVersion = 0;
  /** Entries changed locally since the last sync; decides same-second merge ties. */
  #edited = new Set<string>();
  #editedUnknown = false;
  /** A new master key that the server does not have yet (see changeCredentials). */
  #nextCredentials: kdbxweb.KdbxCredentials | undefined;
  db: Kdbx;
  revisionSeen: number;
  /** Device-local clock time of the last successful pull/push; used to spot local edits. */
  lastSyncedAt: number;
  /** Entries copied aside because a remote permanent delete would have discarded local edits. */
  readonly rescued: KdbxEntry[] = [];

  private constructor(
    transport: VaultTransport,
    credentials: kdbxweb.KdbxCredentials,
    db: Kdbx,
    revision: number,
  ) {
    this.#transport = transport;
    this.#credentials = credentials;
    this.db = db;
    this.revisionSeen = revision;
    this.lastSyncedAt = Date.now();
  }

  static async open(
    transport: VaultTransport,
    credentials: kdbxweb.KdbxCredentials,
  ): Promise<SyncClient> {
    const { revision, data } = await transport.download();
    return new SyncClient(transport, credentials, await openVault(data, credentials), revision);
  }

  /** Wraps a database that is already open, e.g. right after creating and uploading it. */
  static adopt(
    transport: VaultTransport,
    credentials: kdbxweb.KdbxCredentials,
    db: Kdbx,
    revision: number,
  ): SyncClient {
    return new SyncClient(transport, credentials, db, revision);
  }

  /** Re-opens from a cached ciphertext and snapshot, e.g. after a browser restart while offline. */
  static async restore(
    transport: VaultTransport,
    credentials: kdbxweb.KdbxCredentials,
    cachedData: ArrayBuffer,
    snapshot: SyncSnapshot,
  ): Promise<SyncClient> {
    const db = await openVault(cachedData, credentials);
    db.setLocalEditState(snapshot.editState);
    const client = new SyncClient(transport, credentials, db, snapshot.revisionSeen);
    client.#dirty = snapshot.dirty;
    client.lastSyncedAt = snapshot.lastSyncedAt;
    client.#edited = new Set(snapshot.editedIds ?? []);
    // Older snapshots did not record ids: every entry may have been edited.
    client.#editedUnknown =
      snapshot.dirty && (snapshot.editedUnknown ?? snapshot.editedIds === undefined);
    return client;
  }

  get dirty(): boolean {
    return this.#dirty;
  }

  /**
   * The local database now uses a new master key. Server revisions written
   * before the next successful push still use the old key, so pulls keep
   * opening them with it; the push then uploads everything under the new key.
   */
  changeCredentials(credentials: kdbxweb.KdbxCredentials): void {
    this.db.credentials = credentials;
    this.#nextCredentials = credentials;
    // No entry changed: keep same-second merge ties decided per entry.
    this.markDirty([]);
  }

  /**
   * The server's revisions now use credentials someone else set (the owner
   * of a shared vault rotated its key): pulls open them with these, and the
   * local database takes them so the next push uploads under them. Local
   * edits stay dirty and are merged by the next pull.
   */
  useServerCredentials(credentials: kdbxweb.KdbxCredentials): void {
    this.#credentials = credentials;
    this.db.credentials = credentials;
    this.#nextCredentials = undefined;
  }

  /** True between a master key change and the upload that carries it. */
  get credentialsPending(): boolean {
    return this.#nextCredentials !== undefined;
  }

  /**
   * Call after every local change, naming the entries it touched when known.
   * Without ids, merges fall back to modification times for every entry.
   */
  markDirty(entryIds?: Iterable<string>): void {
    this.#dirty = true;
    this.#editVersion++;
    if (entryIds === undefined) this.#editedUnknown = true;
    else for (const id of entryIds) this.#edited.add(id);
  }

  /** Whether an entry may have been changed locally since the last sync. */
  #editedLocally = (id: string, entry: KdbxEntry): boolean =>
    this.#edited.has(id) ||
    (this.#editedUnknown && (entry.times.lastModTime?.getTime() ?? 0) > this.lastSyncedAt - 1000);

  /** Changes so far; pass to `push` with bytes saved at this point. */
  get editVersion(): number {
    return this.#editVersion;
  }

  snapshot(): SyncSnapshot {
    return {
      revisionSeen: this.revisionSeen,
      dirty: this.#dirty,
      lastSyncedAt: this.lastSyncedAt,
      editState: this.db.getLocalEditState(),
      editedIds: [...this.#edited],
      editedUnknown: this.#editedUnknown,
    };
  }

  async pull(): Promise<PullOutcome> {
    const latest = await this.#transport.latestRevision();
    if (latest === this.revisionSeen) return 'unchanged';
    // The caller must warn the user and let them choose (PLAN.md §4.6).
    if (latest < this.revisionSeen) return 'server_rolled_back';

    const { revision, data } = await this.#transport.download();
    const remote = await openVault(data, this.#credentials);
    if (!this.#dirty) {
      this.db = remote;
      this.revisionSeen = revision;
      this.lastSyncedAt = Date.now();
      this.#edited.clear();
      this.#editedUnknown = false;
      return 'replaced';
    }
    this.rescued.push(...rescueEditsDeletedRemotely(this.db, remote, this.#editedLocally));
    breakTimestampTies(this.db, remote, this.#editedLocally);
    this.db.merge(remote);
    this.revisionSeen = revision;
    return 'merged';
  }

  /**
   * Uploads local changes; resolves to the new server revision.
   *
   * `saved` may carry bytes the caller already produced with `saveVault` at
   * `editVersion` (saves one KDF run). Edits made while an upload is in
   * flight stay dirty so the next push sends them.
   */
  async push(
    maxAttempts = 3,
    saved?: { bytes: ArrayBuffer; editVersion: number },
  ): Promise<number> {
    let reuse = saved && saved.editVersion === this.#editVersion ? saved.bytes : undefined;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const version = this.#editVersion;
      const bytes = reuse ?? (await saveVault(this.db));
      reuse = undefined;
      const result = await this.#transport.upload(bytes, this.revisionSeen);
      if (result.ok) {
        this.revisionSeen = result.revision;
        this.lastSyncedAt = Date.now();
        this.lastUploaded = bytes;
        if (this.#nextCredentials && this.db.credentials === this.#nextCredentials) {
          this.#credentials = this.#nextCredentials;
          this.#nextCredentials = undefined;
        }
        if (version === this.#editVersion) {
          this.#dirty = false;
          this.#edited.clear();
          this.#editedUnknown = false;
          this.db.removeLocalEditState();
        }
        return result.revision;
      }
      // 412: merge what the server has, then try again. A server that went
      // back in time must not be overwritten (or merged) without the user.
      if ((await this.pull()) === 'server_rolled_back') {
        throw new ServerRolledBackError(result.currentRevision, this.revisionSeen);
      }
    }
    throw new SyncConflictError(maxAttempts);
  }

  /** Ciphertext of the last successful upload (the server's current copy). */
  lastUploaded: ArrayBuffer | undefined;
}

function entryContentKey(entry: KdbxEntry): string {
  const fields = [...entry.fields.entries()]
    .map(([name, value]) => [name, typeof value === 'string' ? value : value.getText()])
    .sort(([x], [y]) => String(x).localeCompare(String(y)));
  return JSON.stringify([fields, entry.tags, [...entry.binaries.keys()].sort()]);
}

function entriesById(db: Kdbx): Map<string, KdbxEntry> {
  const map = new Map<string, KdbxEntry>();
  const visit = (group: KdbxGroup): void => {
    for (const entry of group.entries) map.set(entry.uuid.id, entry);
    group.groups.forEach(visit);
  };
  db.groups.forEach(visit);
  return map;
}

/** Decides whether an entry was changed on this device since the last sync. */
export type EditedLocally = (id: string, entry: KdbxEntry) => boolean;

const ALWAYS_LOCAL: EditedLocally = () => true;

/**
 * KDBX 4 stores times with one-second precision and kdbxweb does nothing when
 * both sides of an entry share the same modification second. If the contents
 * differ, the side that really changed wins: an entry edited here gets a time
 * one second past the remote one (the remote state goes into history); an
 * entry only the other device changed gets the remote time moved forward
 * instead, so the newer remote state replaces the stale local copy.
 */
export function breakTimestampTies(
  local: Kdbx,
  remote: Kdbx,
  editedLocally: EditedLocally = ALWAYS_LOCAL,
): number {
  const remoteEntries = entriesById(remote);
  let ties = 0;
  for (const [id, entry] of entriesById(local)) {
    const other = remoteEntries.get(id);
    if (!other) continue;
    const localSecond = Math.floor(entry.lastModTime / 1000);
    const remoteSecond = Math.floor(other.lastModTime / 1000);
    if (localSecond === remoteSecond && entryContentKey(entry) !== entryContentKey(other)) {
      if (editedLocally(id, entry)) entry.times.lastModTime = new Date((remoteSecond + 1) * 1000);
      else other.times.lastModTime = new Date((localSecond + 1) * 1000);
      ties++;
    }
  }
  return ties;
}

/**
 * kdbxweb treats a permanent-delete tombstone as final (2P-set): a remotely
 * deleted entry is dropped even if it was edited locally in the meantime.
 * Before merging, copy such locally edited entries under a new UUID into a
 * "Sync conflicts" group so the edit is never discarded silently.
 */
export function rescueEditsDeletedRemotely(
  local: Kdbx,
  remote: Kdbx,
  editedLocally: EditedLocally | number,
): KdbxEntry[] {
  const isEdited: EditedLocally =
    typeof editedLocally === 'number'
      ? (_id, entry) => (entry.times.lastModTime?.getTime() ?? 0) > editedLocally
      : editedLocally;
  const tombstones = new Set(remote.deletedObjects.map((d) => d.uuid?.id).filter(Boolean));
  if (tombstones.size === 0) return [];
  const recycleBin = local.meta.recycleBinUuid?.id;
  const rescued: KdbxEntry[] = [];
  const visit = (group: KdbxGroup): void => {
    for (const entry of group.entries) {
      if (
        tombstones.has(entry.uuid.id) &&
        isEdited(entry.uuid.id, entry) &&
        group.uuid.id !== recycleBin
      ) {
        rescued.push(entry);
      }
    }
    group.groups.forEach(visit);
  };
  local.groups.forEach(visit);
  if (rescued.length === 0) return [];

  const root = local.getDefaultGroup();
  const conflicts =
    root.groups.find((g) => g.name === CONFLICT_GROUP_NAME) ??
    local.createGroup(root, CONFLICT_GROUP_NAME);
  return rescued.map((entry) => {
    const copy = local.createEntry(conflicts);
    copy.copyFrom(entry);
    copy.uuid = kdbxweb.KdbxUuid.random();
    copy.times.update();
    return copy;
  });
}
