/**
 * Vault settings stored in the KDBX file itself (PLAN.md §6 M3, KeePassXC
 * src/gui/dbsettings/): name, description, default username, recycle bin,
 * history limits, compression, cipher, KDF, file format, master key, saved
 * searches and custom icons.
 *
 * Header changes (cipher, KDF, compression, format, credentials) apply on the
 * next save, which re-encrypts the whole file; kdbxweb merges keep the local
 * header, so another device's concurrent edit does not undo them.
 */
import * as kdbxweb from 'kdbxweb';
import { DEFAULT_HISTORY_MAX_ITEMS, DEFAULT_HISTORY_MAX_SIZE } from './entry-data';
import { isRecycleBinEnabled } from './groups';
import {
  makeCredentials,
  vaultInfo,
  type CipherName,
  type Kdbx,
  type KdfName,
  type VaultInfo,
} from './kdbx';

export interface GeneralSettings {
  name: string;
  description: string;
  defaultUserName: string;
  recycleBinEnabled: boolean;
  /** -1 = unlimited. */
  historyMaxItems: number;
  /** Bytes, -1 = unlimited. */
  historyMaxSize: number;
}

export interface SecuritySettings {
  cipher: CipherName;
  kdf: KdfName;
  /** Argon2 only. */
  memoryKiB: number;
  /** Argon2 passes, or AES-KDF rounds. */
  iterations: number;
  /** Argon2 only. */
  parallelism: number;
  compression: boolean;
}

export interface SecurityInfo extends SecuritySettings {
  versionMajor: number;
  versionMinor: number;
}

export const MIN_ARGON2_ITERATIONS = 1;
export const MIN_ARGON2_MEMORY_KIB = 1024;
export const MAX_ARGON2_MEMORY_KIB = 4 * 1024 * 1024;
export const MAX_ARGON2_PARALLELISM = 16;
export const MIN_AES_ROUNDS = 100_000;

export function readGeneralSettings(db: Kdbx): GeneralSettings {
  return {
    name: db.meta.name ?? '',
    description: db.meta.desc ?? '',
    defaultUserName: db.meta.defaultUser ?? '',
    recycleBinEnabled: isRecycleBinEnabled(db),
    historyMaxItems: db.meta.historyMaxItems ?? DEFAULT_HISTORY_MAX_ITEMS,
    historyMaxSize: db.meta.historyMaxSize ?? DEFAULT_HISTORY_MAX_SIZE,
  };
}

export function applyGeneralSettings(db: Kdbx, settings: Partial<GeneralSettings>): void {
  const meta = db.meta;
  if (settings.name !== undefined) meta.name = settings.name;
  if (settings.description !== undefined) meta.desc = settings.description;
  if (settings.defaultUserName !== undefined) meta.defaultUser = settings.defaultUserName;
  if (settings.recycleBinEnabled !== undefined) meta.recycleBinEnabled = settings.recycleBinEnabled;
  if (settings.historyMaxItems !== undefined) {
    meta.historyMaxItems = Math.max(-1, Math.trunc(settings.historyMaxItems));
  }
  if (settings.historyMaxSize !== undefined) {
    meta.historyMaxSize = Math.max(-1, Math.trunc(settings.historyMaxSize));
  }
  meta.settingsChanged = new Date();
}

export function readSecurity(db: Kdbx): SecurityInfo {
  const info: VaultInfo = vaultInfo(db);
  return {
    versionMajor: info.versionMajor,
    versionMinor: info.versionMinor,
    cipher: info.cipher === 'unknown' ? 'aes256' : info.cipher,
    kdf: info.kdf === 'unknown' ? 'aes-kdf' : info.kdf,
    memoryKiB: info.kdfMemoryKiB ?? 0,
    iterations: info.kdfIterations ?? 0,
    parallelism: info.kdfParallelism ?? 0,
    compression: db.header.compression === kdbxweb.Consts.CompressionAlgorithm.GZip,
  };
}

/** Rejects settings KeePassXC would refuse or that make the file trivially weak. */
export function validateSecurity(settings: SecuritySettings): string | null {
  if (settings.kdf === 'aes-kdf') {
    return Number.isSafeInteger(settings.iterations) && settings.iterations >= MIN_AES_ROUNDS
      ? null
      : 'kdf_rounds_too_low';
  }
  if (!Number.isSafeInteger(settings.iterations) || settings.iterations < MIN_ARGON2_ITERATIONS) {
    return 'kdf_iterations_invalid';
  }
  if (
    !Number.isSafeInteger(settings.memoryKiB) ||
    settings.memoryKiB < MIN_ARGON2_MEMORY_KIB ||
    settings.memoryKiB > MAX_ARGON2_MEMORY_KIB
  ) {
    return 'kdf_memory_invalid';
  }
  if (
    !Number.isSafeInteger(settings.parallelism) ||
    settings.parallelism < 1 ||
    settings.parallelism > MAX_ARGON2_PARALLELISM
  ) {
    return 'kdf_parallelism_invalid';
  }
  return null;
}

/**
 * Applies cipher, KDF and compression. KDBX 3.1 files are upgraded to KDBX 4
 * first when the new KDF needs it (Argon2 exists only in KDBX 4).
 */
