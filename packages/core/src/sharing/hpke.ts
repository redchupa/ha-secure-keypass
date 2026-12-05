/**
 * HPKE (RFC 9180) for one cipher suite, single-shot:
 *
 *   KEM   DHKEM(X25519, HKDF-SHA256)  0x0020
 *   KDF   HKDF-SHA256                 0x0001
 *   AEAD  AES-128-GCM                 0x0001
 *
 * in the base mode (0x00) and the auth mode (0x02, where the sender also
 * proves it holds a private key). Shared vaults (PLAN.md M9) seal each
 * member's copy of the vault key with it.
 *
 * This writes out the RFC's construction from WebCrypto parts only — X25519,
 * HMAC-SHA-256 for HKDF-Extract/Expand (RFC 5869) and AES-GCM — so no
 * primitive or format is designed here (I7). The test vectors of RFC 9180
 * appendix A.1 check every step (`test/sharing.test.ts`).
 */

const KEM_ID = 0x0020;
const KDF_ID = 0x0001;
const AEAD_ID = 0x0001;
const N_SECRET = 32;
const N_PK = 32;
const N_SK = 32;
const N_K = 16;
const N_N = 12;
const N_H = 32;

export const MODE_BASE = 0x00;
export const MODE_AUTH = 0x02;
export type HpkeMode = typeof MODE_BASE | typeof MODE_AUTH;

/** X25519 keys in their raw 32-byte form (RFC 7748). */
export interface X25519KeyPair {
  privateKey: Uint8Array<ArrayBuffer>;
  publicKey: Uint8Array<ArrayBuffer>;
}

export class HpkeError extends Error {
  constructor(readonly code: 'unsupported' | 'bad_key' | 'open_failed') {
    super(`hpke: ${code}`);
    this.name = 'HpkeError';
  }
}

// ------------------------------------------------------------------ bytes

const encoder = new TextEncoder();

function bytes(data: ArrayLike<number> | ArrayBuffer): Uint8Array<ArrayBuffer> {
  return data instanceof ArrayBuffer ? new Uint8Array(data.slice(0)) : new Uint8Array(data);
}

function concat(...parts: ArrayLike<number>[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function i2osp(value: number, length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  for (let i = length - 1, rest = value; i >= 0; i--, rest = Math.floor(rest / 256))
    out[i] = rest & 0xff;
  return out;
}

const HPKE_V1 = encoder.encode('HPKE-v1');
const KEM_SUITE_ID = concat(encoder.encode('KEM'), i2osp(KEM_ID, 2));
const HPKE_SUITE_ID = concat(
  encoder.encode('HPKE'),
  i2osp(KEM_ID, 2),
  i2osp(KDF_ID, 2),
  i2osp(AEAD_ID, 2),
);

// ------------------------------------------------------------- HKDF (5869)

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  // HKDF-Extract without a salt uses HashLen zero bytes (RFC 5869 §2.2);
  // WebCrypto refuses an empty HMAC key, and HMAC pads keys with zeros anyway.
  const material = key.length === 0 ? new Uint8Array(N_H) : bytes(key);
  const hmacKey = await crypto.subtle.importKey(
    'raw',
    material,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, bytes(data)));
}

/** HKDF-Extract (RFC 5869 §2.2). */
export function hkdfExtract(salt: Uint8Array, ikm: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return hmac(salt, ikm);
}

/** HKDF-Expand (RFC 5869 §2.3). */
export async function hkdfExpand(
  prk: Uint8Array,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  if (length > 255 * N_H) throw new RangeError('HKDF-Expand: length too large');
  const out = new Uint8Array(length);
  let block: Uint8Array = new Uint8Array(0);
  for (let i = 1, offset = 0; offset < length; i++) {
    block = await hmac(prk, concat(block, info, [i]));
    out.set(block.subarray(0, Math.min(block.length, length - offset)), offset);
    offset += block.length;
  }
  return out;
}

function labeledExtract(
  suiteId: Uint8Array,
  salt: Uint8Array,
  label: string,
  ikm: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  return hkdfExtract(salt, concat(HPKE_V1, suiteId, encoder.encode(label), ikm));
}

function labeledExpand(
  suiteId: Uint8Array,
  prk: Uint8Array,
  label: string,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const labeledInfo = concat(i2osp(length, 2), HPKE_V1, suiteId, encoder.encode(label), info);
  return hkdfExpand(prk, labeledInfo, length);
}

// ------------------------------------------------------------------ X25519

// PKCS#8 wrapping of a raw X25519 private key (RFC 8410): the 16-byte DER
// prefix for OID 1.3.101.110, then the 32 key bytes.
const PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
]);

let supported: Promise<boolean> | undefined;

