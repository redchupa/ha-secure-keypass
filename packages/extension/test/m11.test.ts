/**
 * M11 step 4: the extension follows the signed-in account's look, or keeps
 * this browser's own ("this browser only").
 */
import { describe, expect, it } from 'vitest';
import { fixedTheme } from '@haskp/core/theme';
import type { AccountLook } from '@haskp/core/theme/custom';
import { lookFromAccount } from '../src/shared/appearance';
import { parseEngineEvent } from '../src/shared/messages';
import { sanitizeSettings } from '../src/shared/settings';

/** Any readable token set will do: one of the fixed themes'. */
const TOKENS = fixedTheme('midnight')!.tokens;

const base: AccountLook = {
  theme: 'ha',
  theme_light: 'paper',
  theme_dark: 'midnight',
  density: 'normal',
  compact: false,
  custom_themes: [],
};

describe('account look', () => {
  it("maps the panel's choices onto this extension's themes", () => {
    expect(lookFromAccount(base, 'light')).toEqual({ theme: 'system', compact: false });
    expect(lookFromAccount({ ...base, theme: 'sakura' }, 'dark')).toEqual({
      theme: 'sakura',
      compact: false,
    });
    // "Auto" picks the light or dark choice by the browser's mode.
    expect(lookFromAccount({ ...base, theme: 'auto' }, 'light').theme).toBe('paper');
    expect(lookFromAccount({ ...base, theme: 'auto' }, 'dark').theme).toBe('midnight');
    // Compact either way the panel says it.
    expect(lookFromAccount({ ...base, density: 'compact' }, 'light').compact).toBe(true);
    expect(lookFromAccount({ ...base, compact: true }, 'light').compact).toBe(true);
  });

  it("uses the user's own theme, and the browser's mode when it is gone", () => {
    const own = { id: 'harbour1', name: 'Harbour', dark: true, tokens: TOKENS };
    const look = { ...base, theme: 'custom:harbour1' as const, custom_themes: [own] };
    expect(lookFromAccount(look, 'light')).toEqual({ theme: 'dark', compact: false, custom: own });
    expect(lookFromAccount({ ...look, custom_themes: [] }, 'light')).toEqual({
      theme: 'system',
      compact: false,
    });
  });

  it('follows the account by default; someone who chose a look before keeps it', () => {
    expect(sanitizeSettings({}).followAccountLook).toBe(true);
    expect(sanitizeSettings({ theme: 'system' }).followAccountLook).toBe(true);
    expect(sanitizeSettings({ theme: 'dark' }).followAccountLook).toBe(false);
    expect(sanitizeSettings({ compact: true }).followAccountLook).toBe(false);
    expect(sanitizeSettings({ theme: 'dark', followAccountLook: true }).followAccountLook).toBe(
      true,
    );
    expect(sanitizeSettings({ followAccountLook: 'yes' }).followAccountLook).toBe(true);
  });

  it('takes the look from the engine only when it checks out', () => {
    const message = { to: 'background', kind: 'engine.look', look: base };
    expect(parseEngineEvent(message)).toEqual({ kind: 'engine.look', look: base });
    expect(parseEngineEvent({ ...message, look: { ...base, theme: 'x' } })).toBeNull();
    expect(parseEngineEvent({ ...message, extra: 1 })).toBeNull();
  });
});
