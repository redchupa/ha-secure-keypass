/**
 * Appearance of the frame (M11): the Home Assistant theme the shell sends,
 * combined with the user's appearance settings (theme, accent colour,
 * corners, density, text size, motion). Everything is set on the document
 * root through the CSSOM; shadow roots inherit the custom properties.
 */
import { isThemeInfo, type Prefs, type ThemeInfo } from '@haskp/core/frame-protocol';
import { DEFAULT_APPEARANCE, RADIUS_PX, type Appearance, type Density } from '@haskp/core/theme';
import { accentAdjusted, applyTheme, derivePalette, effectiveTheme } from './theme';

type Settings = Appearance & Pick<Prefs, 'compact'>;

const APPEARANCE_KEYS = [
  ...(Object.keys(DEFAULT_APPEARANCE) as (keyof Appearance)[]),
  'compact',
] as const;

/** Density to show: M7's compact switch still counts until a density is picked. */
export function effectiveDensity(settings: Pick<Settings, 'density' | 'compact'>): Density {
  return settings.density === 'normal' && settings.compact ? 'compact' : settings.density;
}

export class AppearanceManager {
  readonly #root: HTMLElement;
  #ha: ThemeInfo = { dark: false, vars: {} };
  #settings: Settings = { ...DEFAULT_APPEARANCE, compact: false };
  #applied = '';
  #listeners = new Set<() => void>();
  /** The palette in use (`--haskp-*`). */
  palette: Record<string, string> = {};
  /** The theme in use after `auto`: `ha` or a fixed theme id. */
  themeId = 'ha';
  /** Whether the accent colour had to change to stay readable. */
  accentAdjusted = false;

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

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #apply(): void {
    const key = JSON.stringify([this.#ha, this.#settings]);
    if (key === this.#applied) return;
    this.#applied = key;
    const s = this.#settings;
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

    for (const listener of this.#listeners) listener();
  }
}

/** The frame document's appearance. */
export const appearance = new AppearanceManager(
  globalThis.document ? document.documentElement : (undefined as unknown as HTMLElement),
);
