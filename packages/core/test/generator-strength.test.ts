/** Basic generator (uniform, every chosen set present) and the master password check. */
import { describe, expect, it } from 'vitest';
import { DEFAULT_GENERATOR, generatePassword, randomBelow } from '../src/generator';
import { MIN_MASTER_SCORE, passwordStrength } from '../src/strength';

describe('generator', () => {
  it('honours length and character sets', () => {
    for (let i = 0; i < 50; i++) {
      const password = generatePassword(DEFAULT_GENERATOR);
      expect(password).toHaveLength(20);
      expect(password).toMatch(/[a-z]/);
      expect(password).toMatch(/[A-Z]/);
      expect(password).toMatch(/[0-9]/);
      expect(password).toMatch(/[^A-Za-z0-9]/);
      expect(password).not.toMatch(/[lI1O0o|`'"]/);
    }
  });

  it('supports a single set and clamps the length', () => {
    const digits = generatePassword({
      ...DEFAULT_GENERATOR,
      lower: false,
      upper: false,
      symbols: false,
      length: 2,
    });
    expect(digits).toMatch(/^[2-9]{4}$/);
    expect(() =>
      generatePassword({
        ...DEFAULT_GENERATOR,
        lower: false,
        upper: false,
        digits: false,
        symbols: false,
      }),
    ).toThrow(RangeError);
  });

  it('rejects biased random values instead of using modulo', () => {
    // 2^32 is not a multiple of 3: values >= 4294967295 - (4294967296 % 3) + 1 are rejected.
    const values = [0xffffffff, 7];
    const source = (buffer: Uint32Array<ArrayBuffer>) => {
      buffer[0] = values.shift() ?? 0;
      return buffer;
    };
    expect(randomBelow(3, source)).toBe(1);
    expect(values).toHaveLength(0);
  });

  it('is roughly uniform', () => {
    const counts = new Array(10).fill(0) as number[];
    for (let i = 0; i < 20_000; i++) counts[randomBelow(10)]!++;
    for (const count of counts) expect(Math.abs(count - 2000)).toBeLessThan(250);
  });
});

describe('master password strength', () => {
  it('rejects common and short passwords', () => {
    for (const weak of ['password', '12345678', 'qwerty123', 'iloveyou', 'Password1!']) {
      expect(passwordStrength(weak).score, weak).toBeLessThan(MIN_MASTER_SCORE);
    }
  });

  it('accepts long unrelated words and generated passwords', () => {
    expect(passwordStrength('correct horse battery staple 테스트').score).toBeGreaterThanOrEqual(
      MIN_MASTER_SCORE,
    );
    expect(passwordStrength(generatePassword(DEFAULT_GENERATOR)).score).toBeGreaterThanOrEqual(
      MIN_MASTER_SCORE,
    );
  });

  it('counts the vault name as a known word', () => {
    const alone = passwordStrength('MyHomeVault2026').guessesLog10;
    const withName = passwordStrength('MyHomeVault2026', ['MyHomeVault']).guessesLog10;
    expect(withName).toBeLessThan(alone);
  });
});
