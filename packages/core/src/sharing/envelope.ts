/**
 * Envelopes of shared vaults (PLAN.md M9) as they travel: the shapes the
 * frame, the shell and the extension check. No cryptography here, so the
 * shell can check and forward envelopes without bundling the HPKE code.
 *
 * An envelope is one member's sealed copy of a vault key: ciphertext only
 * the member's sharing key opens (invariant I1).
 */

export const KEY_ID_RE = /^[0-9a-f]{16}$/;
export const USER_ID_RE = /^[0-9a-f]{32}$/;
/** An X25519 public key (32 bytes) in base64url without padding. */
export const KEY_B64_RE = /^[A-Za-z0-9_-]{43}$/;
/** 32 bytes of vault key + 16 bytes of AES-GCM tag. */
export const CT_B64_RE = /^[A-Za-z0-9_-]{64}$/;
/** The owner and at most ten members (the server's `MAX_SHARE_MEMBERS`). */
export const MAX_ENVELOPES = 11;

/** One member's sealed copy of a vault key, as the server stores it. */
export interface Envelope {
  /** The recipient's key id. */
  key_id: string;
  sender_key_id: string;
  sender_public_key: string;
  /** The vault's `credentials_epoch` the key belongs to. */
  epoch: number;
  enc: string;
  ct: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function own(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

const ENVELOPE_KEYS = ['key_id', 'sender_key_id', 'sender_public_key', 'epoch', 'enc', 'ct'];

/** Exactly the envelope fields, each well formed. */
export function isEnvelope(value: unknown): value is Envelope {
  if (!isObject(value)) return false;
  if (Object.keys(value).some((key) => !ENVELOPE_KEYS.includes(key))) return false;
  const text = (key: string, re: RegExp) => {
    const field = own(value, key);
    return typeof field === 'string' && re.test(field);
  };
  const epoch = own(value, 'epoch');
  return (
    text('key_id', KEY_ID_RE) &&
    text('sender_key_id', KEY_ID_RE) &&
    text('sender_public_key', KEY_B64_RE) &&
    text('enc', KEY_B64_RE) &&
    text('ct', CT_B64_RE) &&
    Number.isSafeInteger(epoch) &&
    (epoch as number) >= 0 &&
    (epoch as number) <= 0xffffffff
  );
}

/** Envelopes by Home Assistant user id, as a new vault or a key rotation carries them. */
export function isEnvelopeMap(value: unknown): value is Record<string, Envelope> {
  if (!isObject(value)) return false;
  const users = Object.keys(value);
  return (
    users.length >= 1 &&
    users.length <= MAX_ENVELOPES &&
    users.every((userId) => USER_ID_RE.test(userId) && isEnvelope(value[userId]))
  );
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** Encodes envelopes for the `X-HASKP-Envelopes` header: base64url of their JSON. */
export function encodeEnvelopes(envelopes: Record<string, Envelope>): string {
  return toBase64Url(new TextEncoder().encode(JSON.stringify(envelopes)));
}
