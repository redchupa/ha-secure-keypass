/**
 * M7 contrast: the extension's fixed light and dark palettes meet WCAG AA
 * for every text colour on every background it is drawn on, including the
 * hover tint of text buttons and the notice backgrounds.
 */
import { describe, expect, it } from 'vitest';
import {
  AA_LARGE,
  AA_TEXT,
  composite,
  contrastRatio,
  mix,
  parseColor,
  type Rgb,
} from '../../core/src/contrast';
import { PALETTES, PALETTE_CSS, type ColorScheme } from '../src/shared/appearance';

const BLACK: Rgb = { r: 0, g: 0, b: 0, a: 1 };

describe.each(['light', 'dark'] as ColorScheme[])('%s palette', (scheme) => {
  const palette = PALETTES[scheme];
  const raw = (name: string): Rgb => {
    const value = parseColor(palette[name]!);
    expect(value, name).not.toBeNull();
    return value!;
  };
  const bg = raw('--bg');
  const surface = composite(raw('--surface'), bg);
  const solid = (name: string, under: Rgb = bg): Rgb => composite(raw(name), under);
  /** Text buttons tint their background with 10% of the primary colour on hover. */
  const hover = (under: Rgb): Rgb => composite({ ...raw('--primary'), a: 0.1 }, under);

  const plain = [bg, surface];
  const notices = [solid('--info-bg'), solid('--warning-bg')];

  const cases: [string, Rgb[]][] = [
    ['--text', [...plain, ...notices, ...plain.map(hover), ...notices.map(hover)]],
    ['--muted', [...plain, ...notices, ...plain.map(hover)]],
    ['--primary', [...plain, ...notices, ...plain.map(hover), ...notices.map(hover)]],
    ['--error', [...plain, solid('--warning-bg'), ...plain.map(hover)]],
    ['--warning', [...plain, solid('--warning-bg')]],
    ['--success', plain],
  ];

  it.each(cases)('%s is readable wherever it is used', (name, backgrounds) => {
    const text = solid(name);
    for (const background of backgrounds) {
      expect(contrastRatio(text, background), name).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it('filled buttons are readable, also on hover', () => {
    const fill = raw('--primary');
    const onPrimary = raw('--on-primary');
    expect(contrastRatio(onPrimary, fill)).toBeGreaterThanOrEqual(AA_TEXT);
    // button.primary:hover = color-mix(in srgb, var(--primary) 85%, black)
    expect(contrastRatio(onPrimary, mix(fill, BLACK, 0.15))).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it('the header band is readable from end to end (M11)', () => {
    const on = raw('--on-hero');
    for (const end of ['--hero-from', '--hero-to']) {
      expect(contrastRatio(on, raw(end)), end).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it('input borders stand out from the page', () => {
    for (const under of plain) {
      expect(contrastRatio(solid('--border', under), under)).toBeGreaterThanOrEqual(AA_LARGE);
    }
  });

  it('the stylesheet carries the palette', () => {
    for (const [name, value] of Object.entries(palette)) {
      expect(PALETTE_CSS).toContain(`${name}: ${value};`);
    }
  });
});
