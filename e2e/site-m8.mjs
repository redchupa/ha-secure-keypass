/**
 * A relying party page for the M8 passkey e2e tests, served on
 * http://localhost (a secure context in Chrome). Synthetic: no real service.
 *
 * `window.rp.create(json)` and `window.rp.get(json)` call
 * `navigator.credentials` with the options the test made (binary values as
 * base64url) and give back what a relying party's page sends to its server,
 * also as base64url, plus a few checks only the page can make (`instanceof`).
 * `window.rp.abort()` aborts the request under way. The test verifies the
 * results in Node, as the relying party's server would.
 */
import { createServer } from 'node:http';

const SCRIPT = `
const fromB64u = (text) => {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
};
const toB64u = (buffer) => {
  if (buffer === null) return null;
  let text = '';
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte);
  return btoa(text).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
};
const descriptors = (list) => (list || []).map((item) => ({ ...item, id: fromB64u(item.id) }));
let controller = null;

window.rp = {
  async create(json) {
    controller = new AbortController();
    const publicKey = {
      ...json,
      challenge: fromB64u(json.challenge),
      user: { ...json.user, id: fromB64u(json.user.id) },
      excludeCredentials: descriptors(json.excludeCredentials),
    };
    try {
      const credential = await navigator.credentials.create({ publicKey, signal: controller.signal });
      const response = credential.response;
      return {
        ok: true,
        isCredential: credential instanceof PublicKeyCredential,
        isAttestation: response instanceof AuthenticatorAttestationResponse,
        id: credential.id,
        rawId: toB64u(credential.rawId),
        type: credential.type,
        authenticatorAttachment: credential.authenticatorAttachment,
        clientDataJSON: toB64u(response.clientDataJSON),
        attestationObject: toB64u(response.attestationObject),
        authenticatorData: toB64u(response.getAuthenticatorData()),
        publicKey: toB64u(response.getPublicKey()),
        publicKeyAlgorithm: response.getPublicKeyAlgorithm(),
        transports: response.getTransports(),
        extensions: credential.getClientExtensionResults(),
        json: JSON.parse(JSON.stringify(credential)),
      };
    } catch (error) {
      return { ok: false, name: error.name };
    }
  },

  async get(json) {
    controller = new AbortController();
    const publicKey = {
      ...json,
      challenge: fromB64u(json.challenge),
      allowCredentials: descriptors(json.allowCredentials),
    };
    try {
      const credential = await navigator.credentials.get({ publicKey, signal: controller.signal });
      const response = credential.response;
      return {
        ok: true,
        isCredential: credential instanceof PublicKeyCredential,
        isAssertion: response instanceof AuthenticatorAssertionResponse,
        id: credential.id,
        rawId: toB64u(credential.rawId),
        authenticatorAttachment: credential.authenticatorAttachment,
        clientDataJSON: toB64u(response.clientDataJSON),
        authenticatorData: toB64u(response.authenticatorData),
        signature: toB64u(response.signature),
        userHandle: toB64u(response.userHandle),
      };
    } catch (error) {
      return { ok: false, name: error.name };
    }
  },

  abort() {
    controller?.abort();
  },

  async capabilities() {
    return {
      platform: await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(),
      conditional: await PublicKeyCredential.isConditionalMediationAvailable(),
    };
  },
};
`;

const PAGE = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Example relying party</title></head>
  <body><h1>Example relying party</h1><script>${SCRIPT}</script></body>
</html>`;

/** Serves the page on 127.0.0.1; the browser opens it as http://localhost:<port>. */
export function startRelyingParty() {
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/') {
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
      });
      response.end(PAGE);
      return;
    }
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('not found');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        origin: `http://localhost:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
