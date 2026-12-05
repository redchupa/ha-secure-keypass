/**
 * Encrypted vault cache in IndexedDB (PLAN.md §4.6): the latest server
 * ciphertext of each vault, the vault list, the last "lock all" count, and
 * "pending" ciphertext with local changes that Home Assistant has not
 * received yet. Everything stored here is KDBX ciphertext or metadata;
 * nothing is ever decrypted at rest.
 *
 * The one exception is chosen by the user: "remember the key file in this
 * browser" keeps the key file's 32-byte part of the composite key (PARITY A,
 * key file). It never leaves this browser and is useless without the master
 * password; signing out forgets it.
 *
 * M5 quick unlock: per passkey, the composite key parts sealed with a key
 * derived from that passkey's WebAuthn PRF output (useless without the
 * authenticator). Signing out forgets them too.
 *
 * M9: the signed-in user's id and the public half of their sharing key, so
 * shared vaults open from this cache too (the private half stays inside the
 * user's own vault). Signing out forgets them.
 */
import type { SealedBundle } from '@haskp/core/quickunlock';
import { USER_ID_RE } from '@haskp/core/sharing/envelope';
import type { SyncSnapshot } from '@haskp/core/sync';
import type { VaultSummary } from '../shared/messages';
import { toSharingKey, type SharingKeyInfo } from './ha-api';

export interface CachedVault {
  vaultId: string;
  revision: number;
  data: ArrayBuffer;
  cachedAt: number;
}

export interface PendingVault {
  vaultId: string;
  data: ArrayBuffer;
  snapshot: SyncSnapshot;
  savedAt: number;
}

/** The signed-in user and their sharing key, as the vault list last said (M9). */
export interface CachedAccount {
  userId: string;
  identity: SharingKeyInfo | null;
}

/** A passkey registered for quick unlock and its sealed bundle. */
export interface QuickRecord {
  vaultId: string;
  credentialId: string;
  label: string;
  createdAt: number;
  prfSalt: string;
  bundle: SealedBundle;
}

export interface VaultCache {
  getVault(vaultId: string): Promise<CachedVault | undefined>;
  putVault(entry: CachedVault): Promise<void>;
  getPending(vaultId: string): Promise<PendingVault | undefined>;
  putPending(entry: PendingVault): Promise<void>;
  deletePending(vaultId: string): Promise<void>;
  getVaultList(): Promise<VaultSummary[]>;
  putVaultList(vaults: VaultSummary[]): Promise<void>;
  /** The last "lock all" count seen from Home Assistant; null forgets it. */
  getLockSeq(): Promise<number | undefined>;
  putLockSeq(lockSeq: number | null): Promise<void>;
  /** The signed-in user and their sharing key (M9); null forgets them. */
  getAccount(): Promise<CachedAccount | undefined>;
  putAccount(account: CachedAccount | null): Promise<void>;
  /** Drops cached ciphertext of vaults without pending changes (logout). */
  clearSynced(): Promise<void>;
  deleteVault(vaultId: string): Promise<void>;
  /** Remembered key-file key of a vault (`keyFileKey` in core). */
  getKeyFile(vaultId: string): Promise<ArrayBuffer | undefined>;
  putKeyFile(vaultId: string, key: ArrayBuffer): Promise<void>;
  deleteKeyFile(vaultId: string): Promise<void>;
  /** Vaults with a remembered key file. */
  keyFileVaults(): Promise<string[]>;
  clearKeyFiles(): Promise<void>;
  /** Quick unlock passkeys (all vaults). */
  listQuick(): Promise<QuickRecord[]>;
  getQuick(vaultId: string, credentialId: string): Promise<QuickRecord | undefined>;
  putQuick(record: QuickRecord): Promise<void>;
  /** One passkey, or every passkey of the vault when `credentialId` is omitted. */
  deleteQuick(vaultId: string, credentialId?: string): Promise<void>;
  clearQuick(): Promise<void>;
}

interface RememberedKeyFile {
  vaultId: string;
  key: ArrayBuffer;
}

const DB_NAME = 'haskp-extension';
const DB_VERSION = 3;
const VAULTS = 'vaults';
const PENDING = 'pending';
const META = 'meta';
/** Added in version 2. */
const KEY_FILES = 'keyfiles';
/** Added in version 3. */
const QUICK = 'quick';

const quickKey = (vaultId: string, credentialId: string): string => `${vaultId}:${credentialId}`;

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('indexeddb'));
  });
}

export class IndexedDbCache implements VaultCache {
  #db: Promise<IDBDatabase> | undefined;

