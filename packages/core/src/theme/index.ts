/**
 * Themes and appearance (M11). One set of colour tokens drives the panel
 * frame, the dashboard card and every extension page.
 *
 * "Home Assistant" (`ha`, the default) follows the user's Home Assistant
 * theme as before (the frame makes its colours readable, `theme.ts`). The
 * fixed themes below carry their own tokens; a test holds every one of them
 * to WCAG AA (`checkTokens`), so a theme added later is held to it too.
 *
 * Appearance settings are not secrets, but they come back from the server
 * and from files, so every value is checked here (and again on the server).
 */
import { AA_LARGE, AA_TEXT, contrastRatio, mix, parseColor, toHex, type Rgb } from '../contrast';

/** Colour tokens of a theme, all `#rrggbb`. */
export const TOKEN_NAMES = [
  'bg',
  'surface',
  'surface2',
  'text',
  'muted',
  'outline',
  'accent',
  'onAccent',
  'accent2',
  'danger',
  'warning',
  'success',
  'heroFrom',
  'heroTo',
  'onHero',
] as const;

export type TokenName = (typeof TOKEN_NAMES)[number];
export type ThemeTokens = Readonly<Record<TokenName, string>>;

export interface FixedTheme {
  readonly id: FixedThemeId;
  readonly dark: boolean;
  readonly tokens: ThemeTokens;
}

export const FIXED_THEME_IDS = [
  'midnight',
  'aurora',
  'neon',
  'graphite',
  'forest',
  'paper',
  'glacier',
  'sakura',
  'contrast',
] as const;

export type FixedThemeId = (typeof FIXED_THEME_IDS)[number];

/** `ha` follows Home Assistant; `auto` picks `theme_light` or `theme_dark`. */
export const THEME_IDS = ['ha', 'auto', ...FIXED_THEME_IDS] as const;
/** One of the user's own themes (`custom.ts`), by id. */
type CustomRef = `custom:${string}`;
export type ThemeId = (typeof THEME_IDS)[number] | CustomRef;
/** What `auto` can pick for each mode: Home Assistant's, a fixed or an own theme. */
export type ModeThemeId = 'ha' | FixedThemeId | CustomRef;
// The same rule as `isCustomRef` in custom.ts (which imports this module).
const CUSTOM_REF = /^custom:[a-z0-9]{1,16}$/;

const theme = (id: FixedThemeId, dark: boolean, values: string): FixedTheme => {
  const list = values.trim().split(/\s+/);
  if (list.length !== TOKEN_NAMES.length) throw new Error(`theme ${id}: wrong token count`);
  const tokens = Object.fromEntries(TOKEN_NAMES.map((name, i) => [name, list[i]!])) as Record<
    TokenName,
    string
  >;
  return Object.freeze({ id, dark, tokens: Object.freeze(tokens) });
};

/*
 * Token order: bg surface surface2 text muted outline accent onAccent
 * accent2 danger warning success heroFrom heroTo onHero.
 */
export const FIXED_THEMES: readonly FixedTheme[] = Object.freeze([
  theme(
    'midnight',
    true,
    `#0a0f1e #111a2e #18233d #e9eefb #a3afcc #5f6f97 #7cb0ff #081226 #b28cff #ff8a96 #ffc76b #64d9a4 #1d3b8a #3b1f7a #ffffff`,
  ),
  theme(
    'aurora',
    true,
    `#071417 #0d1f24 #132c33 #e3f7f4 #9cc2bd #4f8189 #3fe0c5 #04201b #b89cff #ff8f8f #ffcf70 #6be39a #0f5c57 #3f2a7d #ffffff`,
  ),
  theme(
    'neon',
    true,
    `#060608 #0e0e14 #16161f #f3f3ff #a9a9c8 #62628f #39ff9c #03140b #ff4fd8 #ff6b8b #ffd84f #39ff9c #2a0a3d #0a2a22 #f3f3ff`,
  ),
  theme(
    'graphite',
    true,
    `#111113 #1b1b1f #25252b #f2f2f4 #a8a8b3 #76767f #ffab4a #1d1205 #ff7a45 #ff8577 #ffd166 #7ad694 #2b2b33 #3d2a17 #ffffff`,
  ),
  theme(
    'forest',
    true,
    `#0c1712 #122119 #1a2e23 #e6f3ea #a1c2ab #5a8b6b #86e29a #0a1a0f #d6e86b #ff9184 #f5cd6b #86e29a #1d4a32 #3a4a12 #ffffff`,
  ),
  theme(
    'paper',
    false,
    `#f5f0e6 #fffcf6 #efe7d8 #2a251f #675e52 #887c6a #2d55c8 #ffffff #b5482c #b3261e #7d5200 #2f6b35 #2d55c8 #1d3a8f #ffffff`,
  ),
  theme(
    'glacier',
    false,
    `#eef3f8 #ffffff #e3ebf4 #122032 #4d6075 #6d8098 #0a62c2 #ffffff #14a3b8 #c0262d #865000 #1f6f43 #0a62c2 #0b7f8f #ffffff`,
  ),
  theme(
    'sakura',
    false,
    `#fff4f6 #ffffff #ffe6ec #3b1f29 #7a5260 #a66a7a #c2255c #ffffff #7c4dff #b3261e #865000 #2f6b35 #c2255c #7a2bd1 #ffffff`,
  ),
  theme(
    'contrast',
    true,
    `#000000 #000000 #141414 #ffffff #e6e6e6 #ffffff #ffd600 #000000 #00e5ff #ff8a80 #ffd600 #69f0ae #000000 #1a1a1a #ffffff`,
  ),
]);

