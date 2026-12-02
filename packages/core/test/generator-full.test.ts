/**
 * Full password and passphrase generators (KeePassXC tests/TestPasswordGenerator.cpp,
 * TestPassphraseGenerator.cpp behaviour).
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PASSPHRASE_SETTINGS,
  effLargeWords,
  generatePassphrase,
  MIN_WORDLIST_SIZE,
  parseWordList,
  passphraseEntropy,
} from '../src/generator/passphrase';
import {
  DEFAULT_PASSWORD_SETTINGS,
  generateFromSettings,
  passwordEntropy,
  passwordGroups,
  qualityOf,
  validatePasswordSettings,
  type PasswordSettings,
} from '../src/generator/password';

const settings = (patch: Partial<PasswordSettings>): PasswordSettings => ({
  ...DEFAULT_PASSWORD_SETTINGS,
  ...patch,
});

describe('password groups (PasswordGenerator::passwordGroups)', () => {
  it('simple mode uses all six special groups', () => {
    expect(passwordGroups(settings({ excludeLookAlike: false }))).toEqual([
      'abcdefghijklmnopqrstuvwxyz',
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      '0123456789',
      '()[]{}',
      ',.:;',
      '"\'',
      '-/\\_|',
      '!*+<=>?',
      '#$%&@^`~',
    ]);
  });

  it('removes look-alikes like KeePassXC (l, B G I O, 0 1 6 8, |)', () => {
    const groups = passwordGroups(settings({ special: false, advanced: true, dashes: true }));
    expect(groups[0]).not.toContain('l');
    expect(groups[1]).toBe('ACDEFHJKLMNPQRSTUVWXYZ');
    expect(groups[2]).toBe('234579');
    expect(groups[3]).toBe('-/\\_');
  });

  it('advanced mode: chosen groups, extra and excluded characters', () => {
    const groups = passwordGroups(
      settings({
        lower: false,
        upper: false,
        numbers: true,
        advanced: true,
        math: true,
        additional: 'éé€',
        excluded: '2345!*',
        excludeLookAlike: false,
      }),
    );
    expect(groups).toEqual(['016789', '+<=>?', 'é€']);
  });

  it('extended ASCII skips controls, no-break space and soft hyphen', () => {
    const [eascii] = passwordGroups(
      settings({ lower: false, upper: false, numbers: false, special: false, eascii: true }),
    );
    expect(eascii).toHaveLength(12 + 81);
    expect(eascii).not.toContain(' ');
    expect(eascii).not.toContain('­');
    expect(eascii).not.toContain('ù');
  });
});

describe('generateFromSettings', () => {
  it('has the length asked for and a character from every group', () => {
    for (let i = 0; i < 200; i++) {
      const password = generateFromSettings(settings({ length: 9 }));
      expect(password).toHaveLength(9);
      for (const group of passwordGroups(settings({}))) {
        expect([...password].some((char) => group.includes(char))).toBe(true);
      }
    }
  });

  it('never uses excluded characters', () => {
    const s = settings({
      advanced: true,
      special: false,
      excluded: 'abcdefghijklmnopqrstuvwxy',
      upper: false,
      numbers: false,
    });
    for (let i = 0; i < 50; i++) expect(generateFromSettings({ ...s, length: 16 })).toMatch(/^z+$/);
  });

  it('validates like PasswordGenerator::isValid', () => {
    expect(
      validatePasswordSettings(
        settings({ lower: false, upper: false, numbers: false, special: false }),
      ),
    ).toBe('generator_no_characters');
    expect(validatePasswordSettings(settings({ length: 5 }))).toBe('generator_too_short');
    expect(validatePasswordSettings(settings({ length: 5, everyGroup: false }))).toBeNull();
    expect(validatePasswordSettings(settings({ length: 0 }))).toBe('generator_length_invalid');
    expect(() => generateFromSettings(settings({ length: 3 }))).toThrow(RangeError);
  });

  it('rates entropy with the KeePassXC quality thresholds', () => {
    expect(qualityOf(0)).toBe('bad');
    expect(qualityOf(39.9)).toBe('poor');
    expect(qualityOf(74)).toBe('weak');
    expect(qualityOf(99)).toBe('good');
    expect(qualityOf(100)).toBe('excellent');
    expect(passwordEntropy('')).toBe(0);
    expect(passwordEntropy('password')).toBeLessThan(40);
    expect(passwordEntropy(generateFromSettings(settings({ length: 32 })))).toBeGreaterThan(100);
    // Random characters count by their character set (zxcvbn-c), not 10 per
    // character: the default 20-character password is not "weak".
    for (let i = 0; i < 20; i++) {
      expect(qualityOf(passwordEntropy(generateFromSettings(settings({}))))).not.toMatch(
        /bad|poor|weak/,
      );
    }
    // Dictionary words and keyboard walks still score low.
    expect(passwordEntropy('Password123!')).toBeLessThan(40);
    expect(passwordEntropy('qwertyuiop')).toBeLessThan(40);
  });
});

describe('passphrases', () => {
  it('uses the EFF large list by default', () => {
    const words = effLargeWords();
    expect(words.length).toBeGreaterThanOrEqual(7700);
    expect(new Set(words).size).toBe(words.length);
    const phrase = generatePassphrase(DEFAULT_PASSPHRASE_SETTINGS);
    expect(phrase.split(' ')).toHaveLength(7);
    for (const word of phrase.split(' ')) expect(words).toContain(word);
  });

  it('applies separator and the four cases', () => {
    const upper = generatePassphrase({ wordCount: 4, separator: '-', wordCase: 'upper' });
    expect(upper.split('-')).toHaveLength(4);
    expect(upper).toBe(upper.toUpperCase());
    const title = generatePassphrase({ wordCount: 5, separator: '.', wordCase: 'title' });
    for (const word of title.split('.')) expect(word[0]).toBe(word[0]!.toUpperCase());
    const mixed = generatePassphrase({ wordCount: 6, separator: ' ', wordCase: 'mixed' }).split(
      ' ',
    );
    expect(
      mixed.filter((word) => word === word.toUpperCase() && word !== word.toLowerCase()).length,
    ).toBe(1);
  });

  it('reads custom lists with dice numbers and PGP signatures', () => {
    const signed = [
      '-----BEGIN PGP SIGNED MESSAGE-----',
      'Hash: SHA256',
      '',
      '11111\tabacus',
      '11112 abdomen',
      '- -dash',
      'abacus',
      '-----BEGIN PGP SIGNATURE-----',
      'xyz',
    ].join('\n');
    expect(parseWordList(signed)).toEqual(['abacus', 'abdomen', '-dash']);
    expect(() => generatePassphrase(DEFAULT_PASSPHRASE_SETTINGS, ['a', 'b'])).toThrow(
      'wordlist_too_small',
    );
    const big = Array.from({ length: MIN_WORDLIST_SIZE }, (_, i) => `w${i}`);
    expect(generatePassphrase({ wordCount: 3, separator: '', wordCase: 'lower' }, big)).toMatch(
      /^(w\d+){3}$/,
    );
  });

  it('estimates entropy from the list size', () => {
    expect(passphraseEntropy(7, 7776)).toBeCloseTo(90.47, 1);
    expect(passphraseEntropy(0, 7776)).toBeCloseTo(12.92, 1);
  });
});
