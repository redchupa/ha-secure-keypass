/**
 * M7 contrast: the frame keeps the Home Assistant theme's colours but makes
 * every text colour, filled button and input border readable (WCAG AA), for
 * HA's own default themes and for themes that pick awkward colours.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AA_LARGE,
  AA_TEXT,
  composite,
  contrastRatio,
  parseColor,
  type Rgb,
} from '../../core/src/contrast';
import type { ThemeInfo } from '../../core/src/frame-protocol';
import { FIXED_THEMES } from '../../core/src/theme';
import {
  HA_DEFAULTS,
  HOVER_TINT,
  TINTS,
  accentAdjusted,
  applyTheme,
  derivePalette,
  effectiveTheme,
} from '../src/theme';

const WHITE: Rgb = { r: 255, g: 255, b: 255, a: 1 };
const BLACK: Rgb = { r: 0, g: 0, b: 0, a: 1 };
const color = (value: string): Rgb => parseColor(value)!;

/** Page and card colours, as the frame composites them. */
function surfaces(theme: ThemeInfo): { bg: Rgb; card: Rgb } {
  const defaults = HA_DEFAULTS[theme.dark ? 'dark' : 'light'];
  const pick = (name: string): Rgb => parseColor(theme.vars[name] ?? '') ?? color(defaults[name]!);
  const bg = composite(pick('--primary-background-color'), theme.dark ? BLACK : WHITE);
  return { bg, card: composite(pick('--card-background-color'), bg) };
}

const TEXT_COLORS = [
  '--haskp-text',
  '--haskp-muted',
  '--haskp-primary',
  '--haskp-error',
  '--haskp-warning',
  '--haskp-success',
];

const over = (base: Rgb, top: Rgb, share: number): Rgb => composite({ ...top, a: share }, base);

/**
 * Every background text can sit on, built from the palette's own tint
 * colours the way the CSS mixes them: the card (and the page), each tint at
 * its largest share, and each of those under a hover.
 */
function textSurfaces(palette: Record<string, string>, base: Rgb): Rgb[] {
  const tint = (name: keyof typeof TINTS): Rgb => color(palette[`--haskp-tint-${name}`]!);
  const tinted = [
    base,
    ...(Object.keys(TINTS) as (keyof typeof TINTS)[]).map((name) =>
      over(base, tint(name), TINTS[name]),
    ),
  ];
  return [...tinted, ...tinted.map((surface) => over(surface, tint('primary'), HOVER_TINT))];
}

