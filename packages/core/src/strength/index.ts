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
