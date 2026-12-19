/**
 * Chrome Web Store upload through the store's API (v2). The Developer
 * Dashboard cannot be driven by any extension (Chrome blocks them on store
 * pages), so a release goes up this way instead:
 *
 *   node scripts/cws-publish.mjs auth           one-time consent; saves a refresh token
 *   node scripts/cws-publish.mjs status         the published and the submitted revision
 *   node scripts/cws-publish.mjs upload <zip>   upload the package, then submit it for review
 *
 * The zip is the store build from `make-release.mjs`,
 * `dist/release/ha-secure-keypass-extension-<version>-chrome-web-store.zip`;
 * its manifest version must be higher than the store's. The store listing and
 * the reviewer's test instructions are not part of the API: they stay as they
 * were last saved in the dashboard.
 *
 * Credentials never enter the repository. They live in `HASKP_CWS_DIR`
 * (default `~/.haskp-cws`):
 *
 * - `client.json` — the OAuth client ("Desktop app") downloaded from the
 *   Google Cloud project that has the Chrome Web Store API enabled
 * - `config.json` — `{ "publisherId": "…", "itemId": "…" }`
 * - `token.json` — written by `auth`
 *
 * Nothing here prints a token or the client secret. Requests go one at a
 * time, and status polling waits `POLL_INTERVAL_MS` between requests
 * (AGENTS.md: keep these limits or stricter).
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const SCOPE = 'https://www.googleapis.com/auth/chromewebstore';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://chromewebstore.googleapis.com';
/** Wait between status requests while the store processes an upload. */
const POLL_INTERVAL_MS = 10_000;
/** Give up after this many status requests (five minutes). */
const POLL_LIMIT = 30;
/** How long `auth` waits for the browser to come back with the answer. */
const CONSENT_TIMEOUT_MS = 10 * 60_000;

const DIR = resolve(process.env.HASKP_CWS_DIR || join(homedir(), '.haskp-cws'));
const FILES = {
  client: join(DIR, 'client.json'),
  config: join(DIR, 'config.json'),
  token: join(DIR, 'token.json'),
};

function fail(message) {
  console.error(message);
  process.exit(1);
}

function readJson(path, what) {
  if (!existsSync(path)) fail(`${what} is missing: ${path}`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

function oauthClient() {
  const file = readJson(FILES.client, 'The OAuth client file');
  const client = file.installed ?? file.web;
  if (!client?.client_id || !client?.client_secret)
    fail(`${FILES.client} is not an OAuth client file`);
  return { id: client.client_id, secret: client.client_secret };
}

/** `publishers/<publisher id>/items/<item id>`, the name every API path uses. */
function itemName() {
  const { publisherId, itemId } = readJson(FILES.config, 'The store config');
  if (!/^[0-9a-f-]{36}$/.test(publisherId ?? '') || !/^[a-p]{32}$/.test(itemId ?? '')) {
    fail(`${FILES.config} needs "publisherId" (a UUID) and "itemId" (32 letters a–p)`);
  }
  return `publishers/${publisherId}/items/${itemId}`;
}

async function postForm(url, form) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    fail(
      `${url} answered ${response.status}: ${body.error ?? ''} ${body.error_description ?? ''}`.trim(),
    );
  }
  return body;
}

async function accessToken() {
  const { id, secret } = oauthClient();
  const { refresh_token } = readJson(FILES.token, 'The token (run `auth` first)');
  const body = await postForm(TOKEN_URL, {
    client_id: id,
    client_secret: secret,
    refresh_token,
    grant_type: 'refresh_token',
  });
  return body.access_token;
}

async function api(method, path, token, body, headers = {}) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...headers },
    body,
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text.slice(0, 500) };
  }
  if (!response.ok)
    fail(`${method} ${path} answered ${response.status}: ${JSON.stringify(json.error ?? json)}`);
  return json;
}

function describe(status) {
  const revision = (r) =>
    r
      ? `${r.state} ${(r.distributionChannels ?? [])
          .map(
            (c) =>
              c.crxVersion +
              (c.deployPercentage != null && c.deployPercentage !== 100
                ? ` (${c.deployPercentage}%)`
                : ''),
          )
          .join(', ')}`.trim()
      : '-';
  return [
    `published: ${revision(status.publishedItemRevisionStatus)}`,
    `submitted: ${revision(status.submittedItemRevisionStatus)}`,
    `last upload: ${status.lastAsyncUploadState ?? '-'}`,
    ...(status.takenDown ? ['TAKEN DOWN'] : []),
    ...(status.warned ? ['WARNED'] : []),
  ].join(' | ');
}

