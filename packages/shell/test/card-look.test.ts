/**
 * M11 step 4: a dashboard card may take its own theme and spacing; the status
 * card follows the user's KeyPass theme unless it has its own.
 */
import { describe, expect, it } from 'vitest';
import { fixedTheme } from '@haskp/core/theme';
import { checkConfig, lookOf } from '../src/card-config';
import { STATUS_VARS, statusThemeVars } from '../src/card-look';
import { checkStatusConfig } from '../src/status-model';

const TYPE = 'custom:ha-secure-keypass-card';

describe('card look', () => {
  it('keeps a theme and spacing that are choices, refuses others', () => {
    const config = checkConfig({ type: TYPE, theme: 'midnight', density: 'compact' });
    expect(lookOf(config)).toEqual({ theme: 'midnight', density: 'compact' });
    expect(lookOf(checkConfig({ type: TYPE }))).toBeUndefined();
    expect(lookOf(checkConfig({ type: TYPE, theme: 'custom:harbour1' }))).toEqual({
      theme: 'custom:harbour1',
    });
    for (const bad of [{ theme: 'url(x)' }, { theme: 3 }, { density: 'huge' }]) {
      expect(() => checkConfig({ type: TYPE, ...bad })).toThrow();
    }
    expect(checkStatusConfig({ type: 'x', theme: 'neon' }).theme).toBe('neon');
    expect(() => checkStatusConfig({ type: 'x', theme: 'nope' })).toThrow();
  });

  it("paints the status card in the user's KeyPass theme, or its own", () => {
    const prefs = {
      theme: 'sakura' as const,
      theme_light: 'paper' as const,
      theme_dark: 'midnight' as const,
      custom_themes: [],
    };
    const sakura = statusThemeVars(undefined, prefs, false)!;
    expect(sakura['--primary-text-color']).toBe(fixedTheme('sakura')!.tokens.text);
    expect(sakura['--ha-card-background']).toBe(fixedTheme('sakura')!.tokens.surface);
    // Every variable it sets is one the card clears again.
    for (const name of Object.keys(sakura)) expect(STATUS_VARS).toContain(name);
    // Its own choice wins; "Home Assistant" means none at all.
    expect(statusThemeVars('neon', prefs, false)!['--primary-text-color']).toBe(
      fixedTheme('neon')!.tokens.text,
    );
    expect(statusThemeVars('ha', prefs, false)).toBeNull();
    // Without the user's settings (not read yet), Home Assistant's own.
    expect(statusThemeVars(undefined, null, false)).toBeNull();
    // "Auto" follows the dashboard's light or dark mode.
    const auto = { ...prefs, theme: 'auto' as const };
    expect(statusThemeVars(undefined, auto, true)!['--primary-text-color']).toBe(
      fixedTheme('midnight')!.tokens.text,
    );
    // A missing own theme falls back to Home Assistant's.
    expect(statusThemeVars('custom:gone1', prefs, false)).toBeNull();
  });
});
