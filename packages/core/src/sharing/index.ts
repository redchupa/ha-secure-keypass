/**
 * Shared vaults (PLAN.md M9): sharing keys, vault key envelopes and the
 * records kept inside vaults.
 *
 *   - A Home Assistant user who shares has one X25519 sharing key. The
 *     private half lives in one of the user's own vaults (meta custom data
 *     `HASKP_IDENTITY`), the public half on the server.
 *   - A shared vault is an ordinary KDBX 4 vault whose master password is a
 *     random 256-bit vault key (base64url). Every member gets that key sealed
 *     to their public key with HPKE in auth mode (the owner is the sender),
 *     bound to the vault, the key epoch and the member.
 *   - The shared vault pins the keys it was sealed to (`HASKP_SHARE`), so a
 *     key rotation after a member leaves never takes keys from the server
 *     again. Members pin the owner's key in their own vault the first time
 *     they open the vault (`HASKP_TRUST`) and refuse a different one later.
 *
 * Only envelopes and public keys leave the device (I1).
 */
import type { Kdbx } from '../vault/kdbx';
import { effLargeWords } from '../generator/passphrase';
import {
  HpkeError,
  generateKeyPair,
  open,
  publicKeyOf,
  seal,
  x25519Supported,
  type X25519KeyPair,
} from './hpke';

import {
  KEY_B64_RE,
  KEY_ID_RE,
  USER_ID_RE,
  isEnvelope,
  toBase64Url,
  type Envelope,
} from './envelope';

export { HpkeError, x25519Supported } from './hpke';
export {
  CT_B64_RE,
  encodeEnvelopes,
  isEnvelope,
  isEnvelopeMap,
  KEY_B64_RE,
  KEY_ID_RE,
  MAX_ENVELOPES,
  toBase64Url,
  USER_ID_RE,
  type Envelope,
} from './envelope';

export const IDENTITY_KEY = 'HASKP_IDENTITY';
export const SHARE_KEY = 'HASKP_SHARE';
export const TRUST_KEY = 'HASKP_TRUST';
export const VAULT_KEY_BYTES = 32;
/** Members besides the owner (also enforced by the server). */
export const MAX_MEMBERS = 10;
export const FINGERPRINT_WORDS = 5;

const ENVELOPE_INFO = 'haskp-vault-key/v1';
const KEY_ID_INFO = 'haskp-key-id-v1';
const FINGERPRINT_INFO = 'haskp-fingerprint-v1';

const VAULT_ID_RE = /^[0-9a-f]{32}$/;

export class SharingError extends Error {
  constructor(
    readonly code:
      | 'unsupported'
      | 'bad_record'
      | 'no_identity'
      | 'wrong_recipient'
      | 'envelope_failed'
      | 'owner_key_changed'
      | 'not_pinned',
  ) {
    super(`sharing: ${code}`);
    this.name = 'SharingError';
  }
}

// ------------------------------------------------------------------ bytes

const encoder = new TextEncoder();

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new SharingError('bad_record');
  const body = text.replaceAll('-', '+').replaceAll('_', '/');
  const binary = atob(body + '='.repeat((4 - (body.length % 4)) % 4));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256(...parts: Uint8Array[]): Promise<Uint8Array<ArrayBuffer>> {
  const total = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    total.set(part, offset);
    offset += part.length;
  }
  return new Uint8Array(await crypto.subtle.digest('SHA-256', total));
}

// --------------------------------------------------------------- identity

/** A user's sharing key as kept in their vault. */
export interface Identity {
  keyId: string;
  privateKey: Uint8Array<ArrayBuffer>;
  publicKey: Uint8Array<ArrayBuffer>;
  created: string;
}

/** A sharing key's public half as the server lists it. */
export interface PublicKeyInfo {
  key_id: string;
  public_key: string;
}

/** Short, stable name of a public key: SHA-256("haskp-key-id-v1" ‖ key), first 8 bytes. */
export async function keyIdOf(publicKey: Uint8Array): Promise<string> {
  return hex((await sha256(encoder.encode(KEY_ID_INFO), publicKey)).subarray(0, 8));
}

export async function createIdentity(now: Date = new Date()): Promise<Identity> {
  let pair: X25519KeyPair;
  try {
    pair = await generateKeyPair();
  } catch (caught) {
    if (caught instanceof HpkeError && caught.code === 'unsupported')
      throw new SharingError('unsupported');
    throw caught;
  }
  return {
    keyId: await keyIdOf(pair.publicKey),
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    created: now.toISOString(),
  };
}

