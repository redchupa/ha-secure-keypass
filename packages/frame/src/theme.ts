/**
 * Applies Home Assistant theme colors sent by the shell. Values were validated
 * against an allowlist of variable names and color syntaxes, and are set
 * through the CSSOM (inline style attributes are blocked by the CSP).
 *
 * M7: the frame also derives readable colors from the theme (`--haskp-*`).
 * Each keeps the theme color's hue and is moved toward black or white only as
 * far as WCAG AA needs: 4.5:1 for text (and for the text on filled buttons),
 * 3:1 for input borders. Home Assistant's own default theme needs this too:
 * white on #03a9f4 is 2.6:1.
 */
import {
  AA_LARGE,
  AA_TEXT,
  composite,
  contrastRatio,
  ensureContrast,
  mix,
  opaqueRounded,
  parseColor,
  toHex,
  type Rgb,
} from '@haskp/core/contrast';
import { THEME_VARS, isThemeInfo, type ThemeInfo } from '@haskp/core/frame-protocol';
import { customRef, isCustomRef, type CustomTheme } from '@haskp/core/theme/custom';
import {
  fixedTheme,
  isHexColor,
  resolveTheme,
  themeAsHaVars,
  type Appearance,
  type ThemeTokens,
} from '@haskp/core/theme';

/** Home Assistant's default theme colors, used for what a theme leaves out. */
export const HA_DEFAULTS: Record<'light' | 'dark', Record<string, string>> = {
  light: {
    '--primary-background-color': '#fafafa',
    '--card-background-color': '#ffffff',
    '--primary-text-color': '#212121',
    '--secondary-text-color': '#727272',
    '--primary-color': '#03a9f4',
    '--text-primary-color': '#ffffff',
    '--divider-color': 'rgba(0, 0, 0, 0.12)',
    '--error-color': '#db4437',
    '--warning-color': '#ffa600',
    '--success-color': '#43a047',
    '--accent-color': '#ff9800',
  },
  dark: {
    '--primary-background-color': '#111111',
    '--card-background-color': '#1c1c1c',
    '--primary-text-color': '#e1e1e1',
    '--secondary-text-color': '#9b9b9b',
    '--primary-color': '#03a9f4',
    '--text-primary-color': '#ffffff',
    '--divider-color': 'rgba(225, 225, 225, 0.12)',
    '--error-color': '#db4437',
    '--warning-color': '#ffa600',
    '--success-color': '#43a047',
    '--accent-color': '#ff9800',
  },
};

const WHITE: Rgb = { r: 255, g: 255, b: 255, a: 1 };
const BLACK: Rgb = { r: 0, g: 0, b: 0, a: 1 };

/**
 * Tinted backgrounds the frame draws text on (`color-mix` in the views): the
 * largest share of each `--tint-*` colour over the card or the page. Text
 * buttons add `HOVER_TINT` of the primary colour on hover, on any of them.
 * A test keeps the CSS within these numbers.
 */
export const TINTS = { primary: 0.1, warning: 0.12, error: 0.12, muted: 0.12 } as const;
export const HOVER_TINT = 0.08;

type Tint = keyof typeof TINTS;

const over = (base: Rgb, top: Rgb, share: number): Rgb => composite({ ...top, a: share }, base);

/**
 * The least change to `start` that is readable on every surface of the first
 * set it can manage; the last set should be a single surface (always works).
 */
function readableOn(start: Rgb, minimum: number, sets: Rgb[][]): Rgb {
  let fallback = start;
  for (const surfaces of sets) {
    let color = opaqueRounded(start);
    for (let round = 0; round <= surfaces.length; round += 1) {
      const worst = surfaces.reduce((a, b) =>
        contrastRatio(color, a) <= contrastRatio(color, b) ? a : b,
      );
      if (contrastRatio(color, worst) >= minimum) return color;
      color = ensureContrast(color, worst, minimum);
    }
    fallback = color;
  }
  return fallback;
}

/** Colours a fixed theme (M11) brings beyond the Home Assistant variables. */
export type ThemeExtras = Pick<ThemeTokens, 'surface2' | 'heroFrom' | 'heroTo' | 'onHero'>;

