/**
 * Passkeys in the service worker (M8, PLAN.md "M8 구현 메모").
 *
 * - Two scripts run in every frame at `document_start` when page integration
 *   (tier 2) and the "passkeys" setting are both on: `passkeys-page.js` in the
 *   page's own world wraps `navigator.credentials.create/get`, and
 *   `passkeys-relay.js` (a content script) passes each request here on a port
 *   of its own. The port closing (the page went away or aborted) ends the
 *   request and closes its window.
 * - The origin is the frame's, from `sender` (I4); the RP ID is checked
 *   against it (KeePassXC PasskeyUtils), related origins included.
 * - The user decides in a separate extension window (`passkey.html`) that a
 *   page can neither cover nor click; keys are made and used by the vault
 *   engine, and the page gets only the resulting public credential (I3).
 * - Requests the vault cannot answer go back to the browser's own passkey
 *   handling when "fallback" is on (KeePassXC-Browser `passkeysFallback`),
 *   else the page gets NotAllowedError. Sites under the site rules
 *   "ignore passkeys" or "ignore completely" always go to the browser.
 */
import { supportedAlgorithms } from '@haskp/core/passkeys/keys';
import {
  allowedCredentialIds,
  canonicalHost,
  chooseAlgorithm,
  isPasskeyOriginAllowed,
  isValidChallenge,
  isValidUserHandle,
  relatedOriginsAllow,
  relatedOriginsUrl,
  resolveRpId,
} from '@haskp/core/passkeys/rp';
import { originOf } from '@haskp/core/urlmatch/origin';
import { ExtensionError, errorCode, type EngineStatus, type GroupChoice } from '../shared/messages';
import {
  PASSKEY_PORT,
  parsePasskeyPageRequest,
  parsePasskeyWindowRequest,
  type PasskeyChoice,
  type PasskeyErrorName,
  type PasskeyPageRequest,
  type PasskeyPrompt,
  type PasskeyReply,
  type PasskeyStatus,
  type PasskeyWindowRequest,
  type WireCreateOptions,
  type WireGetOptions,
} from '../shared/passkey-messages';
import type { ExtensionSettings } from '../shared/settings';
import { siteBehaviour } from '../shared/site-rules';
import { engineStatusIfRunning, toEngine } from './engine-link';
import { frameOf, PAGE_HOSTS, pagesEnabled, type FrameSender } from './page-integration';
import { loadAuth, loadSettings } from './store';

export const PASSKEY_PAGE = 'passkey.html';
const PAGE_SCRIPT_ID = 'haskp-passkeys-page';
const RELAY_SCRIPT_ID = 'haskp-passkeys-relay';
const PAGE_SCRIPT = 'passkeys-page.js';
const RELAY_SCRIPT = 'passkeys-relay.js';

/**
 * How long the user has to decide. WebAuthn recommends 30 s to 10 min; the
 * upper end stays below Chrome's 5-minute limit for one service worker
 * event, which holds the page's request.
 */
export const MIN_TIMEOUT_MS = 30_000;
export const MAX_TIMEOUT_MS = 270_000;
const RELATED_ORIGINS_TIMEOUT_MS = 5_000;
const RELATED_ORIGINS_MAX_CHARS = 64 * 1024;
const RELATED_ORIGINS_CACHE_MS = 5 * 60_000;
const WINDOW_SIZE = { width: 440, height: 600 } as const;

const FALLBACK: PasskeyReply = { result: 'fallback' };
const fail = (name: PasskeyErrorName): PasskeyReply => ({ result: 'error', name });

interface CreateRequest {
  rpName: string;
  userName: string;
  userDisplayName: string;
  userHandle: string;
  challenge: string;
  alg: number;
  attachment: 'platform' | 'cross-platform';
  credProps: boolean;
  excludeIds: string[];
}

interface GetRequest {
  challenge: string;
  /** Credential ids the page allows; null: any passkey of the site (discoverable). */
  allow: string[] | null;
}

/** The page's side of a request: its port is still open. */
interface PageLink {
  connected: boolean;
}

