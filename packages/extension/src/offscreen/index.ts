/**
 * Vault engine in the offscreen document (PLAN.md D4). It has DOMParser,
 * WASM and WebCrypto, outlives the service worker, and is the only context
 * that holds the unlocked vault. It answers the service worker only and
 * never returns the whole vault (spike S3: status and counts only).
 */
import {
  addEntry,
  allEntries,
  createVault,
  makeCredentials,
  openVault,
  saveVault,
  type Kdbx,
} from '@haskp/core/vault';
import {
  errorText,
  type EngineRequest,
  type EngineStatus,
  type OffscreenRequest,
} from '../shared/messages';

const INSTANCE_ID = crypto.randomUUID();
const STARTED_AT = Date.now();
const FAST_KDF = { memoryKiB: 1024, iterations: 1, parallelism: 1 };

let db: Kdbx | undefined;
let encrypted: ArrayBuffer | undefined;
let unlockedAt: number | undefined;

function status(): EngineStatus {
  const s: EngineStatus = {
    instanceId: INSTANCE_ID,
    startedAt: STARTED_AT,
    unlocked: db !== undefined,
    entries: db ? allEntries(db).length : 0,
  };
  if (unlockedAt !== undefined) s.unlockedAt = unlockedAt;
  return s;
}

async function handle(request: EngineRequest): Promise<EngineStatus> {
  switch (request.op) {
    case 'status':
      return status();
    case 'create': {
      const vault = createVault(
        request.fast
          ? { name: 'Spike vault', password: request.password, kdf: FAST_KDF }
          : { name: 'Spike vault', password: request.password },
      );
      encrypted = await saveVault(vault);
      db = vault;
      unlockedAt = Date.now();
      return status();
    }
    case 'unlock': {
      if (!encrypted) throw new Error('no vault');
      db = await openVault(encrypted.slice(0), makeCredentials(request.password));
      unlockedAt = Date.now();
      return status();
    }
    case 'lock':
      db = undefined;
      unlockedAt = undefined;
      return status();
    case 'add': {
      if (!db) throw new Error('locked');
      addEntry(db, request);
      encrypted = await saveVault(db);
      return status();
    }
  }
}

chrome.runtime.onMessage.addListener(
  (message: OffscreenRequest, sender: { id?: string }, sendResponse: (reply: unknown) => void) => {
    if (message?.to !== 'offscreen' || sender.id !== chrome.runtime.id) return false;
    handle(message.request).then(sendResponse, (error: unknown) =>
      sendResponse({ error: errorText(error) }),
    );
    return true;
  },
);
