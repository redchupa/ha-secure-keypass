/**
 * Home Assistant sign-in for the extension (PLAN.md D6, §4.9, spike S4).
 *
 * - OAuth authorization code flow with PKCE through
 *   chrome.identity.launchWebAuthFlow; access tokens (30 min) are refreshed.
 * - Fallback: a pasted long-lived access token.
 * - After signing in, the browser registers itself as a device
 *   (POST /api/ha_secure_keypass/devices) so the panel can list and revoke it.
 */
import {
  buildAuthorizeUrl,
  clientIdForRedirect,
  createPkcePair,
  hostPermissionFor,
  exchangeCode,
  isRefreshRefused,
  parseRedirect,
  randomState,
  refreshAccessToken,
  revokeRefreshToken,
  websocketProbe,
} from '../shared/oauth';
import { ExtensionError, type AuthGrant } from '../shared/messages';
import { defaultDeviceName } from '../shared/settings';
import { clearAuth, loadAuth, loadSettings, saveAuth, type StoredAuth } from './store';

const REFRESH_MARGIN_MS = 60_000;
const API = '/api/ha_secure_keypass';
const NEVER = Number.MAX_SAFE_INTEGER;

let refreshing: Promise<StoredAuth> | undefined;

export async function hasHostPermission(server: string): Promise<boolean> {
  return chrome.permissions.contains({ origins: [hostPermissionFor(server)] });
}

async function serversFor(auth: StoredAuth): Promise<string[]> {
  const { servers } = await loadSettings();
  return servers.length > 0 ? servers : [auth.server];
}

function version(): string {
  return chrome.runtime.getManifest().version;
}

async function apiFetch(
  server: string,
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return fetch(new URL(path, server), {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      Authorization: `Bearer ${token}`,
      'X-HASKP-Client': 'extension',
      'X-HASKP-Client-Version': version(),
    },
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });
}

/** Compares dotted versions numerically (`0.10.0` > `0.9.2`). */
export function versionAtLeast(version: string, minimum: string): boolean {
  const parts = (text: string) => text.split(/[.+-]/).map((part) => Number.parseInt(part, 10) || 0);
  const a = parts(version);
  const b = parts(minimum);
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return true;
}

/**
 * Checks that the integration is installed, speaks API version 1 and accepts
 * this extension version (PARITY J: integration ↔ extension compatibility).
 */
async function checkIntegration(server: string, token: string): Promise<void> {
  let response: Response;
  try {
    response = await apiFetch(server, token, `${API}/info`);
  } catch {
    throw new ExtensionError('offline');
  }
  if (response.status === 401) throw new ExtensionError('invalid_token');
  if (response.status === 404) throw new ExtensionError('integration_missing');
  if (!response.ok)
    throw new ExtensionError(response.status === 503 ? 'integration_missing' : 'generic');
  const info = (await response.json().catch(() => ({}))) as {
    api_version?: unknown;
    min_client_version?: unknown;
  };
  if (info.api_version !== 1) throw new ExtensionError('unsupported_api_version');
  if (
    typeof info.min_client_version === 'string' &&
    !versionAtLeast(version(), info.min_client_version)
  ) {
    throw new ExtensionError('extension_outdated');
  }
}

/** Registers (or renames) this browser; returns the device id. */
export async function registerDevice(auth: StoredAuth, name: string): Promise<string> {
  const grant = await freshGrant(false);
  let lastError: unknown = new ExtensionError('offline');
  for (const server of grant.servers) {
    try {
      const response = await apiFetch(server, grant.accessToken, `${API}/devices`, {
        method: 'POST',
        headers: { 'X-HASKP-Device-Name': encodeURIComponent(name || defaultDeviceName()) },
      });
      if (response.status === 404) throw new ExtensionError('integration_missing');
      if (!response.ok) throw new ExtensionError('device_registration_failed');
      const device = (await response.json()) as { device_id?: unknown };
      if (typeof device.device_id !== 'string' || !/^[0-9a-f]{32}$/.test(device.device_id)) {
        throw new ExtensionError('device_registration_failed');
      }
      const latest = (await loadAuth()) ?? auth;
      await saveAuth({ ...latest, deviceId: device.device_id });
      return device.device_id;
    } catch (error) {
      lastError = error;
      if (error instanceof ExtensionError && error.code !== 'offline') throw error;
    }
  }
  throw lastError;
}

async function lookUpUserName(auth: StoredAuth): Promise<void> {
  try {
    const { result } = await websocketProbe(auth.server, auth.tokens.accessToken, {
      type: 'auth/current_user',
    });
    const name = (result as { name?: unknown } | null)?.name;
    const latest = (await loadAuth()) ?? auth;
    await saveAuth({ ...latest, userName: typeof name === 'string' ? name.slice(0, 100) : null });
  } catch {
    // Only used for display.
  }
}

