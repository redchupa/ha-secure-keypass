/**
 * Encrypted vault cache in IndexedDB (PLAN.md §4.6): the latest server
 * ciphertext of each vault, the vault list, and "pending" ciphertext with
 * local changes that Home Assistant has not received yet. Everything stored
 * here is KDBX ciphertext or metadata; nothing is ever decrypted at rest.
 *
 * The one exception is chosen by the user: "remember the key file in this
 * browser" keeps the key file's 32-byte part of the composite key (PARITY A,
 * key file). It never leaves this browser and is useless without the master
 * password; signing out forgets it.
 */
import type { SyncSnapshot } from '@haskp/core/sync';
import type { VaultSummary } from '../shared/messages';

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

export interface VaultCache {
  getVault(vaultId: string): Promise<CachedVault | undefined>;
  putVault(entry: CachedVault): Promise<void>;
  getPending(vaultId: string): Promise<PendingVault | undefined>;
  putPending(entry: PendingVault): Promise<void>;
  deletePending(vaultId: string): Promise<void>;
  getVaultList(): Promise<VaultSummary[]>;
  putVaultList(vaults: VaultSummary[]): Promise<void>;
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
}

interface RememberedKeyFile {
  vaultId: string;
  key: ArrayBuffer;
}

const DB_NAME = 'haskp-extension';
const DB_VERSION = 2;
const VAULTS = 'vaults';
const PENDING = 'pending';
const META = 'meta';
/** Added in version 2. */
const KEY_FILES = 'keyfiles';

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
}

/** Same contract in memory, for tests. */
export class MemoryCache implements VaultCache {
  readonly vaults = new Map<string, CachedVault>();
  readonly pending = new Map<string, PendingVault>();
  readonly keyFiles = new Map<string, ArrayBuffer>();
  list: VaultSummary[] = [];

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
}
