/**
 * The "Theme" and "Spacing" fields of the dashboard cards' editors (M11
 * step 4), and the status card's colours. A card may take its own theme over
 * the user's KeyPass look; nothing set means the user's look.
 */
import type { Prefs } from '@haskp/core/frame-protocol';
import {
  DENSITIES,
  FIXED_THEMES,
  fixedTheme,
  resolveTheme,
  themeAsHaVars,
  type Density,
  type ThemeId,
} from '@haskp/core/theme';
import { translator } from './i18n';

export interface LookPatch {
  theme?: ThemeId | '';
  density?: Density | '';
}

function select(
  name: string,
  label: string,
  options: [string, string][],
  value: string,
  change: (value: string) => void,
): HTMLLabelElement {
  const field = document.createElement('label');
  field.append(label);
  const box = document.createElement('select');
  box.name = name;
  for (const [optionValue, text] of options) {
    const option = document.createElement('option');
    option.value = optionValue;
    option.textContent = text;
    box.append(option);
  }
  box.value = value;
  box.addEventListener('change', () => change(box.value));
  field.append(box);
  return field;
}

/** Editor fields; `density` is left out for cards without a list. */
export function lookFields(
  current: LookPatch,
  change: (patch: LookPatch) => void,
  withDensity: boolean,
): HTMLElement[] {
  const t = (key: string) => translator.t(key);
  const themes: [string, string][] = [
    ['', t('card.look_same')],
    ['ha', t('card.theme_ha')],
    ['auto', t('card.theme_auto')],
    ...FIXED_THEMES.map((theme): [string, string] => [theme.id, t(`card.theme_${theme.id}`)]),
  ];
  const value = current.theme ?? '';
  // A theme set in YAML (one of the user's own) stays listed.
  if (value && !themes.some(([id]) => id === value)) themes.push([value, value]);
  const fields: HTMLElement[] = [
    select('theme', t('card.look_theme'), themes, value, (theme) =>
      change({ theme: theme as ThemeId | '' }),
    ),
  ];
  if (withDensity) {
    fields.push(
      select(
        'density',
        t('card.look_density'),
        [
          ['', t('card.look_same')],
          ...DENSITIES.map((d): [string, string] => [d, t(`card.density_${d}`)]),
        ],
        current.density ?? '',
        (density) => change({ density: density as Density | '' }),
      ),
    );
  }
  return fields;
}

/**
 * Home Assistant variables that put the status card in a KeyPass theme: all
 * that `themeAsHaVars` sets, so switching back clears every one.
 */
export const STATUS_VARS: readonly string[] = [
  ...Object.keys(themeAsHaVars(FIXED_THEMES[0]!.tokens)),
  '--ha-card-background',
];

/**
 * The variables for a theme choice, or null for Home Assistant's own theme.
 * `prefs` is the user's KeyPass look (own themes and the `auto` pair).
 */
export function statusThemeVars(
  choice: ThemeId | undefined,
  prefs: Pick<Prefs, 'theme' | 'theme_light' | 'theme_dark' | 'custom_themes'> | null,
  dark: boolean,
): Record<string, string> | null {
  const base = prefs ?? { theme: 'ha', theme_light: 'paper', theme_dark: 'midnight' };
  const id = resolveTheme({ ...base, theme: choice ?? base.theme }, dark);
  if (id === 'ha') return null;
  const own = prefs?.custom_themes.find((theme) => `custom:${theme.id}` === id);
  const tokens = own?.tokens ?? fixedTheme(id)?.tokens;
  if (!tokens) return null;
  // The theme's own accent: every colour here is one the theme checks (AA).
  return { ...themeAsHaVars(tokens), '--ha-card-background': tokens.surface };
}
