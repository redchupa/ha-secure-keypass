/**
 * Appearance of every extension page (M7, KeePassXC-Browser `colorTheme` and
 * compact mode): light, dark or the browser's mode, and a denser layout.
 *
 * The palette lives on the document root, so every shadow root inherits it
 * and `baseStyles` only reads the variables. Pages also report the browser's
 * mode, which the service worker cannot see, for the monochrome toolbar icon.
 */
import { FIXED_THEMES, extensionPalette, fixedTheme } from '@haskp/core/theme';
import {
  isCustomRef,
  toAccountLook,
  type AccountLook,
  type CustomTheme,
} from '@haskp/core/theme/custom';
import type { ExtensionSettings, Theme } from './settings';

export type ColorScheme = 'light' | 'dark';

/** chrome.storage.local key with the browser's last seen mode (not a secret). */
export const COLOR_SCHEME_KEY = 'colorScheme';

/**
 * chrome.storage.local key with the account's look (M11 step 4): theme names
 * and colours from the panel settings, no secrets. Gone when signed out.
 */
export const ACCOUNT_LOOK_KEY = 'accountLook';

/**
 * The two palettes. Text colours have at least 4.5:1 on `--bg`, `--surface`
 * and the tinted notice backgrounds, borders 3:1 (WCAG AA; a test checks).
 */
export const PALETTES: Record<ColorScheme, Readonly<Record<string, string>>> = {
  light: {
    '--bg': '#ffffff',
    '--surface': '#f5f7fa',
    '--text': '#1c1f23',
    '--muted': '#5c636d',
    '--primary': '#1860c0',
    '--on-primary': '#ffffff',
    '--divider': 'rgba(0, 0, 0, 0.12)',
    '--border': 'rgba(0, 0, 0, 0.45)',
    '--error': '#c62828',
    '--warning': '#8a5200',
    '--warning-bg': '#fff4e0',
    '--info-bg': '#e8f1fd',
    '--success': '#2e7d32',
    '--hero-from': '#1860c0',
    '--hero-to': '#0f4a99',
    '--on-hero': '#ffffff',
  },
  dark: {
    '--bg': '#1d2024',
    '--surface': '#272b31',
    '--text': '#e8eaed',
    '--muted': '#a3a9b2',
    '--primary': '#7ab0ff',
    '--on-primary': '#0b1a2e',
    '--divider': 'rgba(255, 255, 255, 0.14)',
    '--border': 'rgba(255, 255, 255, 0.45)',
    '--error': '#ff8a80',
    '--warning': '#ffcc80',
    '--warning-bg': '#3a2c12',
    '--info-bg': '#1b2a40',
    '--success': '#81c784',
    '--hero-from': '#21406e',
    '--hero-to': '#2b2050',
    '--on-hero': '#e8eaed',
  },
};

const declarations = (scheme: ColorScheme): string =>
  Object.entries(PALETTES[scheme])
    .map(([name, value]) => `  ${name}: ${value};`)
    .join('\n');

const LIGHT = declarations('light');
const DARK = declarations('dark');

/** M11: the panel's fixed themes, with the same tokens (`@haskp/core/theme`). */
const FIXED_CSS = FIXED_THEMES.map(
  (theme) => `:root[data-theme='${theme.id}'] {
  color-scheme: ${theme.dark ? 'dark' : 'light'};
${Object.entries(extensionPalette(theme.tokens))
  .map(([name, value]) => `  ${name}: ${value};`)
  .join('\n')}
}`,
).join('\n');

/**
 * No `data-theme` = the browser's mode. Explicit light or dark also sets
 * `color-scheme` so that scroll bars and form controls follow.
 */
export const PALETTE_CSS = `
:root {
  color-scheme: light;
  ${LIGHT}
  --control: 32px;
  --input: 34px;
  --input-pad: 6px 10px;
  --gap: 10px;
}
:root[data-theme='dark'] {
  color-scheme: dark;
  ${DARK}
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme]) {
    color-scheme: dark;
    ${DARK}
  }
}
${FIXED_CSS}
:root[data-density='compact'] {
  --control: 28px;
  --input: 28px;
  --input-pad: 2px 8px;
  --gap: 6px;
}
html,
body {
  margin: 0;
  background: var(--bg);
}
`;

let sheet: CSSStyleSheet | undefined;

/** Adds the palette to the document once (a constructed sheet: no inline style). */
function installPalette(): void {
  if (sheet || !globalThis.document) return;
  sheet = new CSSStyleSheet();
  sheet.replaceSync(PALETTE_CSS);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}