export function publicInfo(identity: Identity): PublicKeyInfo {
  return { key_id: identity.keyId, public_key: toBase64Url(identity.publicKey) };
}

function own(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Checks a public key record from the server or a vault. */
export function isPublicKeyInfo(value: unknown): value is PublicKeyInfo {
  if (!isObject(value)) return false;
  const keyId = own(value, 'key_id');
  const publicKey = own(value, 'public_key');
  return (
    typeof keyId === 'string' &&
    KEY_ID_RE.test(keyId) &&
    typeof publicKey === 'string' &&
    KEY_B64_RE.test(publicKey)
  );
}

/** The identity stored in a vault, or `null` when it has none (or it is damaged). */
export function readIdentity(db: Kdbx): Identity | null {
  const raw = db.meta.customData.get(IDENTITY_KEY)?.value;
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed) || own(parsed, 'v') !== 1) return null;
    const keyId = own(parsed, 'key_id');
    const privateKey = own(parsed, 'private_key');
    const publicKey = own(parsed, 'public_key');
    const created = own(parsed, 'created');
    if (
      typeof keyId !== 'string' ||
      !KEY_ID_RE.test(keyId) ||
      typeof privateKey !== 'string' ||
      !KEY_B64_RE.test(privateKey) ||
      typeof publicKey !== 'string' ||
      !KEY_B64_RE.test(publicKey)
    )
      return null;
    return {
      keyId,
      privateKey: fromBase64Url(privateKey),
      publicKey: fromBase64Url(publicKey),
      created: typeof created === 'string' ? created : '',
    };
  } catch {
    return null;
  }
}

/** Confirms the halves belong together and the key id matches (a damaged record fails). */
export async function verifyIdentity(identity: Identity): Promise<boolean> {
  try {
    const derived = await publicKeyOf(identity.privateKey);
    return (
      toBase64Url(derived) === toBase64Url(identity.publicKey) &&
      (await keyIdOf(identity.publicKey)) === identity.keyId
    );
  } catch {
    return false;
  }
}

export function writeIdentity(db: Kdbx, identity: Identity): void {
  db.meta.customData.set(IDENTITY_KEY, {
    value: JSON.stringify({
      v: 1,
      key_id: identity.keyId,
      private_key: toBase64Url(identity.privateKey),
      public_key: toBase64Url(identity.publicKey),
      created: identity.created,
    }),
    lastModified: new Date(),
  });
  db.meta.settingsChanged = new Date();
}

export function removeIdentity(db: Kdbx): void {
  if (db.meta.customData.delete(IDENTITY_KEY)) db.meta.settingsChanged = new Date();
}

/**
 * Five words from the EFF large list (64 bits) naming a user's key, to
 * compare out of band: SHA-256("haskp-fingerprint-v1" ‖ user id ‖ 0 ‖ key),
 * the first 10 bytes read as base-7776 digits.
 */
export async function fingerprint(userId: string, publicKey: Uint8Array): Promise<string[]> {
  const digest = await sha256(
    encoder.encode(FINGERPRINT_INFO),
    encoder.encode(userId),
    new Uint8Array([0]),
    publicKey,
  );
  const words = effLargeWords();
  let value = 0n;
  for (const byte of digest.subarray(0, 10)) value = (value << 8n) | BigInt(byte);
  const out: string[] = [];
  const base = BigInt(words.length);
  for (let i = 0; i < FINGERPRINT_WORDS; i++) {
    out.push(words[Number(value % base)]!);
    value /= base;
  }
  return out;
}

// ---------------------------------------------------------------- vault key

export function newVaultKey(): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(VAULT_KEY_BYTES));
}

/** The master password of a shared vault: its key in base64url (43 characters). */
export function vaultKeyPassword(vaultKey: Uint8Array): string {
  if (vaultKey.length !== VAULT_KEY_BYTES) throw new SharingError('bad_record');
  return toBase64Url(vaultKey);
}

// ---------------------------------------------------------------- envelopes

function envelopeInfo(vaultId: string, epoch: number, userId: string, keyId: string): Uint8Array {
  return encoder.encode([ENVELOPE_INFO, vaultId, String(epoch), userId, keyId].join('\0'));
}

export interface Recipient extends PublicKeyInfo {
  user_id: string;
}