interface Prompt {
  id: string;
  link: PageLink;
  frame: FrameSender;
  kind: 'create' | 'get';
  origin: string;
  rpId: string;
  create: CreateRequest | null;
  get: GetRequest | null;
  fallback: boolean;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
  windowId: number | undefined;
  respond: (reply: PasskeyReply) => void;
  /** A sign or save is under way: no second one, no cancel in between. */
  busy: boolean;
}

const prompts = new Map<string, Prompt>();

// ------------------------------------------------------------------ scripts

/** Registers the two page scripts when tier 2 and the setting are on, removes them otherwise. */
export async function syncPasskeyScripts(): Promise<void> {
  const settings = await loadSettings();
  const enabled = settings.passkeys && (await pagesEnabled());
  const ids = [PAGE_SCRIPT_ID, RELAY_SCRIPT_ID];
  const existing = await chrome.scripting
    .getRegisteredContentScripts({ ids })
    .catch(() => [] as chrome.scripting.RegisteredContentScript[]);
  if (!enabled || existing.length !== ids.length) {
    if (existing.length > 0) {
      await chrome.scripting
        .unregisterContentScripts({ ids: existing.map((script) => script.id) })
        .catch(() => undefined);
    }
  }
  if (!enabled || existing.length === ids.length) return;
  await chrome.scripting.registerContentScripts([
    {
      id: RELAY_SCRIPT_ID,
      js: [RELAY_SCRIPT],
      matches: PAGE_HOSTS,
      allFrames: true,
      runAt: 'document_start',
      persistAcrossSessions: true,
    },
    {
      id: PAGE_SCRIPT_ID,
      js: [PAGE_SCRIPT],
      matches: PAGE_HOSTS,
      allFrames: true,
      runAt: 'document_start',
      world: 'MAIN',
      persistAcrossSessions: true,
    },
  ]);
  // Pages already open get them now, for their next request (both scripts
  // guard against running twice).
  const tabs = await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[]);
  await Promise.all(
    tabs
      .filter((tab) => tab.id !== undefined && /^https?:/.test(tab.url ?? ''))
      .map(async (tab) => {
        const target = { tabId: tab.id!, allFrames: true };
        await chrome.scripting.executeScript({ target, files: [RELAY_SCRIPT] }).catch(() => []);
        await chrome.scripting
          .executeScript({ target, files: [PAGE_SCRIPT], world: 'MAIN' })
          .catch(() => []);
      }),
  );
}

// --------------------------------------------------------------- decisions

type Availability = 'handled' | 'unavailable' | 'ignored';

/** The frame is not the tab's page and has another origin than it. */
function crossOriginFrame(frame: FrameSender): boolean {
  if (frame.frameId === 0) return false;
  const top = frame.topUrl ? originOf(frame.topUrl) : null;
  return top !== frame.origin;
}

/**
 * - ignored: the browser answers, whatever the fallback setting says (setting
 *   off, site rule, a page that may not use passkeys at all)
 * - unavailable: the extension cannot answer here (signed out, a frame of
 *   another origin): the browser answers when fallback is on
 * - handled: the extension answers
 */
export function availabilityOf(
  settings: ExtensionSettings,
  frame: FrameSender,
  sameOriginWithAncestors: boolean,
  signedIn: boolean,
): Availability {
  if (!settings.passkeys) return 'ignored';
  const site = siteBehaviour(
    settings.sitePreferences,
    frame.topUrl ?? frame.url,
    settings.usePredefinedSites,
  );
  if (site.ignore === 'full' || site.ignore === 'passkeys') return 'ignored';
  if (!isPasskeyOriginAllowed(frame.origin, settings.passkeysAllowLocalhost)) return 'ignored';
  if (!sameOriginWithAncestors || crossOriginFrame(frame)) return 'unavailable';
  return signedIn ? 'handled' : 'unavailable';
}

async function signedIn(settings: ExtensionSettings): Promise<boolean> {
  return settings.servers.length > 0 && (await loadAuth()) !== null;
}

