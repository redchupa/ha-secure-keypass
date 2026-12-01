/**
 * Picks the Argon2id iteration count for a new vault: about `targetMs` on this
 * device with the default memory and parallelism, never below 3 (PLAN.md §4.4).
 */
import { argon2id } from 'hash-wasm';
import { DEFAULT_KDF, type KdfSettings } from './kdbx';

export const MIN_ITERATIONS = 3;
export const MAX_ITERATIONS = 100;

export interface BenchmarkResult {
  settings: KdfSettings;
  msPerIteration: number;
}

async function timeArgon2(memoryKiB: number, parallelism: number, iterations: number) {
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const started = performance.now();
  await argon2id({
    password: 'haskp-benchmark',
    salt,
    memorySize: memoryKiB,
    iterations,
    parallelism,
    hashLength: 32,
    outputType: 'binary',
  });
  return performance.now() - started;
}

export function iterationsFor(targetMs: number, msPerIteration: number): number {
  if (!(msPerIteration > 0)) return MIN_ITERATIONS;
  const iterations = Math.floor(targetMs / msPerIteration);
  return Math.min(Math.max(iterations, MIN_ITERATIONS), MAX_ITERATIONS);
}

export async function benchmarkKdf(
  targetMs = 1000,
  base: KdfSettings = DEFAULT_KDF,
): Promise<BenchmarkResult> {
  // The first call compiles the WASM module; do not count it.
  await timeArgon2(base.memoryKiB, base.parallelism, 1);
  const elapsed = await timeArgon2(base.memoryKiB, base.parallelism, 2);
  const msPerIteration = elapsed / 2;
  return {
    settings: { ...base, iterations: iterationsFor(targetMs, msPerIteration) },
    msPerIteration,
  };
}
