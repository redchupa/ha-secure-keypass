/**
 * Passkey requests as plain JSON (M8): what the page script in the page's own
 * world hands the relay content script, and what comes back. No imports at
 * run time, so the two small page scripts stay small and self-contained;
 * shared/passkey-messages.ts checks the same shapes again in the service
 * worker, where it counts.
 */
import type { AssertionResponseJSON, RegistrationResponseJSON } from '@haskp/core/passkeys';

// ------------------------------------------------------------------ limits

export const PASSKEY_LIMITS = {
  /** Base64url characters of a challenge (KeePassXC checkLimits: at least 16). */
  challengeMin: 16,
  challengeMax: 4096,
  /** A user handle is 1 to 64 bytes: 86 base64url characters. */
  userHandleMax: 86,
  /** Credential ids up to 1023 bytes (CTAP limit). */
  credentialIdMax: 1366,
  descriptors: 256,
  transports: 16,
  params: 64,
  /** RP name, user name and display name. */
  name: 1024,
  rpId: 253,
  /** Enum-like strings the page may send (attestation, user verification, ...). */
  word: 64,
  /** Longest timeout passed on, in milliseconds. */
  timeout: 2 ** 31,
  /** The DOM event detail the relay accepts, in characters. */
  eventDetail: 1_000_000,
} as const;

// ------------------------------------------------------------------- shapes

/** A credential descriptor from the page; `id` is base64url. */
export interface WireDescriptor {
  type: string;
  id: string;
  transports?: string[];
}

/** `PublicKeyCredentialCreationOptions` as JSON (members the extension does not use dropped). */
export interface WireCreateOptions {
  rp: { id?: string; name: string };
  user: { id: string; name: string; displayName: string };
  challenge: string;
  pubKeyCredParams: { type: string; alg: number }[];
  timeout?: number;
  excludeCredentials: WireDescriptor[];
  authenticatorAttachment?: string;
  residentKey?: string;
  userVerification?: string;
  attestation?: string;
  /** The page asked for the `credProps` extension. */
  credProps: boolean;
}

/** `PublicKeyCredentialRequestOptions` as JSON. */
export interface WireGetOptions {
  challenge: string;
  timeout?: number;
  rpId?: string;
  allowCredentials: WireDescriptor[];
  userVerification?: string;
}

/** The DOMException (or TypeError) the page gets. */
export const PASSKEY_ERRORS = [
  'NotAllowedError',
  'InvalidStateError',
  'SecurityError',
  'NotSupportedError',
  'AbortError',
  'TypeError',
] as const;
export type PasskeyErrorName = (typeof PASSKEY_ERRORS)[number];

export type CredentialJSON = RegistrationResponseJSON | AssertionResponseJSON;

/** Service worker → relay → page: a credential, "ask the browser", or an error. */
export type PasskeyReply =
  | { result: 'credential'; credential: CredentialJSON }
  | { result: 'fallback' }
  | { result: 'error'; name: PasskeyErrorName };

/** The port a relay opens for one create or get. */
export const PASSKEY_PORT = 'haskp-passkey';

// ------------------------------------------------------- page <-> relay

/** Page script → relay, a JSON string in a `CustomEvent` on `document`. */
export const REQUEST_EVENT = 'haskp-passkeys-request';
/** Relay → page script. */
export const RESPONSE_EVENT = 'haskp-passkeys-response';

export type PageMessage =
  | { id: string; kind: 'status' }
  | { id: string; kind: 'create'; options: WireCreateOptions }
  | { id: string; kind: 'get'; options: WireGetOptions }
  /** The page's AbortSignal fired: the relay closes the request's port. */
  | { id: string; kind: 'abort' };

export type RelayMessage =
  /** Sent at once: the relay is there and has the request. */
  | { id: string; ack: true }
  | { id: string; status: { handled: boolean } }
  | { id: string; reply: PasskeyReply };

/** Request ids the page script makes (random, base64url). */
export function isRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(value);
}

/**
 * The relay's check of what the page script sent (a JSON string in the
 * event's detail): a request id and a known kind. The options are checked
 * where it counts, in the service worker.
 */
export function parsePageMessage(detail: unknown): PageMessage | null {
  if (typeof detail !== 'string' || detail.length > PASSKEY_LIMITS.eventDetail) return null;
  let value: unknown;
  try {
    value = JSON.parse(detail);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const message = value as Record<string, unknown>;
  if (!isRequestId(message.id)) return null;
  if (!['status', 'create', 'get', 'abort'].includes(message.kind as string)) return null;
  return message as unknown as PageMessage;
}

/** The service worker's answer in a shape the page script understands. */
export function isPasskeyReply(value: unknown): value is PasskeyReply {
  if (typeof value !== 'object' || value === null) return false;
  const reply = value as Record<string, unknown>;
  switch (reply.result) {
    case 'credential':
      return typeof reply.credential === 'object' && reply.credential !== null;
    case 'fallback':
      return true;
    case 'error':
      return (PASSKEY_ERRORS as readonly unknown[]).includes(reply.name);
    default:
      return false;
  }
}
