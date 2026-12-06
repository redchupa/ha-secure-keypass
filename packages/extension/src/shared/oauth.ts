/**
 * Home Assistant OAuth helpers for the extension (PLAN.md D6, §4.9).
 *
 * client_id  = https://<extension id>.chromiumapp.org/
 * redirect   = https://<extension id>.chromiumapp.org/cb
 * HA accepts the redirect because it shares scheme and host with client_id.
 * Firefox (M10): https://<hash of the add-on id>.extensions.allizom.org/, the
 * same way (`clientIdForRedirect`).
 * PKCE (S256) is sent on every login (supported by HA since 2026.10).
 *
 * Pure functions on top of fetch + WebCrypto so they run in the service
 * worker, in Node scripts and in tests.
 */

export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

export interface PkcePair {
  verifier: string;
  challenge: string;
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** RFC 7636: 32 random bytes → 43-character verifier, S256 challenge. */
export async function createPkcePair(): Promise<PkcePair> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

export function randomState(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(16)));
}

export function clientIdFor(extensionId: string): string {
  return `https://${extensionId}.chromiumapp.org/`;
}

export function redirectUriFor(extensionId: string): string {
  return `https://${extensionId}.chromiumapp.org/cb`;
}

/**
 * The client id for the browser's own redirect address
 * (`identity.getRedirectURL`): its origin, so the two share scheme and host.
 * Chrome: the same as `clientIdFor`; Firefox: the allizom.org address.
 */
export function clientIdForRedirect(redirectUri: string): string {
  const url = new URL(redirectUri);
  if (url.protocol !== 'https:') throw new Error('The redirect address must use https');
  return `${url.origin}/`;
}

/**
 * The host permission pattern for a Home Assistant address. Chrome keeps the
 * port (`http://host:8123/*`); Firefox's match patterns take no port, so its
 * build asks for the host on any port (M10).
 */
export function hostPermissionFor(server: string, firefox = __HASKP_FIREFOX__): string {
  const url = new URL(server);
  return firefox ? `${url.protocol}//${url.hostname}/*` : `${url.origin}/*`;
}

/** Normalises a user-entered server address to an origin (scheme://host[:port]). */
export function normaliseServerUrl(input: string): string {
  const url = new URL(input.trim());
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Server address must start with http:// or https://');
  }
  return url.origin;
}

export function buildAuthorizeUrl(
  server: string,
  clientId: string,
  redirectUri: string,
  state: string,
  challenge: string,
): string {
  const url = new URL('/auth/authorize', server);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  return url.toString();
}

/** Extracts the code from the redirect URL and checks `state` (CSRF). */
export function parseRedirect(redirectedTo: string, expectedState: string): string {
  const url = new URL(redirectedTo);
  if (url.searchParams.get('state') !== expectedState) throw new Error('OAuth state mismatch');
  const code = url.searchParams.get('code');
  if (!code)
    throw new Error(`No authorization code (${url.searchParams.get('error') ?? 'unknown'})`);
  return code;
}

export class TokenError extends Error {
  readonly status: number;
  readonly error: string;

  constructor(status: number, error: string) {
    super(`token endpoint: HTTP ${status} ${error}`);
    this.name = 'TokenError';
    this.status = status;
    this.error = error;
  }
}

/**
 * Home Assistant refusing a refresh token: it is gone (revoked in the panel
 * or the profile, logged out, expired), belongs to another client, or the
 * user was deactivated. Other answers (a proxy's 404 while Home Assistant
 * starts, 429, 5xx, no answer) do not end the sign-in.
 */
export function isRefreshRefused(error: unknown): boolean {
  if (!(error instanceof TokenError)) return false;
  if (error.status === 400)
    return error.error === 'invalid_grant' || error.error === 'invalid_request';
  return error.status === 403 && error.error === 'access_denied';
}

async function postToken(server: string, form: Record<string, string>): Promise<TokenSet> {
  const response = await fetch(new URL('/auth/token', server), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
    credentials: 'omit',
    cache: 'no-store',
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) throw new TokenError(response.status, String(body.error ?? 'unknown'));
  const tokens: TokenSet = {
    accessToken: String(body.access_token),
    expiresAt: Date.now() + Number(body.expires_in ?? 1800) * 1000,
  };
  if (typeof body.refresh_token === 'string') tokens.refreshToken = body.refresh_token;
  return tokens;
}

export function exchangeCode(
  server: string,
  clientId: string,
  code: string,
  verifier: string | undefined,
): Promise<TokenSet> {
  const form: Record<string, string> = {
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
  };
  if (verifier !== undefined) form.code_verifier = verifier;
  return postToken(server, form);
}

export function refreshAccessToken(
  server: string,
  clientId: string,
  refreshToken: string,
): Promise<TokenSet> {
  return postToken(server, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
  });
}

export async function revokeRefreshToken(server: string, refreshToken: string): Promise<void> {
  await fetch(new URL('/auth/revoke', server), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: refreshToken }).toString(),
    credentials: 'omit',
  });
}

/** Authenticates a WebSocket and runs one command; resolves to the HA version and the result. */
export function websocketProbe(
  server: string,
  accessToken: string,
  command: Record<string, unknown> = { type: 'auth/current_user' },
): Promise<{ haVersion: string; result: unknown }> {
  const wsUrl = new URL('/api/websocket', server);
  wsUrl.protocol = wsUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let haVersion = '';
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('websocket timeout'));
    }, 10_000);
    const fail = (error: Error): void => {
      clearTimeout(timer);
      ws.close();
      reject(error);
    };
    ws.onerror = () => fail(new Error('websocket error'));
    ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as Record<string, unknown>;
      if (message.type === 'auth_required') {
        ws.send(JSON.stringify({ type: 'auth', access_token: accessToken }));
      } else if (message.type === 'auth_ok') {
        haVersion = String(message.ha_version);
        ws.send(JSON.stringify({ id: 1, ...command }));
      } else if (message.type === 'auth_invalid') {
        fail(new Error('websocket auth_invalid'));
      } else if (message.type === 'result' && message.id === 1) {
        clearTimeout(timer);
        ws.close();
        if (message.success) resolve({ haVersion, result: message.result });
        else reject(new Error(`websocket command failed: ${JSON.stringify(message.error)}`));
      }
    };
  });
}
