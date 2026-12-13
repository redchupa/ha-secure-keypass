/**
 * Passkeys e2e (M8 acceptance, PLAN.md §6 M8): the real extension (TEST
 * build with page integration for http://localhost) answering a relying
 * party page on http://localhost, which Chrome treats as a secure context,
 * with the "allow localhost" setting on. One fake Home Assistant holds the
 * vaults.
 *
 * The relying party's checks run here in Node, independent of the
 * extension's code (WebAuthn §7.1, §7.2): its own CBOR reader, the COSE key
 * as a JWK, the signature with node:crypto.
 *
 * - register and sign in with ES256, RS256 and EdDSA (when this Chromium has
 *   Ed25519 in WebCrypto)
 * - an excluded passkey gives InvalidStateError once the user is told; the
 *   same user again replaces that entry's key
 * - cancel or close the window: NotAllowedError; the page aborts:
 *   AbortError and the window closes
 * - "Use another device", nothing for the page in the vault, and the site
 *   rule "ignore passkeys" leave the request to the browser (a CDP virtual
 *   authenticator answers), with no window
 * - a locked vault is unlocked in the window
 * - KeePassXC: an entry KeePassXC wrote (`keepassxc-cli import`) signs in
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, randomBytes, verify } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';
import { PEM_BEGIN, PEM_END } from '../packages/core/src/passkeys/keys';
import { expectAccessible } from './a11y';
import { EXTENSION_CHANNEL } from './browser-channel';
import { FakeHomeAssistant, PANEL_TOKEN, TEST_USER } from './fake-ha.mjs';
import { startRelyingParty } from './site-m8.mjs';
import { submitSignIn } from './sign-in';

const REPO = resolve(import.meta.dirname, '..');
const EXTENSION_DIR = resolve(REPO, 'packages', 'extension');
const BUILD_DIR = resolve(EXTENSION_DIR, 'dist-e2e-m8');
const EXTENSION_ID = 'onfkapiodcjnciimcdbocncnjpalhgbb';
const MASTER = 'violet tractor quietly sings 7 tunes';
const KPXC_MASTER = 'copper lantern gently glows 3 nights';
const RP_ID = 'localhost';

const ES256 = -7;
const EDDSA = -8;
const RS256 = -257;

kdbxweb.CryptoEngine.setArgon2Impl(
  async (password, salt, memory, iterations, length, parallelism, type) => {
    const options = {
      password: new Uint8Array(password),
      salt: new Uint8Array(salt),
      memorySize: memory,
      iterations,
      hashLength: length,
      parallelism,
      outputType: 'binary' as const,
    };
    const hash =
      type === kdbxweb.CryptoEngine.Argon2TypeArgon2id
        ? await argon2id(options)
        : await argon2d(options);
    return hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength) as ArrayBuffer;
  },
);

test.describe.configure({ mode: 'serial' });

let fake: FakeHomeAssistant;
let rp: { origin: string; close(): Promise<void> };
let context: BrowserContext;
let profile: string;
let options: Page;
let page: Page;
let vaultId = '';
/** Consent windows opened so far. */
let windowsOpened = 0;

const extensionUrl = (path: string) => `chrome-extension://${EXTENSION_ID}/${path}`;

// ------------------------------------------------------- relying party side

const b64u = (value: string) => Buffer.from(value, 'base64url');
const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest();
const newChallenge = () => randomBytes(32).toString('base64url');
const userId = (name: string) => Buffer.from(name).toString('base64url');

type Cbor = number | string | Buffer | Cbor[] | Map<Cbor, Cbor>;

