/**
 * Bitwarden JSON import, ported from KeePassXC src/format/BitwardenReader.cpp
 * (Copyright (C) KeePassXC Team, GPL-2.0-or-later or GPL-3.0; this port is part
 * of a GPL-3.0-or-later work).
 *
 * Password-protected ("encrypted": true) exports are decrypted the way
 * Bitwarden writes them: PBKDF2-SHA256 or Argon2id (salt hashed with SHA-256)
 * → HKDF-Expand("enc"/"mac") → AES-256-CBC with an HMAC-SHA256 over IV and
 * ciphertext. Only existing primitives are used (WebCrypto, hash-wasm); both
 * MACs are checked before anything is decrypted.
 *
 * Unlike KeePassXC, cards, identities and secure notes become typed items
 * (M10, `HASKP_TYPE`) with the identity's name and address kept in parts,
 * so the item forms and page fill can use them.
 */
import { argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';
import { fieldValue } from '../vault/entry-data';
import { normalizeMonth, normalizeYear, TYPE_ICONS, type ItemType } from '../vault/item-types';
import { setEntryType } from '../vault/item-values';
import type { Kdbx, KdbxEntry } from '../vault/kdbx';
import { ImportBuilder } from './build';
import { ImportError } from './errors';

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function base64Bytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

async function hmacSha256(
  key: Uint8Array<ArrayBuffer>,
  ...parts: Uint8Array[]
): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    key,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const data = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    data.set(part, offset);
    offset += part.length;
  }
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, data));
}

/** HKDF-Expand (RFC 5869) for one SHA-256 block: T(1) = HMAC(PRK, info ‖ 0x01). */
async function hkdfExpand32(
  prk: Uint8Array<ArrayBuffer>,
  info: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const block = await hmacSha256(prk, new TextEncoder().encode(info), new Uint8Array([1]));
  return new Uint8Array(block);
}

async function masterKey(json: Json, password: string): Promise<Uint8Array<ArrayBuffer>> {
  const salt = new TextEncoder().encode(text(json.salt));
  const secret = new TextEncoder().encode(password);
  const iterations = Number(json.kdfIterations);
  if (json.kdfType === 0) {
    if (!Number.isSafeInteger(iterations) || iterations <= 0)
      throw new ImportError('bitwarden_kdf');
    const key = await crypto.subtle.importKey('raw', secret, 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
      key,
      256,
    );
    return new Uint8Array(bits);
  }
  if (json.kdfType === 1) {
    const memory = Number(json.kdfMemory);
    const parallelism = Number(json.kdfParallelism);
    if (![iterations, memory, parallelism].every((n) => Number.isSafeInteger(n) && n > 0)) {
      throw new ImportError('bitwarden_kdf');
    }
    const hashedSalt = new Uint8Array(await crypto.subtle.digest('SHA-256', salt));
    const key = await argon2id({
      password: secret,
      salt: hashedSalt,
      iterations,
      memorySize: memory * 1024,
      parallelism,
      hashLength: 32,
      outputType: 'binary',
    });
    return new Uint8Array(key);
  }
  throw new ImportError('bitwarden_kdf');
}

/** "2.<iv>|<data>|<mac>" (Bitwarden EncString type 2: AES-CBC-256 + HMAC-SHA256). */
function encString(value: unknown): {
  iv: Uint8Array<ArrayBuffer>;
  data: Uint8Array<ArrayBuffer>;
  mac: Uint8Array;
} {
  const [type, body = ''] = text(value).split('.', 2);
  const [iv, data, mac] = body.split('|');
  if (type !== '2' || !iv || !data || !mac) throw new ImportError('bitwarden_format');
  return { iv: base64Bytes(iv), data: base64Bytes(data), mac: base64Bytes(mac) };
}

async function decryptExport(json: Json, password: string): Promise<Json> {
  if (!('kdfType' in json) || !('salt' in json))
    throw new ImportError('bitwarden_not_password_protected');
  const key = await masterKey(json, password);
  const encKey = await hkdfExpand32(key, 'enc');
  const macKey = await hkdfExpand32(key, 'mac');

  const validation = encString(json.encKeyValidation_DO_NOT_EDIT);
  if (!equalBytes(await hmacSha256(macKey, validation.iv, validation.data), validation.mac)) {
    throw new ImportError('wrong_password');
  }
  const payload = encString(json.data);
  if (!equalBytes(await hmacSha256(macKey, payload.iv, payload.data), payload.mac)) {
    throw new ImportError('bitwarden_corrupt');
  }
  const aes = await crypto.subtle.importKey('raw', encKey, 'AES-CBC', false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: payload.iv }, aes, payload.data);
  const parsed: unknown = JSON.parse(new TextDecoder().decode(plain));
  if (!isObject(parsed)) throw new ImportError('bitwarden_format');
  return parsed;
}

function parseDate(value: unknown): Date | null {
  const date = new Date(text(value));
  return text(value) && !Number.isNaN(date.getTime()) ? date : null;
}

/** Marks an imported item with its type and the type's icon (M10). */
function typeItem(entry: KdbxEntry, type: ItemType): void {
  setEntryType(entry, type);
  entry.icon = TYPE_ICONS[type];
}