/** The page's timeout within what the extension can wait for. */
export function timeoutOf(requested: number | undefined): number {
  if (requested === undefined || requested === 0) return MAX_TIMEOUT_MS;
  return Math.min(Math.max(requested, MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
}

const relatedOrigins = new Map<string, { document: unknown; until: number }>();

/** The RP's `/.well-known/webauthn` (no cookies, referrer or redirects; small; cached a while). */
async function relatedOriginsDocument(rpId: string): Promise<unknown> {
  const cached = relatedOrigins.get(rpId);
  if (cached && cached.until > Date.now()) return cached.document;
  const url = relatedOriginsUrl(rpId);
  let document: unknown = null;
  if (url) {
    try {
      const response = await fetch(url, {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(RELATED_ORIGINS_TIMEOUT_MS),
      });
      const type = response.headers.get('content-type') ?? '';
      if (response.ok && /^application\/json\b/i.test(type)) {
        const text = await response.text();
        if (text.length <= RELATED_ORIGINS_MAX_CHARS) document = JSON.parse(text);
      }
    } catch {
      document = null;
    }
  }
  relatedOrigins.set(rpId, { document, until: Date.now() + RELATED_ORIGINS_CACHE_MS });
  return document;
}

/** The RP ID for the request: the page's own domain or a suffix of it, else a related origin. */
async function rpIdFor(
  requested: string | undefined,
  origin: string,
): Promise<{ ok: true; rpId: string } | { ok: false }> {
  const check = resolveRpId(requested, origin);
  if (check.ok) return check;
  if (check.reason === 'rp_id_mismatch' && requested !== undefined) {
    const rpId = canonicalHost(requested);
    if (rpId && relatedOriginsAllow(origin, await relatedOriginsDocument(rpId))) {
      return { ok: true, rpId };
    }
  }
  return { ok: false };
}

// ------------------------------------------------------------------- prompts

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_');
}

async function focusTab(tabId: number): Promise<void> {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
    await chrome.tabs.update(tabId, { active: true });
  } catch {
    // The tab is gone.
  }
}

/** Ends a prompt: its window closes, the page gets `reply`. */
async function finish(id: string, reply: PasskeyReply, focus = true): Promise<void> {
  const prompt = prompts.get(id);
  if (!prompt) return;
  prompts.delete(id);
  clearTimeout(prompt.timer);
  if (prompt.windowId !== undefined) {
    await chrome.windows.remove(prompt.windowId).catch(() => undefined);
  }
  // The browser's own passkey dialog needs the page focused.
  if (focus) await focusTab(prompt.frame.tabId);
  prompt.respond(reply);
}

function openPrompt(
  init: Omit<Prompt, 'id' | 'expiresAt' | 'timer' | 'windowId' | 'respond' | 'busy'>,
  timeoutMs: number,
): Promise<PasskeyReply> {
  return new Promise((resolve) => {
    const id = newId();
    const prompt: Prompt = {
      ...init,
      id,
      expiresAt: Date.now() + timeoutMs,
      timer: setTimeout(() => void finish(id, fail('NotAllowedError')), timeoutMs),
      windowId: undefined,
      respond: resolve,
      busy: false,
    };
    prompts.set(id, prompt);
    chrome.windows
      .create({
        url: chrome.runtime.getURL(`${PASSKEY_PAGE}#${id}`),
        type: 'popup',
        focused: true,
        ...WINDOW_SIZE,
      })
      .then((window) => {
        if (prompts.has(id)) prompt.windowId = window?.id;
        else if (window?.id !== undefined) void chrome.windows.remove(window.id).catch(() => {});
      })
      .catch(() => void finish(id, fail('NotAllowedError')));
  });
}

function busyTab(tabId: number): boolean {
  return [...prompts.values()].some((prompt) => prompt.frame.tabId === tabId);
}

async function engineUnlocked(): Promise<boolean> {
  return (
    (await engineStatusIfRunning().catch(() => null as EngineStatus | null))?.unlocked === true
  );
}

