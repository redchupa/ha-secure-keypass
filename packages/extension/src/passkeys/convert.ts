/**
 * The page script's conversions (M8): the page's WebAuthn options as plain
 * JSON, and the extension's answer as a `PublicKeyCredential`. Pure, so the
 * unit tests run them without a browser; page.ts hands in the browser's
 * prototypes.
 *
 * Anything that does not convert cleanly (a member of the wrong type, a value
 * larger than the extension takes) gives null: the page's request then goes
 * to the browser unchanged, which checks it as WebAuthn says (and throws the
 * page's TypeError itself where one is due).
 *
 * The credential object follows KeePassXC-Browser passkeys-inject.js
 * (`createAttestationResponse`, `createAssertionResponse`): own properties on
 * an object whose prototype is the browser's, so `instanceof` and the
 * attribute reads pages use work as with a credential the browser made.
 */
import {
  PASSKEY_LIMITS,
  type CredentialJSON,
  type WireCreateOptions,
  type WireDescriptor,
  type WireGetOptions,
} from './wire';

// ------------------------------------------------------------------- bytes

const byteLengthOfBuffer = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength')
  ?.get as (this: ArrayBuffer) => number;

/** A WebIDL BufferSource (ArrayBuffer of any realm, or a view on one), else null. */
export function bufferSourceBytes(value: unknown): Uint8Array | null {
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  try {
    // Throws unless `value` is an ArrayBuffer (also one from another frame).
    const length = Reflect.apply(byteLengthOfBuffer, value, []) as number;
    return new Uint8Array(value as ArrayBuffer, 0, length);
  } catch {
    return null;
  }
}

export function toBase64Url(bytes: Uint8Array): string {
  let text = '';
  for (let start = 0; start < bytes.length; start += 0x2000) {
    text += String.fromCharCode(...bytes.subarray(start, start + 0x2000));
  }
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** A BufferSource as base64url when it has at most `maxBytes` bytes. */
function binary(value: unknown, maxBytes: number): string | null {
  const bytes = bufferSourceBytes(value);
  return bytes && bytes.length <= maxBytes ? toBase64Url(bytes) : null;
}

// ----------------------------------------------------------------- members

class Unconvertible extends Error {}

function fail(): never {
  throw new Unconvertible();
}

function dictionary(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' && typeof value !== 'function') fail();
  return value as Record<string, unknown>;
}

function required<T>(value: T | undefined): T {
  return value === undefined ? fail() : value;
}

/** A DOMString; long display names are cut (authenticators may truncate them). */
function text(value: unknown, max: number): string {
  if (typeof value === 'symbol') fail();
  let result = String(value);
  if (result.length > max) {
    result = result.slice(0, max);
    if (/[\uD800-\uDBFF]$/.test(result)) result = result.slice(0, -1);
  }
  return result;
}

/** A DOMString that must fit as it is (an id the page means exactly). */
function exact(value: unknown, max: number): string {
  const result = text(value, Number.MAX_SAFE_INTEGER);
  return result.length <= max ? result : fail();
}

/** An enum-like DOMString; values longer than any known one are dropped. */
function word(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const result = text(value, Number.MAX_SAFE_INTEGER);
  return result.length <= PASSKEY_LIMITS.word ? result : undefined;
}

function list(value: unknown, max: number): unknown[] {
  if (value === undefined) return [];
  if (typeof value !== 'object' || value === null || !(Symbol.iterator in value)) fail();
  const items: unknown[] = [];
  for (const item of value as Iterable<unknown>) {
    items.push(item);
    if (items.length > max) fail();
  }
  return items;
}

/** WebIDL `unsigned long` milliseconds, capped. */
function timeout(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return undefined;
  return Math.min(Math.floor(number), PASSKEY_LIMITS.timeout);
}

function descriptors(value: unknown): WireDescriptor[] {
  return list(value, PASSKEY_LIMITS.descriptors).map((item) => {
    const descriptor = dictionary(item);
    const id = binary(
      required(descriptor.id),
      Math.floor((PASSKEY_LIMITS.credentialIdMax * 3) / 4),
    );
    const result: WireDescriptor = {
      type: word(required(descriptor.type)) ?? '',
      id: id ?? fail(),
    };
    if (descriptor.transports !== undefined) {
      result.transports = list(descriptor.transports, PASSKEY_LIMITS.transports)
        .map(word)
        .filter((transport): transport is string => transport !== undefined);
    }
    return result;
  });
}

function withOptional<T extends object>(target: T, values: Record<string, unknown>): T {
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) (target as Record<string, unknown>)[key] = value;
  }
  return target;
}

// ----------------------------------------------------------------- options

