/**
 * KeePassXC's `.passkey` file: one passkey as JSON with the keys
 * `credentialId`, `privateKey`, `relyingParty`, `url`, `userHandle` and
 * `username`, written the way Qt writes it (sorted keys, four-space indent,
 * final newline). Several files export as one zip.
 *
 * Port of KeePassXC src/gui/passkeys/PasskeyExporter.cpp and
 * PasskeyImporter.cpp, Copyright (C) KeePassXC Team, GPL-3.0-or-later.
 */
import { unzipSync, zipSync } from 'fflate';
import { fieldText, type Kdbx, type KdbxEntry, type KdbxGroup } from '../vault/kdbx';
import {
  addPasskeyEntry,
  credentialIdOf,
  KPEX_PASSKEY_PRIVATE_KEY_PEM,
  KPEX_PASSKEY_RELYING_PARTY,
  KPEX_PASSKEY_USER_HANDLE,
  passkeyUsernameOf,
  setEntryPasskey,
  type AttributeLookup,
  type StoredPasskey,
} from './entry';
import { looksLikePrivateKeyPem } from './keys';

/** The keys of a `.passkey` file, in the order Qt writes them. */
export const PASSKEY_FILE_KEYS = [
  'credentialId',
  'privateKey',
  'relyingParty',
  'url',
  'userHandle',
  'username',
] as const;

export type PasskeyFile = Record<(typeof PASSKEY_FILE_KEYS)[number], string>;

/** Far more than a passkey file needs (an RSA key is under 2 KiB). */
export const MAX_PASSKEY_FILE_BYTES = 64 * 1024;

export type PasskeyFileResult =
  | { ok: true; file: PasskeyFile }
  | { ok: false; error: 'invalid'; missing?: undefined }
  | { ok: false; error: 'missing_fields'; missing: string[] }
  | { ok: false; error: 'bad_private_key'; missing?: undefined };

/** PasskeyImporter::importSelectedFile without the dialogs. */
export function parsePasskeyFile(text: string): PasskeyFileResult {
  if (text.length > MAX_PASSKEY_FILE_BYTES) return { ok: false, error: 'invalid' };
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { ok: false, error: 'invalid' };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { ok: false, error: 'invalid' };
  }
  const record = data as Record<string, unknown>;
  const missing = PASSKEY_FILE_KEYS.filter((key) => !Object.hasOwn(record, key));
  if (missing.length > 0) return { ok: false, error: 'missing_fields', missing };
  const file = {} as PasskeyFile;
  for (const key of PASSKEY_FILE_KEYS) {
    const value = record[key];
    // KeePassXC reads every value with toString(): anything but text is empty.
    file[key] = typeof value === 'string' ? value : '';
  }
  if (!looksLikePrivateKeyPem(file.privateKey)) return { ok: false, error: 'bad_private_key' };
  return { ok: true, file };
}

/**
 * The `.passkey` contents of a set of attributes and an entry URL
 * (PasskeyExporter::exportSelectedEntry); null without a private key.
 */
export function passkeyFileFromAttributes(get: AttributeLookup, url: string): PasskeyFile | null {
  const privateKey = get(KPEX_PASSKEY_PRIVATE_KEY_PEM) ?? '';
  if (!privateKey) return null;
  return {
    credentialId: credentialIdOf(get),
    privateKey,
    relyingParty: get(KPEX_PASSKEY_RELYING_PARTY) ?? '',
    url,
    userHandle: get(KPEX_PASSKEY_USER_HANDLE) ?? '',
    username: passkeyUsernameOf(get),
  };
}

/** The `.passkey` contents of an entry (PasskeyExporter::exportSelectedEntry). */
export function passkeyFileFromEntry(entry: KdbxEntry): PasskeyFile | null {
  return passkeyFileFromAttributes(
    (name) => (entry.fields.has(name) ? fieldText(entry, name) : undefined),
    fieldText(entry, 'URL'),
  );
}

/** QJsonDocument::toJson(Indented) of the file: keys sorted, four spaces, final newline. */
export function serializePasskeyFile(file: PasskeyFile): string {
  const ordered: Record<string, string> = {};
  for (const key of PASSKEY_FILE_KEYS) ordered[key] = file[key];
  return `${JSON.stringify(ordered, null, 4)}\n`;
}