export function applySecurity(db: Kdbx, settings: SecuritySettings): void {
  const error = validateSecurity(settings);
  if (error) throw new RangeError(error);
  const { CipherId, KdfId, CompressionAlgorithm } = kdbxweb.Consts;
  if (db.versionMajor < 4 && settings.kdf !== 'aes-kdf') db.setVersion(4);

  db.header.dataCipherUuid = new kdbxweb.KdbxUuid(
    settings.cipher === 'chacha20' ? CipherId.ChaCha20 : CipherId.Aes,
  );
  db.header.compression = settings.compression
    ? CompressionAlgorithm.GZip
    : CompressionAlgorithm.None;

  const { ValueType } = kdbxweb.VarDictionary;
  if (db.versionMajor < 4) {
    // KDBX 3.1 has only AES-KDF, with the rounds in the header.
    db.header.keyEncryptionRounds = settings.iterations;
  } else if (settings.kdf === 'aes-kdf') {
    db.setKdf(KdfId.Aes);
    db.header.kdfParameters!.set('R', ValueType.UInt64, kdbxweb.Int64.from(settings.iterations));
  } else {
    db.setKdf(settings.kdf === 'argon2d' ? KdfId.Argon2d : KdfId.Argon2id);
    const params = db.header.kdfParameters!;
    params.set('M', ValueType.UInt64, kdbxweb.Int64.from(settings.memoryKiB * 1024));
    params.set('I', ValueType.UInt64, kdbxweb.Int64.from(settings.iterations));
    params.set('P', ValueType.UInt32, settings.parallelism);
  }
  db.meta.settingsChanged = new Date();
}

/** KDBX 3.1 → 4 with the given Argon2 settings (PARITY A: upgrade after confirming). */
export function upgradeFormat(db: Kdbx, settings: SecuritySettings): void {
  if (db.versionMajor >= 4) return;
  db.setVersion(4);
  applySecurity(db, settings);
}

/**
 * New master key: password and/or key file. The new credentials encrypt the
 * next save; the caller re-uploads and other devices must unlock with the new
 * key (PLAN.md §4.6).
 */
export async function changeMasterKey(
  db: Kdbx,
  password: string,
  keyFile?: ArrayBuffer | null,
): Promise<kdbxweb.KdbxCredentials> {
  const credentials = makeCredentials(password, keyFile ?? undefined);
  await credentials.ready;
  db.credentials = credentials;
  db.meta.keyChanged = new Date();
  db.meta.settingsChanged = new Date();
  return credentials;
}

/** A new random key file (KeePass XML key file version 2.0, `.keyx`). */
export async function generateKeyFile(): Promise<Uint8Array> {
  return kdbxweb.KdbxCredentials.createRandomKeyFile(2);
}

// ----------------------------------------------------------- saved searches

/** KeePassXC stores saved searches as JSON in this custom data key (Metadata.cpp). */
export const SAVED_SEARCH_KEY = 'KPXC_SavedSearch';

export function savedSearches(db: Kdbx): Record<string, string> {
  const raw = db.meta.customData.get(SAVED_SEARCH_KEY)?.value;
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [name, query] of Object.entries(parsed)) {
      if (typeof query === 'string') out[name] = query;
    }
    return out;
  } catch {
    return {};
  }
}

function writeSavedSearches(db: Kdbx, searches: Record<string, string>): void {
  db.meta.customData.set(SAVED_SEARCH_KEY, {
    value: JSON.stringify(searches),
    lastModified: new Date(),
  });
  db.meta.settingsChanged = new Date();
}

export function saveSearch(db: Kdbx, name: string, query: string): void {
  const clean = name.trim();
  if (!clean) throw new RangeError('name required');
  writeSavedSearches(db, { ...savedSearches(db), [clean]: query });
}

export function deleteSavedSearch(db: Kdbx, name: string): boolean {
  const searches = savedSearches(db);
  if (!Object.hasOwn(searches, name)) return false;
  delete searches[name];
  writeSavedSearches(db, searches);
  return true;
}

// ------------------------------------------------------------ custom icons

export interface CustomIconInfo {
  id: string;
  name: string;
  data: Uint8Array;
}

export function customIcons(db: Kdbx): CustomIconInfo[] {
  return [...db.meta.customIcons].map(([id, icon]) => ({
    id,
    name: icon.name ?? '',
    data: new Uint8Array(icon.data),
  }));
}

export function customIconData(db: Kdbx, id: string): Uint8Array | null {
  const icon = db.meta.customIcons.get(id);
  return icon ? new Uint8Array(icon.data) : null;
}

/** Adds an icon (PNG bytes) unless an identical one exists; returns its id. */
export function addCustomIcon(db: Kdbx, png: Uint8Array, name = ''): string {
  for (const [id, icon] of db.meta.customIcons) {
    const existing = new Uint8Array(icon.data);
    if (existing.length === png.length && existing.every((byte, i) => byte === png[i])) return id;
  }
  const uuid = kdbxweb.KdbxUuid.random();
  const data = png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer;
  db.meta.customIcons.set(uuid.id, { data, name, lastModified: new Date() });
  return uuid.id;
}