function readItem(
  builder: ImportBuilder,
  item: Json,
  entry: KdbxEntry,
  labels: BitwardenLabels,
): void {
  if (item.favorite === true) builder.tag(entry, labels.favorite);
  // Bitwarden item type 2: secure note (only notes and custom fields).
  if (item.type === 2 && !isObject(item.login)) typeItem(entry, 'note');
  const login = item.login;
  if (isObject(login)) {
    entry.fields.set('UserName', text(login.username));
    entry.fields.set('Password', kdbxweb.ProtectedValue.fromString(text(login.password)));
    builder.additionalUrls(
      entry,
      list(login.uris).map((uri) => (isObject(uri) ? text(uri.uri) : '')),
    );
    if (text(login.totp)) builder.totp(entry, text(login.totp));
    for (const credential of list(login.fido2Credentials)) {
      if (!isObject(credential)) continue;
      const idHex = text(credential.credentialId).replace(/-/g, '');
      if (/^[0-9a-fA-F]+$/.test(idHex) && idHex.length % 2 === 0) {
        const bytes = new Uint8Array(idHex.match(/../g)!.map((pair) => Number.parseInt(pair, 16)));
        const id = btoa(String.fromCharCode(...bytes))
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/, '');
        builder.attribute(entry, 'KPEX_PASSKEY_CREDENTIAL_ID', id, true);
      }
      const keyValue = text(credential.keyValue);
      if (keyValue) {
        const standard = keyValue.replace(/-/g, '+').replace(/_/g, '/');
        const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4);
        builder.attribute(
          entry,
          'KPEX_PASSKEY_PRIVATE_KEY_PEM',
          `-----BEGIN PRIVATE KEY-----\n${padded}\n-----END PRIVATE KEY-----`,
          true,
        );
      }
      builder.attribute(entry, 'KPEX_PASSKEY_USERNAME', text(credential.userName));
      builder.attribute(entry, 'KPEX_PASSKEY_RELYING_PARTY', text(credential.rpId));
      builder.attribute(entry, 'KPEX_PASSKEY_USER_HANDLE', text(credential.userHandle), true);
      builder.tag(entry, labels.passkey);
    }
  }
  const identity = item.identity;
  if (isObject(identity)) {
    typeItem(entry, 'identity');
    const sensitive = new Set(['ssn', 'passportNumber', 'licenseNumber']);
    for (const key of [
      'title',
      'firstName',
      'middleName',
      'lastName',
      'company',
      'email',
      'phone',
      'address1',
      'address2',
      'address3',
      'city',
      'state',
      'postalCode',
      'country',
      'ssn',
      'passportNumber',
      'licenseNumber',
    ]) {
      const value = text(identity[key]);
      if (value) builder.attribute(entry, `identity_${key}`, value, sensitive.has(key));
    }
    const userName = text(identity.username);
    if (userName) {
      if (!fieldValue(entry, 'UserName')) entry.fields.set('UserName', userName);
      else builder.attribute(entry, 'identity_username', userName);
    }
  }
  const card = item.card;
  if (isObject(card)) {
    typeItem(entry, 'card');
    for (const key of ['cardholderName', 'brand', 'number', 'expMonth', 'expYear', 'code']) {
      let value = text(card[key]);
      if (key === 'expMonth') value = normalizeMonth(value);
      if (key === 'expYear') value = normalizeYear(value);
      if (value) builder.attribute(entry, `card_${key}`, value, key === 'code' || key === 'number');
    }
  }
  for (const field of list(item.fields)) {
    if (!isObject(field)) continue;
    builder.attribute(entry, text(field.name), text(field.value), field.type === 1);
  }
  builder.times(entry, parseDate(item.creationDate), parseDate(item.revisionDate));
  entry.history = [];
  for (const old of list(item.passwordHistory)) {
    if (!isObject(old)) continue;
    const when = parseDate(old.lastUsedDate);
    if (text(old.password) && when) builder.passwordHistory(entry, text(old.password), when);
  }
}

export interface BitwardenLabels {
  rootName: string;
  favorite: string;
  passkey: string;
}

export const DEFAULT_BITWARDEN_LABELS: BitwardenLabels = {
  rootName: 'Bitwarden Import',
  favorite: 'Favorite',
  passkey: 'Passkey',
};

/** Is this JSON a password-protected Bitwarden export (needs a password)? */
export function isEncryptedBitwarden(json: unknown): boolean {
  return isObject(json) && json.encrypted === true;
}

/** BitwardenReader::convert */
export async function importBitwarden(
  input: string,
  password = '',
  labels: BitwardenLabels = DEFAULT_BITWARDEN_LABELS,
): Promise<Kdbx> {
  let json: unknown;
  try {
    json = JSON.parse(input);
  } catch {
    throw new ImportError('invalid_json');
  }
  if (!isObject(json)) throw new ImportError('bitwarden_format');
  if (json.encrypted === true) json = await decryptExport(json, password);
  const vault = json as Json;
  const folderKey = 'folders' in vault ? 'folders' : 'collections';
  if (!(folderKey in vault) || !Array.isArray(vault.items))
    throw new ImportError('bitwarden_format');

  const builder = new ImportBuilder(labels.rootName);
  const folders = new Map<string, ReturnType<ImportBuilder['groupByPath']>>();
  for (const folder of list(vault[folderKey])) {
    if (!isObject(folder)) continue;
    folders.set(text(folder.id), builder.groupByPath(text(folder.name)));
  }
  for (const raw of vault.items) {
    if (!isObject(raw)) continue;
    let folderId = text(raw.folderId);
    if (!folderId) folderId = text(list(raw.collectionIds)[0]);
    const group = folders.get(folderId) ?? builder.root;
    const entry = builder.entry(group, { title: text(raw.name), notes: text(raw.notes) });
    readItem(builder, raw, entry, labels);
  }
  return builder.db;
}