/** The CBOR WebAuthn sends: integers, byte and text strings, arrays, maps. */
function readCbor(bytes: Buffer, offset = 0): [Cbor, number] {
  const head = bytes[offset]!;
  const major = head >> 5;
  const info = head & 0x1f;
  let next = offset + 1;
  let length: number;
  if (info < 24) length = info;
  else if (info === 24) [length, next] = [bytes[next]!, next + 1];
  else if (info === 25) [length, next] = [bytes.readUInt16BE(next), next + 2];
  else if (info === 26) [length, next] = [bytes.readUInt32BE(next), next + 4];
  else throw new Error(`CBOR head 0x${head.toString(16)}`);
  switch (major) {
    case 0:
      return [length, next];
    case 1:
      return [-1 - length, next];
    case 2:
      return [bytes.subarray(next, next + length), next + length];
    case 3:
      return [bytes.subarray(next, next + length).toString('utf8'), next + length];
    case 4: {
      const items: Cbor[] = [];
      for (let index = 0; index < length; index++) {
        const [item, after] = readCbor(bytes, next);
        items.push(item);
        next = after;
      }
      return [items, next];
    }
    case 5: {
      const map = new Map<Cbor, Cbor>();
      for (let index = 0; index < length; index++) {
        const [key, afterKey] = readCbor(bytes, next);
        const [value, afterValue] = readCbor(bytes, afterKey);
        map.set(key, value);
        next = afterValue;
      }
      return [map, next];
    }
    default:
      throw new Error(`CBOR major type ${major}`);
  }
}

interface AuthData {
  rpIdHash: Buffer;
  flags: number;
  signCount: number;
  credentialId?: Buffer;
  cose?: Map<Cbor, Cbor>;
  trailing?: number;
}

function parseAuthData(data: Buffer): AuthData {
  const parsed: AuthData = {
    rpIdHash: data.subarray(0, 32),
    flags: data[32]!,
    signCount: data.readUInt32BE(33),
  };
  if (!(parsed.flags & 0x40)) return parsed;
  const idLength = data.readUInt16BE(53);
  parsed.credentialId = data.subarray(55, 55 + idLength);
  const [cose, end] = readCbor(data, 55 + idLength);
  parsed.cose = cose as Map<Cbor, Cbor>;
  parsed.trailing = data.length - end;
  return parsed;
}

/** A COSE public key (RFC 9053) as a JWK. */
function jwkOf(cose: Map<Cbor, Cbor>): Record<string, string> {
  const part = (label: number) => (cose.get(label) as Buffer).toString('base64url');
  switch (cose.get(1)) {
    case 2:
      expect([cose.get(3), cose.get(-1)]).toEqual([ES256, 1]);
      return { kty: 'EC', crv: 'P-256', x: part(-2), y: part(-3) };
    case 3:
      expect(cose.get(3)).toBe(RS256);
      return { kty: 'RSA', n: part(-1), e: part(-2) };
    case 1:
      expect([cose.get(3), cose.get(-1)]).toEqual([EDDSA, 6]);
      return { kty: 'OKP', crv: 'Ed25519', x: part(-2) };
    default:
      throw new Error(`COSE key type ${String(cose.get(1))}`);
  }
}

interface Created {
  ok: true;
  isCredential: boolean;
  isAttestation: boolean;
  id: string;
  rawId: string;
  type: string;
  authenticatorAttachment: string | null;
  clientDataJSON: string;
  attestationObject: string;
  authenticatorData: string;
  publicKey: string;
  publicKeyAlgorithm: number;
  transports: string[];
  extensions: Record<string, unknown>;
  json: { id: string; response: { attestationObject: string } };
}

interface Asserted {
  ok: true;
  isCredential: boolean;
  isAssertion: boolean;
  id: string;
  rawId: string;
  authenticatorAttachment: string | null;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
  userHandle: string | null;
}

type Failed = { ok: false; name: string };

/** A credential the relying party keeps after a registration. */
interface Stored {
  id: string;
  jwk: Record<string, string>;
  alg: number;
  userHandle: string;
}

