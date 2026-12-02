/**
 * Offscreen document: hosts the vault engine (PLAN.md D4). It has DOMParser,
 * WASM and WebCrypto, outlives the service worker's idle shutdowns, and
 * answers only the service worker.
 */
import { installArgon2 } from '@haskp/core/vault';
import {
  base64ToBytes,
  errorCode,
  ExtensionError,
  isErrorReply,
  parseEngineRequest,
  type AuthGrant,
  type EngineRequest,
} from '../shared/messages';
import { IndexedDbCache } from './cache';
import { OffscreenClipboard } from './clipboard';
import { VaultEngine } from './engine';
import { EventStream } from './events';
import { HaApi, type AuthSource } from './ha-api';

const GRANT_REUSE_MS = 60_000;
// Offscreen documents only get chrome.runtime messaging: no getURL/getManifest.
const BACKGROUND_URL = new URL('background.js', location.href).href;

let lastGrant: { grant: AuthGrant; at: number } | undefined;

const auth: AuthSource = {
  async grant(force: boolean): Promise<AuthGrant> {
    if (!force && lastGrant && Date.now() - lastGrant.at < GRANT_REUSE_MS) return lastGrant.grant;
    const reply: unknown = await chrome.runtime.sendMessage({
      to: 'background',
      kind: 'engine.token',
      force,
    });
    if (isErrorReply(reply)) {
      lastGrant = undefined;
      throw new ExtensionError(reply.error);
    }
    lastGrant = { grant: reply as AuthGrant, at: Date.now() };
    return lastGrant.grant;
  },
  unauthorized(): void {
    lastGrant = undefined;
    void chrome.runtime
      .sendMessage({ to: 'background', kind: 'engine.unauthorized' })
      .catch(() => undefined);
  },
};

installArgon2();
const cache = new IndexedDbCache();
const api = new HaApi(auth, __HASKP_VERSION__);
const engine = new VaultEngine({
  api,
  cache,
  clipboard: new OffscreenClipboard(),
  events: (handlers) => new EventStream(auth, handlers),
  deviceId: () => lastGrant?.grant.deviceId ?? null,
  notify: (status) => {
    void chrome.runtime
      .sendMessage({ to: 'background', kind: 'engine.changed', status })
      .catch(() => undefined);
  },
  revoked: (deviceId) => {
    lastGrant = undefined;
    void chrome.runtime
      .sendMessage({ to: 'background', kind: 'engine.revoked', deviceId })
      .catch(() => undefined);
  },
});

async function handle(request: EngineRequest): Promise<unknown> {
  switch (request.op) {
    case 'status':
      return engine.status();
    case 'vaults':
      return engine.vaults(request.refresh);
    case 'unlock':
      return engine.unlock(
        request.vaultId,
        request.password,
        request.keyFile === undefined ? undefined : base64ToBytes(request.keyFile),
        request.rememberKeyFile === true,
      );
    case 'key_files':
      return engine.keyFiles();
    case 'key_file_set':
      return engine.setKeyFile(request.vaultId, base64ToBytes(request.keyFile));
    case 'key_file_forget':
      return engine.forgetKeyFile(request.vaultId);
    case 'lock':
      return engine.lock(request.reason);
    case 'sync':
      return engine.sync();
    case 'rollback':
      return engine.rollback(request.choice);
    case 'export_pending':
      return engine.exportPending();
    case 'discard_pending':
      return engine.discardPending();
    case 'logins':
      return engine.logins(request.url);
    case 'fill_values':
      return engine.fillValues(request.entryId, request.url);
    case 'search':
      return engine.search(request.query);
    case 'detail':
      return engine.detail(request.entryId);
    case 'reveal':
      return { password: engine.reveal(request.entryId) };
    case 'copy':
      return engine.copy(request.entryId, request.field, request.clearAfterSeconds);
    case 'add':
      return engine.add(request.fields);
    case 'update':
      return engine.update(request.entryId, request.fields);
    case 'same':
      return engine.same(request.url, request.userName);
    case 'dismiss':
      engine.dismiss(request.key);
      return engine.status();
    case 'configure':
      engine.configure(request.matchScheme);
      return engine.status();
    case 'forget':
      lastGrant = undefined;
      await engine.forget();
      return engine.status();
  }
}

chrome.runtime.onMessage.addListener(
  (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (reply: unknown) => void,
  ) => {
    // Only the service worker talks to the engine; pages and tabs never do.
    const fromWorker =
      sender.id === chrome.runtime.id &&
      sender.tab === undefined &&
      (sender.url === undefined || sender.url === BACKGROUND_URL);
    if (!fromWorker) return false;
    const request = parseEngineRequest(message);
    if (!request) return false;
    (async () => handle(request))().then(
      (reply) => sendResponse(reply ?? null),
      (error: unknown) => sendResponse({ error: errorCode(error) }),
    );
    return true;
  },
);
