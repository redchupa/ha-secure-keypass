/**
 * Seeded fuzzing for message parsers (M5, PLAN.md §6 "메시지 스키마 퍼징").
 * Deterministic: a failure names its seed and round, so it can be replayed.
 * No dependencies: a small PRNG and value generator are enough to throw odd
 * shapes, prototype keys and wrong types at every parser on a trust boundary.
 */

/** `constructor`, `__proto__`, `toString`, `hasOwnProperty`, … */
export const PROTOTYPE_KEYS: readonly string[] = Object.getOwnPropertyNames(Object.prototype);

/** mulberry32: small, fast, good enough to explore shapes. */
export function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Random = () => number;

export const pick = <T>(random: Random, items: readonly T[]): T =>
  items[Math.floor(random() * items.length)]!;

const ODD_STRINGS = [
  '',
  ' ',
  'a'.repeat(32),
  'A'.repeat(43) + '=',
  'Q'.repeat(22),
  '0'.repeat(32),
  'javascript:alert(1)',
  'https://example.com/',
  '<img src=x onerror=alert(1)>',
  '\u0000',
  '\ud800',
  '비밀번호',
  'x'.repeat(70_000),
  ...PROTOTYPE_KEYS,
];

const ODD_NUMBERS = [0, -1, 1, 1.5, -0, NaN, Infinity, -Infinity, 2 ** 53, 2 ** 31, 0xffffffff];

/** Sets an own enumerable property, `__proto__` included (plain assignment would not). */
export function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function randomString(random: Random): string {
  if (random() < 0.5) return pick(random, ODD_STRINGS);
  const length = Math.floor(random() * 40);
  let text = '';
  for (let i = 0; i < length; i++) text += String.fromCharCode(32 + Math.floor(random() * 95));
  return text;
}

/** Any JSON-ish or structured-clone value, nested a little. */
export function randomValue(random: Random, keys: readonly string[], depth = 0): unknown {
  const roll = random();
  if (roll < 0.08) return null;
  if (roll < 0.12) return undefined;
  if (roll < 0.2) return random() < 0.5;
  if (roll < 0.32) return pick(random, ODD_NUMBERS);
  if (roll < 0.4) return Math.floor(random() * 1000);
  if (roll < 0.6) return randomString(random);
  if (roll < 0.64) return new ArrayBuffer(Math.floor(random() * 16));
  if (roll < 0.66) return new Uint8Array(Math.floor(random() * 16));
  if (depth >= 3) return randomString(random);
  if (roll < 0.76) {
    const length = Math.floor(random() * 4);
    return Array.from({ length }, () => randomValue(random, keys, depth + 1));
  }
  return randomObject(random, keys, depth + 1);
}

export function randomObject(
  random: Random,
  keys: readonly string[],
  depth = 0,
): Record<string, unknown> {
  const value: Record<string, unknown> = {};
  const count = Math.floor(random() * 6);
  for (let i = 0; i < count; i++) {
    const key =
      random() < 0.7 ? pick(random, keys) : random() < 0.5 ? pick(random, PROTOTYPE_KEYS) : 'x';
    setOwn(value, key, randomValue(random, keys, depth));
  }
  return value;
}

export type Mutation = 'drop' | 'extra' | 'retype' | 'prototype';

/**
 * A copy of a valid message with one change. `drop` removes a key, `extra`
 * adds an unknown key, `retype` gives a key a random value, `prototype`
 * puts a prototype key name in a random string field.
 */
export function mutate(
  random: Random,
  message: Record<string, unknown>,
  keys: readonly string[],
): { kind: Mutation; key: string; value: Record<string, unknown> } {
  const copy: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(message)) setOwn(copy, key, field);
  const own = Object.keys(copy);
  const kind = pick(random, ['drop', 'extra', 'retype', 'prototype'] as const);
  if (kind === 'extra' || own.length === 0) {
    const key = pick(random, [...PROTOTYPE_KEYS, 'extra', 'plaintext', 'password_hash']);
    setOwn(copy, key, randomValue(random, keys));
    return { kind: 'extra', key, value: copy };
  }
  const key = pick(random, own);
  if (kind === 'drop') delete copy[key];
  else if (kind === 'retype') setOwn(copy, key, randomValue(random, keys));
  else setOwn(copy, key, pick(random, PROTOTYPE_KEYS));
  return { kind, key, value: copy };
}

/** Field names that appear in a list of sample messages (nested objects too). */
export function keysOf(samples: readonly unknown[]): string[] {
  const keys = new Set<string>();
  const walk = (value: unknown): void => {
    if (typeof value !== 'object' || value === null || ArrayBuffer.isView(value)) return;
    if (value instanceof ArrayBuffer) return;
    for (const [key, field] of Object.entries(value)) {
      keys.add(key);
      walk(field);
    }
  };
  samples.forEach(walk);
  return [...keys];
}
