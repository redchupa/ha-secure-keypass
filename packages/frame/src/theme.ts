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
  opaqueRounded,
  parseColor,
  toHex,
  type Rgb,
} from '@haskp/core/contrast';
import { isThemeInfo, type ThemeInfo } from '@haskp/core/frame-protocol';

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

/** The readable colours (`--haskp-*`) for a theme; all `#rrggbb`. */
export function derivePalette(theme: ThemeInfo): Record<string, string> {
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

  return {
    '--haskp-text': text('--primary-text-color'),
    '--haskp-muted': text('--secondary-text-color'),
    '--haskp-primary': text('--primary-color'),
    '--haskp-primary-fill': toHex(ensureContrast(primary, onPrimary, AA_TEXT)),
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
  };
}

export function applyTheme(theme: ThemeInfo, root: HTMLElement = document.documentElement): void {
  if (!isThemeInfo(theme)) return;
  root.dataset.theme = theme.dark ? 'dark' : 'light';
  root.style.colorScheme = theme.dark ? 'dark' : 'light';
  for (const [name, value] of Object.entries(theme.vars)) {
    root.style.setProperty(name.replace(/^--/, '--ha-'), value);
  }
  for (const [name, value] of Object.entries(derivePalette(theme))) {
    root.style.setProperty(name, value);
  }
}
