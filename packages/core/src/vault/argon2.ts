/**
 * Argon2 implementation for kdbxweb, backed by hash-wasm (WASM).
 *
 * kdbxweb ships without an Argon2 implementation and expects the caller to
 * register one through `CryptoEngine.setArgon2Impl` (PLAN.md D2). This is the
 * only place where that hook is installed.
 */
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';

/** Argon2 v1.3, the only version hash-wasm implements (and the one KDBX 4 writers use). */
const ARGON2_VERSION_13 = 0x13;

/**
 * kdbxweb Argon2 hook. `memory` arrives in KiB (kdbxweb divides the header's
 * byte value by 1024), which is the unit hash-wasm expects as `memorySize`.
 */
export const hashWasmArgon2: kdbxweb.CryptoEngine.Argon2Fn = async (
  password,
  salt,
  memory,
  iterations,
  length,
  parallelism,
  type,
  version,
) => {
  if (version !== ARGON2_VERSION_13) {
    throw new kdbxweb.KdbxError(
      kdbxweb.Consts.ErrorCodes.Unsupported,
      `argon2 version 0x${version.toString(16)}`,
    );
  }
  const options = {
    password: new Uint8Array(password),
    salt: new Uint8Array(salt),
    memorySize: memory,
    iterations,
    hashLength: length,
    parallelism,
    outputType: 'binary' as const,
  };
  const hash =
    type === kdbxweb.CryptoEngine.Argon2TypeArgon2id
      ? await argon2id(options)
      : await argon2d(options);
  return hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength) as ArrayBuffer;
};

/**
 * Known-answer test: Argon2id v1.3, t=2, m=64 MiB, p=1 from the reference
 * implementation's test suite (phc-winner-argon2 test.c). Confirms the WASM
 * module works in the current runtime (browser frame, offscreen document).
 */
export async function argon2idKnownAnswer(): Promise<boolean> {
  const tag = await argon2id({
    password: 'password',
    salt: 'somesalt',
    iterations: 2,
    memorySize: 65536,
    parallelism: 1,
    hashLength: 32,
    outputType: 'hex',
  });
  return tag === '09316115d5cf24ed5a15a31a3ba326e5cf32edc24702987c02b6566f61913cf7';
}

let installed = false;

/** Registers the hash-wasm Argon2 implementation with kdbxweb (idempotent). */
export function installArgon2(): void {
  if (installed) return;
  kdbxweb.CryptoEngine.setArgon2Impl(hashWasmArgon2);
  installed = true;
}