async function startCreate(
  request: Extract<PasskeyPageRequest, { kind: 'pk.create' }>,
  frame: FrameSender,
  link: PageLink,
): Promise<PasskeyReply> {
  const settings = await loadSettings();
  const options: WireCreateOptions = request.options;
  const available = availabilityOf(
    settings,
    frame,
    request.sameOriginWithAncestors,
    await signedIn(settings),
  );
  if (available === 'ignored') return FALLBACK;
  if (available === 'unavailable')
    return settings.passkeysFallback ? FALLBACK : fail('NotAllowedError');
  if (busyTab(frame.tabId)) return fail('NotAllowedError');
  if (!isValidChallenge(options.challenge) || !isValidUserHandle(options.user.id)) {
    return fail('TypeError');
  }
  const rp = await rpIdFor(options.rp.id, frame.origin);
  if (!rp.ok) return fail('SecurityError');
  const alg = chooseAlgorithm(options.pubKeyCredParams, await supportedAlgorithms());
  if (alg === null) return settings.passkeysFallback ? FALLBACK : fail('NotSupportedError');
  return openPrompt(
    {
      link,
      frame,
      kind: 'create',
      origin: frame.origin,
      rpId: rp.rpId,
      create: {
        rpName: options.rp.name,
        userName: options.user.name,
        userDisplayName: options.user.displayName,
        userHandle: options.user.id,
        challenge: options.challenge,
        alg,
        attachment:
          options.authenticatorAttachment === 'cross-platform' ? 'cross-platform' : 'platform',
        credProps: options.credProps,
        excludeIds: allowedCredentialIds(options.excludeCredentials),
      },
      get: null,
      fallback: settings.passkeysFallback,
    },
    timeoutOf(options.timeout),
  );
}

async function startGet(
  request: Extract<PasskeyPageRequest, { kind: 'pk.get' }>,
  frame: FrameSender,
  link: PageLink,
): Promise<PasskeyReply> {
  const settings = await loadSettings();
  const options: WireGetOptions = request.options;
  const available = availabilityOf(
    settings,
    frame,
    request.sameOriginWithAncestors,
    await signedIn(settings),
  );
  if (available === 'ignored') return FALLBACK;
  if (available === 'unavailable')
    return settings.passkeysFallback ? FALLBACK : fail('NotAllowedError');
  if (busyTab(frame.tabId)) return fail('NotAllowedError');
  if (!isValidChallenge(options.challenge)) return fail('TypeError');
  const rp = await rpIdFor(options.rpId, frame.origin);
  if (!rp.ok) return fail('SecurityError');
  const allow =
    options.allowCredentials.length > 0 ? allowedCredentialIds(options.allowCredentials) : null;
  if (allow !== null && allow.length === 0) {
    // Only other kinds of authenticator may answer (e.g. a phone over hybrid).
    return settings.passkeysFallback ? FALLBACK : fail('NotAllowedError');
  }
  // With the vault open and nothing for this site, nothing to ask about.
  if (settings.passkeysFallback && (await engineUnlocked())) {
    const found = await candidates(rp.rpId, allow).catch(() => []);
    if (found.length === 0) return FALLBACK;
  }
  return openPrompt(
    {
      link,
      frame,
      kind: 'get',
      origin: frame.origin,
      rpId: rp.rpId,
      create: null,
      get: { challenge: options.challenge, allow },
      fallback: settings.passkeysFallback,
    },
    timeoutOf(options.timeout),
  );
}

function candidates(rpId: string, allow: string[] | null): Promise<PasskeyChoice[]> {
  return toEngine<PasskeyChoice[]>(
    allow ? { op: 'passkey_candidates', rpId, allow } : { op: 'passkey_candidates', rpId },
  );
}

/** Whether the extension answers this frame's passkey requests (PublicKeyCredential checks). */
async function status(frame: FrameSender): Promise<PasskeyStatus> {
  const settings = await loadSettings();
  const available = availabilityOf(settings, frame, true, await signedIn(settings));
  return { handled: available === 'handled' };
}

/**
 * One create or get on its own port: the first message is the request, the
 * reply goes back on the port. When the page closes the port first (it went
 * away, or its AbortSignal fired), the prompt ends without an answer.
 */
