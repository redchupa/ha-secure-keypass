import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildAuthorizeUrl,
  clientIdFor,
  createPkcePair,
  normaliseServerUrl,
  parseRedirect,
  redirectUriFor,
} from '../src/shared/oauth';

describe('extension OAuth helpers', () => {
  it('creates RFC 7636 S256 pairs', async () => {
    const { verifier, challenge } = await createPkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const expected = createHash('sha256').update(verifier).digest('base64url');
    expect(challenge).toBe(expected);
  });

  it('uses the chromiumapp.org identity for client_id and redirect_uri', () => {
    const id = 'onfkapiodcjnciimcdbocncnjpalhgbb';
    expect(clientIdFor(id)).toBe(`https://${id}.chromiumapp.org/`);
    expect(new URL(redirectUriFor(id)).host).toBe(new URL(clientIdFor(id)).host);
  });

  it('builds the authorize URL with PKCE and state', () => {
    const url = new URL(
      buildAuthorizeUrl(
        'http://ha.example:8123',
        'https://x.chromiumapp.org/',
        'https://x.chromiumapp.org/cb',
        's1',
        'c1',
      ),
    );
    expect(url.pathname).toBe('/auth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'https://x.chromiumapp.org/',
      redirect_uri: 'https://x.chromiumapp.org/cb',
      state: 's1',
      code_challenge: 'c1',
      code_challenge_method: 'S256',
    });
  });

  it('rejects a redirect with the wrong state', () => {
    expect(() => parseRedirect('https://x.chromiumapp.org/cb?code=abc&state=bad', 'good')).toThrow(
      'state mismatch',
    );
    expect(parseRedirect('https://x.chromiumapp.org/cb?code=abc&state=good', 'good')).toBe('abc');
  });

  it('normalises server addresses to origins and refuses other schemes', () => {
    expect(normaliseServerUrl(' https://ha.example.com/lovelace/0 ')).toBe(
      'https://ha.example.com',
    );
    expect(normaliseServerUrl('http://homeassistant.local:8123')).toBe(
      'http://homeassistant.local:8123',
    );
    expect(() => normaliseServerUrl('javascript:alert(1)')).toThrow();
  });
});
