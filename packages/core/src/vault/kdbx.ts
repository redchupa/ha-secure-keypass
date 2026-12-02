/**
 * Thin wrapper around kdbxweb. Everything else in the code base talks to
 * KDBX through this module so the library can be replaced (PLAN.md D2).
 *
 * Vault defaults follow PLAN.md §4.4: KDBX 4, ChaCha20, gzip, Argon2id with
 * 64 MiB memory and parallelism 2. Iterations come from an on-device
 * benchmark later (minimum 3).
 */
import * as kdbxweb from 'kdbxweb';
import { installArgon2 } from './argon2';

export type Kdbx = kdbxweb.Kdbx;
export type KdbxEntry = kdbxweb.KdbxEntry;
export type KdbxGroup = kdbxweb.KdbxGroup;

export interface KdfSettings {
  memoryKiB: number;
  iterations: number;
  parallelism: number;
}

export const DEFAULT_KDF: Readonly<KdfSettings> = Object.freeze({
  memoryKiB: 64 * 1024,
  iterations: 3,
  parallelism: 2,
});

export type CipherName = 'chacha20' | 'aes256';
export type KdfName = 'argon2id' | 'argon2d' | 'aes-kdf';

export interface VaultInfo {
  versionMajor: number;
  versionMinor: number;
  cipher: CipherName | 'unknown';
  kdf: KdfName | 'unknown';
  kdfMemoryKiB?: number;
  kdfIterations?: number;
  kdfParallelism?: number;
}

export interface CreateVaultOptions {
  name: string;
  password: string;
  keyFile?: ArrayBuffer;
  kdf?: KdfSettings;
}

export function makeCredentials(password: string, keyFile?: ArrayBuffer): kdbxweb.KdbxCredentials {
  // kdbxweb protects a 32-byte key file in place (XOR with a random salt):
  // hand it a copy so the caller's bytes stay usable.
  return new kdbxweb.KdbxCredentials(
    kdbxweb.ProtectedValue.fromString(password),
    keyFile?.slice(0),
  );
}

/**
 * The 32 bytes a key file contributes to the composite key (KeePass FileKey:
 * XML v1/v2, 32 raw bytes, 64 hex characters, or SHA-256 of any other file).
 * Passing them back as the "key file" gives the same composite key, so a
 * client can remember this instead of the whole file. Rejects malformed XML
 * key files.
 */