/** Registration checks of a relying party's server (WebAuthn §7.1). */
function verifyRegistration(
  result: Created | Failed,
  expected: { challenge: string; alg: number; userHandle: string },
): Stored {
  if (!result.ok) throw new Error(`create() failed: ${result.name}`);
  expect(result.isCredential && result.isAttestation).toBe(true);
  expect(result.type).toBe('public-key');
  expect(result.id).toBe(result.rawId);
  const clientData = JSON.parse(b64u(result.clientDataJSON).toString('utf8'));
  expect(clientData).toMatchObject({
    type: 'webauthn.create',
    challenge: expected.challenge,
    origin: rp.origin,
  });
  expect(clientData.crossOrigin ?? false).toBe(false);
  const attestation = readCbor(b64u(result.attestationObject))[0] as Map<Cbor, Cbor>;
  expect(attestation.get('fmt')).toBe('none');
  expect((attestation.get('attStmt') as Map<Cbor, Cbor>).size).toBe(0);
  const authData = attestation.get('authData') as Buffer;
  expect(authData.toString('base64url')).toBe(result.authenticatorData);
  const parsed = parseAuthData(authData);
  expect(parsed.rpIdHash.equals(sha256(RP_ID))).toBe(true);
  expect(parsed.flags & 0x45).toBe(0x45); // UP, UV, AT
  expect(parsed.credentialId!.toString('base64url')).toBe(result.rawId);
  expect(parsed.trailing).toBe(0);
  const jwk = jwkOf(parsed.cose!);
  expect(result.publicKeyAlgorithm).toBe(expected.alg);
  // getPublicKey() is the same key, as SPKI.
  const spki = createPublicKey({ key: b64u(result.publicKey), format: 'der', type: 'spki' });
  expect(spki.export({ format: 'jwk' })).toEqual(jwk);
  // toJSON() matches the attributes.
  expect(result.json.id).toBe(result.id);
  expect(result.json.response.attestationObject).toBe(result.attestationObject);
  return { id: result.id, jwk, alg: expected.alg, userHandle: expected.userHandle };
}

/** Sign-in checks of a relying party's server (WebAuthn §7.2). */
function verifySignIn(result: Asserted | Failed, stored: Stored, challenge: string): AuthData {
  if (!result.ok) throw new Error(`get() failed: ${result.name}`);
  expect(result.isCredential && result.isAssertion).toBe(true);
  expect(result.id).toBe(stored.id);
  expect(result.rawId).toBe(stored.id);
  expect(result.userHandle).toBe(stored.userHandle);
  const clientDataBytes = b64u(result.clientDataJSON);
  expect(JSON.parse(clientDataBytes.toString('utf8'))).toMatchObject({
    type: 'webauthn.get',
    challenge,
    origin: rp.origin,
  });
  const authData = b64u(result.authenticatorData);
  const parsed = parseAuthData(authData);
  expect(parsed.rpIdHash.equals(sha256(RP_ID))).toBe(true);
  expect(parsed.flags & 0x05).toBe(0x05); // UP, UV
  expect(parsed.flags & 0x40).toBe(0); // no attested credential data
  const key = createPublicKey({ key: stored.jwk, format: 'jwk' });
  const signed = Buffer.concat([authData, sha256(clientDataBytes)]);
  const valid =
    stored.alg === EDDSA
      ? verify(null, signed, key, b64u(result.signature))
      : verify(
          'sha256',
          signed,
          stored.alg === ES256 ? { key, dsaEncoding: 'der' } : key,
          b64u(result.signature),
        );
  expect(valid).toBe(true);
  return parsed;
}

// ------------------------------------------------------------- page helpers

function rpCreate(json: Record<string, unknown>): Promise<Created | Failed> {
  return page.evaluate(
    (body) =>
      (window as unknown as { rp: { create(json: unknown): Promise<Created | Failed> } }).rp.create(
        body,
      ),
    json,
  );
}

function rpGet(json: Record<string, unknown>): Promise<Asserted | Failed> {
  return page.evaluate(
    (body) =>
      (window as unknown as { rp: { get(json: unknown): Promise<Asserted | Failed> } }).rp.get(
        body,
      ),
    json,
  );
}

function createOptions(user: string, alg: number, extra: Record<string, unknown> = {}) {
  return {
    rp: { id: RP_ID, name: 'Example RP' },
    user: { id: userId(user), name: `${user}@example.com`, displayName: `User ${user}` },
    challenge: newChallenge(),
    pubKeyCredParams: [{ type: 'public-key', alg }],
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    attestation: 'none',
    extensions: { credProps: true },
    timeout: 120_000,
    ...extra,
  };
}

function getOptions(allow: string[], extra: Record<string, unknown> = {}) {
  return {
    challenge: newChallenge(),
    rpId: RP_ID,
    allowCredentials: allow.map((id) => ({ type: 'public-key', id })),
    userVerification: 'required',
    timeout: 120_000,
    ...extra,
  };
}

/** The next consent window (an extension window the page cannot reach). */
function consentWindow(): Promise<Page> {
  return context.waitForEvent('page', {
    predicate: (opened) => opened.url().startsWith(extensionUrl('passkey.html')),
    timeout: 20_000,
  });
}

/**
 * Clicks a button that ends the request: the service worker closes the
 * window at once, possibly while Playwright still finishes the click.
 */
