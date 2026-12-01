/**
 * Basic password generator (M1/M2). The full KeePassXC-style generator with
 * passphrases arrives in M3. Randomness comes from `crypto.getRandomValues`
 * with rejection sampling, so every character is uniformly distributed.
 */
export interface GeneratorOptions {
  length: number;
  lower: boolean;
  upper: boolean;
  digits: boolean;
  symbols: boolean;
  /** Leave out look-alikes such as `l`, `1`, `I`, `O`, `0`. */
  excludeAmbiguous: boolean;
}

export const DEFAULT_GENERATOR: Readonly<GeneratorOptions> = Object.freeze({
  length: 20,
  lower: true,
  upper: true,
  digits: true,
  symbols: true,
  excludeAmbiguous: true,
});

export const MIN_LENGTH = 4;
export const MAX_LENGTH = 128;

const SETS = {
  lower: 'abcdefghijklmnopqrstuvwxyz',
  upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  digits: '0123456789',
  symbols: '!#$%&*+-.:;=?@^_~',
} as const;
const AMBIGUOUS = new Set('lI1O0o|`\'"'.split(''));

export type RandomSource = (buffer: Uint32Array<ArrayBuffer>) => Uint32Array<ArrayBuffer>;

const cryptoRandom: RandomSource = (buffer) => crypto.getRandomValues(buffer);

/** Uniform integer in [0, max) without modulo bias. */
export function randomBelow(max: number, random: RandomSource = cryptoRandom): number {
  if (!Number.isInteger(max) || max <= 0 || max > 2 ** 32) throw new RangeError('bad max');
  const limit = Math.floor(2 ** 32 / max) * max;
  const buffer = new Uint32Array(1);
  for (;;) {
    const value = random(buffer)[0] ?? 0;
    if (value < limit) return value % max;
  }
}

function groups(options: GeneratorOptions): string[] {
  const chosen = (Object.keys(SETS) as (keyof typeof SETS)[])
    .filter((name) => options[name])
    .map((name) =>
      [...SETS[name]].filter((char) => !options.excludeAmbiguous || !AMBIGUOUS.has(char)).join(''),
    );
  if (chosen.length === 0) throw new RangeError('select at least one character set');
  return chosen;
}

/** Generates a password containing at least one character of every chosen set. */
export function generatePassword(
  options: GeneratorOptions = DEFAULT_GENERATOR,
  random: RandomSource = cryptoRandom,
): string {
  const length = Math.min(Math.max(Math.trunc(options.length), MIN_LENGTH), MAX_LENGTH);
  const sets = groups(options);
  const alphabet = sets.join('');
  for (let attempt = 0; attempt < 1000; attempt++) {
    let password = '';
    for (let index = 0; index < length; index++) {
      password += alphabet[randomBelow(alphabet.length, random)];
    }
    if (sets.every((set) => [...password].some((char) => set.includes(char)))) return password;
  }
  throw new Error('could not satisfy the character set rules');
}