export function fixedTheme(id: string): FixedTheme | undefined {
  return FIXED_THEMES.find((t) => t.id === id);
}

export const isFixedThemeId = (v: unknown): v is FixedThemeId =>
  typeof v === 'string' && (FIXED_THEME_IDS as readonly string[]).includes(v);
export const isThemeId = (v: unknown): v is ThemeId =>
  typeof v === 'string' && ((THEME_IDS as readonly string[]).includes(v) || CUSTOM_REF.test(v));
export const isModeThemeId = (v: unknown): v is ModeThemeId =>
  v === 'ha' || isFixedThemeId(v) || (typeof v === 'string' && CUSTOM_REF.test(v));

/** `#rrggbb`, lower case: the only colour form stored in settings. */
export const isHexColor = (v: unknown): v is string =>
  typeof v === 'string' && /^#[0-9a-f]{6}$/.test(v);

// ------------------------------------------------------------ contrast rules

/** A contrast rule a theme must meet (the M11 plan, WCAG AA). */
export interface ContrastFailure {
  token: TokenName;
  against: TokenName;
  ratio: number;
  minimum: number;
}

const TEXT_TOKENS: readonly TokenName[] = [
  'text',
  'muted',
  'accent',
  'danger',
  'warning',
  'success',
];
const SURFACES: readonly TokenName[] = ['bg', 'surface', 'surface2'];

/** Every pair below its minimum; empty when the theme is readable. */
export function checkTokens(tokens: ThemeTokens): ContrastFailure[] {
  const failures: ContrastFailure[] = [];
  const rgb = (name: TokenName): Rgb => parseColor(tokens[name]) ?? { r: 0, g: 0, b: 0, a: 1 };
  const need = (token: TokenName, against: TokenName, minimum: number): void => {
    const ratio = contrastRatio(rgb(token), rgb(against));
    if (ratio < minimum) failures.push({ token, against, ratio, minimum });
  };
  for (const token of TEXT_TOKENS) for (const surface of SURFACES) need(token, surface, AA_TEXT);
  for (const surface of SURFACES) need('outline', surface, AA_LARGE);
  need('onAccent', 'accent', AA_TEXT);
  need('onHero', 'heroFrom', AA_TEXT);
  need('onHero', 'heroTo', AA_TEXT);
  return failures;
}

// ------------------------------------------------------------- appearance

export const RADII = ['sharp', 'normal', 'round'] as const;
export type Radius = (typeof RADII)[number];
export const DENSITIES = ['compact', 'normal', 'comfortable'] as const;
export type Density = (typeof DENSITIES)[number];
export const FONT_SCALES = [90, 100, 110, 125] as const;
export type FontScale = (typeof FONT_SCALES)[number];
export const LIST_STYLES = ['rows', 'cards'] as const;
export type ListStyle = (typeof LIST_STYLES)[number];
/** The header band: the theme's gradient, its first colour, or no band. */
export const HERO_STYLES = ['gradient', 'solid', 'none'] as const;
export type HeroStyle = (typeof HERO_STYLES)[number];
/** Sidebar sections; `groups` always stays (it is how you move around). */
export const SIDEBAR_SECTIONS = ['quick', 'groups', 'types', 'tags', 'searches', 'bin'] as const;
export type SidebarSection = (typeof SIDEBAR_SECTIONS)[number];

/** Sections in the order shown; the ones left out are hidden. */
export function isSidebarSections(v: unknown): v is SidebarSection[] {
  return (
    Array.isArray(v) &&
    v.length >= 1 &&
    v.length <= SIDEBAR_SECTIONS.length &&
    new Set(v).size === v.length &&
    v.every((s) => (SIDEBAR_SECTIONS as readonly unknown[]).includes(s)) &&
    v.includes('groups')
  );
}

/** The appearance part of the panel settings (all optional on the wire). */
export interface Appearance {
  theme: ThemeId;
  theme_light: ModeThemeId;
  theme_dark: ModeThemeId;
  /** '' = the theme's own accent colour. */
  accent: string;
  radius: Radius;
  density: Density;
  font_scale: FontScale;
  list_style: ListStyle;
  /** Off = no transitions, as with the system's "reduce motion". */
  animations: boolean;
  hero_style: HeroStyle;
  /** See-through surfaces over a tinted page, when the text stays readable. */
  glass: boolean;
  sidebar_sections: SidebarSection[];
}

export const DEFAULT_APPEARANCE: Readonly<Appearance> = Object.freeze({
  theme: 'ha',
  theme_light: 'paper',
  theme_dark: 'midnight',
  accent: '',
  radius: 'normal',
  density: 'normal',
  font_scale: 100,
  list_style: 'rows',
  animations: true,
  hero_style: 'gradient',
  glass: false,
  sidebar_sections: [...SIDEBAR_SECTIONS],
});

