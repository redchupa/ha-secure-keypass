/**
 * Quick unlock bundles (PLAN.md §4.10).
 *
 * A bundle keeps the two parts of a vault's KDBX composite key — the SHA-256
 * of the master password and the 32 bytes a key file contributes — sealed
 * with AES-256-GCM. The AES key comes from either
 *
 *   - a WebAuthn PRF output: HKDF-SHA256(salt = vault id,
 *     info = "haskp-quick-unlock-v1"), or
 *   - a session PIN: Argon2id (hash-wasm) with a random salt.
 *
 * The bundle also names the vault's `credentials_epoch`; a bundle from an
 * older epoch is void because the master key has changed since. Vault id,
 * kind and epoch are bound as AES-GCM additional data, so a bundle cannot be
 * moved to another vault or relabelled. Only WebCrypto, kdbxweb and hash-wasm
 * are used (I7).
 */
import { argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';
import {
  bundleBase64ToBytes as fromBase64,
  bundleBytesToBase64 as toBase64,
  isSealedBundle,
  isValidPin,
  PIN_ARGON2,
  PRF_OUTPUT_BYTES,
  QUICK_UNLOCK_INFO,
  QuickUnlockError,
  randomBytes,
  type BundleKind,
  type SealedBundle,
} from './format';

export * from './format';

const KEY_PART_BYTES = 32;
const IV_BYTES = 12;
const PIN_SALT_BYTES = 16;
const PAYLOAD_VERSION = 1;
const FLAG_PASSWORD = 1;
const FLAG_KEY_FILE = 2;

/** The composite key parts of an open vault (32 bytes each, or absent). */
export interface KeyParts {
  passwordHash: Uint8Array | null;
  keyFileHash: Uint8Array | null;
}

// ------------------------------------------------------------- encoding

const encoder = new TextEncoder();

function buffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function additionalData(kind: BundleKind, vaultId: string, epoch: number): ArrayBuffer {
  return buffer(encoder.encode(`${QUICK_UNLOCK_INFO}\n${kind}\n${vaultId}\n${epoch}`));
}

function encodeParts(parts: KeyParts, epoch: number): Uint8Array {
  const flags = (parts.passwordHash ? FLAG_PASSWORD : 0) | (parts.keyFileHash ? FLAG_KEY_FILE : 0);
  if (flags === 0) throw new QuickUnlockError('bad_bundle');
  const out = new Uint8Array(6 + KEY_PART_BYTES * 2);
  out[0] = PAYLOAD_VERSION;
  out[1] = flags;
  new DataView(out.buffer).setUint32(2, epoch >>> 0);
  let offset = 6;
  for (const part of [parts.passwordHash, parts.keyFileHash]) {
    if (!part) continue;
    if (part.byteLength !== KEY_PART_BYTES) throw new QuickUnlockError('bad_bundle');
    out.set(part, offset);
    offset += KEY_PART_BYTES;
  }
  return out.slice(0, offset);
}

function decodeParts(bytes: Uint8Array, epoch: number): KeyParts {
  if (bytes.byteLength < 6 || bytes[0] !== PAYLOAD_VERSION)
    throw new QuickUnlockError('bad_bundle');
  const flags = bytes[1] ?? 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(2) !== epoch >>> 0) throw new QuickUnlockError('bad_bundle');
  const expected = 6 + KEY_PART_BYTES * ((flags & 1) + ((flags >> 1) & 1));
  if (flags === 0 || flags > 3 || bytes.byteLength !== expected) {
    throw new QuickUnlockError('bad_bundle');
  }
  let offset = 6;
  const take = (present: boolean): Uint8Array | null => {
    if (!present) return null;
    const part = bytes.slice(offset, offset + KEY_PART_BYTES);
    offset += KEY_PART_BYTES;
    return part;
  };
  const passwordHash = take((flags & FLAG_PASSWORD) !== 0);
  const keyFileHash = take((flags & FLAG_KEY_FILE) !== 0);
  return { passwordHash, keyFileHash };
}

// ------------------------------------------------------- key derivation