/** Tools::cleanFilename plus the extension; backslashes go too. */
export function passkeyFileName(title: string): string {
  const clean = title
    .replaceAll('/', '_')
    .replaceAll('\\', '_')
    .replace(/[:*?"<>|]/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  return `${clean || 'passkey'}.passkey`;
}

/** One zip with a `.passkey` file per entry; equal names get " (2)", " (3)", … */
export function passkeyZip(files: ReadonlyArray<{ title: string; file: PasskeyFile }>): Uint8Array {
  const used = new Set<string>();
  const contents: Record<string, Uint8Array> = {};
  for (const { title, file } of files) {
    const base = passkeyFileName(title);
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) {
      name = base.replace(/\.passkey$/, ` (${n}).passkey`);
    }
    used.add(name.toLowerCase());
    contents[name] = new TextEncoder().encode(serializePasskeyFile(file));
  }
  return zipSync(contents, { level: 6, mtime: new Date('2000-01-01T00:00:00Z') });
}

/**
 * The passkey a `.passkey` file holds. Files carry no flags; imported
 * passkeys get BE and BS set, as KeePassXC writes them.
 */
export function storedPasskeyFromFile(file: PasskeyFile): StoredPasskey {
  return {
    rpId: file.relyingParty,
    username: file.username,
    credentialId: file.credentialId,
    userHandle: file.userHandle,
    privateKeyPem: file.privateKey,
    backupEligible: true,
    backupState: true,
  };
}

/**
 * Imports a `.passkey` file (PasskeyImporter::showImportDialog): onto an
 * existing entry, or as a new entry in `group`. The relying party is also the
 * display name, as in KeePassXC. Returns the entry id.
 */
export function importPasskeyFile(
  db: Kdbx,
  file: PasskeyFile,
  target: { entry: KdbxEntry } | { group: KdbxGroup },
): string {
  const passkey = storedPasskeyFromFile(file);
  if ('entry' in target) {
    setEntryPasskey(db, target.entry, passkey);
    return target.entry.uuid.id;
  }
  return addPasskeyEntry(db, target.group, { url: file.url, rpName: file.relyingParty, passkey });
}

/** At most this many `.passkey` files are read from one zip. */
export const MAX_PASSKEY_ZIP_FILES = 1000;

/** A file the user picked: a `.passkey` file, or a zip of them (as exported here). */
export interface PickedPasskeyFile {
  name: string;
  bytes: Uint8Array;
}

/** Each `.passkey` file found, by name, with its parse result. */
export interface PasskeyFileRead {
  name: string;
  result: PasskeyFileResult;
}

function isZip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/**
 * Reads picked files: each `.passkey` file, and every `.passkey` file inside a
 * zip (other names and files larger than a passkey file needs are skipped).
 * A zip that cannot be read, or that holds no `.passkey` file, is one
 * `invalid` result under its own name.
 */
export function readPasskeyFiles(files: readonly PickedPasskeyFile[]): PasskeyFileRead[] {
  const out: PasskeyFileRead[] = [];
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  for (const file of files) {
    if (!isZip(file.bytes)) {
      out.push({
        name: file.name,
        result:
          file.bytes.length > MAX_PASSKEY_FILE_BYTES
            ? { ok: false, error: 'invalid' }
            : parsePasskeyFile(decode(file.bytes)),
      });
      continue;
    }
    let inside: Record<string, Uint8Array> = {};
    let count = 0;
    try {
      inside = unzipSync(file.bytes, {
        filter: (item) =>
          item.name.toLowerCase().endsWith('.passkey') &&
          item.originalSize <= MAX_PASSKEY_FILE_BYTES &&
          ++count <= MAX_PASSKEY_ZIP_FILES,
      });
    } catch {
      inside = {};
    }
    const names = Object.keys(inside).sort((a, b) => a.localeCompare(b));
    if (names.length === 0) {
      out.push({ name: file.name, result: { ok: false, error: 'invalid' } });
      continue;
    }
    for (const name of names) {
      const bytes = inside[name]!;
      out.push({
        name: name.split('/').pop() || name,
        result:
          bytes.length > MAX_PASSKEY_FILE_BYTES
            ? { ok: false, error: 'invalid' }
            : parsePasskeyFile(decode(bytes)),
      });
    }
  }
  return out;
}
