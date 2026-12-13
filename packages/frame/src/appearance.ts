/**
 * Appearance of the frame (M11): the Home Assistant theme the shell sends,
 * combined with the user's appearance settings (theme, accent colour,
 * corners, density, text size, motion). Everything is set on the document
 * root through the CSSOM; shadow roots inherit the custom properties.
 */
import { isThemeInfo, type Prefs, type ThemeInfo } from '@haskp/core/frame-protocol';
import {
  DEFAULT_APPEARANCE,
  RADIUS_PX,
  type Appearance,
  type CardLook,
  type Density,
} from '@haskp/core/theme';
import {
  accentAdjusted,
  applyTheme,
  derivePalette,
  effectiveTheme,
  glassPalette,
  heroStyleVars,
} from './theme';

type Settings = Appearance & Pick<Prefs, 'compact' | 'custom_themes'>;

const APPEARANCE_KEYS = [
  ...(Object.keys(DEFAULT_APPEARANCE) as (keyof Appearance)[]),
  'compact',
  'custom_themes',
] as const;

/** Root variables set for the header band and glass (cleared when off). */
const LOOK_VARS = [
  '--haskp-hero-bg',
  '--haskp-hero-on',
  '--haskp-glass',
  '--haskp-glass-blur',
  '--haskp-page-a',
  '--haskp-page-b',
];

/** Density to show: M7's compact switch still counts until a density is picked. */
export function effectiveDensity(settings: Pick<Settings, 'density' | 'compact'>): Density {
  return settings.density === 'normal' && settings.compact ? 'compact' : settings.density;
}

export class AppearanceManager {
  readonly #root: HTMLElement;
  #ha: ThemeInfo = { dark: false, vars: {} };
  #settings: Settings = { ...DEFAULT_APPEARANCE, compact: false, custom_themes: [] };
  #override: CardLook = {};
  #applied = '';
  #listeners = new Set<() => void>();
  /** The palette in use (`--haskp-*`). */
  palette: Record<string, string> = {};
  /** The theme in use after `auto`: `ha` or a fixed theme id. */
  themeId = 'ha';
  /** Whether the accent colour had to change to stay readable. */
  accentAdjusted = false;
  /** Glass is on but this theme would make text hard to read, so it is off. */
  glassBlocked = false;

  constructor(root: HTMLElement = document.documentElement) {
    this.#root = root;
  }

  /** Whether Home Assistant is in its dark mode (what `auto` follows). */
  get haDark(): boolean {
    return this.#ha.dark;
  }

  get haTheme(): ThemeInfo {
    return this.#ha;
  }

  setHaTheme(theme: ThemeInfo): void {
    if (!isThemeInfo(theme)) return;
    this.#ha = theme;
    this.#apply();
  }

  setSettings(prefs: Settings): void {
    const next = { ...this.#settings };
    for (const key of APPEARANCE_KEYS) (next as Record<string, unknown>)[key] = prefs[key];
    this.#settings = next;
    this.#apply();
  }

  /** A dashboard card's own theme and density, over the user's (M11 step 4). */
  setOverride(look: CardLook | undefined): void {
    this.#override = { ...look };
    this.#apply();
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #apply(): void {
    const key = JSON.stringify([this.#ha, this.#settings, this.#override]);
    if (key === this.#applied) return;
    this.#applied = key;
    const s: Settings = { ...this.#settings, ...this.#override };
    // A card's density wins over the M7 compact switch too.
    if (this.#override.density) s.compact = false;
    const root = this.#root;

    const { theme, extras, id } = effectiveTheme(this.#ha, s);
    applyTheme(theme, root, extras);
    this.palette = derivePalette(theme, extras);
    this.themeId = id;
    this.accentAdjusted = accentAdjusted(this.palette, s.accent);
    root.dataset.themeId = id;

    const density = effectiveDensity(s);
    if (density === 'normal') delete root.dataset.density;
    else root.dataset.density = density;

    const [radius, small] = RADIUS_PX[s.radius] ?? RADIUS_PX.normal;
    root.style.setProperty('--haskp-radius', `${radius}px`);
    root.style.setProperty('--haskp-radius-sm', `${small}px`);
    root.style.setProperty('--haskp-font-scale', String(s.font_scale / 100));
    if (s.animations) delete root.dataset.motion;
    else root.dataset.motion = 'reduced';

    // M11 step 4: header band style and glass.
    for (const name of LOOK_VARS) root.style.removeProperty(name);
    const look: Record<string, string> = heroStyleVars(s.hero_style, this.palette);
    const glass = s.glass ? glassPalette(theme, this.palette) : null;
    this.glassBlocked = s.glass && !glass;
    if (glass) {
      Object.assign(look, glass);
      root.dataset.glass = '';
    } else {
      delete root.dataset.glass;
    }
    root.dataset.hero = s.hero_style;
    for (const [name, value] of Object.entries(look)) root.style.setProperty(name, value);

    for (const listener of this.#listeners) listener();
  }
}

/** The frame document's appearance. */
export const appearance = new AppearanceManager(
  globalThis.document ? document.documentElement : (undefined as unknown as HTMLElement),
);