async function clickAndClose(consent: Page, selector: string): Promise<void> {
  const closed = consent.waitForEvent('close');
  await consent
    .locator(selector)
    .click()
    .catch((error: unknown) => {
      if (!consent.isClosed()) throw error;
    });
  await closed;
}

/** Asks the service worker, from an extension page (chrome.* APIs available). */
function ask<T>(message: Record<string, unknown>): Promise<T> {
  return options.evaluate(
    (body) => chrome.runtime.sendMessage({ to: 'background', ...body }),
    message,
  );
}

async function engineUnlocked(): Promise<boolean> {
  const state = await ask<{ engine: { unlocked: boolean } | null }>({ kind: 'state' });
  return state.engine?.unlocked ?? false;
}

async function setSettings(patch: Record<string, unknown>): Promise<void> {
  await options.evaluate(async (values) => {
    const { settings } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...(settings as object), ...values } });
  }, patch);
}

async function unlockInPopup(password: string, vault?: string): Promise<void> {
  const popup = await context.newPage();
  await popup.goto(extensionUrl('popup.html'));
  if (vault) await popup.locator('#vault').selectOption(vault);
  await popup.locator('#master').fill(password);
  await popup.locator('#unlock').click();
  await expect(popup.locator('#search')).toBeVisible();
  await popup.close();
}

/** A CDP virtual authenticator for the page: the browser's own passkey handling answers. */
async function addAuthenticator(target: Page) {
  const cdp = await context.newCDPSession(target);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = (await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  } as never)) as { authenticatorId: string };
  return {
    credentialIds: async () =>
      (
        (await cdp.send('WebAuthn.getCredentials', { authenticatorId })) as {
          credentials: { credentialId: string }[];
        }
      ).credentials.map((credential) =>
        Buffer.from(credential.credentialId, 'base64').toString('base64url'),
      ),
  };
}

const text = (value: unknown) =>
  typeof value === 'string'
    ? value
    : value instanceof kdbxweb.ProtectedValue
      ? value.getText()
      : '';

/** The passkey entries of the vault copy Home Assistant holds. */
async function serverPasskeys(): Promise<
  { credentialId: string; userHandle: string; group: string; tags: string[] }[]
> {
  const bytes = fake.vaultData(vaultId)!;
  const db = await kdbxweb.Kdbx.load(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(MASTER)),
  );
  return [...db.getDefaultGroup().allEntries()]
    .filter((entry) => text(entry.fields.get('KPEX_PASSKEY_RELYING_PARTY')) === RP_ID)
    .map((entry) => ({
      credentialId: text(entry.fields.get('KPEX_PASSKEY_CREDENTIAL_ID')),
      userHandle: text(entry.fields.get('KPEX_PASSKEY_USER_HANDLE')),
      group: entry.parentGroup?.name ?? '',
      tags: entry.tags,
    }));
}

async function seedVault(password: string, label: string, data?: Uint8Array): Promise<string> {
  let body = data;
  if (!body) {
    const db = kdbxweb.Kdbx.create(
      new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(password)),
      label,
    );
    db.setKdf(kdbxweb.Consts.KdfId.Argon2id);
    const params = db.header.kdfParameters!;
    params.set('M', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(1024 * 1024));
    params.set('I', kdbxweb.VarDictionary.ValueType.UInt64, kdbxweb.Int64.from(1));
    params.set('P', kdbxweb.VarDictionary.ValueType.UInt32, 1);
    body = new Uint8Array(await db.save());
  }
  const response = await fetch(`${fake.origin}/api/ha_secure_keypass/vaults`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${PANEL_TOKEN}`, 'X-HASKP-Label': label },
    body,
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { vault_id: string }).vault_id;
}

// --------------------------------------------------------------- lifecycle

test.beforeAll(async () => {
  fake = await new FakeHomeAssistant().start();
  rp = await startRelyingParty();
  const env = {
    ...process.env,
    HASKP_EXT_OUT_DIR: 'dist-e2e-m8',
    HASKP_EXT_TEST_HOSTS: 'http://127.0.0.1/*,http://localhost/*',
    HASKP_EXT_PAGE_HOSTS: 'http://localhost/*',
  };
  const vite = resolve(REPO, 'node_modules', 'vite', 'bin', 'vite.js');
  const build = (...args: string[]) =>
    execFileSync(process.execPath, [vite, 'build', ...args], {
      cwd: EXTENSION_DIR,
      env,
      stdio: 'ignore',
    });
  build();
  build('-c', 'vite.content.config.ts');
  build('-c', 'vite.passkeys.config.ts', '--mode', 'page');
  build('-c', 'vite.passkeys.config.ts', '--mode', 'relay');
  profile = mkdtempSync(join(tmpdir(), 'haskp-e2e-m8-'));
  context = await chromium.launchPersistentContext(profile, {
    channel: EXTENSION_CHANNEL,
    headless: true,
    locale: 'en-US',
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${BUILD_DIR}`, `--load-extension=${BUILD_DIR}`],
  });
  if (context.serviceWorkers().length === 0) await context.waitForEvent('serviceworker');
  context.on('page', (opened) => {
    if (opened.url().startsWith(extensionUrl('passkey.html'))) windowsOpened++;
  });
  options = await context.newPage();
  page = await context.newPage();
  if (process.env.HASKP_E2E_DEBUG) {
    for (const [name, p] of Object.entries({ page, options })) {
      p.on('console', (message) => console.log(`[${name}] ${message.type()}: ${message.text()}`));
    }
  }
  await options.goto(extensionUrl('options.html'));
});