  #open(): Promise<IDBDatabase> {
    this.#db ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(VAULTS))
          db.createObjectStore(VAULTS, { keyPath: 'vaultId' });
        if (!db.objectStoreNames.contains(PENDING))
          db.createObjectStore(PENDING, { keyPath: 'vaultId' });
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META);
        if (!db.objectStoreNames.contains(KEY_FILES))
          db.createObjectStore(KEY_FILES, { keyPath: 'vaultId' });
        if (!db.objectStoreNames.contains(QUICK)) db.createObjectStore(QUICK);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('indexeddb'));
    });
    return this.#db;
  }

  async #store(name: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.#open()).transaction(name, mode).objectStore(name);
  }

  async getVault(vaultId: string): Promise<CachedVault | undefined> {
    return request<CachedVault | undefined>((await this.#store(VAULTS, 'readonly')).get(vaultId));
  }

  async putVault(entry: CachedVault): Promise<void> {
    await request((await this.#store(VAULTS, 'readwrite')).put(entry));
  }

  async deleteVault(vaultId: string): Promise<void> {
    await request((await this.#store(VAULTS, 'readwrite')).delete(vaultId));
  }

  async getPending(vaultId: string): Promise<PendingVault | undefined> {
    return request<PendingVault | undefined>((await this.#store(PENDING, 'readonly')).get(vaultId));
  }

  async putPending(entry: PendingVault): Promise<void> {
    await request((await this.#store(PENDING, 'readwrite')).put(entry));
  }

  async deletePending(vaultId: string): Promise<void> {
    await request((await this.#store(PENDING, 'readwrite')).delete(vaultId));
  }

  async getVaultList(): Promise<VaultSummary[]> {
    const list = await request<unknown>((await this.#store(META, 'readonly')).get('vaults'));
    return Array.isArray(list) ? (list as VaultSummary[]) : [];
  }

  async putVaultList(vaults: VaultSummary[]): Promise<void> {
    await request((await this.#store(META, 'readwrite')).put(vaults, 'vaults'));
  }

  async getLockSeq(): Promise<number | undefined> {
    const value = await request<unknown>((await this.#store(META, 'readonly')).get('lock_seq'));
    return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined;
  }

  async putLockSeq(lockSeq: number | null): Promise<void> {
    const store = await this.#store(META, 'readwrite');
    if (lockSeq === null) await request(store.delete('lock_seq'));
    else await request(store.put(lockSeq, 'lock_seq'));
  }

  async getAccount(): Promise<CachedAccount | undefined> {
    const value = await request<unknown>((await this.#store(META, 'readonly')).get('account'));
    if (typeof value !== 'object' || value === null) return undefined;
    const record = value as Record<string, unknown>;
    if (typeof record.userId !== 'string' || !USER_ID_RE.test(record.userId)) return undefined;
    return { userId: record.userId, identity: toSharingKey(record.identity) };
  }

  async putAccount(account: CachedAccount | null): Promise<void> {
    const store = await this.#store(META, 'readwrite');
    if (account === null) await request(store.delete('account'));
    else await request(store.put(account, 'account'));
  }

  async clearSynced(): Promise<void> {
    const pendingIds = new Set(
      (await request<IDBValidKey[]>((await this.#store(PENDING, 'readonly')).getAllKeys())).map(
        String,
      ),
    );
    const store = await this.#store(VAULTS, 'readwrite');
    const keys = await request<IDBValidKey[]>(store.getAllKeys());
    await Promise.all(
      keys.filter((key) => !pendingIds.has(String(key))).map((key) => request(store.delete(key))),
    );
    if (pendingIds.size === 0)
      await request((await this.#store(META, 'readwrite')).delete('vaults'));
  }

  async getKeyFile(vaultId: string): Promise<ArrayBuffer | undefined> {
    const entry = await request<RememberedKeyFile | undefined>(
      (await this.#store(KEY_FILES, 'readonly')).get(vaultId),
    );
    return entry?.key;
  }

  async putKeyFile(vaultId: string, key: ArrayBuffer): Promise<void> {
    const entry: RememberedKeyFile = { vaultId, key };
    await request((await this.#store(KEY_FILES, 'readwrite')).put(entry));
  }

  async deleteKeyFile(vaultId: string): Promise<void> {
    await request((await this.#store(KEY_FILES, 'readwrite')).delete(vaultId));
  }

  async keyFileVaults(): Promise<string[]> {
    const keys = await request<IDBValidKey[]>(
      (await this.#store(KEY_FILES, 'readonly')).getAllKeys(),
    );
    return keys.map(String);
  }

  async clearKeyFiles(): Promise<void> {
    await request((await this.#store(KEY_FILES, 'readwrite')).clear());
  }

  async listQuick(): Promise<QuickRecord[]> {
    return request<QuickRecord[]>((await this.#store(QUICK, 'readonly')).getAll());
  }

  async getQuick(vaultId: string, credentialId: string): Promise<QuickRecord | undefined> {
    return request<QuickRecord | undefined>(
      (await this.#store(QUICK, 'readonly')).get(quickKey(vaultId, credentialId)),
    );
  }

  async putQuick(record: QuickRecord): Promise<void> {
    await request(
      (await this.#store(QUICK, 'readwrite')).put(
        record,
        quickKey(record.vaultId, record.credentialId),
      ),
    );
  }

  async deleteQuick(vaultId: string, credentialId?: string): Promise<void> {
    const store = await this.#store(QUICK, 'readwrite');
    if (credentialId !== undefined) {
      await request(store.delete(quickKey(vaultId, credentialId)));
      return;
    }
    const keys = await request<IDBValidKey[]>(store.getAllKeys());
    await Promise.all(
      keys
        .filter((key) => String(key).startsWith(`${vaultId}:`))
        .map((key) => request(store.delete(key))),
    );
  }

  async clearQuick(): Promise<void> {
    await request((await this.#store(QUICK, 'readwrite')).clear());
  }
}

/** Same contract in memory, for tests. */
export class MemoryCache implements VaultCache {
  readonly vaults = new Map<string, CachedVault>();
  readonly pending = new Map<string, PendingVault>();
  readonly keyFiles = new Map<string, ArrayBuffer>();
  readonly quick = new Map<string, QuickRecord>();
  list: VaultSummary[] = [];
  lockSeq: number | undefined;
  account: CachedAccount | undefined;

  async getVault(vaultId: string) {
    const entry = this.vaults.get(vaultId);
    return entry ? { ...entry, data: entry.data.slice(0) } : undefined;
  }
  async putVault(entry: CachedVault) {
    this.vaults.set(entry.vaultId, { ...entry, data: entry.data.slice(0) });
  }
  async deleteVault(vaultId: string) {
    this.vaults.delete(vaultId);
  }
  async getPending(vaultId: string) {
    const entry = this.pending.get(vaultId);
    return entry ? structuredClone(entry) : undefined;
  }
  async putPending(entry: PendingVault) {
    this.pending.set(entry.vaultId, structuredClone(entry));
  }
  async deletePending(vaultId: string) {
    this.pending.delete(vaultId);
  }
  async getVaultList() {
    return [...this.list];
  }
  async putVaultList(vaults: VaultSummary[]) {
    this.list = [...vaults];
  }
  async getLockSeq() {
    return this.lockSeq;
  }
  async putLockSeq(lockSeq: number | null) {
    this.lockSeq = lockSeq ?? undefined;
  }
  async getAccount() {
    return this.account ? structuredClone(this.account) : undefined;
  }
  async putAccount(account: CachedAccount | null) {
    this.account = account ? structuredClone(account) : undefined;
  }
  async clearSynced() {
    for (const id of [...this.vaults.keys()]) if (!this.pending.has(id)) this.vaults.delete(id);
    if (this.pending.size === 0) this.list = [];
  }
  async getKeyFile(vaultId: string) {
    return this.keyFiles.get(vaultId)?.slice(0);
  }
  async putKeyFile(vaultId: string, key: ArrayBuffer) {
    this.keyFiles.set(vaultId, key.slice(0));
  }
  async deleteKeyFile(vaultId: string) {
    this.keyFiles.delete(vaultId);
  }
  async keyFileVaults() {
    return [...this.keyFiles.keys()];
  }
  async clearKeyFiles() {
    this.keyFiles.clear();
  }
  async listQuick() {
    return [...this.quick.values()].map((record) => structuredClone(record));
  }
  async getQuick(vaultId: string, credentialId: string) {
    const record = this.quick.get(quickKey(vaultId, credentialId));
    return record ? structuredClone(record) : undefined;
  }
  async putQuick(record: QuickRecord) {
    this.quick.set(quickKey(record.vaultId, record.credentialId), structuredClone(record));
  }
  async deleteQuick(vaultId: string, credentialId?: string) {
    for (const [key, record] of [...this.quick]) {
      if (
        record.vaultId === vaultId &&
        (credentialId === undefined || record.credentialId === credentialId)
      )
        this.quick.delete(key);
    }
  }
  async clearQuick() {
    this.quick.clear();
  }
}