/** The readable colours (`--haskp-*`) for a theme; all `#rrggbb`. */
export function derivePalette(theme: ThemeInfo, extras?: ThemeExtras): Record<string, string> {
  const defaults = HA_DEFAULTS[theme.dark ? 'dark' : 'light'];
  const color = (name: string): Rgb =>
    parseColor(theme.vars[name] ?? '') ?? parseColor(defaults[name]!)!;

  const bg = composite(color('--primary-background-color'), theme.dark ? BLACK : WHITE);
  const card = composite(color('--card-background-color'), bg);
  const own = (name: string): Rgb => composite(color(name), card);

  const tints: Record<Tint, Rgb> = {
    primary: own('--primary-color'),
    warning: own('--warning-color'),
    error: own('--error-color'),
    muted: own('--secondary-text-color'),
  };
  const tinted = (base: Rgb): Rgb[] => [
    base,
    ...(Object.keys(TINTS) as Tint[]).map((name) => over(base, tints[name], TINTS[name])),
  ];
  const withHover = (list: Rgb[]): Rgb[] => [
    ...list,
    ...list.map((surface) => over(surface, tints.primary, HOVER_TINT)),
  ];
  const onCard = withHover(tinted(card));
  const everywhere = [...onCard, ...withHover(tinted(bg))];

  /** Readable wherever text goes; failing that on cards; failing that on the bare card. */
  const text = (name: string): string =>
    toHex(readableOn(own(name), AA_TEXT, [everywhere, onCard, [card]]));

  const primary = own('--primary-color');
  const onPrimary = composite(color('--text-primary-color'), primary);
  const primaryFill = ensureContrast(primary, onPrimary, AA_TEXT);
  const textColor = own('--primary-text-color');

  // M11: a raised surface, a second accent and the header band.
  const surface2 = extras ? parseColor(extras.surface2)! : mix(card, textColor, 0.06);
  const hero = extras
    ? { from: extras.heroFrom, to: extras.heroTo, on: extras.onHero }
    : {
        from: toHex(primaryFill),
        to: toHex(ensureContrast(mix(primaryFill, BLACK, 0.3), onPrimary, AA_TEXT)),
        on: toHex(onPrimary),
      };

  return {
    '--haskp-text': text('--primary-text-color'),
    '--haskp-muted': text('--secondary-text-color'),
    '--haskp-primary': text('--primary-color'),
    '--haskp-primary-fill': toHex(primaryFill),
    '--haskp-on-primary': toHex(onPrimary),
    '--haskp-error': text('--error-color'),
    '--haskp-error-fill': toHex(ensureContrast(tints.error, WHITE, AA_TEXT)),
    '--haskp-warning': text('--warning-color'),
    '--haskp-success': text('--success-color'),
    '--haskp-border': toHex(readableOn(own('--divider-color'), AA_LARGE, [[card, bg], [card]])),
    '--haskp-tint-primary': toHex(tints.primary),
    '--haskp-tint-warning': toHex(tints.warning),
    '--haskp-tint-error': toHex(tints.error),
    '--haskp-tint-muted': toHex(tints.muted),
    '--haskp-surface2': toHex(surface2),
    '--haskp-accent2': toHex(own('--accent-color')),
    '--haskp-hero-from': hero.from,
    '--haskp-hero-to': hero.to,
    '--haskp-on-hero': hero.on,
  };
}

export function applyTheme(
  theme: ThemeInfo,
  root: HTMLElement = document.documentElement,
  extras?: ThemeExtras,
): void {
  if (!isThemeInfo(theme)) return;
  root.dataset.theme = theme.dark ? 'dark' : 'light';
  root.style.colorScheme = theme.dark ? 'dark' : 'light';
  // A variable the previous theme set and this one leaves out goes back to its default.
  for (const name of THEME_VARS) root.style.removeProperty(name.replace(/^--/, '--ha-'));
  for (const [name, value] of Object.entries(theme.vars)) {
    root.style.setProperty(name.replace(/^--/, '--ha-'), value);
  }
  for (const [name, value] of Object.entries(derivePalette(theme, extras))) {
    root.style.setProperty(name, value);
  }
}

/**
 * The theme to show for the appearance settings (M11): Home Assistant's
 * theme as it is, or a fixed theme as Home Assistant variables (so the same
 * readability step runs on it), with the user's accent colour if any.
 */