test.afterAll(async () => {
  await context?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
  await fake?.stop().catch(() => undefined);
  await rp?.close();
  rmSync(BUILD_DIR, { recursive: true, force: true });
});

// ------------------------------------------------------------------- tests

const stored = new Map<string, Stored>();

test('setup: signed in, unlocked, passkeys on (off by default)', async () => {
  vaultId = await seedVault(MASTER, 'M8');
  await options.locator('#new-server').fill(fake.origin);
  await options.locator('#add-server').click();
  await expect(options.locator('#servers')).toContainText('Access allowed');
  const authWindow = context.waitForEvent('page');
  await options.locator('#login').click();
  const login = await authWindow;
  await login.waitForURL(/\/auth\/authorize\?/);
  await login.locator('input[name="username"]').fill(TEST_USER.username);
  await login.locator('input[name="password"]').fill(TEST_USER.password);
  await submitSignIn(login);
  await expect(options.locator('#signed-in')).toHaveText(`Signed in as ${TEST_USER.name}.`);
  await expect(options.locator('#pages-state')).toHaveText('On');
  await unlockInPopup(MASTER);

  // Off by default (I10): the page keeps the browser's own passkeys.
  await expect(options.locator('#opt-passkeys')).not.toBeChecked();
  await expect(options.locator('#opt-passkeysAllowLocalhost')).toBeDisabled();
  const registered = () =>
    options.evaluate(async () =>
      (await chrome.scripting.getRegisteredContentScripts()).map((script) => script.id).sort(),
    );
  expect(await registered()).not.toContain('haskp-passkeys-page');

  await options.locator('#opt-passkeys').check();
  await expect(options.locator('#opt-passkeysAllowLocalhost')).toBeEnabled();
  await options.locator('#opt-passkeysAllowLocalhost').check();
  await expect(options.locator('#opt-passkeysFallback')).toBeChecked();
  await expect
    .poll(registered)
    .toEqual(expect.arrayContaining(['haskp-passkeys-page', 'haskp-passkeys-relay']));
  await expectAccessible(options, 'options page, passkeys');

  await page.goto(rp.origin);
  expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
  // The extension answers here: a platform authenticator is "available".
  expect(
    await page.evaluate(() =>
      (window as unknown as { rp: { capabilities(): Promise<unknown> } }).rp.capabilities(),
    ),
  ).toEqual({ platform: true, conditional: false });
});

