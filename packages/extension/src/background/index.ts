/**
 * MV3 service worker: routes messages, talks to Home Assistant, owns the
 * offscreen document. It holds no vault state: Chrome stops it after ~30 s
 * idle, while the offscreen document (the vault engine) keeps running
 * (PLAN.md D4, spike S3).
 */
import {
  buildAuthorizeUrl,
  clientIdFor,
  createPkcePair,
  exchangeCode,
  normaliseServerUrl,
  parseRedirect,
  randomState,
  refreshAccessToken,
  revokeRefreshToken,
  websocketProbe,
  type TokenSet,
} from '../shared/oauth';
import {
  errorText,
  type BackgroundRequest,
  type EngineRequest,
  type OffscreenRequest,
} from '../shared/messages';

const SW_INSTANCE = crypto.randomUUID();
const SW_STARTED_AT = Date.now();
const OFFSCREEN_PATH = 'offscreen.html';

interface StoredAuth {
  server: string;
  clientId: string;
  tokens: TokenSet;
}

// ---------------------------------------------------------------- offscreen

let creating: Promise<void> | undefined;

async function ensureOffscreen(): Promise<void> {
  const contexts: unknown[] = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)],
  });
  if (contexts.length > 0) return;
  creating ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['DOM_PARSER'],
      justification: 'Parse and write KDBX (XML) vaults and keep the unlocked vault in memory.',
    })
    .finally(() => {
      creating = undefined;
    });
  await creating;
}

async function toEngine(request: EngineRequest): Promise<unknown> {
  await ensureOffscreen();
  const message: OffscreenRequest = { to: 'offscreen', request };
  return chrome.runtime.sendMessage(message);
}

// ------------------------------------------------------------ Home Assistant

async function loadAuth(): Promise<StoredAuth> {
  const { ha } = (await chrome.storage.local.get('ha')) as { ha?: StoredAuth };
  if (!ha) throw new Error('not logged in');
  return ha;
}

async function login(serverInput: string): Promise<{ server: string; expiresAt: number }> {
  const server = normaliseServerUrl(serverInput);
  const clientId = clientIdFor(chrome.runtime.id);
  const redirectUri: string = chrome.identity.getRedirectURL('cb');
  const pkce = await createPkcePair();
  const state = randomState();
  const redirected: string = await chrome.identity.launchWebAuthFlow({
    url: buildAuthorizeUrl(server, clientId, redirectUri, state, pkce.challenge),
    interactive: true,
  });
  const code = parseRedirect(redirected, state);
  const tokens = await exchangeCode(server, clientId, code, pkce.verifier);
  await chrome.storage.local.set({ ha: { server, clientId, tokens } satisfies StoredAuth });
  return { server, expiresAt: tokens.expiresAt };
}

async function freshAuth(force = false): Promise<StoredAuth> {
  const auth = await loadAuth();
  if (!force && auth.tokens.expiresAt - Date.now() > 60_000) return auth;
  if (!auth.tokens.refreshToken) throw new Error('no refresh token');
  const next = await refreshAccessToken(auth.server, auth.clientId, auth.tokens.refreshToken);
  const updated: StoredAuth = {
    ...auth,
    tokens: { ...next, refreshToken: auth.tokens.refreshToken },
  };
  await chrome.storage.local.set({ ha: updated });
  return updated;
}

async function probe(): Promise<Record<string, unknown>> {
  const auth = await freshAuth();
  const rest = await fetch(new URL('/api/', auth.server), {
    headers: { Authorization: `Bearer ${auth.tokens.accessToken}` },
    credentials: 'omit',
    cache: 'no-store',
  });
  const ws = await websocketProbe(auth.server, auth.tokens.accessToken);
  return { server: auth.server, restStatus: rest.status, haVersion: ws.haVersion };
}

async function logout(): Promise<{ ok: true }> {
  const auth = await loadAuth().catch(() => undefined);
  if (auth?.tokens.refreshToken) await revokeRefreshToken(auth.server, auth.tokens.refreshToken);
  await chrome.storage.local.remove('ha');
  return { ok: true };
}

// ---------------------------------------------------------------- S5 probes

async function rawFetch(url: string): Promise<Record<string, unknown>> {
  try {
    const response = await fetch(url, { credentials: 'omit', cache: 'no-store' });
    return { ok: response.ok, status: response.status, type: response.type };
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
}

function rawWebSocket(url: string): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch (error) {
      resolve({ ok: false, error: errorText(error) });
      return;
    }
    const timer = setTimeout(() => {
      ws.close();
      resolve({ ok: false, error: 'timeout' });
    }, 5000);
    ws.onmessage = (event) => {
      clearTimeout(timer);
      ws.close();
      resolve({ ok: true, first: String(event.data).slice(0, 80) });
    };
    ws.onerror = () => {
      clearTimeout(timer);
      resolve({ ok: false, error: 'websocket error' });
    };
  });
}

// ------------------------------------------------------------------ routing

async function handle(message: BackgroundRequest): Promise<unknown> {
  switch (message.kind) {
    case 'engine':
      return toEngine(message.request);
    case 'sw.info':
      return { instance: SW_INSTANCE, startedAt: SW_STARTED_AT };
    case 'ha.login':
      return login(message.server);
    case 'ha.refresh':
      return freshAuth(true).then((auth) => ({ expiresAt: auth.tokens.expiresAt }));
    case 'ha.probe':
      return probe();
    case 'ha.logout':
      return logout();
    case 'net.fetch':
      return rawFetch(message.url);
    case 'net.ws':
      return rawWebSocket(message.url);
    case 'perm.contains':
      return { granted: await chrome.permissions.contains({ origins: [`${message.origin}/*`] }) };
  }
}

chrome.runtime.onMessage.addListener(
  (message: BackgroundRequest, sender: { id?: string }, sendResponse: (reply: unknown) => void) => {
    if (message?.to !== 'background' || sender.id !== chrome.runtime.id) return false;
    handle(message).then(sendResponse, (error: unknown) =>
      sendResponse({ error: errorText(error) }),
    );
    return true;
  },
);
