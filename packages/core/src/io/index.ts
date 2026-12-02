/**
 * Import and export (PLAN.md §6 M3, KeePassXC src/format/ and the import
 * wizard). Every importer returns a temporary database; `copyIntoVault` puts
 * it into the open vault as one new group. A KDBX file can instead be
 * uploaded as its own vault unchanged (the frame does that).
 */
import * as kdbxweb from 'kdbxweb';
import { installArgon2 } from '../vault/argon2';
import type { Kdbx } from '../vault/kdbx';
import { BOM } from './csv';
import { ImportError } from './errors';

export * from './bitwarden';
export * from './build';
export * from './csv';
export * from './csv-import';
export * from './errors';
export * from './export';
export * from './onepux';
export * from './protonpass';

export type ImportFormat = 'kdbx' | 'csv' | 'bitwarden' | 'onepux' | 'protonpass' | 'xml';

const KDBX_SIGNATURE = [0x03, 0xd9, 0xa2, 0x9a, 0x67, 0xfb, 0x4b, 0xb5];

export function isKdbx(bytes: Uint8Array): boolean {
  return KDBX_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

function isZip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/** Guesses the format from the file name and content (the wizard lets the user change it). */
export function detectFormat(name: string, bytes: Uint8Array): ImportFormat | null {
  const lower = name.toLowerCase();
  if (isKdbx(bytes)) return 'kdbx';
  if (isZip(bytes))
    return lower.endsWith('.1pux') ? 'onepux' : lower.endsWith('.zip') ? 'protonpass' : 'onepux';
  const head = new TextDecoder().decode(bytes.subarray(0, 4096)).replace(BOM, '').trimStart();
  if (head.startsWith('<?xml') || head.startsWith('<KeePassFile')) return 'xml';
  if (head.startsWith('{')) {
    try {
      const json = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
      if ('vaults' in json && !('items' in json)) return 'protonpass';
      if ('items' in json || json.encrypted === true) return 'bitwarden';
    } catch {
      return null;
    }
    return null;
  }
  if (lower.endsWith('.csv') || lower.endsWith('.txt') || head.includes(',')) return 'csv';
  return null;
}

/** Opens a KDBX file with its own credentials (to import its entries). */
export async function importKdbx(
  data: ArrayBuffer,
  password: string,
  keyFile?: ArrayBuffer,
): Promise<Kdbx> {
  installArgon2();
  const credentials = new kdbxweb.KdbxCredentials(
    kdbxweb.ProtectedValue.fromString(password),
    keyFile,
  );
  return kdbxweb.Kdbx.load(data, credentials);
}

/** KeePass 2 XML (unencrypted export) as a temporary database. */
export async function importXml(text: string): Promise<Kdbx> {
  try {
    return await kdbxweb.Kdbx.loadXml(
      text,
      new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString('')),
    );
  } catch {
    throw new ImportError('invalid_xml');
  }
}
