/**
 * Offscreen document: hosts the vault engine (PLAN.md D4). It has DOMParser,
 * WASM and WebCrypto, outlives the service worker's idle shutdowns, and
 * answers only the service worker.
 */
import { installArgon2, type PageMatchOptions } from '@haskp/core/vault';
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
// Firefox (M10): this page is a frame of the background page.
const BACKGROUND_URL = new URL(
  __HASKP_FIREFOX__ ? 'background.html' : 'background.js',
  location.href,
).href;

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
  pinVoid: (vaultId) => {
    void chrome.runtime
      .sendMessage({ to: 'background', kind: 'engine.pin_void', vaultId })
      .catch(() => undefined);
  },
  look: (look) => {
    void chrome.runtime
      .sendMessage({ to: 'background', kind: 'engine.look', look })
      .catch(() => undefined);
  },
});

// The service worker has no window to ask for the browser's light or dark
// mode; the monochrome toolbar icon needs it (M7).
const darkMode = matchMedia('(prefers-color-scheme: dark)');
function reportScheme(): void {
  void chrome.runtime
    .sendMessage({ to: 'background', kind: 'engine.scheme', dark: darkMode.matches })
    .catch(() => undefined);
}
darkMode.addEventListener('change', reportScheme);
reportScheme();

/** Page match options from a request (only the fields it set). */
function pageOptions(request: { formUrl?: string; httpAuth?: boolean }): PageMatchOptions {
  return {
    ...(request.formUrl === undefined ? {} : { formUrl: request.formUrl }),
    ...(request.httpAuth === undefined ? {} : { httpAuth: request.httpAuth }),
  };
}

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
      return engine.rollback(request.choice, request.vaultId);
    case 'export_pending':
      return engine.exportPending(request.vaultId);
    case 'discard_pending':
      return engine.discardPending(request.vaultId);
    case 'logins':
      return engine.logins(request.url, pageOptions(request));
    case 'fill_values':
      return engine.fillValues(request.entryId, request.url, pageOptions(request));
    case 'item_values':
      return engine.itemValues(request.entryId, request.tokens);
    case 'totp':
      return engine.totp(request.entryId, request.url, request.formUrl);
    case 'copy_totp':
      return engine.copyTotp(request.entryId, request.clearAfterSeconds);
    case 'access':
      return { access: engine.access(request.entryId, request.url, request.formUrl) };
    case 'remember_access':
      return engine.rememberAccess(request.entryId, request.url, request.allow);
    case 'forget_access':
      return engine.forgetAccess();
    case 'compare':
      return engine.compare(request.entryId, request.password);
    case 'skip_submit':
      return engine.skipSubmit(request.entryId);
    case 'groups':
      return engine.groups();
    case 'delete':
      return engine.delete(request.entryId);
    case 'search':
      return engine.search(request.query, request.type);
    case 'detail':
      return engine.detail(request.entryId);
    case 'reveal':
      return { password: engine.reveal(request.entryId) };
    case 'copy':
      return engine.copy(request.entryId, request.field, request.clearAfterSeconds);
    case 'reveal_field':
      return { value: engine.revealField(request.entryId, request.field) };
    case 'copy_field':
      return engine.copyField(request.entryId, request.field, request.clearAfterSeconds);
    case 'add':
      return engine.add(request.fields, request.groupId, request.icon);
    case 'update':
      return engine.update(request.entryId, request.fields);
    case 'same':
      return engine.same(request.url, request.userName);
    case 'dismiss':
      engine.dismiss(request.key, request.vaultId);
      return engine.status();
    case 'configure':
      engine.configure(
        request.matchScheme,
        request.bestMatchOnly,
        request.allowExpired,
        request.searchAll,
      );
      return engine.status();
    case 'forget':
      lastGrant = undefined;
      await engine.forget();
      return engine.status();
    case 'quick_list':
      return engine.quickList();
    case 'quick_register':
      return engine.quickRegister(
        request.vaultId,
        request.credentialId,
        request.prfSalt,
        new Uint8Array(base64ToBytes(request.prfOutput)),
        request.label,
      );
    case 'quick_unlock':
      return engine.quickUnlock(
        request.vaultId,
        request.credentialId,
        new Uint8Array(base64ToBytes(request.prfOutput)),
      );
    case 'quick_remove':
      return engine.quickRemove(request.vaultId, request.credentialId);
    case 'pin_seal':
      return engine.pinSeal(request.pin);
    case 'pin_unlock':
      return engine.pinUnlock(request.vaultId, request.pin, request.bundle, request.lockSeq);
    case 'passkey_candidates':
      return engine.passkeyCandidates(request.rpId, request.allow);
    case 'passkey_excluded':
      return engine.passkeyExcluded(request.rpId, request.ids);
    case 'passkey_same_user':
      return engine.passkeySameUser(request.rpId, request.userHandle);
    case 'passkey_register': {
      const { op: _op, ...registration } = request;
      return engine.passkeyRegister(registration);
    }
    case 'passkey_assert':
      return engine.passkeyAssert(request.entryId, request.origin, request.rpId, request.challenge);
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
