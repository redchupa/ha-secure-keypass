/**
 * Applies Home Assistant theme colors sent by the shell. Values were validated
 * against an allowlist of variable names and color syntaxes, and are set
 * through the CSSOM (inline style attributes are blocked by the CSP).
 */
import { isThemeInfo, type ThemeInfo } from '@haskp/core/frame-protocol';

export function applyTheme(theme: ThemeInfo, root: HTMLElement = document.documentElement): void {
  if (!isThemeInfo(theme)) return;
  root.dataset.theme = theme.dark ? 'dark' : 'light';
  root.style.colorScheme = theme.dark ? 'dark' : 'light';
  for (const [name, value] of Object.entries(theme.vars)) {
    root.style.setProperty(name.replace(/^--/, '--ha-'), value);
  }
}