/** Seals a vault key to one member (HPKE auth mode, the owner's identity as sender). */
export async function sealVaultKey(options: {
  vaultKey: Uint8Array;
  vaultId: string;
  epoch: number;
  recipient: Recipient;
  sender: Identity;
}): Promise<Envelope> {
  const { vaultKey, vaultId, epoch, recipient, sender } = options;
  if (
    vaultKey.length !== VAULT_KEY_BYTES ||
    !VAULT_ID_RE.test(vaultId) ||
    !USER_ID_RE.test(recipient.user_id) ||
    !isPublicKeyInfo(recipient) ||
    !Number.isSafeInteger(epoch) ||
    epoch < 0
  )
    throw new SharingError('bad_record');
  const { enc, ct } = await seal({
    recipientPublicKey: fromBase64Url(recipient.public_key),
    senderPrivateKey: sender.privateKey,
    info: envelopeInfo(vaultId, epoch, recipient.user_id, recipient.key_id),
    plaintext: vaultKey,
  });
  return {
    key_id: recipient.key_id,
    sender_key_id: sender.keyId,
    sender_public_key: toBase64Url(sender.publicKey),
    epoch,
    enc: toBase64Url(enc),
    ct: toBase64Url(ct),
  };
}

/** Opens this user's envelope with their identity; throws `wrong_recipient` or `envelope_failed`. */
export async function openVaultKey(options: {
  envelope: Envelope;
  vaultId: string;
  userId: string;
  identity: Identity;
}): Promise<Uint8Array<ArrayBuffer>> {
  const { envelope, vaultId, userId, identity } = options;
  if (!isEnvelope(envelope)) throw new SharingError('bad_record');
  if (envelope.key_id !== identity.keyId) throw new SharingError('wrong_recipient');
  try {
    const key = await open({
      enc: fromBase64Url(envelope.enc),
      ct: fromBase64Url(envelope.ct),
      recipientPrivateKey: identity.privateKey,
      senderPublicKey: fromBase64Url(envelope.sender_public_key),
      info: envelopeInfo(vaultId, envelope.epoch, userId, envelope.key_id),
    });
    if (key.length !== VAULT_KEY_BYTES) throw new SharingError('envelope_failed');
    return key;
  } catch (caught) {
    if (caught instanceof SharingError) throw caught;
    if (caught instanceof HpkeError && caught.code === 'unsupported')
      throw new SharingError('unsupported');
    throw new SharingError('envelope_failed');
  }
}

// ------------------------------------------------- pins inside the shared vault

/** `HASKP_SHARE`: the keys a shared vault is sealed to, written by its owner. */
export interface ShareRecord {
  v: 1;
  vault_id: string;
  owner: Recipient;
  members: Record<string, PublicKeyInfo>;
}

function parseRecipient(value: unknown): Recipient | null {
  if (!isPublicKeyInfo(value)) return null;
  const userId = own(value as unknown as Record<string, unknown>, 'user_id');
  return typeof userId === 'string' && USER_ID_RE.test(userId)
    ? { user_id: userId, key_id: value.key_id, public_key: value.public_key }
    : null;
}

export function readShare(db: Kdbx): ShareRecord | null {
  const raw = db.meta.customData.get(SHARE_KEY)?.value;
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed) || own(parsed, 'v') !== 1) return null;
    const vaultId = own(parsed, 'vault_id');
    const owner = parseRecipient(own(parsed, 'owner'));
    const members = own(parsed, 'members');
    if (typeof vaultId !== 'string' || !VAULT_ID_RE.test(vaultId) || !owner || !isObject(members))
      return null;
    const pins: Record<string, PublicKeyInfo> = {};
    for (const userId of Object.keys(members)) {
      const pin = own(members, userId);
      if (!USER_ID_RE.test(userId) || !isPublicKeyInfo(pin)) return null;
      pins[userId] = { key_id: pin.key_id, public_key: pin.public_key };
    }
    return { v: 1, vault_id: vaultId, owner, members: pins };
  } catch {
    return null;
  }
}

export function writeShare(db: Kdbx, record: ShareRecord): void {
  // KDBX 4.1 keeps the custom data time, so the owner's newest record wins
  // a merge with a member's older copy (kdbxweb mergeMapWithDates keeps the
  // local value on a tie). Files keep whole seconds: the new time is at
  // least one second after the record it replaces.
  if (db.versionMajor === 4 && db.versionMinor < 1) db.header.versionMinor = 1;
  const previous = db.meta.customData.get(SHARE_KEY)?.lastModified?.getTime() ?? 0;
  const lastModified = new Date(Math.max(Date.now(), previous + 1000));
  db.meta.customData.set(SHARE_KEY, { value: JSON.stringify(record), lastModified });
  db.meta.settingsChanged = new Date();
}

