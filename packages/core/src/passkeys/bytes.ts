/**
 * Byte helpers for passkeys: Base64 in both alphabets, concatenation and
 * SHA-256 (WebCrypto, I7).
 */

/** Standard Base64 with padding. */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Base64url without padding (WebAuthn's encoding for ids, challenges and JSON responses). */
export function toBase64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/**
 * Decodes Base64 in either alphabet, with or without padding (KeePassXC
 * writes base64url; other tools sometimes write standard Base64). Returns
 * `null` for anything else.
 */
export function fromBase64Any(text: string): Uint8Array<ArrayBuffer> | null {
  const trimmed = text.trim();
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(trimmed)) return null;
  const body = trimmed.replace(/=+$/, '').replaceAll('-', '+').replaceAll('_', '/');
  if (body.length % 4 === 1) return null;
  try {
    const binary = atob(body + '='.repeat((4 - (body.length % 4)) % 4));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/**
 * The canonical base64url form of an id, so ids written with padding or the
 * standard alphabet still compare equal; text that is not Base64 stays as is.
 */
export function canonicalId(text: string): string {
  const bytes = fromBase64Any(text);
  return bytes && bytes.length > 0 ? toBase64Url(bytes) : text;
}

export function concatBytes(...parts: ArrayLike<number>[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(length));
}

/** SHA-256 of bytes, or of a string's UTF-8 encoding. */
export async function sha256(data: Uint8Array | string): Promise<Uint8Array<ArrayBuffer>> {
  const input = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', input));
}
