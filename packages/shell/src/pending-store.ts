/**
 * Ciphertext the shell could not upload (Home Assistant unreachable), kept in
 * IndexedDB until the frame merges it after the next unlock. It is the same
 * encrypted KDBX the server would have stored, so keeping it in the Home
 * Assistant origin exposes nothing new (PLAN.md §4.6: never drop changes).
 */
import type { PendingStash } from '@haskp/core/frame-protocol';

const DB_NAME = 'ha-secure-keypass';
const STORE = 'pending';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'vault_id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('indexedDB open failed'));
  });
}

async function run<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error ?? new Error('indexedDB failed'));
      transaction.onabort = () => reject(transaction.error ?? new Error('indexedDB aborted'));
    });
  } finally {
    db.close();
  }
}

export async function loadStashes(): Promise<PendingStash[]> {
  try {
    return await run('readonly', (store) => store.getAll() as IDBRequest<PendingStash[]>);
  } catch {
    return [];
  }
}

export async function saveStash(stash: PendingStash): Promise<boolean> {
  try {
    await run('readwrite', (store) => store.put(stash));
    return true;
  } catch {
    return false;
  }
}

export async function deleteStash(vaultId: string): Promise<void> {
  try {
    await run('readwrite', (store) => store.delete(vaultId));
  } catch {
    // Nothing to clean up if storage is unavailable.
  }
}