// --------------------------------------------- the owner's key, pinned by members

/** `HASKP_TRUST` in a member's identity vault: owners' keys seen so far, by user id. */
export type TrustRecord = Record<string, PublicKeyInfo>;

export function readTrust(db: Kdbx): TrustRecord {
  const raw = db.meta.customData.get(TRUST_KEY)?.value;
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed) || own(parsed, 'v') !== 1) return {};
    const keys = own(parsed, 'keys');
    if (!isObject(keys)) return {};
    const out: TrustRecord = {};
    for (const userId of Object.keys(keys)) {
      const pin = own(keys, userId);
      if (USER_ID_RE.test(userId) && isPublicKeyInfo(pin))
        out[userId] = { key_id: pin.key_id, public_key: pin.public_key };
    }
    return out;
  } catch {
    return {};
  }
}

export function writeTrust(db: Kdbx, trust: TrustRecord): void {
  db.meta.customData.set(TRUST_KEY, {
    value: JSON.stringify({ v: 1, keys: trust }),
    lastModified: new Date(),
  });
  db.meta.settingsChanged = new Date();
}

export type OwnerCheck = 'self' | 'trusted' | 'new' | 'changed';

/**
 * Compares the key an envelope came from with what this member has seen
 * from that owner before. `new` means first contact (the caller pins it with
 * `trustOwner`), `changed` means refuse until the user accepts the new key.
 */
export function checkOwner(
  trust: TrustRecord,
  identity: Identity,
  ownerId: string,
  envelope: Envelope,
): OwnerCheck {
  if (envelope.sender_key_id === identity.keyId) return 'self';
  const pinned = trust[ownerId];
  if (!pinned) return 'new';
  return pinned.key_id === envelope.sender_key_id &&
    pinned.public_key === envelope.sender_public_key
    ? 'trusted'
    : 'changed';
}

export function trustOwner(db: Kdbx, ownerId: string, envelope: Envelope): void {
  if (!USER_ID_RE.test(ownerId)) throw new SharingError('bad_record');
  writeTrust(db, {
    ...readTrust(db),
    [ownerId]: { key_id: envelope.sender_key_id, public_key: envelope.sender_public_key },
  });
}

// ------------------------------------------------------------------ rotation

/**
 * Seals a new vault key for a rotation: the owner and every current member,
 * each to the key the vault pinned. A member without a pin stops the
 * rotation (`not_pinned`): taking a fresh key from the server here would let
 * it slip in its own.
 */
export async function sealForMembers(options: {
  vaultKey: Uint8Array;
  vaultId: string;
  epoch: number;
  ownerId: string;
  owner: Identity;
  memberIds: readonly string[];
  share: ShareRecord | null;
}): Promise<Record<string, Envelope>> {
  const { vaultKey, vaultId, epoch, ownerId, owner, memberIds, share } = options;
  const out: Record<string, Envelope> = {};
  out[ownerId] = await sealVaultKey({
    vaultKey,
    vaultId,
    epoch,
    recipient: { user_id: ownerId, ...publicInfo(owner) },
    sender: owner,
  });
  for (const userId of memberIds) {
    if (userId === ownerId) continue;
    const pin = share?.members[userId];
    if (!pin) throw new SharingError('not_pinned');
    out[userId] = await sealVaultKey({
      vaultKey,
      vaultId,
      epoch,
      recipient: { user_id: userId, ...pin },
      sender: owner,
    });
  }
  return out;
}

/** The `HASKP_SHARE` record after a rotation: the owner's current key, pins of current members only. */
export function shareAfterRotation(
  vaultId: string,
  ownerId: string,
  owner: Identity,
  memberIds: readonly string[],
  previous: ShareRecord | null,
): ShareRecord {
  const members: Record<string, PublicKeyInfo> = {};
  for (const userId of memberIds) {
    const pin = previous?.members[userId];
    if (userId !== ownerId && pin) members[userId] = pin;
  }
  return { v: 1, vault_id: vaultId, owner: { user_id: ownerId, ...publicInfo(owner) }, members };
}

export async function sharingAvailable(): Promise<boolean> {
  return x25519Supported();
}
