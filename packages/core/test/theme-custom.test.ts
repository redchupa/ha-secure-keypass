/**
 * "My themes" (M11 step 4): checks, share codes and files. The contrast
 * fixture is shared with the server's tests (tests/test_m11_server.py), so
 * both sides agree on which themes are readable.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkTokens, fixedTheme, isThemeId, isModeThemeId, type ThemeTokens } from '../src/theme';
import {
  CUSTOM_THEME_MAX,
  isCustomTheme,
  isCustomThemes,
  newCustomThemeId,
  parseThemeFile,
  parseThemeShareCode,
  themeFile,
  themeShareCode,
  uniqueThemeName,
  type CustomTheme,
} from '../src/theme/custom';
import { isPrefs, toPrefs, DEFAULT_PREFS } from '../src/frame-protocol';

const FIXTURE = JSON.parse(
  readFileSync(new URL('./fixtures/theme-contrast.json', import.meta.url), 'utf8'),
) as { name: string; tokens: ThemeTokens; readable: boolean; failures: [string, string][] }[];

const paper = fixedTheme('paper')!.tokens;
const own = (patch: Partial<CustomTheme> = {}): CustomTheme => ({
  id: 'abc123',
  name: 'Harbour',
  dark: false,
  tokens: { ...paper },
  ...patch,
});

describe('theme contrast rules (shared with the server)', () => {
  it.each(FIXTURE)('$name', ({ tokens, readable, failures }) => {
    const found = checkTokens(tokens).map((f) => [f.token, f.against]);
    expect(found).toEqual(failures);
    expect(found.length === 0).toBe(readable);
  });
});

describe('my themes', () => {
  it('accepts a readable theme and refuses anything else', () => {
    expect(isCustomTheme(own())).toBe(true);
    expect(isCustomTheme(own({ tokens: { ...paper, muted: '#a0a0a0' } }))).toBe(false);
    expect(isCustomTheme(own({ id: 'Bad-Id' }))).toBe(false);
    expect(isCustomTheme(own({ name: '' }))).toBe(false);
    expect(isCustomTheme(own({ name: ' padded ' }))).toBe(false);
    expect(isCustomTheme(own({ name: 'x'.repeat(41) }))).toBe(false);
    expect(isCustomTheme(own({ name: 'evil\u202ename' }))).toBe(false);
    expect(isCustomTheme(own({ tokens: { ...paper, text: '#FFFFFF' } }))).toBe(false);
    expect(isCustomTheme(own({ tokens: { ...paper, text: 'red' } }))).toBe(false);
    expect(isCustomTheme({ ...own(), extra: 1 })).toBe(false);
    const { text: _text, ...missing } = paper;
    expect(isCustomTheme(own({ tokens: missing as ThemeTokens }))).toBe(false);
  });

  it('keeps at most ten, each id once', () => {
    const ten = Array.from({ length: CUSTOM_THEME_MAX }, (_, i) => own({ id: `t${i}` }));
    expect(isCustomThemes(ten)).toBe(true);
    expect(isCustomThemes([...ten, own({ id: 'eleven' })])).toBe(false);
    expect(isCustomThemes([own(), own()])).toBe(false);
  });

  it('refers to an own theme by id in the theme settings', () => {
    expect(isThemeId('custom:abc123')).toBe(true);
    expect(isModeThemeId('custom:abc123')).toBe(true);
    expect(isThemeId('custom:')).toBe(false);
    expect(isThemeId('custom:ABC')).toBe(false);
  });

  it('round-trips through a share code', () => {
    const theme = own({ name: '항구 🌊', dark: true, tokens: fixedTheme('midnight')!.tokens });
    const code = themeShareCode(theme);
    expect(code).toMatch(/^HKP1-[A-Za-z0-9_-]+$/);
    expect(code.length).toBeLessThan(120);
    expect(parseThemeShareCode(`  ${code}\n`)).toEqual({
      ok: true,
      theme: { name: theme.name, dark: true, tokens: theme.tokens },
    });
  });

  it('refuses a broken or unreadable share code', () => {
    expect(parseThemeShareCode('hello')).toEqual({ ok: false, reason: 'format' });
    expect(parseThemeShareCode('HKP1-!!!')).toEqual({ ok: false, reason: 'format' });
    const code = themeShareCode(own());
    expect(parseThemeShareCode(code.slice(0, 40))).toEqual({ ok: false, reason: 'format' });
    const bad = parseThemeShareCode(
      themeShareCode(own({ tokens: { ...paper, muted: '#a0a0a0' } })),
    );
    expect(bad.ok).toBe(false);
    expect(bad.ok === false && bad.reason).toBe('unreadable');
  });

  it('round-trips through a file and reads upper-case colours', () => {
    const theme = own();
    expect(parseThemeFile(themeFile(theme))).toEqual({
      ok: true,
      theme: { name: theme.name, dark: false, tokens: theme.tokens },
    });
    const upper = themeFile(theme).replaceAll(/#[0-9a-f]{6}/g, (hex) => hex.toUpperCase());
    expect(parseThemeFile(upper).ok).toBe(true);
    expect(parseThemeFile('{"format":"other"}')).toEqual({ ok: false, reason: 'format' });
    expect(parseThemeFile('x'.repeat(9000))).toEqual({ ok: false, reason: 'format' });
  });

  it('makes new ids and names that are not taken', () => {
    const id = newCustomThemeId(['a']);
    expect(id).toMatch(/^[a-z0-9]{8}$/);
    expect(uniqueThemeName('Harbour', ['Harbour', 'Harbour 2'])).toBe('Harbour 3');
    expect([...uniqueThemeName('x'.repeat(40), ['x'.repeat(40)])].length).toBeLessThanOrEqual(40);
  });

  it('travels in the panel settings, checked like everything else', () => {
    expect(isPrefs({ ...DEFAULT_PREFS, custom_themes: [own()], theme: 'custom:abc123' })).toBe(
      true,
    );
    expect(
      isPrefs({
        ...DEFAULT_PREFS,
        custom_themes: [own({ tokens: { ...paper, muted: '#a0a0a0' } })],
      }),
    ).toBe(false);
    expect(isPrefs({ ...DEFAULT_PREFS, sidebar_sections: ['tags'] })).toBe(false);
    expect(isPrefs({ ...DEFAULT_PREFS, sidebar_sections: ['groups', 'tags'] })).toBe(true);
    expect(isPrefs({ ...DEFAULT_PREFS, hero_style: 'neon' })).toBe(false);
    expect(
      toPrefs({
        language: 'en',
        auto_lock_minutes: 5,
        lock_on_hidden_minutes: 1,
        clipboard_clear_seconds: 10,
      }),
    ).toMatchObject({
      custom_themes: [],
      hero_style: 'gradient',
      glass: false,
    });
  });
});
