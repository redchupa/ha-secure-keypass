/**
 * Quick unlock bundle format and checks (PLAN.md §4.10), without any crypto
 * library: extension pages and the service worker validate bundles and PRF
 * values with this alone. Sealing and opening live in `./index`.
 */

export const QUICK_UNLOCK_INFO = 'haskp-quick-unlock-v1';
export const PRF_SALT_BYTES = 32;
export const PRF_OUTPUT_BYTES = 32;

/**
 * PIN key stretching. A PIN has little entropy, so this only slows down a
 * copied bundle; the real limits are that PIN bundles live in session-only
 * storage and are dropped after five wrong attempts.
 */
export const PIN_ARGON2 = Object.freeze({ memoryKiB: 19 * 1024, iterations: 2, parallelism: 1 });
export const PIN_MIN_LENGTH = 4;
export const PIN_MAX_LENGTH = 64;
export const PIN_MAX_ATTEMPTS = 5;

export type BundleKind = 'prf' | 'pin';

/** A sealed bundle as stored (JSON-friendly; binary fields in base64). */
export interface SealedBundle {
  v: 1;
  kind: BundleKind;
  vault_id: string;
  epoch: number;
  iv: string;
  data: string;
  /** Argon2id salt of a PIN bundle. */
  salt?: string;
}

export class QuickUnlockError extends Error {
  constructor(readonly code: 'bad_bundle' | 'wrong_key' | 'stale' | 'bad_pin') {
    super(`quick unlock: ${code}`);
    this.name = 'QuickUnlockError';
  }
}

export function bundleBytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function bundleBase64ToBytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

export function isValidPin(pin: string): boolean {
  return pin.length >= PIN_MIN_LENGTH && pin.length <= PIN_MAX_LENGTH;
}

/** Structural check of a stored bundle (it may come from an untrusted store). */
export function isSealedBundle(value: unknown): value is SealedBundle {
  if (typeof value !== 'object' || value === null) return false;
  const bundle = value as Record<string, unknown>;
  const base64 = (field: unknown, max: number): boolean =>
    typeof field === 'string' && field.length <= max && /^[A-Za-z0-9+/]*={0,2}$/.test(field);
  return (
    bundle.v === 1 &&
    (bundle.kind === 'prf' || bundle.kind === 'pin') &&
    typeof bundle.vault_id === 'string' &&
    /^[0-9a-f]{32}$/.test(bundle.vault_id) &&
    Number.isSafeInteger(bundle.epoch) &&
    (bundle.epoch as number) >= 0 &&
    (bundle.epoch as number) <= 0xffffffff &&
    base64(bundle.iv, 24) &&
    base64(bundle.data, 256) &&
    (bundle.salt === undefined || base64(bundle.salt, 64)) &&
    (bundle.kind === 'pin') === (bundle.salt !== undefined)
  );
}

/** PRF eval input for one credential: base64 of a random 32-byte salt. */
export function newPrfSalt(): string {
  return bundleBytesToBase64(randomBytes(PRF_SALT_BYTES));
}

export function decodePrfSalt(salt: string): Uint8Array {
  const bytes = bundleBase64ToBytes(salt);
  if (bytes.byteLength !== PRF_SALT_BYTES) throw new QuickUnlockError('bad_bundle');
  return bytes;
}
