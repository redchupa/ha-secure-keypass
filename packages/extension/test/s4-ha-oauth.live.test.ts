/**
 * Spike S4 (protocol level) against a live development Home Assistant.
 * Replays what the HA authorize page does for the extension's identity:
 * client_id/redirect_uri on <ext-id>.chromiumapp.org, PKCE S256, token
 * exchange, refresh, WebSocket auth and revocation.
 *
 *   HASKP_DEV_CREDS=<dev-credentials.json> npx vitest run packages/extension/test/s4-ha-oauth.live.test.ts
 *
 * Skipped unless HASKP_DEV_CREDS points at the dev onboarding file.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  TokenError,
  clientIdFor,
  createPkcePair,
  exchangeCode,
  redirectUriFor,
  refreshAccessToken,
  revokeRefreshToken,
  websocketProbe,
} from '../src/shared/oauth';

const credsPath = process.env.HASKP_DEV_CREDS;
const creds = credsPath
  ? (JSON.parse(readFileSync(credsPath, 'utf8')) as {
      url: string;
      username: string;
      password: string;
    })
  : undefined;
const server = (process.env.HASKP_HA_URL ?? creds?.url ?? 'http://localhost:8123').replace(
  /\/$/,
  '',
);
const EXTENSION_ID = 'onfkapiodcjnciimcdbocncnjpalhgbb';
const clientId = clientIdFor(EXTENSION_ID);
const redirectUri = redirectUriFor(EXTENSION_ID);

async function json(response: Response): Promise<Record<string, unknown>> {
  return (await response.json().catch(() => ({}))) as Record<string, unknown>;
}

/** Does what the /auth/authorize page does in the browser; returns the auth code. */
async function loginForCode(options: { challenge?: string; redirect?: string } = {}) {
  const start = await fetch(`${server}/auth/login_flow`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      handler: ['homeassistant', null],
      redirect_uri: options.redirect ?? redirectUri,
      ...(options.challenge
        ? { code_challenge: options.challenge, code_challenge_method: 'S256' }
        : {}),
    }),
  });
  const flow = await json(start);
  if (!start.ok) return { status: start.status, body: flow };
  const finish = await fetch(`${server}/auth/login_flow/${String(flow.flow_id)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: clientId,
      username: creds!.username,
      password: creds!.password,
    }),
  });
  const result = await json(finish);
  return { status: finish.status, body: result, code: String(result.result) };
}

describe.skipIf(!creds)('S4 HA OAuth for the extension identity (live dev HA)', () => {
  it('advertises PKCE S256 in the authorization server metadata', async () => {
    const meta = await json(await fetch(`${server}/.well-known/oauth-authorization-server`));
    expect(meta.code_challenge_methods_supported).toContain('S256');
  });

  it('accepts the chromiumapp.org redirect for the matching client_id', async () => {
    const { status, body } = await loginForCode();
    expect(status).toBe(200);
    expect(body.type).toBe('create_entry');
  });

  it('rejects a redirect_uri on another host', async () => {
    const { status } = await loginForCode({ redirect: 'https://evil.example.com/cb' });
    expect(status).toBe(403); // "Invalid redirect URI"
  });

  it('requires the PKCE verifier when a challenge was sent', async () => {
    const pkce = await createPkcePair();
    const missing = await loginForCode({ challenge: pkce.challenge });
    await expect(exchangeCode(server, clientId, missing.code!, undefined)).rejects.toMatchObject({
      status: 400,
    });
    const wrong = await loginForCode({ challenge: pkce.challenge });
    const other = await createPkcePair();
    await expect(
      exchangeCode(server, clientId, wrong.code!, other.verifier),
    ).rejects.toBeInstanceOf(TokenError);
  });

  it('exchanges, refreshes, authenticates a WebSocket and revokes', async () => {
    const pkce = await createPkcePair();
    const { code } = await loginForCode({ challenge: pkce.challenge });
    const tokens = await exchangeCode(server, clientId, code!, pkce.verifier);
    expect(tokens.refreshToken).toBeTruthy();
    const lifetime = (tokens.expiresAt - Date.now()) / 1000;
    expect(lifetime).toBeGreaterThan(1700);
    expect(lifetime).toBeLessThanOrEqual(1800);

    const api = await fetch(`${server}/api/`, {
      headers: { Authorization: `Bearer ${tokens.accessToken}` },
    });
    expect(api.status).toBe(200);

    // Access tokens are JWTs with second-resolution claims, so a refresh within
    // the same second may return an identical token; check that it works instead.
    const refreshed = await refreshAccessToken(server, clientId, tokens.refreshToken!);
    const again = await fetch(`${server}/api/`, {
      headers: { Authorization: `Bearer ${refreshed.accessToken}` },
    });
    expect(again.status).toBe(200);
    await expect(
      refreshAccessToken(server, 'https://other.example.com/', tokens.refreshToken!),
    ).rejects.toBeInstanceOf(TokenError);

    const probe = await websocketProbe(server, refreshed.accessToken);
    expect(probe.haVersion).toMatch(/^\d{4}\.\d+/);
    expect((probe.result as { name?: string }).name).toBeTruthy();
    console.info(`[S4] HA ${probe.haVersion}: code+PKCE → tokens → refresh → WS auth_ok`);

    await revokeRefreshToken(server, tokens.refreshToken!);
    await expect(refreshAccessToken(server, clientId, tokens.refreshToken!)).rejects.toBeInstanceOf(
      TokenError,
    );
  });
});