function handlePort(port: chrome.runtime.Port): void {
  const frame = port.sender ? frameOf(port.sender) : null;
  if (!frame) {
    port.disconnect();
    return;
  }
  const link: PageLink = { connected: true };
  let started = false;
  port.onDisconnect.addListener(() => {
    link.connected = false;
    for (const prompt of prompts.values()) {
      if (prompt.link === link && !prompt.busy) void finish(prompt.id, fail('AbortError'), false);
    }
  });
  port.onMessage.addListener((message: unknown) => {
    if (started) return;
    started = true;
    const request = parsePasskeyPageRequest(message);
    let work: Promise<PasskeyReply>;
    if (request?.kind === 'pk.create') work = startCreate(request, frame, link);
    else if (request?.kind === 'pk.get') work = startGet(request, frame, link);
    else {
      port.disconnect();
      return;
    }
    void work
      .catch(() => fail('NotAllowedError'))
      .then((reply) => {
        if (!link.connected) return;
        port.postMessage(reply);
        port.disconnect();
      });
  });
}

// ----------------------------------------------------------- consent window

function defaultGroup(settings: ExtensionSettings, groups: GroupChoice[]): string | null {
  for (const id of [settings.defaultPasskeyGroup, settings.defaultGroup]) {
    if (id && groups.some((group) => group.id === id)) return id;
  }
  return null;
}

async function promptData(prompt: Prompt): Promise<PasskeyPrompt> {
  const settings = await loadSettings();
  const create = prompt.create;
  const data: PasskeyPrompt = {
    kind: prompt.kind,
    origin: prompt.origin,
    rpId: prompt.rpId,
    rpName: create?.rpName ?? '',
    userName: create?.userName ?? '',
    userDisplayName: create?.userDisplayName ?? '',
    state: 'signed_out',
    fallback: prompt.fallback,
    candidates: [],
    excluded: false,
    sameUser: [],
    groups: [],
    groupId: null,
    expiresIn: Math.max(0, prompt.expiresAt - Date.now()),
  };
  if (!(await signedIn(settings))) return data;
  if (!(await engineUnlocked())) return { ...data, state: 'locked' };
  data.state = 'ready';
  if (prompt.get) {
    data.candidates = await candidates(prompt.rpId, prompt.get.allow);
    if (data.candidates.length === 0 && prompt.fallback) {
      // Unlocked just now, and nothing here for this site.
      void finish(prompt.id, FALLBACK);
    }
  } else if (create) {
    if (create.excludeIds.length > 0) {
      data.excluded = (
        await toEngine<{ excluded: boolean }>({
          op: 'passkey_excluded',
          rpId: prompt.rpId,
          ids: create.excludeIds,
        })
      ).excluded;
    }
    data.sameUser = await toEngine<PasskeyChoice[]>({
      op: 'passkey_same_user',
      rpId: prompt.rpId,
      userHandle: create.userHandle,
    });
    data.groups = await toEngine<GroupChoice[]>({ op: 'groups' });
    data.groupId = defaultGroup(settings, data.groups);
  }
  return data;
}

function promptFor(id: string): Prompt {
  const prompt = prompts.get(id);
  if (!prompt) throw new ExtensionError('menu_expired');
  return prompt;
}

/** Runs the one sign or save of a prompt; the page must still be there. */
async function complete(prompt: Prompt, work: () => Promise<PasskeyReply>): Promise<{ ok: true }> {
  if (prompt.busy) throw new ExtensionError('busy');
  prompt.busy = true;
  try {
    // The page may have gone away since the window opened.
    if (!prompt.link.connected) {
      await finish(prompt.id, fail('AbortError'), false);
      throw new ExtensionError('menu_expired');
    }
    const reply = await work();
    await finish(prompt.id, reply);
    return { ok: true };
  } catch (error) {
    // The window shows the error and may try again, unless nobody is left to.
    if (prompts.has(prompt.id) && (!prompt.link.connected || prompt.windowId === undefined)) {
      await finish(prompt.id, fail('NotAllowedError'), false);
    }
    throw error;
  } finally {
    prompt.busy = false;
  }
}

