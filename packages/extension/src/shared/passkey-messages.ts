/**
 * Passkey messages (M8, PLAN.md "M8 구현 메모"):
 *
 *   page (MAIN world) ──DOM event──▶ relay (content script) ──port──▶ service worker
 *   consent window ──PasskeyWindowRequest──▶ service worker
 *
 * The page script turns the page's `navigator.credentials` options into
 * plain JSON (binary values as base64url). Everything here comes from the
 * page and is checked again: exact keys, types and sizes. The origin is never
 * part of a message; the service worker takes it from `sender` (I4).
 *
 * Each create or get is one port (`PASSKEY_PORT`): the relay posts the
 * request, the service worker posts the reply. The port closes when the
 * page goes away or aborts, which ends the request and its window.
 */
import {
  isRequestId,
  PASSKEY_LIMITS,
  type PasskeyErrorName,
  type PasskeyReply,
  type WireCreateOptions,
  type WireDescriptor,
  type WireGetOptions,
} from '../passkeys/wire';
import { matches, shapeOf, type GroupChoice } from './messages';

export {
  isPasskeyReply,
  isRequestId,
  PASSKEY_ERRORS,
  PASSKEY_LIMITS,
  PASSKEY_PORT,
  type CredentialJSON,
  type PasskeyErrorName,
  type PasskeyReply,
  type WireCreateOptions,
  type WireDescriptor,
  type WireGetOptions,
} from '../passkeys/wire';

/**
 * Relay → service worker: `pk.status` as a message, `pk.create` and `pk.get`
 * as the first message on a `PASSKEY_PORT`. `sameOriginWithAncestors` is
 * worked out by the relay itself.
 */
export type PasskeyPageRequest =
  | { kind: 'pk.status' }
  | { kind: 'pk.create'; sameOriginWithAncestors: boolean; options: WireCreateOptions }
  | { kind: 'pk.get'; sameOriginWithAncestors: boolean; options: WireGetOptions };

/** Whether the extension answers passkey requests of this frame at all. */
export interface PasskeyStatus {
  handled: boolean;
}

/** A passkey of the site in the vault, as the consent window lists it (no secrets). */
export interface PasskeyChoice {
  entryId: string;
  title: string;
  username: string;
  groupName: string;
}

/** What the consent window shows; names come from the page (text only, I9). */
export interface PasskeyPrompt {
  kind: 'create' | 'get';
  /** The page origin, from the service worker (I4). */
  origin: string;
  rpId: string;
  rpName: string;
  userName: string;
  userDisplayName: string;
  state: 'signed_out' | 'locked' | 'ready';
  /** "Use another device" is offered (the fallback setting). */
  fallback: boolean;
  /** get: this site's passkeys in the vault. */
  candidates: PasskeyChoice[];
  /** create: the vault holds one of the credentials the page excludes. */
  excluded: boolean;
  /** create: entries with a passkey of this site for the same user. */
  sameUser: PasskeyChoice[];
  /** create: where a new entry can go, and the preselected group (null: none known). */
  groups: GroupChoice[];
  groupId: string | null;
  /** Milliseconds before the request times out. */
  expiresIn: number;
}

/** Consent window → service worker. */
export type PasskeyWindowRequest =
  | { kind: 'passkey.data'; id: string }
  | { kind: 'passkey.ping'; id: string }
  | { kind: 'passkey.sign'; id: string; entryId: string }
  | { kind: 'passkey.save'; id: string; groupId: string | null; entryId: string | null }
  | { kind: 'passkey.fallback'; id: string }
  | { kind: 'passkey.cancel'; id: string }
  | { kind: 'passkey.excluded'; id: string };

// --------------------------------------------------------------- validation

type Check = (value: unknown) => boolean;

const isText =
  (max: number): Check =>
  (value) =>
    typeof value === 'string' && value.length <= max;
const isWord: Check = isText(PASSKEY_LIMITS.word);
const isBase64Url =
  (min: number, max: number): Check =>
  (value) =>
    typeof value === 'string' &&
    value.length >= min &&
    value.length <= max &&
    /^[A-Za-z0-9_-]*$/.test(value);
