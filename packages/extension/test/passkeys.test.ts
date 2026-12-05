/**
 * M8 passkeys in the extension: the page script's conversions (the page's
 * options as JSON, the answer as a `PublicKeyCredential`), the messages
 * between page script, relay, service worker and consent window (checked and
 * fuzzed like M5's parsers), the service worker's decisions (setting, site
 * rules, frames, sign-in, timeouts) and the vault engine's passkey
 * operations (the vault keeps a key before the page gets it, an existing
 * entry is overwritten only for the same user, sign-ins use the stored key).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ALG_ES256,
  ALG_RS256,
  decodeCbor,
  ecdsaSignatureFromDer,
  parseAuthenticatorData,
  sha256,
  type CborValue,
  type RegistrationResponseJSON,
} from '@haskp/core/passkeys';
import {
  addEntry,
  allEntries,
  createVault,
  fieldText,
  makeCredentials,
  openVault,
  saveVault,
  type Kdbx,
} from '@haskp/core/vault';
import {
  keysOf,
  mutate,
  PROTOTYPE_KEYS,
  randomObject,
  randomValue,
  rng,
  setOwn,
} from '../../core/test/support/fuzz';
import {
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  availabilityOf,
  timeoutOf,
} from '../src/background/passkeys';
import type { FrameSender } from '../src/background/page-integration';
import { MemoryCache } from '../src/offscreen/cache';
import { VaultEngine, type EventControl } from '../src/offscreen/engine';
import { ApiError, type VaultApi, type VaultList } from '../src/offscreen/ha-api';
import {
  bufferSourceBytes,
  credentialFrom,
  fromBase64Url,
  isModalPublicKeyRequest,
  toBase64Url,
  toWireCreate,
  toWireGet,
} from '../src/passkeys/convert';
import { isPasskeyReply, isRequestId, parsePageMessage } from '../src/passkeys/wire';
import { ExtensionError } from '../src/shared/messages';
import { parsePasskeyPageRequest, parsePasskeyWindowRequest } from '../src/shared/passkey-messages';
import { DEFAULT_SETTINGS, type ExtensionSettings } from '../src/shared/settings';

// The service worker module talks to the engine and storage; its decisions
// under test here do not.
vi.mock('../src/background/engine-link', () => ({
  toEngine: async () => {
    throw new Error('not used');
  },
  engineStatusIfRunning: async () => null,
}));
vi.mock('../src/background/store', () => ({
  loadSettings: async () => DEFAULT_SETTINGS,
  saveSettings: async () => undefined,
  loadAuth: async () => null,
}));

const bytes = (...values: number[]) => new Uint8Array(values);
const text = (value: string) => new TextEncoder().encode(value);

// ------------------------------------------------------------------- bytes

describe('page script conversions: bytes', () => {
  it('reads every kind of BufferSource and nothing else', () => {
    const buffer = bytes(1, 2, 3, 4, 5).buffer;
    expect([...bufferSourceBytes(buffer)!]).toEqual([1, 2, 3, 4, 5]);
    expect([...bufferSourceBytes(new Uint8Array(buffer, 1, 3))!]).toEqual([2, 3, 4]);
    expect([...bufferSourceBytes(new DataView(buffer, 3))!]).toEqual([4, 5]);
    expect([...bufferSourceBytes(new Uint16Array(bytes(1, 0, 2, 0).buffer))!]).toEqual([
      1, 0, 2, 0,
    ]);
    for (const value of [[1, 2], 'AQID', 3, null, undefined, {}, { byteLength: 2 }]) {
      expect(bufferSourceBytes(value), JSON.stringify(value)).toBeNull();
    }
  });

  it('writes and reads base64url without padding, large values included', () => {
    for (let length = 0; length < 70; length++) {
      const value = crypto.getRandomValues(new Uint8Array(length));
      const encoded = toBase64Url(value);
      expect(encoded).toMatch(/^[A-Za-z0-9_-]*$/);
      expect([...fromBase64Url(encoded)]).toEqual([...value]);
    }
    const large = new Uint8Array(200_000).map((_, index) => index % 251);
    expect([...fromBase64Url(toBase64Url(large))]).toEqual([...large]);
    expect(toBase64Url(bytes(0xfb, 0xff))).toBe('-_8');
  });
});

// ----------------------------------------------------------------- options

const USER_ID = text('user-1');
const CHALLENGE = new Uint8Array(32).fill(7);

function createOptions(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    rp: { id: 'example.com', name: 'Example' },
    user: { id: USER_ID, name: 'user@example.com', displayName: 'User' },
    challenge: CHALLENGE.buffer,
    pubKeyCredParams: [
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -257 },
    ],
    timeout: 60_000,
    excludeCredentials: [{ type: 'public-key', id: bytes(1, 2, 3), transports: ['internal'] }],
    authenticatorSelection: {
      authenticatorAttachment: 'platform',
      residentKey: 'required',
      userVerification: 'preferred',
    },
    attestation: 'none',
    extensions: { credProps: true },
    ...overrides,
  };
}

describe('page script conversions: options', () => {
  it('turns create options into JSON the service worker accepts', () => {
    const wire = toWireCreate(createOptions());
    expect(wire).toEqual({
      rp: { name: 'Example', id: 'example.com' },
      user: { id: toBase64Url(USER_ID), name: 'user@example.com', displayName: 'User' },
      challenge: toBase64Url(CHALLENGE),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      excludeCredentials: [{ type: 'public-key', id: 'AQID', transports: ['internal'] }],
      credProps: true,
      timeout: 60_000,
      authenticatorAttachment: 'platform',
      residentKey: 'required',
      userVerification: 'preferred',
      attestation: 'none',
    });
    expect(JSON.parse(JSON.stringify(wire))).toEqual(wire);
    const request = { to: 'background', kind: 'pk.create', sameOriginWithAncestors: true };
    expect(parsePasskeyPageRequest({ ...request, options: wire })).not.toBeNull();
  });

  it('keeps only what it needs from minimal options', () => {
    const wire = toWireCreate({
      rp: { name: 'Example' },
      user: { id: USER_ID, name: 'u', displayName: '' },
      challenge: CHALLENGE,
      pubKeyCredParams: [],
    });
    expect(wire).toEqual({
      rp: { name: 'Example' },
      user: { id: toBase64Url(USER_ID), name: 'u', displayName: '' },
      challenge: toBase64Url(CHALLENGE),
      pubKeyCredParams: [],
      excludeCredentials: [],
      credProps: false,
    });
  });

  it('leaves odd requests to the browser (null)', () => {
    const cases: unknown[] = [
      null,
      'options',
      createOptions({ rp: undefined }),
      createOptions({ user: undefined }),
      createOptions({ challenge: 'AAAA' }),
      createOptions({ challenge: new Uint8Array(4000) }),
      createOptions({ user: { id: new Uint8Array(65), name: 'u', displayName: 'u' } }),
      createOptions({ user: { id: USER_ID, name: Symbol('x'), displayName: 'u' } }),
      createOptions({ pubKeyCredParams: 7 }),
      createOptions({ pubKeyCredParams: [{ type: 'public-key', alg: 'ES256' }] }),
      createOptions({ pubKeyCredParams: new Array(65).fill({ type: 'public-key', alg: -7 }) }),
      createOptions({ excludeCredentials: [{ type: 'public-key' }] }),
      createOptions({ excludeCredentials: [{ type: 'public-key', id: new Uint8Array(1100) }] }),
      createOptions({ rp: { name: 'x', id: 'a'.repeat(254) } }),
      Object.defineProperty({}, 'rp', {
        get() {
          throw new Error('page getter');
        },
      }),
    ];
    for (const value of cases) expect(toWireCreate(value)).toBeNull();
  });

  it('cuts long names at a character boundary and drops odd words and timeouts', () => {
    const long = 'a'.repeat(1023) + '😀' + 'b';
    const wire = toWireCreate(
      createOptions({
        rp: { name: long },
        user: { id: USER_ID, name: 'n'.repeat(5000), displayName: 7 },
        attestation: 'x'.repeat(65),
        timeout: -5,
        authenticatorSelection: { userVerification: 'r'.repeat(80) },
      }),
    )!;
    expect(wire.rp.name).toBe('a'.repeat(1023));
    expect(wire.user.name).toHaveLength(1024);
    expect(wire.user.displayName).toBe('7');
    expect(wire.attestation).toBeUndefined();
    expect(wire.timeout).toBeUndefined();
    expect(wire.userVerification).toBeUndefined();
    expect(toWireCreate(createOptions({ timeout: 1.9 }))!.timeout).toBe(1);
    expect(toWireCreate(createOptions({ timeout: '5000' }))!.timeout).toBe(5000);
    expect(toWireCreate(createOptions({ timeout: 1e12 }))!.timeout).toBe(2 ** 31);
    expect(toWireCreate(createOptions({ timeout: 'soon' }))!.timeout).toBeUndefined();
  });

  it('turns get options into JSON the service worker accepts', () => {
    const wire = toWireGet({
      challenge: new DataView(CHALLENGE.buffer),
      rpId: 'example.com',
      allowCredentials: [{ type: 'public-key', id: bytes(9, 9), transports: ['usb', 'internal'] }],
      userVerification: 'required',
      timeout: 120_000,
    });
    expect(wire).toEqual({
      challenge: toBase64Url(CHALLENGE),
      allowCredentials: [{ type: 'public-key', id: 'CQk', transports: ['usb', 'internal'] }],
      timeout: 120_000,
      rpId: 'example.com',
      userVerification: 'required',
    });
    const request = { to: 'background', kind: 'pk.get', sameOriginWithAncestors: false };
    expect(parsePasskeyPageRequest({ ...request, options: wire })).not.toBeNull();
    expect(toWireGet({ challenge: CHALLENGE })).toEqual({
      challenge: toBase64Url(CHALLENGE),
      allowCredentials: [],
    });
    expect(toWireGet({ challenge: CHALLENGE, rpId: 'a'.repeat(254) })).toBeNull();
    expect(toWireGet({})).toBeNull();
    expect(toWireGet({ challenge: CHALLENGE, allowCredentials: 'all' })).toBeNull();
  });

  it('answers only modal public-key requests', () => {
    const publicKey = {};
    expect(isModalPublicKeyRequest({ publicKey })).toBe(true);
    expect(isModalPublicKeyRequest({ publicKey, mediation: 'required' })).toBe(true);
    expect(isModalPublicKeyRequest({ publicKey, mediation: 'optional' })).toBe(true);
    expect(isModalPublicKeyRequest({ publicKey, password: false })).toBe(true);
    for (const options of [
      undefined,
      null,
      'publicKey',
      {},
      { publicKey: null },
      { publicKey, mediation: 'conditional' },
      { publicKey, mediation: 'silent' },
      { publicKey, mediation: 'immediate' },
      { publicKey, password: true },
      { publicKey, federated: {} },
      { publicKey, identity: {} },
      { publicKey, otp: {} },
      { publicKey, digital: {} },
      Object.defineProperty({ publicKey }, 'mediation', {
        get() {
          throw new Error('page getter');
        },
      }),
    ]) {
      expect(isModalPublicKeyRequest(options), JSON.stringify(options)).toBe(false);
    }
  });
});

// ------------------------------------------------------------- credentials

class FakeCredential {}
class FakeAttestationResponse {}
class FakeAssertionResponse {}
const PROTOTYPES = {
  credential: FakeCredential.prototype,
  attestation: FakeAttestationResponse.prototype,
  assertion: FakeAssertionResponse.prototype,
};

const REGISTRATION: RegistrationResponseJSON = {
  id: 'AQID',
  rawId: 'AQID',
  type: 'public-key',
  authenticatorAttachment: 'platform',
  clientExtensionResults: { credProps: { rk: true } },
  response: {
    clientDataJSON: toBase64Url(text('{"type":"webauthn.create"}')),
    attestationObject: 'oA',
    authenticatorData: 'BAU',
    publicKey: 'BgcI',
    publicKeyAlgorithm: ALG_ES256,
    transports: ['internal'],
  },
};

describe('page script conversions: the answer', () => {
  it('dresses a registration as the browser would', () => {
    const credential = credentialFrom(REGISTRATION, PROTOTYPES) as Record<string, unknown> & {
      response: Record<string, unknown> & Record<string, () => unknown>;
      getClientExtensionResults(): unknown;
      toJSON(): RegistrationResponseJSON;
    };
    expect(credential).toBeInstanceOf(FakeCredential);
    expect(credential.response).toBeInstanceOf(FakeAttestationResponse);
    expect(credential.id).toBe('AQID');
    expect(credential.type).toBe('public-key');
    expect(credential.authenticatorAttachment).toBe('platform');
    expect([...new Uint8Array(credential.rawId as ArrayBuffer)]).toEqual([1, 2, 3]);
    // The same buffer on every read, like an attribute.
    expect(credential.rawId).toBe(credential.rawId);
    expect(credential.response.clientDataJSON).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(credential.response.attestationObject as ArrayBuffer)]).toEqual([
      0xa0,
    ]);
    const authData = credential.response.getAuthenticatorData!() as ArrayBuffer;
    expect([...new Uint8Array(authData)]).toEqual([4, 5]);
    // Methods hand out fresh copies.
    expect(credential.response.getPublicKey!()).not.toBe(credential.response.getPublicKey!());
    expect([...new Uint8Array(credential.response.getPublicKey!() as ArrayBuffer)]).toEqual([
      6, 7, 8,
    ]);
    expect(credential.response.getPublicKeyAlgorithm!()).toBe(ALG_ES256);
    const transports = credential.response.getTransports!() as string[];
    transports.push('usb');
    expect(credential.response.getTransports!()).toEqual(['internal']);
    expect(credential.getClientExtensionResults()).toEqual({ credProps: { rk: true } });
    const json = credential.toJSON();
    expect(json).toEqual(REGISTRATION);
    json.response.transports.push('nfc');
    expect(credential.toJSON()).toEqual(REGISTRATION);
  });

  it('gives read-only attributes and methods that are not constructors', () => {
    const credential = credentialFrom(REGISTRATION, PROTOTYPES) as Record<string, unknown>;
    expect(() => {
      'use strict';
      credential.id = 'other';
    }).toThrow(TypeError);
    expect(credential.id).toBe('AQID');
    const toJSON = credential.toJSON as new () => unknown;
    expect(() => new toJSON()).toThrow(TypeError);
    expect(Object.keys(credential)).toEqual([
      'id',
      'rawId',
      'type',
      'authenticatorAttachment',
      'response',
    ]);
  });

  it('dresses an assertion, with or without a user handle', () => {
    const assertion = {
      id: 'AQID',
      rawId: 'AQID',
      type: 'public-key' as const,
      authenticatorAttachment: 'platform' as const,
      clientExtensionResults: {},
      response: {
        clientDataJSON: toBase64Url(text('{"type":"webauthn.get"}')),
        authenticatorData: 'BAU',
        signature: 'CQk',
        userHandle: 'dXNlci0x',
      },
    };
    const credential = credentialFrom(assertion, PROTOTYPES) as {
      response: Record<string, unknown>;
    };
    expect(credential.response).toBeInstanceOf(FakeAssertionResponse);
    expect([...new Uint8Array(credential.response.signature as ArrayBuffer)]).toEqual([9, 9]);
    expect(new TextDecoder().decode(credential.response.userHandle as ArrayBuffer)).toBe('user-1');
    const anonymous = credentialFrom(
      { ...assertion, response: { ...assertion.response, userHandle: null } },
      PROTOTYPES,
    ) as { response: Record<string, unknown> };
    expect(anonymous.response.userHandle).toBeNull();
  });
});

// ---------------------------------------------------------------- messages

const ID = 'a1B2c3D4e5F6g7H8';
const GROUP = 'A'.repeat(22) + '==';

describe('page script and relay messages', () => {
  it('takes request ids the page script makes', () => {
    expect(isRequestId(ID)).toBe(true);
    expect(isRequestId('0123456789abcdef0123456789abcdef')).toBe(true);
    for (const value of ['short', 'x'.repeat(65), 'has space1', 'plus+slash/', 12345678, null]) {
      expect(isRequestId(value), String(value)).toBe(false);
    }
  });

  it('checks the page script messages the relay reads', () => {
    const create = JSON.stringify({ id: ID, kind: 'create', options: {} });
    expect(parsePageMessage(create)).toEqual({ id: ID, kind: 'create', options: {} });
    expect(parsePageMessage(JSON.stringify({ id: ID, kind: 'abort' }))).not.toBeNull();
    for (const detail of [
      { id: ID, kind: 'status' },
      JSON.stringify({ id: ID, kind: 'toString' }),
      JSON.stringify({ id: ID, kind: 'constructor' }),
      JSON.stringify({ id: 'x', kind: 'status' }),
      JSON.stringify([ID, 'status']),
      JSON.stringify(null),
      '{"id":',
      JSON.stringify({ id: ID, kind: 'status', pad: 'x'.repeat(1_000_000) }),
    ]) {
      expect(parsePageMessage(detail)).toBeNull();
    }
  });

  it('takes only replies the page script understands', () => {
    expect(isPasskeyReply({ result: 'fallback' })).toBe(true);
    expect(isPasskeyReply({ result: 'error', name: 'InvalidStateError' })).toBe(true);
    expect(isPasskeyReply({ result: 'credential', credential: REGISTRATION })).toBe(true);
    for (const value of [
      null,
      { result: 'error', name: 'UnknownError' },
      { result: 'error', name: 'toString' },
      { result: 'credential', credential: null },
      { result: 'credential' },
      { result: 'toString' },
      'fallback',
    ]) {
      expect(isPasskeyReply(value), JSON.stringify(value)).toBe(false);
    }
  });
});

const WIRE_CREATE = toWireCreate(createOptions())!;
const WIRE_GET = toWireGet({ challenge: CHALLENGE, rpId: 'example.com' })!;

const PAGE_SAMPLES: Record<string, unknown>[] = [
  { to: 'background', kind: 'pk.status' },
  { to: 'background', kind: 'pk.create', sameOriginWithAncestors: true, options: WIRE_CREATE },
  { to: 'background', kind: 'pk.get', sameOriginWithAncestors: false, options: WIRE_GET },
];

const WINDOW_SAMPLES: Record<string, unknown>[] = [
  { to: 'background', kind: 'passkey.data', id: ID },
  { to: 'background', kind: 'passkey.ping', id: ID },
  { to: 'background', kind: 'passkey.sign', id: ID, entryId: 'entry-1' },
  { to: 'background', kind: 'passkey.save', id: ID, groupId: GROUP, entryId: null },
  { to: 'background', kind: 'passkey.save', id: ID, groupId: null, entryId: 'entry-1' },
  { to: 'background', kind: 'passkey.fallback', id: ID },
  { to: 'background', kind: 'passkey.cancel', id: ID },
  { to: 'background', kind: 'passkey.excluded', id: ID },
];

const PARSERS = [
  { name: 'parsePasskeyPageRequest', parse: parsePasskeyPageRequest, samples: PAGE_SAMPLES },
  { name: 'parsePasskeyWindowRequest', parse: parsePasskeyWindowRequest, samples: WINDOW_SAMPLES },
];

const ROUNDS = 3000;

function withoutTo(message: Record<string, unknown>): Record<string, unknown> {
  const { to: _to, ...rest } = message;
  return rest;
}

describe('passkey message schemas (fuzzed like M5)', () => {
  it.each(PARSERS)('$name accepts its valid samples', ({ parse, samples }) => {
    for (const sample of samples) expect(parse(sample)).toEqual(withoutTo(sample));
  });

  it.each(PARSERS)(
    '$name refuses another destination or a prototype kind',
    ({ parse, samples }) => {
      for (const sample of samples) {
        expect(parse({ ...sample, to: 'offscreen' })).toBeNull();
        for (const name of PROTOTYPE_KEYS) {
          const copy = structuredClone(sample);
          setOwn(copy, 'kind', name);
          expect(parse(copy), name).toBeNull();
        }
      }
    },
  );

  it('refuses options outside the limits', () => {
    const create = (options: Record<string, unknown>) =>
      parsePasskeyPageRequest({ ...PAGE_SAMPLES[1], options: { ...WIRE_CREATE, ...options } });
    expect(create({ challenge: 'A'.repeat(4097) })).toBeNull();
    expect(create({ challenge: 'AA+A' })).toBeNull();
    expect(create({ user: { ...WIRE_CREATE.user, id: 'A'.repeat(87) } })).toBeNull();
    expect(create({ rp: { name: 'x'.repeat(1025) } })).toBeNull();
    expect(create({ pubKeyCredParams: [{ type: 'public-key', alg: 1.5 }] })).toBeNull();
    expect(create({ timeout: -1 })).toBeNull();
    expect(create({ credProps: 'yes' })).toBeNull();
    expect(create({ extra: true })).toBeNull();
    expect(
      create({ excludeCredentials: new Array(257).fill({ type: 'public-key', id: 'AQID' }) }),
    ).toBeNull();
    expect(
      parsePasskeyPageRequest({ ...PAGE_SAMPLES[2], options: { ...WIRE_GET, origin: 'x' } }),
    ).toBeNull();
    expect(parsePasskeyWindowRequest({ ...WINDOW_SAMPLES[3], groupId: 'not-a-group' })).toBeNull();
    expect(parsePasskeyWindowRequest({ ...WINDOW_SAMPLES[2], entryId: '' })).toBeNull();
  });

  it.each(PARSERS)('$name survives random messages', ({ name, parse, samples }) => {
    const keys = [...keysOf(samples), 'to', 'kind'];
    const random = rng(0x9a55 + name.length);
    for (let round = 0; round < ROUNDS; round++) {
      const message =
        round % 3 === 0
          ? randomValue(random, keys)
          : { ...randomObject(random, keys), to: random() < 0.8 ? 'background' : 'offscreen' };
      let result: unknown;
      expect(() => (result = parse(message)), `round ${round}`).not.toThrow();
      expect(result === null || (typeof result === 'object' && !Array.isArray(result))).toBe(true);
    }
  });

  it.each(PARSERS)(
    '$name refuses mutated messages with an extra or missing field',
    ({ name, parse, samples }) => {
      const keys = keysOf(samples);
      const random = rng(0xbeef + name.length);
      for (let round = 0; round < ROUNDS; round++) {
        const mutation = mutate(random, samples[round % samples.length]!, keys);
        let result: unknown;
        expect(() => (result = parse(mutation.value)), `round ${round}`).not.toThrow();
        if (mutation.kind === 'extra' || mutation.kind === 'drop') {
          expect(result, `${mutation.kind} ${mutation.key} in round ${round}`).toBeNull();
        }
        if (result !== null) expect(result).toEqual(withoutTo(mutation.value));
      }
    },
  );
});

// --------------------------------------------------------------- decisions

const FRAME: FrameSender = {
  tabId: 4,
  frameId: 0,
  documentId: 'doc-1',
  url: 'https://login.example.com/sign-in',
  origin: 'https://login.example.com',
  topUrl: 'https://login.example.com/sign-in',
};

const ON: ExtensionSettings = { ...DEFAULT_SETTINGS, passkeys: true };

const rule = (url: string, ignore: 'passkeys' | 'full' | 'normal') => ({
  url,
  ignore,
  usernameOnly: false,
  improvedFieldDetection: false,
  allowIframes: false,
});

describe('service worker decisions', () => {
  it('answers only with the setting on (off by default, I10)', () => {
    expect(DEFAULT_SETTINGS.passkeys).toBe(false);
    expect(DEFAULT_SETTINGS.passkeysFallback).toBe(true);
    expect(DEFAULT_SETTINGS.passkeysAllowLocalhost).toBe(false);
    expect(availabilityOf(DEFAULT_SETTINGS, FRAME, true, true)).toBe('ignored');
    expect(availabilityOf(ON, FRAME, true, true)).toBe('handled');
  });

  it('leaves sites with "ignore passkeys" or "ignore completely" to the browser', () => {
    for (const ignore of ['passkeys', 'full'] as const) {
      const settings = { ...ON, sitePreferences: [rule('https://login.example.com/*', ignore)] };
      expect(availabilityOf(settings, FRAME, true, true)).toBe('ignored');
    }
    // A frame follows its page's rule.
    const frame = { ...FRAME, frameId: 3, url: 'https://login.example.com/frame' };
    const settings = {
      ...ON,
      sitePreferences: [rule('https://login.example.com/sign-in', 'full')],
    };
    expect(availabilityOf(settings, frame, true, true)).toBe('ignored');
    const normal = { ...ON, sitePreferences: [rule('https://login.example.com/*', 'normal')] };
    expect(availabilityOf(normal, FRAME, true, true)).toBe('handled');
  });

  it('allows http://localhost only with its setting, and no other http page', () => {
    const local = { ...FRAME, url: 'http://localhost:8080/', origin: 'http://localhost:8080' };
    expect(availabilityOf(ON, local, true, true)).toBe('ignored');
    expect(availabilityOf({ ...ON, passkeysAllowLocalhost: true }, local, true, true)).toBe(
      'handled',
    );
    const plain = { ...FRAME, url: 'http://example.com/', origin: 'http://example.com' };
    expect(availabilityOf({ ...ON, passkeysAllowLocalhost: true }, plain, true, true)).toBe(
      'ignored',
    );
  });

  it('cannot answer frames of another origin or a signed-out browser', () => {
    expect(availabilityOf(ON, FRAME, false, true)).toBe('unavailable');
    const frame = {
      ...FRAME,
      frameId: 2,
      url: 'https://idp.example.net/frame',
      origin: 'https://idp.example.net',
    };
    expect(availabilityOf(ON, frame, true, true)).toBe('unavailable');
    expect(availabilityOf(ON, { ...frame, topUrl: undefined }, true, true)).toBe('unavailable');
    const sameOrigin = { ...FRAME, frameId: 2, url: 'https://login.example.com/frame' };
    expect(availabilityOf(ON, sameOrigin, true, true)).toBe('handled');
    expect(availabilityOf(ON, FRAME, true, false)).toBe('unavailable');
  });

  it('waits as long as the page asks, within 30 s and 4.5 min', () => {
    expect(timeoutOf(undefined)).toBe(MAX_TIMEOUT_MS);
    expect(timeoutOf(0)).toBe(MAX_TIMEOUT_MS);
    expect(timeoutOf(1000)).toBe(MIN_TIMEOUT_MS);
    expect(timeoutOf(60_000)).toBe(60_000);
    expect(timeoutOf(2 ** 31)).toBe(MAX_TIMEOUT_MS);
    expect(MAX_TIMEOUT_MS).toBeLessThan(5 * 60_000);
  });
});

// ------------------------------------------------------------------ engine

const PASSWORD = 'correct horse battery staple';
const FAST_KDF = { memoryKiB: 1024, iterations: 1, parallelism: 1 } as const;
const VAULT_ID = 'a'.repeat(32);

class FakeServer implements VaultApi {
  revisions: ArrayBuffer[] = [];

  async listVaults(): Promise<VaultList> {
    return {
      vaults: [
        {
          vault_id: VAULT_ID,
          label: 'Family',
          revision: this.revisions.length,
          credentials_epoch: 0,
        },
      ],
      lockSeq: 0,
    };
  }

  async download(vaultId: string, known?: number) {
    if (vaultId !== VAULT_ID) throw new ApiError('not_found', 404);
    if (known === this.revisions.length) return null;
    return { revision: this.revisions.length, data: this.revisions.at(-1)!.slice(0) };
  }

  async upload(_vaultId: string, data: ArrayBuffer, ifMatch: number) {
    if (ifMatch !== this.revisions.length) {
      return {
        ok: false as const,
        reason: 'revision_conflict' as const,
        currentRevision: this.revisions.length,
      };
    }
    this.revisions.push(data.slice(0));
    return { ok: true as const, revision: this.revisions.length };
  }

  latest(): Promise<Kdbx> {
    return openVault(this.revisions.at(-1)!.slice(0), makeCredentials(PASSWORD));
  }
}

const noEvents = (): EventControl => ({ start() {}, stop() {} });

async function openEngine(): Promise<{
  engine: VaultEngine;
  server: FakeServer;
  cache: MemoryCache;
}> {
  const db = createVault({ name: 'Family', password: PASSWORD, kdf: FAST_KDF });
  addEntry(db, {
    title: 'Example',
    url: 'https://login.example.com',
    userName: 'user@example.com',
    password: 'p',
  });
  const server = new FakeServer();
  server.revisions.push(await saveVault(db));
  const cache = new MemoryCache();
  const engine = new VaultEngine({
    api: server,
    cache,
    notify: () => {},
    events: noEvents,
    clipboard: { copy: () => true },
    revoked: () => {},
    pinVoid: () => {},
    deviceId: () => 'd'.repeat(32),
    retryDelaysMs: [20],
  });
  await engine.unlock(VAULT_ID, PASSWORD);
  return { engine, server, cache };
}

const REQUEST = {
  origin: 'https://login.example.com',
  rpId: 'example.com',
  rpName: 'Example',
  userName: 'user@example.com',
  userHandle: toBase64Url(USER_ID),
  challenge: toBase64Url(CHALLENGE),
  alg: ALG_ES256,
  attachment: 'platform' as const,
  credProps: true,
};

function mapOf(value: CborValue): Map<number | string, CborValue> {
  expect(value).toBeInstanceOf(Map);
  return value as Map<number | string, CborValue>;
}

async function verifies(
  publicKey: string,
  alg: number,
  authData: Uint8Array,
  clientData: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  const signed = new Uint8Array([...authData, ...(await sha256(clientData))]);
  const spki = fromBase64Url(publicKey);
  if (alg === ALG_ES256) {
    const key = await crypto.subtle.importKey(
      'spki',
      spki,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    return crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      ecdsaSignatureFromDer(signature),
      signed,
    );
  }
  const params = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('spki', spki, params, false, ['verify']);
  return crypto.subtle.verify(params, key, new Uint8Array(signature), signed);
}

describe('vault engine passkey operations', () => {
  let ready: Awaited<ReturnType<typeof openEngine>>;
  beforeAll(async () => {
    ready = await openEngine();
  });
  afterAll(async () => {
    await ready.engine.lock('manual');
  });

  it('keeps a new passkey in the vault before the page gets it, then signs in with it', async () => {
    const { engine, cache } = ready;
    const response = await engine.passkeyRegister(REQUEST);
    // Saved encrypted in this browser (pending upload) by the time it answers.
    const pending = await cache.getPending(VAULT_ID);
    expect(pending).toBeTruthy();
    const saved = await openVault(pending!.data.slice(0), makeCredentials(PASSWORD));
    const entry = allEntries(saved).find(
      (item) => fieldText(item, 'KPEX_PASSKEY_CREDENTIAL_ID') === response.id,
    );
    expect(entry).toBeDefined();
    expect(fieldText(entry!, 'KPEX_PASSKEY_RELYING_PARTY')).toBe('example.com');
    expect(fieldText(entry!, 'KPEX_PASSKEY_USERNAME')).toBe('user@example.com');
    expect(fieldText(entry!, 'KPEX_PASSKEY_USER_HANDLE')).toBe(REQUEST.userHandle);
    expect(fieldText(entry!, 'URL')).toBe('https://login.example.com');
    expect(entry!.parentGroup?.name).toBe('HA Secure KeyPass');

    const attestation = mapOf(decodeCbor(fromBase64Url(response.response.attestationObject)));
    const parsed = parseAuthenticatorData(attestation.get('authData') as Uint8Array);
    expect(toBase64Url(parsed.rpIdHash)).toBe(toBase64Url(await sha256('example.com')));
    expect(response.clientExtensionResults).toEqual({ credProps: { rk: true } });

    const [candidate] = engine.passkeyCandidates('example.com');
    expect(candidate).toMatchObject({ username: 'user@example.com' });
    expect(Object.keys(candidate!).join()).not.toMatch(/private|pem|key/i);
    expect(engine.passkeyCandidates('example.com', [response.id])).toHaveLength(1);
    expect(engine.passkeyCandidates('example.com', ['AQID'])).toHaveLength(0);
    expect(engine.passkeyCandidates('example.net')).toHaveLength(0);
    expect(engine.passkeyExcluded('example.com', ['AQID', response.id])).toEqual({
      excluded: true,
    });
    expect(engine.passkeyExcluded('example.org', [response.id])).toEqual({ excluded: false });

    const challenge = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const assertion = await engine.passkeyAssert(
      candidate!.entryId,
      'https://login.example.com',
      'example.com',
      challenge,
    );
    expect(assertion.id).toBe(response.id);
    expect(assertion.response.userHandle).toBe(REQUEST.userHandle);
    const clientData = fromBase64Url(assertion.response.clientDataJSON);
    expect(JSON.parse(new TextDecoder().decode(clientData))).toMatchObject({
      type: 'webauthn.get',
      challenge,
      origin: 'https://login.example.com',
    });
    expect(
      await verifies(
        response.response.publicKey,
        ALG_ES256,
        fromBase64Url(assertion.response.authenticatorData),
        clientData,
        fromBase64Url(assertion.response.signature),
      ),
    ).toBe(true);
    // Another site cannot use this entry's key.
    await expect(
      engine.passkeyAssert(candidate!.entryId, 'https://example.net', 'example.net', challenge),
    ).rejects.toThrow(ExtensionError);
  });

  it('overwrites an entry only for the same user, and keeps the new key', async () => {
    const { engine } = ready;
    const [first] = engine.passkeySameUser('example.com', REQUEST.userHandle);
    expect(first).toBeDefined();
    expect(engine.passkeySameUser('example.com', toBase64Url(text('user-2')))).toEqual([]);

    const replaced = await engine.passkeyRegister({
      ...REQUEST,
      alg: ALG_RS256,
      entryId: first!.entryId,
    });
    const after = engine.passkeyCandidates('example.com');
    expect(after).toHaveLength(1);
    expect(after[0]!.entryId).toBe(first!.entryId);
    expect(engine.passkeyExcluded('example.com', [replaced.id])).toEqual({ excluded: true });
    const assertion = await engine.passkeyAssert(
      first!.entryId,
      'https://login.example.com',
      'example.com',
      REQUEST.challenge,
    );
    expect(assertion.id).toBe(replaced.id);
    expect(
      await verifies(
        replaced.response.publicKey,
        ALG_RS256,
        fromBase64Url(assertion.response.authenticatorData),
        fromBase64Url(assertion.response.clientDataJSON),
        fromBase64Url(assertion.response.signature),
      ),
    ).toBe(true);

    // Another user's handle may not take over this entry, nor may a plain login.
    const otherUser = { ...REQUEST, userHandle: toBase64Url(text('user-2')) };
    await expect(engine.passkeyRegister({ ...otherUser, entryId: first!.entryId })).rejects.toThrow(
      ExtensionError,
    );
    const login = allEntries(await ready.server.latest()).find(
      (entry) => fieldText(entry, 'Title') === 'Example',
    );
    await expect(engine.passkeyRegister({ ...REQUEST, entryId: login!.uuid.id })).rejects.toThrow(
      ExtensionError,
    );
    await expect(engine.passkeyRegister({ ...REQUEST, alg: -36 })).rejects.toThrow(ExtensionError);
    expect(engine.passkeyCandidates('example.com')).toHaveLength(1);
  });

  it('puts a new passkey in the chosen group, or the default one for an unknown group', async () => {
    const { engine } = ready;
    // The first group is the vault's root group ("Family").
    const root = engine.groups()[0]!;
    const response = await engine.passkeyRegister({
      ...REQUEST,
      userHandle: toBase64Url(text('user-3')),
      groupId: root.id,
    });
    const created = engine
      .passkeyCandidates('example.com', [response.id])
      .map((candidate) => candidate.groupName);
    expect(created).toEqual(['Family']);
    const unknown = await engine.passkeyRegister({
      ...REQUEST,
      userHandle: toBase64Url(text('user-4')),
      groupId: 'B'.repeat(22) + '==',
    });
    expect(
      engine.passkeyCandidates('example.com', [unknown.id]).map((candidate) => candidate.groupName),
    ).toEqual(['HA Secure KeyPass']);
  });

  it('needs an open vault', async () => {
    const { engine } = await openEngine();
    await engine.lock('manual');
    expect(() => engine.passkeyCandidates('example.com')).toThrow(ExtensionError);
    await expect(engine.passkeyRegister(REQUEST)).rejects.toThrow(ExtensionError);
  });
});
