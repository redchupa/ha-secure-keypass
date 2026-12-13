import { describe, expect, it } from 'vitest';
import { AA_TEXT, contrastRatio, parseColor } from '../src/contrast';
import {
  APPEARANCE_CHECKS,
  DEFAULT_APPEARANCE,
  FIXED_THEME_IDS,
  FIXED_THEMES,
  TOKEN_NAMES,
  bestOn,
  checkTokens,
  extensionPalette,
  isHexColor,
  resolveTheme,
  themeAsHaVars,
  type ThemeTokens,
} from '../src/theme';

describe('fixed themes (M11)', () => {
  it('lists every id once, with every token as #rrggbb', () => {
    expect(FIXED_THEMES.map((t) => t.id)).toEqual([...FIXED_THEME_IDS]);
    for (const theme of FIXED_THEMES) {
      expect(Object.keys(theme.tokens)).toEqual([...TOKEN_NAMES]);
      for (const value of Object.values(theme.tokens))
        expect(isHexColor(value), theme.id).toBe(true);
    }
  });

  it.each(FIXED_THEMES.map((t) => [t.id, t] as const))('%s meets WCAG AA', (_id, theme) => {
    expect(checkTokens(theme.tokens)).toEqual([]);
  });

  it('a dark theme has a dark background and a light one a light background', () => {
    for (const theme of FIXED_THEMES) {
      const bg = parseColor(theme.tokens.bg)!;
      const dark = contrastRatio(bg, { r: 255, g: 255, b: 255, a: 1 }) > 4.5;
      expect(dark, theme.id).toBe(theme.dark);
    }
  });

  it('reports what an unreadable theme gets wrong', () => {
    const broken: ThemeTokens = { ...FIXED_THEMES[0]!.tokens, muted: '#20283a', onHero: '#1d3b8a' };
    const failures = checkTokens(broken);
    expect(failures.map((f) => `${f.token}/${f.against}`)).toEqual([
      'muted/bg',
      'muted/surface',
      'muted/surface2',
      'onHero/heroFrom',
      'onHero/heroTo',
    ]);
    expect(failures.every((f) => f.ratio < f.minimum)).toBe(true);
  });
});

describe('appearance settings', () => {
  it('accepts the defaults and rejects what is not allowed', () => {
    for (const [key, check] of Object.entries(APPEARANCE_CHECKS)) {
      expect(check(DEFAULT_APPEARANCE[key as keyof typeof DEFAULT_APPEARANCE]), key).toBe(true);
    }
    const bad: Record<string, unknown[]> = {
      theme: ['', 'Midnight', 'custom', 'url(x)', 3],
      theme_light: ['auto', 'night'],
      theme_dark: ['auto', null],
      accent: ['#fff', '#FFFFFF', 'red', 'rgb(1,2,3)', '#12345g', '#1234567'],
      radius: ['pill', 0],
      density: ['tiny', true],
      font_scale: [95, '100', 200],
      list_style: ['grid'],
      animations: ['true', 1],
    };
    for (const [key, values] of Object.entries(bad)) {
      for (const value of values) {
        expect(
          APPEARANCE_CHECKS[key as keyof typeof APPEARANCE_CHECKS](value),
          `${key}=${String(value)}`,
        ).toBe(false);
      }
    }
  });

  it('auto picks the light or the dark choice', () => {
    const auto = { theme: 'auto', theme_light: 'paper', theme_dark: 'midnight' } as const;
    expect(resolveTheme(auto, false)).toBe('paper');
    expect(resolveTheme(auto, true)).toBe('midnight');
    expect(resolveTheme({ ...auto, theme: 'neon' }, false)).toBe('neon');
    expect(resolveTheme({ ...auto, theme: 'ha' }, true)).toBe('ha');
  });
});

describe('tokens for each surface', () => {
  it('maps a theme onto Home Assistant variables, with the chosen accent', () => {
    const paper = FIXED_THEMES.find((t) => t.id === 'paper')!.tokens;
    const vars = themeAsHaVars(paper);
    expect(vars['--primary-background-color']).toBe(paper.bg);
    expect(vars['--card-background-color']).toBe(paper.surface);
    expect(vars['--primary-color']).toBe(paper.accent);
    expect(vars['--text-primary-color']).toBe(paper.onAccent);
    const custom = themeAsHaVars(paper, '#ffcc00');
    expect(custom['--primary-color']).toBe('#ffcc00');
    expect(custom['--text-primary-color']).toBe('#000000');
  });

  it('picks black or white for text on a colour', () => {
    expect(bestOn('#ffffff')).toBe('#000000');
    expect(bestOn('#000000')).toBe('#ffffff');
    expect(bestOn('#1d3b8a')).toBe('#ffffff');
    expect(bestOn('#ffd600')).toBe('#000000');
  });

  it.each(FIXED_THEMES.map((t) => [t.id, t] as const))(
    'extension palette of %s keeps text readable on notices',
    (_id, theme) => {
      const palette = extensionPalette(theme.tokens);
      const rgb = (name: string) => parseColor(palette[name]!)!;
      for (const surface of ['--bg', '--surface', '--warning-bg', '--info-bg']) {
        for (const text of [
          '--text',
          '--muted',
          '--primary',
          '--error',
          '--warning',
          '--success',
        ]) {
          expect(
            contrastRatio(rgb(text), rgb(surface)),
            `${text} on ${surface}`,
          ).toBeGreaterThanOrEqual(AA_TEXT);
        }
      }
      expect(contrastRatio(rgb('--on-primary'), rgb('--primary'))).toBeGreaterThanOrEqual(AA_TEXT);
    },
  );
});