/** `publicKey` of `navigator.credentials.create()` as JSON, or null to leave it to the browser. */
export function toWireCreate(publicKey: unknown): WireCreateOptions | null {
  try {
    const options = dictionary(publicKey);
    const rp = dictionary(required(options.rp));
    const user = dictionary(required(options.user));
    const selection = dictionary(options.authenticatorSelection);
    const extensions = dictionary(options.extensions);
    const params = list(required(options.pubKeyCredParams), PASSKEY_LIMITS.params).map((item) => {
      const param = dictionary(item);
      const alg = Number(required(param.alg));
      return {
        type: word(required(param.type)) ?? '',
        alg: Number.isFinite(alg) ? Math.trunc(alg) : fail(),
      };
    });
    const wire: WireCreateOptions = {
      rp: withOptional(
        { name: text(required(rp.name), PASSKEY_LIMITS.name) },
        { id: rp.id === undefined ? undefined : exact(rp.id, PASSKEY_LIMITS.rpId) },
      ),
      user: {
        id: binary(required(user.id), 64) ?? fail(),
        name: text(required(user.name), PASSKEY_LIMITS.name),
        displayName: text(required(user.displayName), PASSKEY_LIMITS.name),
      },
      challenge:
        binary(required(options.challenge), (PASSKEY_LIMITS.challengeMax * 3) / 4) ?? fail(),
      pubKeyCredParams: params,
      excludeCredentials: descriptors(options.excludeCredentials),
      credProps: Boolean(extensions.credProps),
    };
    return withOptional(wire, {
      timeout: timeout(options.timeout),
      authenticatorAttachment: word(selection.authenticatorAttachment),
      residentKey: word(selection.residentKey),
      userVerification: word(selection.userVerification),
      attestation: word(options.attestation),
    });
  } catch {
    return null;
  }
}

/** `publicKey` of `navigator.credentials.get()` as JSON, or null to leave it to the browser. */
export function toWireGet(publicKey: unknown): WireGetOptions | null {
  try {
    const options = dictionary(publicKey);
    const wire: WireGetOptions = {
      challenge:
        binary(required(options.challenge), (PASSKEY_LIMITS.challengeMax * 3) / 4) ?? fail(),
      allowCredentials: descriptors(options.allowCredentials),
    };
    return withOptional(wire, {
      timeout: timeout(options.timeout),
      rpId: options.rpId === undefined ? undefined : exact(options.rpId, PASSKEY_LIMITS.rpId),
      userVerification: word(options.userVerification),
    });
  } catch {
    return null;
  }
}

// --------------------------------------------------------------- requests

/** Members of `CredentialRequestOptions` other than `publicKey` (password, federated, ...). */
const OTHER_CREDENTIAL_TYPES = ['password', 'federated', 'identity', 'otp', 'digital'] as const;

/**
 * Whether a `create`/`get` call is a public-key request the extension may
 * answer: no other credential type mixed in, and not a request the user did
 * not start (`conditional` autofill, `silent`, `immediate`), which stays with
 * the browser.
 */
export function isModalPublicKeyRequest(options: unknown): boolean {
  try {
    if (typeof options !== 'object' || options === null) return false;
    const record = options as Record<string, unknown>;
    if (record.publicKey === undefined || record.publicKey === null) return false;
    if (
      OTHER_CREDENTIAL_TYPES.some((type) => record[type] !== undefined && record[type] !== false)
    ) {
      return false;
    }
    const mediation = record.mediation === undefined ? 'optional' : String(record.mediation);
    return mediation === 'optional' || mediation === 'required';
  } catch {
    return false;
  }
}

// ------------------------------------------------------------- credentials

/** The browser's prototypes the answer is dressed in (page.ts), plain objects in tests. */
export interface CredentialPrototypes {
  credential: object;
  attestation: object;
  assertion: object;
}

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** A read-only own property, enumerable like the attribute it stands for. */
function field(value: unknown): PropertyDescriptor {
  return { value, enumerable: true };
}

/** A method that is not a constructor, like the browser's. */
function method(body: () => unknown): PropertyDescriptor {
  return { value: { method: () => body() }.method };
}

/**
 * The extension's answer as the object `create()` or `get()` resolves with.
 * Binary attributes are ArrayBuffers (the same one on every read, as in the
 * browser); methods return fresh copies.
 */
export function credentialFrom(json: CredentialJSON, prototypes: CredentialPrototypes): object {
  const buffer = (value: string): ArrayBuffer => fromBase64Url(value).buffer;
  const source = json.response as Record<string, unknown>;
  let response: object;
  if (typeof source.attestationObject === 'string') {
    const registration = json as Extract<
      CredentialJSON,
      { response: { attestationObject: string } }
    >;
    const data = registration.response;
    response = Object.create(prototypes.attestation, {
      clientDataJSON: field(buffer(data.clientDataJSON)),
      attestationObject: field(buffer(data.attestationObject)),
      getAuthenticatorData: method(() => buffer(data.authenticatorData)),
      getPublicKey: method(() => buffer(data.publicKey)),
      getPublicKeyAlgorithm: method(() => data.publicKeyAlgorithm),
      getTransports: method(() => [...data.transports]),
    });
  } else {
    const assertion = json as Extract<CredentialJSON, { response: { signature: string } }>;
    const data = assertion.response;
    response = Object.create(prototypes.assertion, {
      clientDataJSON: field(buffer(data.clientDataJSON)),
      authenticatorData: field(buffer(data.authenticatorData)),
      signature: field(buffer(data.signature)),
      userHandle: field(data.userHandle === null ? null : buffer(data.userHandle)),
    });
  }
  return Object.create(prototypes.credential, {
    id: field(json.id),
    rawId: field(buffer(json.rawId)),
    type: field('public-key'),
    authenticatorAttachment: field(json.authenticatorAttachment),
    response: field(response),
    getClientExtensionResults: method(() => copy(json.clientExtensionResults)),
    toJSON: method(() => copy(json)),
  });
}
