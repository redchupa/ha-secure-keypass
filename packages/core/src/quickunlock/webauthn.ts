/**
 * WebAuthn PRF ceremonies for quick unlock (PLAN.md §4.10). Runs in a page
 * with a WebAuthn origin: an extension page (RP ID = extension id) or the
 * panel shell (RP ID = the Home Assistant host). Nothing here is verified by
 * a server: the PRF output is the secret, and only the authenticator can
 * produce it for a credential and salt.
 */
import { decodePrfSalt, newPrfSalt, PRF_OUTPUT_BYTES, randomBytes } from './format';

export type WebAuthnErrorCode =
  'unsupported' | 'prf_unsupported' | 'cancelled' | 'not_allowed' | 'failed';

export class WebAuthnError extends Error {
  constructor(readonly code: WebAuthnErrorCode) {
    super(`webauthn: ${code}`);
    this.name = 'WebAuthnError';
  }
}

export interface PasskeyRef {
  /** Credential id, base64url. */
  credentialId: string;
  /** PRF input of this credential, base64 (32 bytes). */
  prfSalt: string;
}

export interface PrfResult extends PasskeyRef {
  /** PRF output, base64 (32 bytes). Secret: hand it straight to the vault. */
  prfOutput: string;
}

const TIMEOUT_MS = 120_000;

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return base64(view).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const padded = text.replaceAll('-', '+').replaceAll('_', '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** A WebAuthn credential id as it travels between contexts (base64url). */
export function isCredentialId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,1400}$/.test(value);
}

/** Base64 of exactly 32 bytes (PRF inputs and outputs). */
export function isBase64Of32(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(value);
}

function mapError(error: unknown): WebAuthnError {
  if (error instanceof WebAuthnError) return error;
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'AbortError') {
      return new WebAuthnError('not_allowed');
    }
    if (error.name === 'NotSupportedError' || error.name === 'SecurityError') {
      return new WebAuthnError('unsupported');
    }
  }
  return new WebAuthnError('failed');
}

function prfFirst(credential: PublicKeyCredential): Uint8Array | null {
  const results = credential.getClientExtensionResults() as {
    prf?: { enabled?: boolean; results?: { first?: BufferSource } };
  };
  const first = results.prf?.results?.first;
  if (!first) return null;
  const bytes =
    first instanceof ArrayBuffer
      ? new Uint8Array(first)
      : new Uint8Array(first.buffer, first.byteOffset, first.byteLength);
  return bytes.byteLength === PRF_OUTPUT_BYTES ? bytes.slice() : null;
}

/** Best guess whether this browser can do PRF at all (the ceremony decides). */
export async function prfAvailable(): Promise<boolean> {
  if (typeof PublicKeyCredential === 'undefined' || !navigator.credentials) return false;
  const withCapabilities = PublicKeyCredential as unknown as {
    getClientCapabilities?: () => Promise<Record<string, boolean>>;
  };
  try {
    const capabilities = await withCapabilities.getClientCapabilities?.();
    if (capabilities && capabilities['extension:prf'] === false) return false;
  } catch {
    // Older browsers: try the ceremony.
  }
  return true;
}

/** Asks the authenticator for the PRF output of one of `passkeys`. */
export async function evaluatePrf(passkeys: readonly PasskeyRef[]): Promise<PrfResult> {
  if (passkeys.length === 0) throw new WebAuthnError('unsupported');
  if (typeof PublicKeyCredential === 'undefined') throw new WebAuthnError('unsupported');
  const evalByCredential: Record<string, { first: Uint8Array<ArrayBuffer> }> = {};
  for (const passkey of passkeys) {
    evalByCredential[passkey.credentialId] = {
      first: decodePrfSalt(passkey.prfSalt) as Uint8Array<ArrayBuffer>,
    };
  }
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.get({
      publicKey: {
        challenge: randomBytes(32) as Uint8Array<ArrayBuffer>,
        allowCredentials: passkeys.map((passkey) => ({
          type: 'public-key' as const,
          id: fromBase64Url(passkey.credentialId),
        })),
        userVerification: 'required',
        timeout: TIMEOUT_MS,
        extensions: { prf: { evalByCredential } } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
  } catch (error) {
    throw mapError(error);
  }
  if (!credential) throw new WebAuthnError('cancelled');
  const credentialId = toBase64Url(credential.rawId);
  const passkey = passkeys.find((item) => item.credentialId === credentialId);
  const output = prfFirst(credential);
  if (!passkey || !output) throw new WebAuthnError('prf_unsupported');
  try {
    return { credentialId, prfSalt: passkey.prfSalt, prfOutput: base64(output) };
  } finally {
    output.fill(0);
  }
}

/**
 * Creates a passkey with the PRF extension and returns its PRF output. When
 * the authenticator gives no PRF result at creation (most platform
 * authenticators), a second ceremony asks for it.
 */
export async function registerPrfPasskey(user: {
  rpName: string;
  name: string;
  displayName: string;
}): Promise<PrfResult> {
  if (typeof PublicKeyCredential === 'undefined') throw new WebAuthnError('unsupported');
  const prfSalt = newPrfSalt();
  let credential: PublicKeyCredential | null;
  try {
    credential = (await navigator.credentials.create({
      publicKey: {
        rp: { name: user.rpName },
        user: {
          id: randomBytes(16) as Uint8Array<ArrayBuffer>,
          name: user.name,
          displayName: user.displayName,
        },
        challenge: randomBytes(32) as Uint8Array<ArrayBuffer>,
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: { userVerification: 'required', residentKey: 'preferred' },
        attestation: 'none',
        timeout: TIMEOUT_MS,
        extensions: {
          prf: { eval: { first: decodePrfSalt(prfSalt) as Uint8Array<ArrayBuffer> } },
        } as AuthenticationExtensionsClientInputs,
      },
    })) as PublicKeyCredential | null;
  } catch (error) {
    throw mapError(error);
  }
  if (!credential) throw new WebAuthnError('cancelled');
  const results = credential.getClientExtensionResults() as { prf?: { enabled?: boolean } };
  if (results.prf?.enabled !== true) throw new WebAuthnError('prf_unsupported');
  const credentialId = toBase64Url(credential.rawId);
  const output = prfFirst(credential);
  if (!output) return evaluatePrf([{ credentialId, prfSalt }]);
  try {
    return { credentialId, prfSalt, prfOutput: base64(output) };
  } finally {
    output.fill(0);
  }
}