/** Loopback OAuth with PKCE (RFC 8252): the browser comes back to 127.0.0.1. */
async function auth() {
  const { id, secret } = oauthClient();
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(16).toString('base64url');
  const server = createServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const redirectUri = `http://127.0.0.1:${server.address().port}`;
  const consent = new URL(AUTH_URL);
  consent.search = new URLSearchParams({
    client_id: id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  }).toString();
  const code = await new Promise((done, failed) => {
    const timer = setTimeout(
      () => failed(new Error('No answer from the browser in ten minutes')),
      CONSENT_TIMEOUT_MS,
    );
    server.on('request', (request, response) => {
      const url = new URL(request.url, redirectUri);
      if (url.pathname !== '/' || url.searchParams.get('state') !== state) {
        response.writeHead(404).end();
        return;
      }
      const error = url.searchParams.get('error');
      response.writeHead(error ? 400 : 200, { 'content-type': 'text/plain; charset=utf-8' });
      response.end(error ? `Not authorized: ${error}` : 'Done. You can close this tab.');
      clearTimeout(timer);
      if (error) failed(new Error(`Not authorized: ${error}`));
      else done(url.searchParams.get('code'));
    });
    console.log(`Open: ${consent}`);
  }).finally(() => server.close());
  const tokens = await postForm(TOKEN_URL, {
    client_id: id,
    client_secret: secret,
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    grant_type: 'authorization_code',
  });
  if (!tokens.refresh_token) fail('Google sent no refresh token; run `auth` again');
  mkdirSync(DIR, { recursive: true });
  writeFileSync(
    FILES.token,
    `${JSON.stringify({ refresh_token: tokens.refresh_token, scope: tokens.scope, created: new Date().toISOString() }, null, 2)}\n`,
    { mode: 0o600 },
  );
  console.log(`Saved the refresh token to ${FILES.token} (scope: ${tokens.scope}).`);
}

async function status() {
  const token = await accessToken();
  console.log(describe(await api('GET', `/v2/${itemName()}:fetchStatus`, token)));
}

async function upload(zipPath) {
  if (!zipPath) fail('Usage: node scripts/cws-publish.mjs upload <zip>');
  const version = /-(\d+\.\d+\.\d+)-chrome-web-store\.zip$/.exec(basename(zipPath))?.[1];
  if (!version)
    fail('Expected the store build: ha-secure-keypass-extension-<version>-chrome-web-store.zip');
  const zip = readFileSync(zipPath);
  const name = itemName();
  const token = await accessToken();
  const before = await api('GET', `/v2/${name}:fetchStatus`, token);
  console.log(`Before: ${describe(before)}`);
  if (before.submittedItemRevisionStatus?.state === 'PENDING_REVIEW') {
    fail('A submission is already in review; it has to finish or be cancelled first.');
  }
  const sha256 = createHash('sha256').update(zip).digest('hex');
  console.log(`Uploading ${basename(zipPath)} (${zip.length} bytes, sha256 ${sha256})`);
  const uploaded = await api('POST', `/upload/v2/${name}:upload`, token, zip, {
    'content-type': 'application/zip',
  });
  let state = uploaded.uploadState;
  for (let polls = 0; state === 'IN_PROGRESS' && polls < POLL_LIMIT; polls += 1) {
    await sleep(POLL_INTERVAL_MS);
    state = (await api('GET', `/v2/${name}:fetchStatus`, token)).lastAsyncUploadState;
  }
  if (state !== 'SUCCEEDED') fail(`The upload did not succeed: ${state}`);
  if (uploaded.crxVersion && uploaded.crxVersion !== version) {
    fail(
      `The store read version ${uploaded.crxVersion} from the package, not ${version}; nothing was submitted.`,
    );
  }
  console.log(`Uploaded version ${uploaded.crxVersion ?? version}.`);
  const published = await api('POST', `/v2/${name}:publish`, token, '{}', {
    'content-type': 'application/json',
  });
  console.log(`Submitted: ${published.state}`);
  for (const warning of published.warningInfo?.warnings ?? []) {
    console.log(`Warning: ${warning.reason}: ${warning.description}`);
  }
  console.log(`After: ${describe(await api('GET', `/v2/${name}:fetchStatus`, token))}`);
}

const [command, argument] = process.argv.slice(2);
const commands = { auth, status, upload: () => upload(argument) };
if (!commands[command]) fail('Usage: node scripts/cws-publish.mjs auth | status | upload <zip>');
await commands[command]().catch((error) => fail(error.message));