async function finishSignIn(auth: StoredAuth): Promise<StoredAuth> {
  try {
    await checkIntegration(auth.server, auth.tokens.accessToken);
  } catch (error) {
    // Do not leave a fresh, unused refresh token behind on Home Assistant.
    if (auth.kind === 'oauth' && auth.tokens.refreshToken) {
      await revokeRefreshToken(auth.server, auth.tokens.refreshToken).catch(() => undefined);
    }
    throw error;
  }
  await saveAuth(auth);
  const { deviceName } = await loadSettings();
  await registerDevice(auth, deviceName);
  await lookUpUserName((await loadAuth()) ?? auth);
  return (await loadAuth()) ?? auth;
}

/** OAuth login (must follow a user action in an extension page). */
export async function login(server: string): Promise<StoredAuth> {
  const { servers } = await loadSettings();
  if (!servers.includes(server)) throw new ExtensionError('unknown_server');
  if (!(await hasHostPermission(server))) throw new ExtensionError('permission_needed');
  // Chrome: https://<id>.chromiumapp.org/, Firefox: https://<hash>.extensions.allizom.org/.
  const redirectUri = chrome.identity.getRedirectURL('cb');
  const clientId = clientIdForRedirect(redirectUri);
  const pkce = await createPkcePair();
  const state = randomState();
  let redirected: string | undefined;
  try {
    redirected = await chrome.identity.launchWebAuthFlow({
      url: buildAuthorizeUrl(server, clientId, redirectUri, state, pkce.challenge),
      interactive: true,
    });
  } catch {
    throw new ExtensionError('login_cancelled');
  }
  if (!redirected) throw new ExtensionError('login_cancelled');
  let tokens;
  try {
    const code = parseRedirect(redirected, state);
    tokens = await exchangeCode(server, clientId, code, pkce.verifier);
  } catch {
    throw new ExtensionError('login_failed');
  }
  return finishSignIn({ server, clientId, kind: 'oauth', tokens, deviceId: null, userName: null });
}

/** Fallback: a long-lived access token created in the Home Assistant profile. */
export async function pasteToken(server: string, token: string): Promise<StoredAuth> {
  const { servers } = await loadSettings();
  if (!servers.includes(server)) throw new ExtensionError('unknown_server');
  if (!(await hasHostPermission(server))) throw new ExtensionError('permission_needed');
  const accessToken = token.trim();
  return finishSignIn({
    server,
    clientId: '',
    kind: 'token',
    tokens: { accessToken, expiresAt: NEVER },
    deviceId: null,
    userName: null,
  });
}

async function refresh(auth: StoredAuth): Promise<StoredAuth> {
  const refreshToken = auth.tokens.refreshToken;
  if (!refreshToken) throw new ExtensionError('not_logged_in');
  for (const server of await serversFor(auth)) {
    try {
      const next = await refreshAccessToken(server, auth.clientId, refreshToken);
      const latest = (await loadAuth()) ?? auth;
      const updated: StoredAuth = { ...latest, tokens: { ...next, refreshToken } };
      await saveAuth(updated);
      return updated;
    } catch (error) {
      if (isRefreshRefused(error)) {
        // The refresh token is gone (logged out elsewhere, revoked in the
        // panel, expired). Signing out locks the vault too (background/index.ts).
        await clearAuth();
        throw new ExtensionError('not_logged_in');
      }
      // Unreachable address, server error or a proxy's answer: try the next address.
    }
  }
  // Home Assistant is unreachable; the engine falls back to its cache.
  return auth;
}

/** Access token for the engine; refreshed when close to expiry or when forced. */
export async function freshGrant(force: boolean): Promise<AuthGrant> {
  let auth = await loadAuth();
  if (!auth) throw new ExtensionError('not_logged_in');
  const stale = auth.tokens.expiresAt - Date.now() < REFRESH_MARGIN_MS;
  if (auth.kind === 'oauth' && (force || stale)) {
    refreshing ??= refresh(auth).finally(() => {
      refreshing = undefined;
    });
    auth = await refreshing;
  }
  return {
    servers: await serversFor(auth),
    accessToken: auth.tokens.accessToken,
    deviceId: auth.deviceId,
  };
}

/** Signs out: revokes the token on Home Assistant (best effort) and forgets it. */
export async function logout(): Promise<void> {
  const auth = await loadAuth();
  if (!auth) return;
  try {
    if (auth.kind === 'oauth' && auth.tokens.refreshToken) {
      await revokeRefreshToken(auth.server, auth.tokens.refreshToken);
    } else if (auth.kind === 'token' && auth.deviceId) {
      // A pasted token is revoked by deleting this device (and with it the token).
      await websocketProbe(auth.server, auth.tokens.accessToken, {
        type: 'ha_secure_keypass/devices/revoke',
        device_id: auth.deviceId,
      });
    }
  } catch {
    // Offline: the token stays valid on Home Assistant until revoked in the panel.
  }
  await clearAuth();
}