/** The theme a page should show for a setting and the browser's mode. */
export function resolvedScheme(theme: Theme, browser: ColorScheme): ColorScheme {
  if (theme === 'system') return browser;
  if (theme === 'light' || theme === 'dark') return theme;
  return fixedTheme(theme)?.dark ? 'dark' : 'light';
}

function browserScheme(): ColorScheme {
  return globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

let watching = false;

/** Tells the service worker the browser's mode, now and whenever it changes. */
function reportScheme(): void {
  const report = (): void => {
    const scheme = browserScheme();
    void chrome.storage.local
      .get(COLOR_SCHEME_KEY)
      .then((stored) => {
        if (stored[COLOR_SCHEME_KEY] !== scheme) {
          return chrome.storage.local.set({ [COLOR_SCHEME_KEY]: scheme });
        }
        return undefined;
      })
      .catch(() => undefined);
  };
  report();
  if (watching || !globalThis.matchMedia) return;
  watching = true;
  globalThis.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', report);
}

/** What a page shows: a theme of this extension, or one of the user's own. */
export interface PageLook {
  theme: Theme;
  compact: boolean;
  /** One of the user's own themes (`theme` then says light or dark). */
  custom?: CustomTheme;
}

/**
 * The account's look in this extension's terms: Home Assistant's own theme
 * reads as the browser's mode (the extension has no Home Assistant theme),
 * `auto` picks the light or dark choice by the browser's mode.
 */
export function lookFromAccount(look: AccountLook, browser: ColorScheme): PageLook {
  const compact = look.compact || look.density === 'compact';
  const pick =
    look.theme === 'auto' ? (browser === 'dark' ? look.theme_dark : look.theme_light) : look.theme;
  if (isCustomRef(pick)) {
    const custom = look.custom_themes.find((theme) => `custom:${theme.id}` === pick);
    if (custom) return { theme: custom.dark ? 'dark' : 'light', compact, custom };
    return { theme: 'system', compact };
  }
  if (pick === 'ha') return { theme: 'system', compact };
  return { theme: fixedTheme(pick) ? (pick as Theme) : 'system', compact };
}

/** Variables an own theme sets on the root (cleared when it goes). */
const CUSTOM_VARS = Object.keys(extensionPalette(FIXED_THEMES[0]!.tokens));

function applyLook(look: PageLook): void {
  const root = document.documentElement;
  for (const name of CUSTOM_VARS) root.style.removeProperty(name);
  if (look.custom) {
    // Checked readable (AA) by the panel, the server and `toAccountLook`.
    root.dataset.theme = look.theme;
    root.dataset.customTheme = look.custom.id;
    for (const [name, value] of Object.entries(extensionPalette(look.custom.tokens))) {
      root.style.setProperty(name, value);
    }
  } else {
    delete root.dataset.customTheme;
    if (look.theme === 'system') delete root.dataset.theme;
    else root.dataset.theme = look.theme;
  }
  if (look.compact) root.dataset.density = 'compact';
  else delete root.dataset.density;
}

let lastSettings: Pick<ExtensionSettings, 'theme' | 'compact' | 'followAccountLook'> | undefined;
let lookWatch = false;

/** The account's look when the settings follow it, read from storage (no request). */
async function followAccount(): Promise<void> {
  if (!lastSettings?.followAccountLook || !globalThis.chrome?.storage?.local) return;
  const stored = await chrome.storage.local.get(ACCOUNT_LOOK_KEY).catch(() => ({}));
  const look = toAccountLook((stored as Record<string, unknown>)[ACCOUNT_LOOK_KEY]);
  if (look && lastSettings.followAccountLook) applyLook(lookFromAccount(look, browserScheme()));
}

/** Applies the theme and density settings to this page. */
export function applyAppearance(
  settings: Pick<ExtensionSettings, 'theme' | 'compact'> & { followAccountLook?: boolean },
): void {
  if (!globalThis.document) return;
  installPalette();
  lastSettings = { ...settings, followAccountLook: settings.followAccountLook ?? false };
  // This browser's own look first; the account's replaces it once read.
  applyLook({ theme: settings.theme, compact: settings.compact });
  if (globalThis.chrome?.storage?.local) {
    reportScheme();
    void followAccount();
    if (!lookWatch) {
      lookWatch = true;
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !(ACCOUNT_LOOK_KEY in changes) || !lastSettings) return;
        applyLook({ theme: lastSettings.theme, compact: lastSettings.compact });
        void followAccount();
      });
      globalThis.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', () => {
        void followAccount();
      });
    }
  }
}