test('register and sign in with ES256, RS256 and EdDSA; the relying party verifies both', async () => {
  const eddsa = await options.evaluate(() =>
    crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign']).then(
      () => true,
      () => false,
    ),
  );
  const algorithms = eddsa ? [ES256, RS256, EDDSA] : [ES256, RS256];
  for (const [index, alg] of algorithms.entries()) {
    const user = `alg${-alg}`;
    const request = createOptions(user, alg);
    const opened = consentWindow();
    const result = rpCreate(request);
    const consent = await opened;
    await expect(consent.locator('#passkey-site')).toHaveText(new URL(rp.origin).host);
    await expect(consent.locator('#passkey-user')).toHaveText(`${user}@example.com`);
    await expect(consent.locator('#passkey-new')).toBeChecked();
    if (index === 0) {
      // A radio keeps its own size (the shared input style once stretched it
      // across the window — found in real Chrome).
      const radio = await consent.locator('#passkey-new').evaluate((input) => ({
        width: input.getBoundingClientRect().width,
        label: input.closest('label')?.getBoundingClientRect().height ?? 0,
      }));
      expect(radio.width).toBeLessThanOrEqual(24);
      expect(radio.label).toBeLessThanOrEqual(30);
      await expectAccessible(consent, 'passkey window, save');
    }
    await consent.locator('#passkey-save').click();
    const created = await result;
    const credential = verifyRegistration(created, {
      challenge: request.challenge,
      alg,
      userHandle: request.user.id,
    });
    if (created.ok) {
      expect(created.authenticatorAttachment).toBe('platform');
      expect(created.transports).toEqual(['internal']);
      expect(created.extensions).toEqual({ credProps: { rk: true } });
    }
    stored.set(user, credential);

    const signIn = getOptions([credential.id]);
    const openedAgain = consentWindow();
    const answer = rpGet(signIn);
    const chooser = await openedAgain;
    await expect(chooser.locator('button.candidate')).toHaveCount(1);
    await expect(chooser.locator('button.candidate')).toContainText(`${user}@example.com`);
    if (index === 0) await expectAccessible(chooser, 'passkey window, sign in');
    await chooser.locator('button.candidate').click();
    const flags = verifySignIn(await answer, credential, signIn.challenge);
    expect(flags.signCount).toBe(0);
  }

  // The vault keeps them the way KeePassXC does, uploaded to Home Assistant.
  await expect
    .poll(async () => (await serverPasskeys()).map((item) => item.credentialId).sort(), {
      timeout: 15_000,
    })
    .toEqual([...stored.values()].map((item) => item.id).sort());
  for (const item of await serverPasskeys()) {
    expect(item.group).toBe('HA Secure KeyPass');
    expect(item.tags).toContain('Passkey');
  }

  // A discoverable sign-in (no allow list) lists every passkey of the site.
  const discoverable = getOptions([]);
  const opened = consentWindow();
  const answer = rpGet(discoverable);
  const chooser = await opened;
  await expect(chooser.locator('button.candidate')).toHaveCount(stored.size);
  await chooser.locator('button.candidate', { hasText: 'alg7@example.com' }).click();
  verifySignIn(await answer, stored.get('alg7')!, discoverable.challenge);
});

test('a passkey the page excludes: InvalidStateError once the user is told', async () => {
  const known = stored.get('alg7')!;
  const opened = consentWindow();
  const result = rpCreate(
    createOptions('someone-else', ES256, {
      excludeCredentials: [{ type: 'public-key', id: known.id }],
    }),
  );
  const consent = await opened;
  await expect(consent.locator('#passkey-excluded')).toBeVisible();
  await expect(consent.locator('#passkey-save')).toHaveCount(0);
  await clickAndClose(consent, '#passkey-excluded-ok');
  expect(await result).toEqual({ ok: false, name: 'InvalidStateError' });
});

test('the same user again: the window offers to replace that entry, which then signs in with the new key', async () => {
  const before = stored.get('alg7')!;
  const request = createOptions('alg7', ES256);
  const opened = consentWindow();
  const result = rpCreate(request);
  const consent = await opened;
  await expect(consent.locator('input.replace')).toHaveCount(1);
  await consent.locator('input.replace').check();
  await expect(consent.locator('#passkey-group')).toBeDisabled();
  await consent.locator('#passkey-save').click();
  const replaced = verifyRegistration(await result, {
    challenge: request.challenge,
    alg: ES256,
    userHandle: request.user.id,
  });
  expect(replaced.id).not.toBe(before.id);
  stored.set('alg7', replaced);

  await expect
    .poll(
      async () =>
        (await serverPasskeys())
          .filter((item) => item.userHandle === request.user.id)
          .map((item) => item.credentialId),
      { timeout: 15_000 },
    )
    .toEqual([replaced.id]);

  const signIn = getOptions([replaced.id]);
  const openedAgain = consentWindow();
  const answer = rpGet(signIn);
  await (await openedAgain).locator('button.candidate').click();
  verifySignIn(await answer, replaced, signIn.challenge);
});