const oneOf =
  <T>(list: readonly T[]) =>
  (v: unknown): boolean =>
    (list as readonly unknown[]).includes(v);

/** Checks for each appearance setting (shared by prefs, files and the extension). */
export const APPEARANCE_CHECKS: Readonly<Record<keyof Appearance, (v: unknown) => boolean>> =
  Object.freeze({
    theme: isThemeId,
    theme_light: isModeThemeId,
    theme_dark: isModeThemeId,
    accent: (v: unknown) => v === '' || isHexColor(v),
    radius: oneOf(RADII),
    density: oneOf(DENSITIES),
    font_scale: oneOf(FONT_SCALES),
    list_style: oneOf(LIST_STYLES),
    animations: (v: unknown) => typeof v === 'boolean',
    hero_style: oneOf(HERO_STYLES),
    glass: (v: unknown) => typeof v === 'boolean',
    sidebar_sections: isSidebarSections,
  });

/**
 * A dashboard card's own look (M11 step 4): its configuration may set a
 * theme and a density over the user's. Nothing set = the user's look.
 */
export interface CardLook {
  theme?: ThemeId;
  density?: Density;
}

export function isCardLook(v: unknown): v is CardLook {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const look = v as Record<string, unknown>;
  return (
    Object.keys(look).every((key) => key === 'theme' || key === 'density') &&
    (look.theme === undefined || isThemeId(look.theme)) &&
    (look.density === undefined || (DENSITIES as readonly unknown[]).includes(look.density))
  );
}

/** The theme to show: `auto` resolves with the current light or dark mode. */
export function resolveTheme(
  appearance: Pick<Appearance, 'theme' | 'theme_light' | 'theme_dark'>,
  dark: boolean,
): ModeThemeId {
  if (appearance.theme === 'auto') return dark ? appearance.theme_dark : appearance.theme_light;
  return appearance.theme;
}

// -------------------------------------------------- tokens for each surface

/**
 * A fixed theme as Home Assistant theme variables, so that the frame runs it
 * through the same readability step as a Home Assistant theme (`derivePalette`).
 * `accent` replaces the theme's accent colour (the user's choice).
 */
export function themeAsHaVars(tokens: ThemeTokens, accent = ''): Record<string, string> {
  const surface = parseColor(tokens.surface)!;
  const outline = parseColor(tokens.outline)!;
  const primary = isHexColor(accent) ? accent : tokens.accent;
  return {
    '--primary-background-color': tokens.bg,
    '--secondary-background-color': tokens.surface2,
    '--card-background-color': tokens.surface,
    '--primary-text-color': tokens.text,
    '--text-primary-color': isHexColor(accent) ? bestOn(accent) : tokens.onAccent,
    '--secondary-text-color': tokens.muted,
    '--disabled-text-color': tokens.muted,
    '--primary-color': primary,
    '--accent-color': tokens.accent2,
    '--divider-color': toHex(mix(surface, outline, 0.45)),
    '--error-color': tokens.danger,
    '--warning-color': tokens.warning,
    '--success-color': tokens.success,
  };
}

const WHITE: Rgb = { r: 255, g: 255, b: 255, a: 1 };
const BLACK: Rgb = { r: 0, g: 0, b: 0, a: 1 };

/** Black or white, whichever reads better on `color`. */
export function bestOn(color: string): string {
  const rgb = parseColor(color);
  if (!rgb) return '#ffffff';
  return contrastRatio(WHITE, rgb) >= contrastRatio(BLACK, rgb) ? '#ffffff' : '#000000';
}

/**
 * Extension page variables (`appearance.ts` in the extension) for a fixed
 * theme. Notice backgrounds are the warning or accent colour mixed lightly
 * into the surface; a test checks that text stays readable on them.
 */
export function extensionPalette(tokens: ThemeTokens): Record<string, string> {
  const rgb = (name: TokenName): Rgb => parseColor(tokens[name])!;
  return {
    '--bg': tokens.bg,
    '--surface': tokens.surface,
    '--text': tokens.text,
    '--muted': tokens.muted,
    '--primary': tokens.accent,
    '--on-primary': tokens.onAccent,
    '--divider': toHex(mix(rgb('bg'), rgb('outline'), 0.4)),
    '--border': tokens.outline,
    '--error': tokens.danger,
    '--warning': tokens.warning,
    '--warning-bg': toHex(mix(rgb('bg'), rgb('warning'), 0.1)),
    '--info-bg': toHex(mix(rgb('bg'), rgb('accent'), 0.1)),
    '--success': tokens.success,
    // M11 header band, as in the panel.
    '--hero-from': tokens.heroFrom,
    '--hero-to': tokens.heroTo,
    '--on-hero': tokens.onHero,
  };
}

/** Corner radii (card, control) in pixels. */
export const RADIUS_PX: Readonly<Record<Radius, readonly [number, number]>> = Object.freeze({
  sharp: [4, 3],
  normal: [12, 8],
  round: [20, 18],
});