export function effectiveTheme(
  ha: ThemeInfo,
  appearance: Pick<Appearance, 'theme' | 'theme_light' | 'theme_dark' | 'accent'> & {
    custom_themes?: readonly CustomTheme[];
  },
): { theme: ThemeInfo; extras?: ThemeExtras; id: string } {
  const id = resolveTheme(appearance, ha.dark);
  // M11 "My themes": an own theme by id; a deleted one falls back to Home Assistant's.
  const own = isCustomRef(id)
    ? appearance.custom_themes?.find((theme) => customRef(theme.id) === id)
    : undefined;
  const fixed = id === 'ha' ? undefined : (own ?? fixedTheme(id));
  const accent = isHexColor(appearance.accent) ? appearance.accent : '';
  if (!fixed) {
    if (!accent) return { theme: ha, id: 'ha' };
    // An accent on Home Assistant's theme: readable text on it, the rest as is.
    const vars = { ...ha.vars, ...pickAccent(themeAsHaVars(HA_ACCENT_BASE, accent)) };
    return { theme: { dark: ha.dark, vars }, id: 'ha' };
  }
  return {
    theme: { dark: fixed.dark, vars: themeAsHaVars(fixed.tokens, accent) },
    extras: fixed.tokens,
    id: own ? id : fixed.id,
  };
}

const pickAccent = (vars: Record<string, string>): Record<string, string> => ({
  '--primary-color': vars['--primary-color']!,
  '--text-primary-color': vars['--text-primary-color']!,
});

/** Only the accent pair is taken from this when an accent goes on HA's theme. */
const HA_ACCENT_BASE = fixedTheme('glacier')!.tokens;

/** Whether the accent colour was changed to stay readable (the frame says so). */
export function accentAdjusted(palette: Record<string, string>, accent: string): boolean {
  return (
    isHexColor(accent) &&
    (palette['--haskp-primary'] !== accent || palette['--haskp-primary-fill'] !== accent)
  );
}

// ------------------------------------------------------------ M11 glass

/** How much of the card shows through on glass surfaces, and the page tint. */
export const GLASS_ALPHA = 0.8;
export const GLASS_PAGE_TINT = 0.16;

/**
 * The colours of the glass look for a theme, or null when text would not
 * stay readable on it. Glass surfaces are the card at `GLASS_ALPHA` over a
 * page tinted toward the header colours; the text, muted text and accent of
 * the palette must keep 4.5:1 over the plain page and both tinted corners.
 */
export function glassPalette(
  theme: ThemeInfo,
  palette: Record<string, string>,
): Record<string, string> | null {
  const defaults = HA_DEFAULTS[theme.dark ? 'dark' : 'light'];
  const color = (name: string): Rgb =>
    parseColor(theme.vars[name] ?? '') ?? parseColor(defaults[name]!)!;
  const bg = composite(color('--primary-background-color'), theme.dark ? BLACK : WHITE);
  const card = composite(color('--card-background-color'), bg);
  const pageA = mix(bg, parseColor(palette['--haskp-hero-from']!)!, GLASS_PAGE_TINT);
  const pageB = mix(bg, parseColor(palette['--haskp-hero-to']!)!, GLASS_PAGE_TINT);
  const glass: Rgb = { ...card, a: GLASS_ALPHA };
  const surfaces = [bg, pageA, pageB].map((page) => composite(glass, page));
  for (const name of ['--haskp-text', '--haskp-muted', '--haskp-primary']) {
    const text = parseColor(palette[name]!)!;
    if (surfaces.some((surface) => contrastRatio(text, surface) < AA_TEXT)) return null;
  }
  const round = (n: number): number => Math.round(n);
  return {
    '--haskp-glass': `rgba(${round(card.r)}, ${round(card.g)}, ${round(card.b)}, ${GLASS_ALPHA})`,
    '--haskp-glass-blur': 'blur(14px) saturate(1.2)',
    '--haskp-page-a': toHex(pageA),
    '--haskp-page-b': toHex(pageB),
  };
}

/** Header band variables for a style (`gradient` = the shared styles' own). */
export function heroStyleVars(
  style: 'gradient' | 'solid' | 'none',
  palette: Record<string, string>,
): Record<string, string> {
  if (style === 'solid') return { '--haskp-hero-bg': palette['--haskp-hero-from']! };
  if (style === 'none') {
    // No band: the page shows through, so the band's text is the page's text.
    return { '--haskp-hero-bg': 'transparent', '--haskp-hero-on': palette['--haskp-text']! };
  }
  return {};
}
