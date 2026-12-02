/**
 * Master password strength (PLAN.md §4.4): zxcvbn score 0–4, "good" (3) or
 * better is required by default. Uses the language-common dictionaries
 * (common passwords, keyboard walks, diceware words).
 */
import { ZxcvbnFactory } from '@zxcvbn-ts/core';
import { adjacencyGraphs, dictionary } from '@zxcvbn-ts/language-common';

export type StrengthScore = 0 | 1 | 2 | 3 | 4;

export interface StrengthResult {
  score: StrengthScore;
  /** log10 of the estimated guesses. */
  guessesLog10: number;
}

/** Minimum score for a new master password ("good"). */
export const MIN_MASTER_SCORE: StrengthScore = 3;

let factory: ZxcvbnFactory | undefined;

function zxcvbn(): ZxcvbnFactory {
  factory ??= new ZxcvbnFactory({
    graphs: adjacencyGraphs,
    dictionary: { ...dictionary },
    useLevenshteinDistance: true,
  });
  return factory;
}

/** Scores a password; `userInputs` (vault name, user name) count as known words. */
export function passwordStrength(password: string, userInputs: string[] = []): StrengthResult {
  if (password.length === 0) return { score: 0, guessesLog10: 0 };
  const result = zxcvbn().check(password, userInputs);
  return { score: result.score as StrengthScore, guessesLog10: result.guessesLog10 };
}

/** Characters a brute-force attacker must try for this text (zxcvbn-c style). */
function cardinality(text: string): number {
  let lower = false;
  let upper = false;
  let digits = false;
  let symbols = false;
  let other = false;
  for (const char of text) {
    if (char >= 'a' && char <= 'z') lower = true;
    else if (char >= 'A' && char <= 'Z') upper = true;
    else if (char >= '0' && char <= '9') digits = true;
    else if (char.charCodeAt(0) < 0x80) symbols = true;
    else other = true;
  }
  return (
    (lower ? 26 : 0) + (upper ? 26 : 0) + (digits ? 10 : 0) + (symbols ? 33 : 0) + (other ? 100 : 0)
  );
}

/**
 * Password entropy in bits, as KeePassXC's zxcvbn-c reports it: patterns
 * (words, keyboard walks, dates…) count like zxcvbn, but runs that match no
 * pattern count by their character set instead of zxcvbn-ts's fixed 10 per
 * character, so a random 20-character password is not called weak.
 */
export function entropyBits(password: string): number {
  if (!password) return 0;
  const result = zxcvbn().check(password.slice(0, 256));
  let bits = result.guessesLog10 * Math.log2(10);
  for (const match of result.sequence) {
    if (match.pattern !== 'bruteforce') continue;
    const set = cardinality(match.token);
    if (set > 0)
      bits += match.token.length * Math.log2(set) - Math.log2(Math.max(match.guesses, 1));
  }
  // KeePassXC averages the first 256 characters over the rest.
  if (password.length > 256) bits += (bits / 256) * (password.length - 256);
  return Math.max(0, bits);
}