test('cancel or close the window: NotAllowedError', async () => {
  let opened = consentWindow();
  const created = rpCreate(createOptions('cancelled', ES256));
  await clickAndClose(await opened, '#passkey-cancel');
  expect(await created).toEqual({ ok: false, name: 'NotAllowedError' });

  opened = consentWindow();
  const signIn = rpGet(getOptions([stored.get('alg7')!.id]));
  await (await opened).close();
  expect(await signIn).toEqual({ ok: false, name: 'NotAllowedError' });
  // Nothing was saved for the cancelled request.
  const handles = (await serverPasskeys()).map((item) => item.userHandle);
  expect(handles).not.toContain(userId('cancelled'));
});

test('the page aborts: AbortError, and the window closes', async () => {
  const opened = consentWindow();
  const signIn = rpGet(getOptions([stored.get('alg7')!.id]));
  const consent = await opened;
  await expect(consent.locator('button.candidate')).toHaveCount(1);
  const closed = consent.waitForEvent('close');
  await page.evaluate(() => (window as unknown as { rp: { abort(): void } }).rp.abort());
  expect(await signIn).toEqual({ ok: false, name: 'AbortError' });
  await closed;
});

test('the browser answers: "Use another device", nothing in the vault, and a site rule', async () => {
  const authenticator = await addAuthenticator(page);

  // "Use another device": the browser's own handling (here a virtual authenticator).
  const request = createOptions('device', ES256);
  const opened = consentWindow();
  const result = rpCreate(request);
  await clickAndClose(await opened, '#passkey-fallback');
  const device = verifyRegistration(await result, {
    challenge: request.challenge,
    alg: ES256,
    userHandle: request.user.id,
  });
  expect(await authenticator.credentialIds()).toEqual([device.id]);
  expect((await serverPasskeys()).map((item) => item.credentialId)).not.toContain(device.id);

  // Nothing for this request in the open vault: no window, the browser answers.
  const windows = windowsOpened;
  const signIn = getOptions([device.id]);
  verifySignIn(await rpGet(signIn), device, signIn.challenge);
  expect(windowsOpened).toBe(windows);

  // A site rule "ignore passkeys": the browser answers even for a vault passkey's user.
  await setSettings({
    sitePreferences: [
      {
        url: `${rp.origin}/*`,
        ignore: 'passkeys',
        usernameOnly: false,
        improvedFieldDetection: false,
        allowIframes: false,
      },
    ],
  });
  const ruled = createOptions('ruled', ES256);
  const ruledDevice = verifyRegistration(await rpCreate(ruled), {
    challenge: ruled.challenge,
    alg: ES256,
    userHandle: ruled.user.id,
  });
  expect(await authenticator.credentialIds()).toContain(ruledDevice.id);
  expect(windowsOpened).toBe(windows);
  await setSettings({ sitePreferences: [] });
});

test('a locked vault: unlocked in the window, then the sign-in goes on', async () => {
  await ask({ kind: 'vault.lock' });
  await expect.poll(engineUnlocked).toBe(false);
  const credential = stored.get('alg7')!;
  const signIn = getOptions([credential.id]);
  const opened = consentWindow();
  const answer = rpGet(signIn);
  const consent = await opened;
  await expect(consent.locator('#passkey-locked')).toBeVisible();
  await expectAccessible(consent, 'passkey window, locked');
  await consent.locator('#master').fill(MASTER);
  await consent.locator('#unlock').click();
  await consent.locator('button.candidate').click();
  verifySignIn(await answer, credential, signIn.challenge);
  expect(await engineUnlocked()).toBe(true);
});

// ---------------------------------------------------------------- KeePassXC

const CLI = process.env.KEEPASSXC_CLI ?? 'keepassxc-cli';
const hasCli = spawnSync(CLI, ['--version'], { encoding: 'utf8' }).status === 0;