function expectReadable(theme: ThemeInfo, onPage: boolean): void {
  const palette = derivePalette(theme);
  const { bg, card } = surfaces(theme);
  const backgrounds = [
    ...textSurfaces(palette, card),
    ...(onPage ? textSurfaces(palette, bg) : []),
  ];
  for (const name of TEXT_COLORS) {
    const text = color(palette[name]!);
    const worst = Math.min(...backgrounds.map((surface) => contrastRatio(text, surface)));
    expect(worst, name).toBeGreaterThanOrEqual(AA_TEXT);
  }
  const border = color(palette['--haskp-border']!);
  expect(contrastRatio(border, card), 'border on cards').toBeGreaterThanOrEqual(AA_LARGE);
  if (onPage)
    expect(contrastRatio(border, bg), 'border on the page').toBeGreaterThanOrEqual(AA_LARGE);
  const fill = color(palette['--haskp-primary-fill']!);
  expect(
    contrastRatio(color(palette['--haskp-on-primary']!), fill),
    'primary button',
  ).toBeGreaterThanOrEqual(AA_TEXT);
  expect(
    contrastRatio(WHITE, color(palette['--haskp-error-fill']!)),
    'danger button',
  ).toBeGreaterThanOrEqual(AA_TEXT);
  for (const value of Object.values(palette)) expect(value).toMatch(/^#[0-9a-f]{6}$/);
}

const light = (vars: Record<string, string> = {}): ThemeInfo => ({ dark: false, vars });
const dark = (vars: Record<string, string> = {}): ThemeInfo => ({ dark: true, vars });

describe('derived palette', () => {
  it("makes Home Assistant's default themes readable", () => {
    expectReadable(light(), true);
    expectReadable(dark(), true);
    expectReadable(light(HA_DEFAULTS.light), true);
    expectReadable(dark(HA_DEFAULTS.dark), true);
    // White on HA's default blue is not readable, so the button fill is darker.
    expect(contrastRatio(WHITE, color('#03a9f4'))).toBeLessThan(AA_TEXT);
    expect(derivePalette(light())['--haskp-primary-fill']).not.toBe('#03a9f4');
  });

  it('tints with the theme colours themselves', () => {
    const palette = derivePalette(light({ '--primary-color': '#ff9800' }));
    expect(palette['--haskp-tint-primary']).toBe('#ff9800');
    expect(palette['--haskp-tint-warning']).toBe('#ffa600');
    expect(derivePalette(dark())['--haskp-tint-muted']).toBe('#9b9b9b');
    // A translucent theme colour is drawn over the card first.
    expect(
      derivePalette(light({ '--primary-color': 'rgba(0, 0, 0, 0.5)' }))['--haskp-tint-primary'],
    ).toBe('#808080');
  });

  it('keeps colours that are already readable', () => {
    const palette = derivePalette(
      light({ '--primary-color': '#0d47a1', '--primary-text-color': '#000000' }),
    );
    expect(palette['--haskp-primary']).toBe('#0d47a1');
    expect(palette['--haskp-primary-fill']).toBe('#0d47a1');
    expect(palette['--haskp-text']).toBe('#000000');
    expect(derivePalette(dark())['--haskp-text']).toBe('#e1e1e1');
  });

  it('fixes themes with awkward colours', () => {
    const themes: [ThemeInfo, boolean][] = [
      [light({ '--primary-color': '#ff9800', '--accent-color': '#ff9800' }), true],
      [light({ '--primary-color': '#ffeb3b', '--text-primary-color': '#ffffff' }), true],
      [light({ '--primary-text-color': '#999999', '--secondary-text-color': '#bbbbbb' }), true],
      [light({ '--card-background-color': 'rgba(255, 255, 255, 0.5)' }), true],
      [
        light({ '--primary-background-color': '#e8f0f8', '--card-background-color': '#ffffff' }),
        true,
      ],
      [light({ '--divider-color': 'transparent', '--error-color': 'orange' }), true],
      [dark({ '--primary-color': '#1a237e', '--text-primary-color': '#000000' }), true],
      [dark({ '--primary-text-color': '#555555', '--secondary-text-color': '#444444' }), true],
      [
        dark({ '--card-background-color': '#2b2b2b', '--primary-background-color': '#000000' }),
        true,
      ],
      [dark({ '--warning-color': 'hsl(40, 100%, 30%)', '--success-color': 'rgb(0 80 0)' }), true],
      // A mid-grey page and a light card: readable on cards at least.
      [
        light({ '--primary-background-color': '#808080', '--card-background-color': '#f0f0f0' }),
        false,
      ],
      [
        dark({ '--primary-background-color': '#777777', '--card-background-color': '#1e1e1e' }),
        false,
      ],
    ];
    for (const [theme, onPage] of themes) expectReadable(theme, onPage);
  });

  it('falls back to the default for values it cannot read', () => {
    const base = derivePalette(light());
    expect(
      derivePalette(
        light({
          '--primary-color': 'rebeccapurple',
          '--primary-text-color': 'currentcolor',
          '--card-background-color': 'inherit',
        }),
      ),
    ).toEqual(base);
  });

  it('keeps every tinted background in the CSS within the model', () => {
    const dir = new URL('../src/ui/', import.meta.url);
    const mixes: string[] = [];
    for (const file of readdirSync(dir)) {
      const source = readFileSync(new URL(file, dir), 'utf8');
      mixes.push(...[...source.matchAll(/color-mix\([^;]*/g)].map((m) => m[0]));
    }
    expect(mixes.length).toBeGreaterThan(10);
    for (const mix of mixes) {
      const match =
        /^color-mix\(in srgb, var\(--tint-([a-z]+)\) (\d+)%, (transparent|var\(--card\))\)$/.exec(
          mix,
        );
      expect(match, mix).not.toBeNull();
      const [, name, share] = match!;
      const limit = mix.includes('8%, transparent') && name === 'primary' ? HOVER_TINT : undefined;
      expect(Object.keys(TINTS), mix).toContain(name);
      expect(Number(share) / 100, mix).toBeLessThanOrEqual(
        Math.max(limit ?? 0, TINTS[name as keyof typeof TINTS]),
      );
    }
  });

  it('matches the fallbacks written into the shared styles', () => {
    // shared.ts carries the light default palette as CSS fallbacks, used
    // until the first theme message (and if one never comes).
    const source = readFileSync(new URL('../src/ui/shared.ts', import.meta.url), 'utf8');
    const fallbacks = Object.fromEntries(
      [...source.matchAll(/var\((--haskp-[a-z0-9-]+), (#[0-9a-f]{6})\)/g)].map((m) => [m[1], m[2]]),
    );
    expect(fallbacks).toEqual(derivePalette(light()));
  });
});

describe('applyTheme', () => {
  function fakeRoot(): { root: HTMLElement; props: Map<string, string> } {
    const props = new Map<string, string>();
    const root = {
      dataset: {} as DOMStringMap,
      style: {
        colorScheme: '',
        setProperty: (name: string, value: string) => props.set(name, value),
        removeProperty: (name: string) => props.delete(name),
      },
    } as unknown as HTMLElement;
    return { root, props };
  }

  it('sets the theme variables and the readable colours', () => {
    const { root, props } = fakeRoot();
    applyTheme(dark({ '--primary-color': '#ff9800' }), root);
    expect(root.dataset.theme).toBe('dark');
    expect(root.style.colorScheme).toBe('dark');
    expect(props.get('--ha-primary-color')).toBe('#ff9800');
    for (const [name, value] of Object.entries(
      derivePalette(dark({ '--primary-color': '#ff9800' })),
    )) {
      expect(props.get(name)).toBe(value);
    }
  });

  it('ignores a theme that fails validation', () => {
    const { root, props } = fakeRoot();
    applyTheme({ dark: false, vars: { '--primary-color': 'url(x)' } }, root);
    applyTheme({ dark: false, vars: { '--not-a-theme-var': '#000000' } }, root);
    expect(props.size).toBe(0);
    expect(root.dataset.theme).toBeUndefined();
  });
});

describe('appearance themes (M11)', () => {
  const base = { theme: 'ha', theme_light: 'paper', theme_dark: 'midnight', accent: '' } as const;

  it.each(FIXED_THEMES.map((t) => [t.id] as const))('%s stays readable through the frame', (id) => {
    const { theme, extras } = effectiveTheme(light(), { ...base, theme: id });
    const palette = derivePalette(theme, extras);
    expectReadable(theme, true);
    // The theme's own colours come through unchanged: they are readable already.
    const tokens = FIXED_THEMES.find((t) => t.id === id)!.tokens;
    expect(palette['--haskp-text']).toBe(tokens.text);
    expect(palette['--haskp-primary-fill']).toBe(tokens.accent);
    expect(palette['--haskp-hero-from']).toBe(tokens.heroFrom);
    expect(palette['--haskp-surface2']).toBe(tokens.surface2);
  });

  it('Home Assistant and automatic follow the dark mode', () => {
    expect(effectiveTheme(dark(), base).id).toBe('ha');
    expect(effectiveTheme(dark(), base).theme.dark).toBe(true);
    expect(effectiveTheme(light(), { ...base, theme: 'auto' }).id).toBe('paper');
    expect(effectiveTheme(dark(), { ...base, theme: 'auto' }).id).toBe('midnight');
  });

  it('keeps any accent colour readable and says when it changed it', () => {
    for (const accent of ['#fff176', '#000000', '#7f7f7f', '#00ff00', '#2d55c8']) {
      for (const themeId of ['ha', 'paper', 'midnight', 'contrast'] as const) {
        for (const ha of [light(), dark()]) {
          const { theme, extras } = effectiveTheme(ha, { ...base, theme: themeId, accent });
          expectReadable(theme, true);
          const palette = derivePalette(theme, extras);
          const changed =
            palette['--haskp-primary-fill'] !== accent || palette['--haskp-primary'] !== accent;
          expect(accentAdjusted(palette, accent)).toBe(changed);
        }
      }
    }
    const pale = effectiveTheme(light(), { ...base, theme: 'paper', accent: '#fff176' });
    expect(accentAdjusted(derivePalette(pale.theme, pale.extras), '#fff176')).toBe(true);
    expect(accentAdjusted({}, '')).toBe(false);
  });

  it('the raised surface keeps text readable in Home Assistant themes', () => {
    for (const ha of [light(), dark(), light(HA_DEFAULTS.light), dark(HA_DEFAULTS.dark)]) {
      const palette = derivePalette(ha);
      const surface2 = color(palette['--haskp-surface2']!);
      for (const name of TEXT_COLORS) {
        expect(contrastRatio(color(palette[name]!), surface2), name).toBeGreaterThanOrEqual(
          AA_TEXT,
        );
      }
      expect(
        contrastRatio(color(palette['--haskp-on-hero']!), color(palette['--haskp-hero-to']!)),
      ).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it('a theme switch removes the variables the previous one set', () => {
    const props = new Map<string, string>();
    const root = {
      dataset: {} as DOMStringMap,
      style: {
        colorScheme: '',
        setProperty: (name: string, value: string) => props.set(name, value),
        removeProperty: (name: string) => props.delete(name),
      },
    } as unknown as HTMLElement;
    applyTheme(light({ '--secondary-background-color': '#eeeeee' }), root);
    expect(props.get('--ha-secondary-background-color')).toBe('#eeeeee');
    applyTheme(light(), root);
    expect(props.has('--ha-secondary-background-color')).toBe(false);
  });
});