/** AES key from a WebAuthn PRF output (HKDF-SHA256, salt = vault id). */
export async function prfKey(prfOutput: Uint8Array, vaultId: string): Promise<CryptoKey> {
  if (prfOutput.byteLength !== PRF_OUTPUT_BYTES) throw new QuickUnlockError('bad_bundle');
  const ikm = await crypto.subtle.importKey('raw', buffer(prfOutput), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: buffer(encoder.encode(vaultId)),
      info: buffer(encoder.encode(QUICK_UNLOCK_INFO)),
    },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** AES key from a PIN (Argon2id). */
export async function pinKey(pin: string, salt: Uint8Array): Promise<CryptoKey> {
  if (!isValidPin(pin)) throw new QuickUnlockError('bad_pin');
  const raw = await argon2id({
    password: pin,
    salt,
    memorySize: PIN_ARGON2.memoryKiB,
    iterations: PIN_ARGON2.iterations,
    parallelism: PIN_ARGON2.parallelism,
    hashLength: 32,
    outputType: 'binary',
  });
  try {
    return await crypto.subtle.importKey('raw', buffer(raw), 'AES-GCM', false, [
      'encrypt',
      'decrypt',
    ]);
  } finally {
    raw.fill(0);
  }
}

// ---------------------------------------------------------- seal / open

export async function sealKeyParts(
  parts: KeyParts,
  key: CryptoKey,
  context: { kind: BundleKind; vaultId: string; epoch: number; salt?: Uint8Array },
): Promise<SealedBundle> {
  const iv = randomBytes(IV_BYTES);
  const payload = encodeParts(parts, context.epoch);
  try {
    const sealed = await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: buffer(iv),
        additionalData: additionalData(context.kind, context.vaultId, context.epoch),
      },
      key,
      buffer(payload),
    );
    const bundle: SealedBundle = {
      v: 1,
      kind: context.kind,
      vault_id: context.vaultId,
      epoch: context.epoch,
      iv: toBase64(iv),
      data: toBase64(new Uint8Array(sealed)),
    };
    if (context.salt) bundle.salt = toBase64(context.salt);
    return bundle;
  } finally {
    payload.fill(0);
  }
}

/**
 * Opens a bundle for `vaultId` at the vault's current epoch. Throws
 * `stale` for an older epoch (the master key changed: drop the bundle) and
 * `wrong_key` when the key does not open it (wrong PIN, other credential).
 */
export async function openKeyParts(
  bundle: SealedBundle,
  key: CryptoKey,
  vaultId: string,
  currentEpoch: number,
): Promise<KeyParts> {
  if (!isSealedBundle(bundle) || bundle.vault_id !== vaultId) {
    throw new QuickUnlockError('bad_bundle');
  }
  if (bundle.epoch !== currentEpoch) throw new QuickUnlockError('stale');
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: buffer(fromBase64(bundle.iv)),
        additionalData: additionalData(bundle.kind, vaultId, bundle.epoch),
      },
      key,
      buffer(fromBase64(bundle.data)),
    );
  } catch {
    throw new QuickUnlockError('wrong_key');
  }
  const bytes = new Uint8Array(plain);
  try {
    return decodeParts(bytes, bundle.epoch);
  } finally {
    bytes.fill(0);
  }
}

export function pinSalt(bundle: SealedBundle): Uint8Array {
  if (!bundle.salt) throw new QuickUnlockError('bad_bundle');
  return fromBase64(bundle.salt);
}

export function newPinSalt(): Uint8Array {
  return randomBytes(PIN_SALT_BYTES);
}

// ------------------------------------------------- kdbxweb credentials

/** The key parts of credentials that have opened a vault. */
export async function keyPartsOf(credentials: kdbxweb.KdbxCredentials): Promise<KeyParts> {
  await credentials.ready;
  return {
    passwordHash: credentials.passwordHash ? credentials.passwordHash.getBinary() : null,
    keyFileHash: credentials.keyFileHash ? credentials.keyFileHash.getBinary() : null,
  };
}

/** Credentials that give the same composite key as the ones the parts came from. */
export async function credentialsFromKeyParts(parts: KeyParts): Promise<kdbxweb.KdbxCredentials> {
  const credentials = new kdbxweb.KdbxCredentials(null, null);
  await credentials.ready;
  // ProtectedValue.fromBinary masks the buffer in place: hand it copies.
  if (parts.passwordHash) {
    credentials.passwordHash = kdbxweb.ProtectedValue.fromBinary(buffer(parts.passwordHash));
  }
  if (parts.keyFileHash) {
    credentials.keyFileHash = kdbxweb.ProtectedValue.fromBinary(buffer(parts.keyFileHash));
  }
  return credentials;
}

export function wipeKeyParts(parts: KeyParts): void {
  parts.passwordHash?.fill(0);
  parts.keyFileHash?.fill(0);
}