/** KeePassXC TestPasskeys::testGet's EC key (synthetic, from KeePassXC's own tests, GPL-3.0-or-later). */
const KPXC_KEY = [
  'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg5DX2R6I37nMSZqCp',
  'XfHlE3UeitkGGE03FqGsdfxIBoOhRANCAAQG7K80W2KRYW0ZWQOmUCrKMcSVqGnl',
  '8Ifl1LgyzQiF3eLuf+kPDukdB4NKAwnbQiSxC9Ml/xgy4VOZtx1CBOeD',
];
const KPXC_CREDENTIAL_ID = 'yrzFJ5lwcpTwYMOdXSmxF5b5cYQlqBMzbbU_d-oFLO8';

function cli([command, ...rest]: string[], stdinLines: string[]): string {
  const result = spawnSync(CLI, [command!, '-q', ...rest], {
    input: `${stdinLines.join('\n')}\n`,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`keepassxc-cli ${command} failed: ${result.stderr}`);
  return result.stdout;
}

test.describe('KeePassXC', () => {
  test.skip(
    !hasCli && process.env.HASKP_REQUIRE_KEEPASSXC !== '1',
    'keepassxc-cli is not installed',
  );

  test('an entry KeePassXC wrote signs in', async () => {
    const pem = [PEM_BEGIN, ...KPXC_KEY, PEM_END].join('\n');
    const userHandle = userId('kpxc-user');
    // The entry as KeePassXC-Browser makes it (BrowserService::addPasskeyToEntry:
    // credential id, key and user handle protected, both backup flags "1").
    const source = kdbxweb.Kdbx.create(
      new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(KPXC_MASTER)),
      'KeePassXC',
    );
    const entry = source.createEntry(source.getDefaultGroup());
    const secret = (value: string) => kdbxweb.ProtectedValue.fromString(value);
    entry.fields.set('Title', 'Example RP');
    entry.fields.set('UserName', 'kpxc@example.com');
    entry.fields.set('URL', rp.origin);
    entry.fields.set('KPEX_PASSKEY_USERNAME', 'kpxc@example.com');
    entry.fields.set('KPEX_PASSKEY_CREDENTIAL_ID', secret(KPXC_CREDENTIAL_ID));
    entry.fields.set('KPEX_PASSKEY_PRIVATE_KEY_PEM', secret(pem));
    entry.fields.set('KPEX_PASSKEY_RELYING_PARTY', RP_ID);
    entry.fields.set('KPEX_PASSKEY_USER_HANDLE', secret(userHandle));
    entry.fields.set('KPEX_PASSKEY_FLAG_BE', '1');
    entry.fields.set('KPEX_PASSKEY_FLAG_BS', '1');
    entry.tags = ['Passkey'];

    const dir = mkdtempSync(join(tmpdir(), 'haskp-e2e-m8-kpxc-'));
    let kdbx: Buffer;
    try {
      const xml = join(dir, 'source.xml');
      const file = join(dir, 'keepassxc.kdbx');
      writeFileSync(xml, await source.saveXml(true));
      // KeePassXC writes the database itself.
      cli(['import', '--set-password', '-t', '200', xml, file], [KPXC_MASTER, KPXC_MASTER]);
      expect(
        cli(['show', '-a', 'KPEX_PASSKEY_RELYING_PARTY', file, 'Example RP'], [KPXC_MASTER]).trim(),
      ).toBe(RP_ID);
      kdbx = readFileSync(file);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const keepassxcVault = await seedVault(KPXC_MASTER, 'KeePassXC', new Uint8Array(kdbx));

    await ask({ kind: 'vault.lock' });
    await expect.poll(engineUnlocked).toBe(false);
    await unlockInPopup(KPXC_MASTER, keepassxcVault);

    // The relying party knows the public key from the registration KeePassXC made.
    const jwk = createPublicKey(createPrivateKey(pem)).export({ format: 'jwk' }) as Record<
      string,
      string
    >;
    const credential: Stored = { id: KPXC_CREDENTIAL_ID, jwk, alg: ES256, userHandle };
    const signIn = getOptions([KPXC_CREDENTIAL_ID]);
    const opened = consentWindow();
    const answer = rpGet(signIn);
    const chooser = await opened;
    await expect(chooser.locator('button.candidate')).toHaveCount(1);
    await expect(chooser.locator('button.candidate')).toContainText('kpxc@example.com');
    await chooser.locator('button.candidate').click();
    const flags = verifySignIn(await answer, credential, signIn.challenge);
    // BE and BS, as the entry says.
    expect(flags.flags & 0x18).toBe(0x18);
  });
});