const isList =
  (max: number, item: Check): Check =>
  (value) =>
    Array.isArray(value) && value.length <= max && value.every(item);
const isBoolean: Check = (value) => typeof value === 'boolean';
const isTimeout: Check = (value) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2 ** 31;
const isEntryId: Check = (value) =>
  typeof value === 'string' && value.length > 0 && value.length <= 64;
const isGroupIdOrNull: Check = (value) =>
  value === null || (typeof value === 'string' && /^[A-Za-z0-9+/]{22}==$/.test(value));
const isEntryIdOrNull: Check = (value) => value === null || isEntryId(value);

const isDescriptor: Check = (value) =>
  matches(
    value,
    { type: isWord, id: isBase64Url(1, PASSKEY_LIMITS.credentialIdMax) },
    { transports: isList(PASSKEY_LIMITS.transports, isWord) },
  );
const isParam: Check = (value) =>
  matches(value, {
    type: isWord,
    alg: (alg) => typeof alg === 'number' && Number.isSafeInteger(alg),
  });

const isCreateOptions: Check = (value) =>
  matches(
    value,
    {
      rp: (rp) =>
        matches(rp, { name: isText(PASSKEY_LIMITS.name) }, { id: isText(PASSKEY_LIMITS.rpId) }),
      user: (user) =>
        matches(user, {
          id: isBase64Url(0, PASSKEY_LIMITS.userHandleMax),
          name: isText(PASSKEY_LIMITS.name),
          displayName: isText(PASSKEY_LIMITS.name),
        }),
      challenge: isBase64Url(0, PASSKEY_LIMITS.challengeMax),
      pubKeyCredParams: isList(PASSKEY_LIMITS.params, isParam),
      excludeCredentials: isList(PASSKEY_LIMITS.descriptors, isDescriptor),
      credProps: isBoolean,
    },
    {
      timeout: isTimeout,
      authenticatorAttachment: isWord,
      residentKey: isWord,
      userVerification: isWord,
      attestation: isWord,
    },
  );

const isGetOptions: Check = (value) =>
  matches(
    value,
    {
      challenge: isBase64Url(0, PASSKEY_LIMITS.challengeMax),
      allowCredentials: isList(PASSKEY_LIMITS.descriptors, isDescriptor),
    },
    { timeout: isTimeout, rpId: isText(PASSKEY_LIMITS.rpId), userVerification: isWord },
  );

const PAGE_SHAPES: Record<PasskeyPageRequest['kind'], Record<string, Check>> = {
  'pk.status': {},
  'pk.create': { sameOriginWithAncestors: isBoolean, options: isCreateOptions },
  'pk.get': { sameOriginWithAncestors: isBoolean, options: isGetOptions },
};

const WINDOW_SHAPES: Record<PasskeyWindowRequest['kind'], Record<string, Check>> = {
  'passkey.data': { id: isRequestId },
  'passkey.ping': { id: isRequestId },
  'passkey.sign': { id: isRequestId, entryId: isEntryId },
  'passkey.save': { id: isRequestId, groupId: isGroupIdOrNull, entryId: isEntryIdOrNull },
  'passkey.fallback': { id: isRequestId },
  'passkey.cancel': { id: isRequestId },
  'passkey.excluded': { id: isRequestId },
};

function parse<T>(message: unknown, shapes: Record<string, Record<string, Check>>): T | null {
  if (typeof message !== 'object' || message === null || Array.isArray(message)) return null;
  const record = message as Record<string, unknown>;
  if (record.to !== 'background') return null;
  const shape = shapeOf(shapes, record.kind);
  if (!shape) return null;
  const { to: _to, ...rest } = record;
  return matches(rest, { kind: () => true, ...shape }) ? (rest as T) : null;
}

/** Service worker side: a well-formed request from the passkey relay, else null. */
export function parsePasskeyPageRequest(message: unknown): PasskeyPageRequest | null {
  return parse<PasskeyPageRequest>(message, PAGE_SHAPES);
}

/** Service worker side: a well-formed request from the consent window, else null. */
export function parsePasskeyWindowRequest(message: unknown): PasskeyWindowRequest | null {
  return parse<PasskeyWindowRequest>(message, WINDOW_SHAPES);
}
