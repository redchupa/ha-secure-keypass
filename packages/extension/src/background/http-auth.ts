/**
 * HTTP authentication (M4, KeePassXC-Browser background/httpauth.js): when a
 * site asks for a username and password (Basic or Digest), the logins for
 * that address are offered in a small extension window. Needs the optional
 * `webRequest` + `webRequestAuthProvider` permissions and the setting; off by
 * default. Sending without asking (one login, `autoFillAndSend`) is off by
 * default too (I10). Proxy prompts and locked vaults go to the browser's own
 * dialog.
 *
 * Entries marked "only HTTP auth" count here and "not HTTP auth" ones do not
 * (BrowserService); the URL comes from the request Chrome reports (I4).
 */
import { ExtensionError, type LoginSummary } from '../shared/messages';
import type { AuthPrompt, PageRequest } from '../shared/page-messages';
import { engineStatusIfRunning, toEngine } from './engine-link';
import { loadSettings } from './store';

const PROMPT_TIMEOUT_MS = 2 * 60_000;

type Respond = (response: chrome.webRequest.BlockingResponse) => void;

interface Pending {
  id: string;
  url: string;
  realm: string;
  respond: Respond;
  timer: ReturnType<typeof setTimeout>;
  windowId: number | undefined;
}

const pending = new Map<string, Pending>();
let registered = false;

export const HTTP_AUTH_PERMISSIONS: chrome.runtime.ManifestPermission[] = [
  'webRequest',
  'webRequestAuthProvider',
];

/** Registers the listener when the permissions are there (call at start-up and when granted). */
export function registerHttpAuth(): void {
  const webRequest = chrome.webRequest as typeof chrome.webRequest | undefined;
  if (registered || !webRequest?.onAuthRequired) return;
  webRequest.onAuthRequired.addListener(
    (details, asyncCallback) => {
      void decide(details).then(
        (response) => asyncCallback?.(response),
        () => asyncCallback?.({}),
      );
    },
    { urls: ['<all_urls>'] },
    ['asyncBlocking'],
  );
  registered = true;
}

async function credentialsFor(
  entryId: string,
  url: string,
): Promise<chrome.webRequest.BlockingResponse> {
  const values = await toEngine<{ userName: string; password: string }>({
    op: 'fill_values',
    entryId,
    url,
    httpAuth: true,
  });
  return { authCredentials: { username: values.userName, password: values.password } };
}

async function decide(
  details: chrome.webRequest.OnAuthRequiredDetails,
): Promise<chrome.webRequest.BlockingResponse> {
  const settings = await loadSettings();
  if (!settings.httpAuth || details.isProxy) return {};
  if (!(await engineStatusIfRunning().catch(() => null))?.unlocked) return {};
  const logins = await toEngine<LoginSummary[]>({ op: 'logins', url: details.url, httpAuth: true });
  if (logins.length === 0) return {};
  if (logins.length === 1 && settings.autoFillAndSend) {
    return credentialsFor(logins[0]!.id, details.url);
  }
  return new Promise((resolve) => {
    const id = crypto.randomUUID();
    const request: Pending = {
      id,
      url: details.url,
      realm: details.realm ?? '',
      respond: resolve,
      timer: setTimeout(() => finish(id, {}), PROMPT_TIMEOUT_MS),
      windowId: undefined,
    };
    pending.set(id, request);
    void chrome.windows
      .create({
        url: chrome.runtime.getURL(`httpauth.html#${id}`),
        type: 'popup',
        width: 400,
        height: 460,
      })
      .then((window) => {
        request.windowId = window?.id;
      })
      .catch(() => finish(id, {}));
  });
}

function finish(id: string, response: chrome.webRequest.BlockingResponse): void {
  const request = pending.get(id);
  if (!request) return;
  pending.delete(id);
  clearTimeout(request.timer);
  request.respond(response);
  if (request.windowId !== undefined)
    void chrome.windows.remove(request.windowId).catch(() => undefined);
}

/** The user closed the window: let the browser ask instead. */
export function onWindowRemoved(windowId: number): void {
  for (const request of pending.values()) {
    if (request.windowId === windowId) {
      request.windowId = undefined;
      finish(request.id, {});
    }
  }
}

export async function handleAuth(
  request: Extract<PageRequest, { kind: `auth.${string}` }>,
): Promise<unknown> {
  const current = pending.get(request.id);
  if (!current) throw new ExtensionError('menu_expired');
  switch (request.kind) {
    case 'auth.data': {
      const unlocked = (await engineStatusIfRunning().catch(() => null))?.unlocked ?? false;
      return {
        url: current.url,
        realm: current.realm,
        state: unlocked ? 'ready' : 'locked',
        logins: unlocked
          ? await toEngine<LoginSummary[]>({ op: 'logins', url: current.url, httpAuth: true })
          : [],
      } satisfies AuthPrompt;
    }
    case 'auth.choose':
      finish(request.id, await credentialsFor(request.entryId, current.url));
      return { ok: true };
    case 'auth.cancel':
      finish(request.id, {});
      return { ok: true };
  }
}
