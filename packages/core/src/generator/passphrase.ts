/**
 * Passphrase generator, ported from KeePassXC src/core/PassphraseGenerator.cpp
 * (Copyright (C) KeePassXC Team, GPL-2.0-or-later or GPL-3.0; this port is part
 * of a GPL-3.0-or-later work). Default word list: EFF large (CC BY 3.0 US).
 *
 * Entropy is log2(list size) × word count; case changes and the separator
 * add nothing (the attacker is assumed to know the settings).
 */
import { EFF_LARGE_WORDLIST } from './eff-large-wordlist';
import { randomBelow, type RandomSource } from './index';

export type WordCase = 'lower' | 'upper' | 'title' | 'mixed';

export interface PassphraseSettings {
  wordCount: number;
  separator: string;
  wordCase: WordCase;
}

export const DEFAULT_PASSPHRASE_SETTINGS: Readonly<PassphraseSettings> = Object.freeze({
  wordCount: 7,
  separator: ' ',
  wordCase: 'lower',
});

export const MIN_WORD_COUNT = 1;
export const MAX_WORD_COUNT = 40;
/** PassphraseGenerator::m_minWordListSize (6^4, four dice). */
export const MIN_WORDLIST_SIZE = 1296;

let effWords: string[] | undefined;

export function effLargeWords(): string[] {
  effWords ??= EFF_LARGE_WORDLIST.split(' ');
  return effWords;
}

/**
 * PassphraseGenerator::setWordList: one word per line, optional dice numbers
 * in front ("11111 abacus"), PGP-signed lists accepted; duplicates dropped.
 */
export function parseWordList(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const signed = lines[0]?.startsWith('-----BEGIN PGP SIGNED MESSAGE-----') ?? false;
  let index = 0;
  if (signed) {
    while (index < lines.length && lines[index]!.trim() !== '') index++;
  }
  const words = new Set<string>();
  for (; index < lines.length; index++) {
    let line = lines[index]!;
    if (signed && line.startsWith('-----BEGIN PGP SIGNATURE-----')) break;
    if (signed && line.startsWith('- ')) line = line.slice(2);
    line = line.trim().replace(/^[0-9]+(-[0-9]+)*\s+([^\s]+)$/, '$2');
    if (line) words.add(line);
  }
  return [...words];
}

export function passphraseEntropy(wordCount: number, listSize = effLargeWords().length): number {
  return listSize > 0 ? Math.log2(listSize) * Math.max(1, wordCount) : 0;
}

const cryptoRandom: RandomSource = (buffer) => crypto.getRandomValues(buffer);

function applyCase(word: string, wordCase: WordCase, upperThis: boolean): string {
  switch (wordCase) {
    case 'upper':
      return word.toUpperCase();
    case 'title':
      return word.charAt(0).toUpperCase() + word.slice(1);
    case 'mixed':
      return upperThis ? word.toUpperCase() : word.toLowerCase();
    default:
      return word.toLowerCase();
  }
}

/** PassphraseGenerator::generatePassphrase */
export function generatePassphrase(
  settings: PassphraseSettings,
  words: string[] = effLargeWords(),
  random: RandomSource = cryptoRandom,
): string {
  if (words.length < MIN_WORDLIST_SIZE) throw new RangeError('wordlist_too_small');
  const count = Math.min(Math.max(Math.trunc(settings.wordCount), MIN_WORD_COUNT), MAX_WORD_COUNT);
  // "Mixed" upper-cases one random word, like KeePassXC.
  const upperIndex = randomBelow(count, random);
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(
      applyCase(words[randomBelow(words.length, random)]!, settings.wordCase, i === upperIndex),
    );
  }
  return out.join(settings.separator);
}
