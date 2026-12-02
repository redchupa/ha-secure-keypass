/**
 * Full password generator, ported from KeePassXC src/core/PasswordGenerator.cpp
 * (Copyright (C) KeePassXC Team, GPL-2.0-or-later or GPL-3.0; this port is part
 * of a GPL-3.0-or-later work). Character groups, look-alike exclusion and the
 * "one character from every group" rule are the same; randomness is
 * `crypto.getRandomValues` with rejection sampling (`randomBelow`).
 *
 * Defaults follow KeePassXC Config.cpp: length 20, lower + upper + digits +
 * special characters, exclude look-alikes, one from every group.
 */
import { passwordStrength } from '../strength/index';
import { randomBelow, type RandomSource } from './index';

export interface PasswordSettings {
  length: number;
  lower: boolean;
  upper: boolean;
  numbers: boolean;
  /** Simple mode: all six special groups at once. */
  special: boolean;
  eascii: boolean;
  /** Advanced mode uses the six groups below instead of `special`. */
  advanced: boolean;
  braces: boolean;
  punctuation: boolean;
  quotes: boolean;
  dashes: boolean;
  math: boolean;
  logograms: boolean;
  /** Extra characters (advanced). */
  additional: string;
  /** Characters never used (advanced). */
  excluded: string;
  excludeLookAlike: boolean;
  everyGroup: boolean;
}

export const DEFAULT_PASSWORD_SETTINGS: Readonly<PasswordSettings> = Object.freeze({
  length: 20,
  lower: true,
  upper: true,
  numbers: true,
  special: true,
  eascii: false,
  advanced: false,
  braces: false,
  punctuation: false,
  quotes: false,
  dashes: false,
  math: false,
  logograms: false,
  additional: '',
  excluded: '',
  excludeLookAlike: true,
  everyGroup: true,
});

export const PASSWORD_MIN_LENGTH = 1;
export const PASSWORD_MAX_LENGTH = 128;

function range(from: number, to: number, skip: number[] = []): string {
  let out = '';
  for (let code = from; code <= to; code++) {
    if (!skip.includes(code)) out += String.fromCharCode(code);
  }
  return out;
}

/** PasswordGenerator::passwordGroups */
export function passwordGroups(settings: PasswordSettings): string[] {
  const lookAlike = settings.excludeLookAlike;
  const groups: string[] = [];
  const specialAll = !settings.advanced && settings.special;
  if (settings.lower) groups.push(range(97, 122, lookAlike ? [108] : [])); // l
  if (settings.upper) groups.push(range(65, 90, lookAlike ? [66, 71, 73, 79] : [])); // B G I O
  if (settings.numbers) groups.push(range(48, 57, lookAlike ? [48, 49, 54, 56] : [])); // 0 1 6 8
  if (specialAll || (settings.advanced && settings.braces)) groups.push('()[]{}');
  if (specialAll || (settings.advanced && settings.punctuation)) groups.push(',.:;');
  if (specialAll || (settings.advanced && settings.quotes)) groups.push('"\'');
  if (specialAll || (settings.advanced && settings.dashes))
    groups.push(lookAlike ? '-/\\_' : '-/\\_|');
  if (specialAll || (settings.advanced && settings.math)) groups.push('!*+<=>?');
  if (specialAll || (settings.advanced && settings.logograms)) groups.push('#$%&@^`~');
  if (settings.eascii) {
    // U+00A1–U+00AC and U+00AE–U+00FF (no C1 controls, no-break space, soft hyphen).
    groups.push(range(161, 172) + range(174, 255, lookAlike ? [249] : []));
  }
  if (settings.advanced && settings.additional) {
    groups.push([...new Set(settings.additional)].join(''));
  }
  const excluded = settings.advanced ? new Set(settings.excluded) : new Set<string>();
  return groups
    .map((group) => [...group].filter((char) => !excluded.has(char)).join(''))
    .filter((group) => group.length > 0);
}

/** PasswordGenerator::isValid, as an error code. */
export function validatePasswordSettings(settings: PasswordSettings): string | null {
  const groups = passwordGroups(settings);
  if (groups.length === 0) return 'generator_no_characters';
  if (!Number.isInteger(settings.length) || settings.length < PASSWORD_MIN_LENGTH) {
    return 'generator_length_invalid';
  }
  if (settings.length > PASSWORD_MAX_LENGTH) return 'generator_length_invalid';
  if (settings.everyGroup && settings.length < groups.length) return 'generator_too_short';
  return null;
}

const cryptoRandom: RandomSource = (buffer) => crypto.getRandomValues(buffer);

/** PasswordGenerator::generatePassword */
export function generateFromSettings(
  settings: PasswordSettings,
  random: RandomSource = cryptoRandom,
): string {
  const error = validatePasswordSettings(settings);
  if (error) throw new RangeError(error);
  const groups = passwordGroups(settings);
  const all = [...groups.join('')];
  const chars: string[] = [];
  if (settings.everyGroup) {
    for (const group of groups) {
      const pool = [...group];
      chars.push(pool[randomBelow(pool.length, random)]!);
    }
  }
  while (chars.length < settings.length) chars.push(all[randomBelow(all.length, random)]!);
  if (settings.everyGroup) {
    // Fisher–Yates shuffle so the guaranteed characters are not in front.
    for (let i = chars.length - 1; i >= 1; i--) {
      const j = randomBelow(i + 1, random);
      [chars[i], chars[j]] = [chars[j]!, chars[i]!];
    }
  }
  return chars.join('');
}

export type Quality = 'bad' | 'poor' | 'weak' | 'good' | 'excellent';

/** PasswordHealth::quality thresholds (bits of entropy). */
export function qualityOf(bits: number): Quality {
  if (bits <= 0) return 'bad';
  if (bits < 40) return 'poor';
  if (bits < 75) return 'weak';
  if (bits < 100) return 'good';
  return 'excellent';
}

/** Estimated entropy of a password in bits (zxcvbn, like KeePassXC). */
export function passwordEntropy(password: string): number {
  if (!password) return 0;
  return passwordStrength(password).guessesLog10 * Math.log2(10);
}
