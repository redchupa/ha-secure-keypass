/**
 * M11 step 4: the glass look and the header band styles. Glass is only used
 * where the palette's text stays readable over every part of the tinted page.
 */
import { describe, expect, it } from 'vitest';
import { contrastRatio, composite, parseColor } from '@haskp/core/contrast';
import { FIXED_THEMES, themeAsHaVars } from '@haskp/core/theme';
import { customRef, type CustomTheme } from '@haskp/core/theme/custom';
import { derivePalette, effectiveTheme, glassPalette, heroStyleVars } from '../src/theme';

const ha = { dark: false, vars: {} };

function glassFor(id: string) {
  const fixed = FIXED_THEMES.find((theme) => theme.id === id)!;
  const theme = { dark: fixed.dark, vars: themeAsHaVars(fixed.tokens) };
  const palette = derivePalette(theme, fixed.tokens);
  return { palette, glass: glassPalette(theme, palette) };
}

describe('glass', () => {
  it.each(FIXED_THEMES.map((theme) => theme.id))('%s: readable or off', (id) => {
    const { palette, glass } = glassFor(id);
    if (!glass) return;
    const surface = parseColor(glass['--haskp-glass']!)!;
    for (const page of [glass['--haskp-page-a']!, glass['--haskp-page-b']!]) {
      const under = composite(surface, parseColor(page)!);
      for (const name of ['--haskp-text', '--haskp-muted', '--haskp-primary']) {
        expect(contrastRatio(parseColor(palette[name]!)!, under)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('works with most built-in themes', () => {
    const on = FIXED_THEMES.filter((theme) => glassFor(theme.id).glass).map((t) => t.id);
    expect(on.length).toBeGreaterThanOrEqual(6);
  });

  it('is off when the text would be too faint on it', () => {
    // Muted text that only just passes on the solid card fails on glass.
    const theme = {
      dark: false,
      vars: {
        '--primary-background-color': '#ffffff',
        '--card-background-color': '#ffffff',
        '--primary-text-color': '#212121',
        '--secondary-text-color': '#767676',
        '--primary-color': '#1d4ed8',
      },
    };
    const palette = derivePalette(theme);
    // 4.54:1 on white; under glass over a page tinted toward black it drops below 4.5.
    const faint = { ...palette, '--haskp-muted': '#767676', '--haskp-hero-from': '#000000' };
    expect(glassPalette(theme, faint)).toBeNull();
    expect(glassPalette(theme, palette)).not.toBeNull();
  });
});

describe('header band', () => {
  it('keeps the gradient by default, and the band text on the page without a band', () => {
    const palette = derivePalette(ha);
    expect(heroStyleVars('gradient', palette)).toEqual({});
    expect(heroStyleVars('solid', palette)).toEqual({
      '--haskp-hero-bg': palette['--haskp-hero-from'],
    });
    expect(heroStyleVars('none', palette)).toEqual({
      '--haskp-hero-bg': 'transparent',
      '--haskp-hero-on': palette['--haskp-text'],
    });
  });
});

describe('own themes', () => {
  const paper = FIXED_THEMES.find((theme) => theme.id === 'paper')!;
  const mine: CustomTheme = {
    id: 'mine1',
    name: 'Mine',
    dark: true,
    tokens: { ...FIXED_THEMES.find((theme) => theme.id === 'midnight')!.tokens },
  };
  it('applies an own theme by id and falls back to Home Assistant when it is gone', () => {
    const base = { theme_light: paper.id, theme_dark: 'midnight', accent: '' } as const;
    const used = effectiveTheme(ha, { ...base, theme: customRef('mine1'), custom_themes: [mine] });
    expect(used.id).toBe('custom:mine1');
    expect(used.theme.dark).toBe(true);
    expect(used.extras).toEqual(mine.tokens);
    const gone = effectiveTheme(ha, { ...base, theme: customRef('mine1'), custom_themes: [] });
    expect(gone.id).toBe('ha');
  });
});