export async function keyFileKey(keyFile: ArrayBuffer): Promise<ArrayBuffer> {
  const credentials = new kdbxweb.KdbxCredentials(null, keyFile.slice(0));
  await credentials.ready;
  const bytes = credentials.keyFileHash?.getBinary();
  if (!bytes) throw new kdbxweb.KdbxError(kdbxweb.Consts.ErrorCodes.InvalidArg, 'keyFile');
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function applyKdf(db: Kdbx, settings: KdfSettings): void {
  db.setKdf(kdbxweb.Consts.KdfId.Argon2id);
  const params = db.header.kdfParameters;
  if (!params) throw new Error('kdbxweb did not create KDF parameters');
  const { ValueType } = kdbxweb.VarDictionary;
  params.set('M', ValueType.UInt64, kdbxweb.Int64.from(settings.memoryKiB * 1024));
  params.set('I', ValueType.UInt64, kdbxweb.Int64.from(settings.iterations));
  params.set('P', ValueType.UInt32, settings.parallelism);
}

/** Creates an empty KDBX 4 vault with the project defaults. */
export function createVault(options: CreateVaultOptions): Kdbx {
  installArgon2();
  const db = kdbxweb.Kdbx.create(makeCredentials(options.password, options.keyFile), options.name);
  db.setVersion(4);
  db.header.dataCipherUuid = new kdbxweb.KdbxUuid(kdbxweb.Consts.CipherId.ChaCha20);
  db.header.compression = kdbxweb.Consts.CompressionAlgorithm.GZip;
  applyKdf(db, options.kdf ?? DEFAULT_KDF);
  return db;
}

export async function openVault(
  data: ArrayBuffer,
  credentials: kdbxweb.KdbxCredentials,
): Promise<Kdbx> {
  installArgon2();
  return kdbxweb.Kdbx.load(data, credentials);
}

export async function saveVault(db: Kdbx): Promise<ArrayBuffer> {
  installArgon2();
  return db.save();
}

function kdfParam(db: Kdbx, key: string): number | undefined {
  const value: unknown = db.header.kdfParameters?.get(key);
  if (typeof value === 'number') return value;
  if (value instanceof kdbxweb.Int64) return value.value;
  return undefined;
}

export function vaultInfo(db: Kdbx): VaultInfo {
  const cipherId = db.header.dataCipherUuid?.toString();
  const { CipherId, KdfId } = kdbxweb.Consts;
  const cipher: VaultInfo['cipher'] =
    cipherId === CipherId.ChaCha20 ? 'chacha20' : cipherId === CipherId.Aes ? 'aes256' : 'unknown';

  // KDBX 3.x has no KDF parameter dictionary: it always uses AES-KDF with
  // the rounds stored in the header (keepassxc-cli db-create still writes 3.1).
  if (db.versionMajor < 4) {
    const info: VaultInfo = {
      versionMajor: db.versionMajor,
      versionMinor: db.versionMinor,
      cipher,
      kdf: 'aes-kdf',
    };
    if (db.header.keyEncryptionRounds !== undefined) {
      info.kdfIterations = db.header.keyEncryptionRounds;
    }
    return info;
  }

  const kdfUuid: unknown = db.header.kdfParameters?.get('$UUID');
  const kdfId =
    kdfUuid instanceof ArrayBuffer || ArrayBuffer.isView(kdfUuid)
      ? new kdbxweb.KdbxUuid(kdfUuid as ArrayBuffer).toString()
      : undefined;
  const kdf: VaultInfo['kdf'] =
    kdfId === KdfId.Argon2id
      ? 'argon2id'
      : kdfId === KdfId.Argon2d
        ? 'argon2d'
        : kdfId === KdfId.Aes
          ? 'aes-kdf'
          : 'unknown';
  const info: VaultInfo = {
    versionMajor: db.versionMajor,
    versionMinor: db.versionMinor,
    cipher,
    kdf,
  };
  const memory = kdfParam(db, 'M');
  // AES-KDF keeps its rounds in "R"; Argon2 its passes in "I".
  const iterations = kdfParam(db, kdf === 'aes-kdf' ? 'R' : 'I');
  const parallelism = kdfParam(db, 'P');
  if (memory !== undefined) info.kdfMemoryKiB = memory / 1024;
  if (iterations !== undefined) info.kdfIterations = iterations;
  if (parallelism !== undefined) info.kdfParallelism = parallelism;
  return info;
}

export interface EntryFields {
  title: string;
  userName?: string;
  password?: string;
  url?: string;
  notes?: string;
}

/** Adds an entry to `group` (default group when omitted). Password is stored protected. */
export function addEntry(db: Kdbx, fields: EntryFields, group?: KdbxGroup): KdbxEntry {
  const entry = db.createEntry(group ?? db.getDefaultGroup());
  setEntryFields(entry, fields);
  return entry;
}

/**
 * Updates an entry and records the previous state in its history, which is
 * what KeePass clients do and what makes later merges keep both versions.
 */
export function editEntry(entry: KdbxEntry, fields: Partial<EntryFields>): void {
  pushHistory(entry);
  setEntryFields(entry, fields);
}

/**
 * `entry.pushHistory()` plus what kdbxweb's copy leaves out: the entry's
 * custom data and quality flag (KeePassXC keeps both in history items).
 */
export function pushHistory(entry: KdbxEntry): void {
  entry.pushHistory();
  const item = entry.history[entry.history.length - 1];
  if (!item) return;
  item.customData = entry.customData
    ? new Map([...entry.customData].map(([key, value]) => [key, { ...value }]))
    : undefined;
  item.qualityCheck = entry.qualityCheck;
}

function setEntryFields(entry: KdbxEntry, fields: Partial<EntryFields>): void {
  if (fields.title !== undefined) entry.fields.set('Title', fields.title);
  if (fields.userName !== undefined) entry.fields.set('UserName', fields.userName);
  if (fields.password !== undefined) {
    entry.fields.set('Password', kdbxweb.ProtectedValue.fromString(fields.password));
  }
  if (fields.url !== undefined) entry.fields.set('URL', fields.url);
  if (fields.notes !== undefined) entry.fields.set('Notes', fields.notes);
  entry.times.update();
}

/** Reads a text field; protected values are revealed, so call this only where plaintext may exist. */
export function fieldText(entry: KdbxEntry, name: string): string {
  const value = entry.fields.get(name);
  if (value === undefined) return '';
  return typeof value === 'string' ? value : value.getText();
}

/** Depth-first list of every entry outside the recycle bin. */
export function allEntries(db: Kdbx, includeRecycleBin = false): KdbxEntry[] {
  const recycleBinUuid = db.meta.recycleBinUuid?.toString();
  const out: KdbxEntry[] = [];
  const walk = (group: KdbxGroup): void => {
    if (!includeRecycleBin && group.uuid.toString() === recycleBinUuid) return;
    out.push(...group.entries);
    group.groups.forEach(walk);
  };
  db.groups.forEach(walk);
  return out;
}

export function findEntryByTitle(db: Kdbx, title: string): KdbxEntry | undefined {
  return allEntries(db, true).find((entry) => fieldText(entry, 'Title') === title);
}

export function isKdbxError(error: unknown, code?: string): error is kdbxweb.KdbxError {
  return error instanceof kdbxweb.KdbxError && (code === undefined || error.code === code);
}

export const ErrorCodes = kdbxweb.Consts.ErrorCodes;
