/**
 * Appearance of every extension page (M7, KeePassXC-Browser `colorTheme` and
 * compact mode): light, dark or the browser's mode, and a denser layout.
 *
 * The palette lives on the document root, so every shadow root inherits it
 * and `baseStyles` only reads the variables. Pages also report the browser's
 * mode, which the service worker cannot see, for the monochrome toolbar icon.
 */
import { FIXED_THEMES, extensionPalette, fixedTheme } from '@haskp/core/theme';
import type { ExtensionSettings, Theme } from './settings';

export type ColorScheme = 'light' | 'dark';

/** chrome.storage.local key with the browser's last seen mode (not a secret). */
export const COLOR_SCHEME_KEY = 'colorScheme';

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

/** Applies the theme and density settings to this page. */
export function applyAppearance(settings: Pick<ExtensionSettings, 'theme' | 'compact'>): void {
  if (!globalThis.document) return;
  installPalette();
  const root = document.documentElement;
  if (settings.theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = settings.theme;
  if (settings.compact) root.dataset.density = 'compact';
  else delete root.dataset.density;
  if (globalThis.chrome?.storage?.local) reportScheme();
}
