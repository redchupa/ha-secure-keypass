/**
 * WCAG contrast helpers (M7): colour parsing, compositing, the contrast ratio
 * and the smallest change that makes a colour readable.
 */
import { describe, expect, it } from 'vitest';
import {
  AA_LARGE,
  AA_TEXT,
  composite,
  contrastRatio,
  ensureContrast,
  luminance,
  mix,
  parseColor,
  toHex,
  type Rgb,
} from '../src/contrast';

const BLACK: Rgb = { r: 0, g: 0, b: 0, a: 1 };
const WHITE: Rgb = { r: 255, g: 255, b: 255, a: 1 };
const hex = (value: string): Rgb => parseColor(value)!;

describe('parseColor', () => {
  it('reads hex colours with and without alpha', () => {
    expect(parseColor('#03a9f4')).toEqual({ r: 3, g: 169, b: 244, a: 1 });
    expect(parseColor('#FFF')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('#0008')).toEqual({ r: 0, g: 0, b: 0, a: 0x88 / 255 });
    expect(parseColor('#00000080')).toEqual({ r: 0, g: 0, b: 0, a: 128 / 255 });
    expect(parseColor('  #abcdef  ')).toEqual({ r: 0xab, g: 0xcd, b: 0xef, a: 1 });
  });

  it('reads rgb() and rgba() in comma and space syntax', () => {
    expect(parseColor('rgb(1, 2, 3)')).toEqual({ r: 1, g: 2, b: 3, a: 1 });
    expect(parseColor('rgba(0, 0, 0, 0.12)')).toEqual({ r: 0, g: 0, b: 0, a: 0.12 });
    expect(parseColor('rgb(10 20 30 / 50%)')).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
    expect(parseColor('rgb(100%, 0%, 50%)')).toEqual({ r: 255, g: 0, b: 127.5, a: 1 });
    expect(parseColor('RGBA(300, -5, 7, 2)')).toEqual({ r: 255, g: 0, b: 7, a: 1 });
  });

  it('reads hsl() and hsla()', () => {
    const red = parseColor('hsl(0, 100%, 50%)')!;
    expect(toHex(red)).toBe('#ff0000');
    const blue = parseColor('hsla(240deg 100% 50% / 0.5)')!;
    expect(toHex(blue)).toBe('#0000ff');
    expect(blue.a).toBe(0.5);
    expect(toHex(parseColor('hsl(120, 0%, 50%)')!)).toBe('#808080');
  });

  it('reads a few colour names', () => {
    expect(parseColor('white')).toEqual(WHITE);
    expect(parseColor('Black')).toEqual(BLACK);
    expect(parseColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(toHex(parseColor('orange')!)).toBe('#ffa500');
  });

  it('gives null for anything else', () => {
    for (const value of [
      '',
      'var(--x)',
      'color-mix(in srgb, red 10%, blue)',
      '#12',
      '#12345',
      '#1234567',
      '#ggg',
      'rgb(1, 2)',
      'rgb(1, 2, 3, 4, 5)',
      'rgb(a, b, c)',
      'hsl(x, 1%, 1%)',
      'rebeccapurple',
      'url(x)',
    ]) {
      expect(parseColor(value), value).toBeNull();
    }
  });
});

describe('composite, luminance and the contrast ratio', () => {
  it('draws a translucent colour over another', () => {
    expect(composite({ ...BLACK, a: 0.5 }, WHITE)).toEqual({
      r: 127.5,
      g: 127.5,
      b: 127.5,
      a: 1,
    });
    expect(composite(WHITE, BLACK)).toEqual(WHITE);
    expect(composite({ ...WHITE, a: 0 }, BLACK)).toEqual(BLACK);
    expect(composite({ ...WHITE, a: 0 }, { ...BLACK, a: 0 }).a).toBe(0);
  });

  it('follows the WCAG definitions', () => {
    expect(luminance(BLACK)).toBe(0);
    expect(luminance(WHITE)).toBeCloseTo(1, 10);
    expect(contrastRatio(BLACK, WHITE)).toBeCloseTo(21, 10);
    expect(contrastRatio(WHITE, BLACK)).toBeCloseTo(21, 10);
    expect(contrastRatio(hex('#777777'), hex('#777777'))).toBe(1);
    // Known pairs: white on HA's default blue fails AA, #767676 on white just passes.
    expect(contrastRatio(WHITE, hex('#03a9f4'))).toBeCloseTo(2.63, 2);
    expect(contrastRatio(hex('#767676'), WHITE)).toBeCloseTo(4.54, 2);
  });

  it('mixes per channel and clamps the amount', () => {
    expect(mix(BLACK, WHITE, 0.5)).toEqual({ r: 127.5, g: 127.5, b: 127.5, a: 1 });
    expect(mix(BLACK, WHITE, 2)).toEqual(WHITE);
    expect(mix(BLACK, WHITE, -1)).toEqual(BLACK);
    expect(toHex({ r: 300, g: -4, b: 127.4, a: 1 })).toBe('#ff007f');
  });
});

describe('ensureContrast', () => {
  it('keeps a colour that already passes', () => {
    const text = hex('#212121');
    expect(ensureContrast(text, WHITE, AA_TEXT)).toEqual(text);
    expect(ensureContrast({ ...text, a: 0.3 }, WHITE, AA_TEXT).a).toBe(1);
  });

  it('moves a colour just far enough, keeping its hue', () => {
    const blue = hex('#03a9f4');
    const onWhite = ensureContrast(blue, WHITE, AA_TEXT);
    expect(contrastRatio(onWhite, WHITE)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(onWhite, WHITE)).toBeLessThan(AA_TEXT + 0.05);
    // Darker, still blue: blue stays the largest channel.
    expect(luminance(onWhite)).toBeLessThan(luminance(blue));
    expect(onWhite.b).toBeGreaterThan(onWhite.g);
    expect(onWhite.g).toBeGreaterThan(onWhite.r);

    const onDark = ensureContrast(hex('#1a3d7a'), hex('#111111'), AA_TEXT);
    expect(contrastRatio(onDark, hex('#111111'))).toBeGreaterThanOrEqual(AA_TEXT);
    expect(luminance(onDark)).toBeGreaterThan(luminance(hex('#1a3d7a')));
  });

  it('meets the large-text and component ratio too', () => {
    const border = ensureContrast(composite(hex('rgba(0, 0, 0, 0.12)'), WHITE), WHITE, AA_LARGE);
    expect(contrastRatio(border, WHITE)).toBeGreaterThanOrEqual(AA_LARGE);
    expect(contrastRatio(border, WHITE)).toBeLessThan(AA_LARGE + 0.05);
  });

  it('turns the other way when the first direction cannot reach the ratio', () => {
    // A mid grey background: white cannot reach 4.5:1 on it, black can.
    const grey = hex('#8a8a8a');
    const light = hex('#9a9a9a');
    const result = ensureContrast(light, grey, AA_TEXT);
    expect(contrastRatio(result, grey)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(luminance(result)).toBeLessThan(luminance(grey));
  });

  it('falls back to black or white when nothing reaches the ratio', () => {
    // On #777777 black gives 4.7:1 and white 4.5:1; 7.5:1 is out of reach.
    const middle = hex('#777777');
    expect(toHex(ensureContrast(middle, middle, 7.5))).toBe('#000000');
    const dark = hex('#3a3a3a');
    expect(toHex(ensureContrast(dark, dark, 15))).toBe('#ffffff');
  });
});
