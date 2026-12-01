import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** Fast KDF profile for tests that are not about KDF cost (1 MiB, 1 pass). */
export const FAST_KDF = { memoryKiB: 1024, iterations: 1, parallelism: 1 } as const;

/** Synthetic test password. Never a real secret. */
export const TEST_PASSWORD = 'correct horse battery staple 테스트';

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function readFixture(path: string): ArrayBuffer | undefined {
  const full = resolve(REPO_ROOT, path);
  if (!existsSync(full)) return undefined;
  return toArrayBuffer(readFileSync(full));
}

export function hex(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