async function handleWindowRequest(request: PasskeyWindowRequest): Promise<unknown> {
  const prompt = promptFor(request.id);
  switch (request.kind) {
    case 'passkey.data':
      return promptData(prompt);
    case 'passkey.ping':
      return { expiresIn: Math.max(0, prompt.expiresAt - Date.now()) };
    case 'passkey.sign': {
      const get = prompt.get;
      if (!get) throw new ExtensionError('invalid_request');
      return complete(prompt, async () => {
        const credential = await toEngine<
          Extract<PasskeyReply, { result: 'credential' }>['credential']
        >({
          op: 'passkey_assert',
          entryId: request.entryId,
          origin: prompt.origin,
          rpId: prompt.rpId,
          challenge: get.challenge,
        });
        return { result: 'credential', credential };
      });
    }
    case 'passkey.save': {
      const create = prompt.create;
      if (!create) throw new ExtensionError('invalid_request');
      return complete(prompt, async () => {
        const credential = await toEngine<
          Extract<PasskeyReply, { result: 'credential' }>['credential']
        >({
          op: 'passkey_register',
          origin: prompt.origin,
          rpId: prompt.rpId,
          rpName: create.rpName,
          userName: create.userName,
          userHandle: create.userHandle,
          challenge: create.challenge,
          alg: create.alg,
          attachment: create.attachment,
          credProps: create.credProps,
          ...(request.entryId ? { entryId: request.entryId } : { groupId: request.groupId }),
        });
        return { result: 'credential', credential };
      });
    }
    case 'passkey.fallback':
      if (!prompt.fallback || prompt.busy) throw new ExtensionError('invalid_request');
      await finish(prompt.id, FALLBACK);
      return { ok: true };
    case 'passkey.excluded':
      // WebAuthn: the user is told, then the page learns the credential exists.
      if (!prompt.create || prompt.busy) throw new ExtensionError('invalid_request');
      await finish(prompt.id, fail('InvalidStateError'));
      return { ok: true };
    case 'passkey.cancel':
      if (prompt.busy) throw new ExtensionError('busy');
      await finish(prompt.id, fail('NotAllowedError'));
      return { ok: true };
  }
}

/** The consent window (any of its URLs). */
function isPasskeyWindow(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id || !sender.url) return false;
  try {
    const url = new URL(sender.url);
    return url.protocol === 'chrome-extension:' && url.pathname === `/${PASSKEY_PAGE}`;
  } catch {
    return false;
  }
}

// ----------------------------------------------------------------- wiring

/**
 * A listener of its own: the main one in index.ts does not answer these
 * kinds (`pk.status` from frames, `passkey.*` from the consent window), and
 * the port for each create or get.
 */
export function registerPasskeys(): void {
  chrome.runtime.onMessage.addListener(
    (message: unknown, sender: chrome.runtime.MessageSender, sendResponse) => {
      const kind = (message as { kind?: unknown } | null)?.kind;
      if (typeof kind !== 'string') return false;
      let work: Promise<unknown> | null = null;
      if (kind === 'pk.status') {
        const frame = frameOf(sender);
        const request = frame ? parsePasskeyPageRequest(message) : null;
        if (frame && request?.kind === 'pk.status') work = status(frame);
      } else if (kind.startsWith('passkey.') && isPasskeyWindow(sender)) {
        const request = parsePasskeyWindowRequest(message);
        if (request) work = handleWindowRequest(request);
      }
      if (!work) return false;
      work.then(
        (reply) => sendResponse(reply ?? null),
        (error: unknown) => sendResponse({ error: errorCode(error) }),
      );
      return true;
    },
  );
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name === PASSKEY_PORT) handlePort(port);
  });

  const sync = (): void => void syncPasskeyScripts().catch(() => undefined);
  chrome.runtime.onInstalled.addListener(sync);
  chrome.runtime.onStartup.addListener(sync);
  chrome.permissions.onAdded.addListener(sync);
  chrome.permissions.onRemoved.addListener(sync);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !('settings' in changes)) return;
    const before = (changes.settings.oldValue as { passkeys?: unknown } | undefined)?.passkeys;
    const after = (changes.settings.newValue as { passkeys?: unknown } | undefined)?.passkeys;
    if (before !== after) sync();
  });

  // The user closed the consent window (a sign or save under way finishes
  // first), or the page's tab went away.
  chrome.windows.onRemoved.addListener((windowId) => {
    for (const prompt of prompts.values()) {
      if (prompt.windowId === windowId) {
        prompt.windowId = undefined;
        if (!prompt.busy) void finish(prompt.id, fail('NotAllowedError'));
      }
    }
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    for (const prompt of prompts.values()) {
      if (prompt.frame.tabId === tabId) void finish(prompt.id, fail('NotAllowedError'), false);
    }
  });
}