/** Whether this browser's WebCrypto has X25519 (Chrome 133+, Firefox 130+, Safari 17+). */
export function x25519Supported(): Promise<boolean> {
  supported ??= crypto.subtle.generateKey({ name: 'X25519' }, false, ['deriveBits']).then(
    () => true,
    () => false,
  );
  return supported;
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const body = text.replaceAll('-', '+').replaceAll('_', '/');
  const binary = atob(body + '='.repeat((4 - (body.length % 4)) % 4));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function checkLength(key: Uint8Array, length: number): void {
  if (key.length !== length) throw new HpkeError('bad_key');
}

async function importPrivate(privateKey: Uint8Array, extractable = false): Promise<CryptoKey> {
  checkLength(privateKey, N_SK);
  try {
    return await crypto.subtle.importKey(
      'pkcs8',
      concat(PKCS8_PREFIX, privateKey),
      { name: 'X25519' },
      extractable,
      ['deriveBits'],
    );
  } catch {
    throw await unsupportedOr();
  }
}

async function importPublic(publicKey: Uint8Array): Promise<CryptoKey> {
  checkLength(publicKey, N_PK);
  try {
    return await crypto.subtle.importKey('raw', bytes(publicKey), { name: 'X25519' }, true, []);
  } catch {
    throw await unsupportedOr();
  }
}

async function unsupportedOr(): Promise<HpkeError> {
  return (await x25519Supported()) ? new HpkeError('bad_key') : new HpkeError('unsupported');
}

async function dh(privateKey: Uint8Array, publicKey: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const [ours, theirs] = await Promise.all([importPrivate(privateKey), importPublic(publicKey)]);
  let shared: Uint8Array<ArrayBuffer>;
  try {
    shared = new Uint8Array(
      await crypto.subtle.deriveBits({ name: 'X25519', public: theirs }, ours, 256),
    );
  } catch {
    // WebCrypto refuses a small-order public key (all-zero output).
    throw new HpkeError('bad_key');
  }
  // RFC 9180 §7.1.4: abort on the all-zero shared secret.
  if (shared.every((byte) => byte === 0)) throw new HpkeError('bad_key');
  return shared;
}

/** The public key of a raw X25519 private key. */
export async function publicKeyOf(privateKey: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const key = await importPrivate(privateKey, true);
  const jwk = await crypto.subtle.exportKey('jwk', key);
  if (typeof jwk.x !== 'string') throw new HpkeError('bad_key');
  return fromBase64Url(jwk.x);
}

/** A new random X25519 key pair. */
export async function generateKeyPair(): Promise<X25519KeyPair> {
  let pair: CryptoKeyPair;
  try {
    pair = (await crypto.subtle.generateKey({ name: 'X25519' }, true, [
      'deriveBits',
    ])) as CryptoKeyPair;
  } catch {
    throw new HpkeError('unsupported');
  }
  const [jwk, raw] = await Promise.all([
    crypto.subtle.exportKey('jwk', pair.privateKey),
    crypto.subtle.exportKey('raw', pair.publicKey),
  ]);
  if (typeof jwk.d !== 'string') throw new HpkeError('bad_key');
  return { privateKey: fromBase64Url(jwk.d), publicKey: new Uint8Array(raw) };
}

// ------------------------------------------------------------------- DHKEM

async function extractAndExpand(
  dhValue: Uint8Array,
  kemContext: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const eaePrk = await labeledExtract(KEM_SUITE_ID, new Uint8Array(0), 'eae_prk', dhValue);
  return labeledExpand(KEM_SUITE_ID, eaePrk, 'shared_secret', kemContext, N_SECRET);
}

// ------------------------------------------------------------ key schedule

/** The values a context holds after setup (RFC 9180 §5.1); exposed for the test vectors. */
export interface HpkeContext {
  sharedSecret: Uint8Array<ArrayBuffer>;
  secret: Uint8Array<ArrayBuffer>;
  key: Uint8Array<ArrayBuffer>;
  baseNonce: Uint8Array<ArrayBuffer>;
  exporterSecret: Uint8Array<ArrayBuffer>;
}

async function keySchedule(
  mode: HpkeMode,
  sharedSecret: Uint8Array<ArrayBuffer>,
  info: Uint8Array,
): Promise<HpkeContext> {
  // No PSK in the base and auth modes: psk = psk_id = "".
  const empty = new Uint8Array(0);
  const pskIdHash = await labeledExtract(HPKE_SUITE_ID, empty, 'psk_id_hash', empty);
  const infoHash = await labeledExtract(HPKE_SUITE_ID, empty, 'info_hash', info);
  const context = concat([mode], pskIdHash, infoHash);
  const secret = await labeledExtract(HPKE_SUITE_ID, sharedSecret, 'secret', empty);
  const [key, baseNonce, exporterSecret] = await Promise.all([
    labeledExpand(HPKE_SUITE_ID, secret, 'key', context, N_K),
    labeledExpand(HPKE_SUITE_ID, secret, 'base_nonce', context, N_N),
    labeledExpand(HPKE_SUITE_ID, secret, 'exp', context, N_H),
  ]);
  return { sharedSecret, secret, key, baseNonce, exporterSecret };
}

export interface SetupSenderOptions {
  recipientPublicKey: Uint8Array;
  info: Uint8Array;
  /** The sender's private key: auth mode. Without it: base mode. */
  senderPrivateKey?: Uint8Array;
  /** Fixed ephemeral key pair, for test vectors only. */
  ephemeral?: X25519KeyPair;
}

/** SetupBaseS / SetupAuthS (RFC 9180 §5.1.1, §5.1.3). */
export async function setupSender(
  options: SetupSenderOptions,
): Promise<{ enc: Uint8Array<ArrayBuffer>; context: HpkeContext }> {
  const { recipientPublicKey, senderPrivateKey, info } = options;
  checkLength(recipientPublicKey, N_PK);
  const ephemeral = options.ephemeral ?? (await generateKeyPair());
  const enc = bytes(ephemeral.publicKey);
  let dhValue = await dh(ephemeral.privateKey, recipientPublicKey);
  let kemContext = concat(enc, recipientPublicKey);
  let mode: HpkeMode = MODE_BASE;
  if (senderPrivateKey) {
    mode = MODE_AUTH;
    dhValue = concat(dhValue, await dh(senderPrivateKey, recipientPublicKey));
    kemContext = concat(kemContext, await publicKeyOf(senderPrivateKey));
  }
  const sharedSecret = await extractAndExpand(dhValue, kemContext);
  return { enc, context: await keySchedule(mode, sharedSecret, info) };
}

export interface SetupRecipientOptions {
  enc: Uint8Array;
  recipientPrivateKey: Uint8Array;
  info: Uint8Array;
  /** The sender's public key: auth mode. Without it: base mode. */
  senderPublicKey?: Uint8Array;
}

/** SetupBaseR / SetupAuthR (RFC 9180 §5.1.1, §5.1.3). */
export async function setupRecipient(options: SetupRecipientOptions): Promise<HpkeContext> {
  const { enc, recipientPrivateKey, senderPublicKey, info } = options;
  checkLength(enc, N_PK);
  let dhValue = await dh(recipientPrivateKey, enc);
  let kemContext = concat(enc, await publicKeyOf(recipientPrivateKey));
  let mode: HpkeMode = MODE_BASE;
  if (senderPublicKey) {
    mode = MODE_AUTH;
    dhValue = concat(dhValue, await dh(recipientPrivateKey, senderPublicKey));
    kemContext = concat(kemContext, senderPublicKey);
  }
  const sharedSecret = await extractAndExpand(dhValue, kemContext);
  return keySchedule(mode, sharedSecret, info);
}

// -------------------------------------------------------------- single-shot

async function aesKey(context: HpkeContext, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', context.key, { name: 'AES-GCM' }, false, [usage]);
}

export interface SealOptions extends SetupSenderOptions {
  plaintext: Uint8Array;
  aad?: Uint8Array;
}

/**
 * Single-shot seal (RFC 9180 §6.1): one message at sequence number 0, so the
 * nonce is the base nonce. Returns the encapsulated key and the ciphertext
 * (AES-128-GCM output with its 16-byte tag).
 */
export async function seal(
  options: SealOptions,
): Promise<{ enc: Uint8Array<ArrayBuffer>; ct: Uint8Array<ArrayBuffer> }> {
  const { enc, context } = await setupSender(options);
  const ct = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: context.baseNonce,
      additionalData: bytes(options.aad ?? []),
      tagLength: 128,
    },
    await aesKey(context, 'encrypt'),
    bytes(options.plaintext),
  );
  return { enc, ct: new Uint8Array(ct) };
}

export interface OpenOptions extends SetupRecipientOptions {
  ct: Uint8Array;
  aad?: Uint8Array;
}

/** Single-shot open (RFC 9180 §6.1). Throws `open_failed` for a wrong key or altered input. */
export async function open(options: OpenOptions): Promise<Uint8Array<ArrayBuffer>> {
  const context = await setupRecipient(options);
  try {
    const pt = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: context.baseNonce,
        additionalData: bytes(options.aad ?? []),
        tagLength: 128,
      },
      await aesKey(context, 'decrypt'),
      bytes(options.ct),
    );
    return new Uint8Array(pt);
  } catch {
    throw new HpkeError('open_failed');
  }
}
