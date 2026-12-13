/** M7 in the extension: appearance, monochrome icon, settings file, diagnostics. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { badgeLook, iconPaths } from '../src/background/badge';
import {
  changedSettings,
  diagnosticsReport,
  type DiagnosticsInput,
} from '../src/shared/diagnostics';
import type { UiState } from '../src/shared/messages';
import { DEFAULT_SETTINGS, sanitizeSettings, type ExtensionSettings } from '../src/shared/settings';
import {
  parseSettingsFile,
  settingsFile,
  SETTINGS_FILE_FORMAT,
  SETTINGS_FILE_MAX_BYTES,
} from '../src/shared/settings-file';

const ICONS = join(__dirname, '..', 'public', 'icons');
const VAULT = '0123456789abcdef0123456789abcdef';
const GROUP = 'AAAAAAAAAAAAAAAAAAAAAA==';

/** Settings with every kind of private value set. */
const PRIVATE: ExtensionSettings = sanitizeSettings({
  ...DEFAULT_SETTINGS,
  servers: ['https://ha.example.com:8123', 'http://homeassistant.example.net:8123'],
  deviceName: 'Laptop of user@example.com',
  vaultId: VAULT,
  defaultGroup: GROUP,
  autoLockMinutes: 30,
  theme: 'dark',
  monochromeIcon: true,
  sitePreferences: [
    {
      url: 'https://secret-bank.example.org/*',
      ignore: 'normal',
      usernameOnly: true,
      improvedFieldDetection: false,
      allowIframes: false,
    },
  ],
  customFields: {
    'https://intranet.example.org/login': {
      username: 'input#u',
      password: 'input#p',
      totp: null,
      fields: [],
    },
  },
});

describe('appearance settings', () => {
  it('defaults to the browser mode, normal density and the colour icon', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({
      theme: 'system',
      compact: false,
      monochromeIcon: false,
    });
  });

  it('accepts only known themes and real booleans', () => {
    expect(sanitizeSettings({ theme: 'dark', compact: true, monochromeIcon: true })).toMatchObject({
      theme: 'dark',
      compact: true,
      monochromeIcon: true,
    });
    expect(sanitizeSettings({ theme: 'purple', compact: 'yes', monochromeIcon: 1 })).toMatchObject({
      theme: 'system',
      compact: false,
      monochromeIcon: false,
    });
  });
});

describe('page appearance', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('puts the palette on the document root and the choices in data attributes', async () => {
    const root = {
      dataset: {} as Record<string, string>,
      style: { setProperty: () => undefined, removeProperty: () => undefined },
    };
    const document = { documentElement: root, adoptedStyleSheets: [] as unknown[] };
    vi.stubGlobal('document', document);
    vi.stubGlobal(
      'CSSStyleSheet',
      class {
        text = '';
        replaceSync(text: string): void {
          this.text = text;
        }
      },
    );
    const { applyAppearance, PALETTE_CSS, resolvedScheme } =
      await import('../src/shared/appearance');
    applyAppearance({ theme: 'dark', compact: true });
    expect(root.dataset).toEqual({ theme: 'dark', density: 'compact' });
    expect(document.adoptedStyleSheets).toHaveLength(1);
    applyAppearance({ theme: 'system', compact: false });
    expect(root.dataset).toEqual({});
    // Installed once, however often settings change.
    expect(document.adoptedStyleSheets).toHaveLength(1);
    expect(PALETTE_CSS).toContain(":root[data-theme='dark']");
    expect(PALETTE_CSS).toContain(':root:not([data-theme])');
    expect(PALETTE_CSS).toContain(":root[data-density='compact']");
    expect(resolvedScheme('system', 'dark')).toBe('dark');
    expect(resolvedScheme('light', 'dark')).toBe('light');
    // M11: the panel's fixed themes, each with its own palette and mode.
    applyAppearance({ theme: 'midnight', compact: false });
    expect(root.dataset).toEqual({ theme: 'midnight' });
    expect(PALETTE_CSS).toContain(":root[data-theme='midnight'] {\n  color-scheme: dark;");
    expect(PALETTE_CSS).toContain(":root[data-theme='paper'] {\n  color-scheme: light;");
    expect(PALETTE_CSS).toContain('--bg: #0a0f1e;');
    expect(resolvedScheme('paper', 'dark')).toBe('light');
    expect(resolvedScheme('contrast', 'light')).toBe('dark');
  });
});

describe('monochrome toolbar icon', () => {
  const ready = badgeLook('ready');
  const locked = badgeLook('locked');

  it('keeps the colour icons unless chosen', () => {
    expect(iconPaths(ready, { monochrome: false, scheme: 'dark' })[16]).toBe('icons/icon-16.png');
    expect(iconPaths(locked, { monochrome: false, scheme: 'dark' })[32]).toBe('icons/gray-32.png');
  });

  it('is black on a light toolbar, white on a dark one, faded when not open', () => {
    expect(iconPaths(ready, { monochrome: true, scheme: 'light' })[16]).toBe(
      'icons/mono-black-16.png',
    );
    expect(iconPaths(ready, { monochrome: true, scheme: 'dark' })[16]).toBe(
      'icons/mono-white-16.png',
    );
    expect(iconPaths(locked, { monochrome: true, scheme: 'dark' })[32]).toBe(
      'icons/mono-white-off-32.png',
    );
  });

  it('has a file for every icon it can show', () => {
    for (const status of ['ready', 'locked', 'login_needed', 'not_configured'] as const) {
      for (const monochrome of [false, true]) {
        for (const scheme of ['light', 'dark'] as const) {
          for (const path of Object.values(iconPaths(badgeLook(status), { monochrome, scheme }))) {
            expect(existsSync(join(ICONS, path.replace('icons/', ''))), path).toBe(true);
          }
        }
      }
    }
  });
});

describe('settings file', () => {
  it('round-trips the shared settings', () => {
    const text = settingsFile(PRIVATE);
    expect(JSON.parse(text)).toMatchObject({ format: SETTINGS_FILE_FORMAT, version: 1 });
    const patch = parseSettingsFile(text);
    expect(patch).toMatchObject({
      servers: PRIVATE.servers,
      autoLockMinutes: 30,
      theme: 'dark',
      sitePreferences: PRIVATE.sitePreferences,
      customFields: PRIVATE.customFields,
    });
  });

  it("leaves out this browser's name and vault choice", () => {
    const text = settingsFile(PRIVATE);
    expect(text).not.toContain('user@example.com');
    expect(text).not.toContain(VAULT);
    const patch = parseSettingsFile(text)!;
    expect('deviceName' in patch).toBe(false);
    expect('vaultId' in patch).toBe(false);
    // Even when a hand-made file has them.
    const forged = JSON.stringify({
      format: SETTINGS_FILE_FORMAT,
      version: 1,
      settings: { deviceName: 'x', vaultId: VAULT, compact: true },
    });
    expect(parseSettingsFile(forged)).toEqual({ compact: true });
  });

  it('skips values that are not valid instead of resetting them', () => {
    const file = JSON.stringify({
      format: SETTINGS_FILE_FORMAT,
      version: 1,
      settings: {
        autoLockMinutes: 7,
        theme: 'purple',
        servers: ['https://ha.example.com', 'javascript:alert(1)'],
        autoSubmit: 'yes',
        clipboardClearSeconds: 30,
        unknown: true,
      },
    });
    expect(parseSettingsFile(file)).toEqual({ clipboardClearSeconds: 30 });
    // JSON.parse makes "__proto__" an own key; it is not a setting.
    const sneaky = `{"format":"${SETTINGS_FILE_FORMAT}","version":1,"settings":{"__proto__":{"compact":true},"constructor":1,"compact":true}}`;
    const patch = parseSettingsFile(sneaky)!;
    expect(patch).toEqual({ compact: true });
    expect(Object.getPrototypeOf(patch)).toBe(Object.prototype);
  });

  it('accepts a later version and ignores keys it does not know', () => {
    const file = JSON.stringify({
      format: SETTINGS_FILE_FORMAT,
      version: 7,
      settings: { compact: true, newer: 'x' },
    });
    expect(parseSettingsFile(file)).toEqual({ compact: true });
  });

  it('rejects anything that is not a settings file', () => {
    for (const text of [
      '',
      'not json',
      '[]',
      JSON.stringify({
        format: 'ha-secure-keypass/panel-settings',
        version: 1,
        settings: { compact: true },
      }),
      JSON.stringify({ format: SETTINGS_FILE_FORMAT, version: 0, settings: { compact: true } }),
      JSON.stringify({ format: SETTINGS_FILE_FORMAT, version: '1', settings: { compact: true } }),
      JSON.stringify({ format: SETTINGS_FILE_FORMAT, version: 1, settings: [] }),
      JSON.stringify({ format: SETTINGS_FILE_FORMAT, version: 1, settings: { evil: 1 } }),
      `{"format":"${SETTINGS_FILE_FORMAT}","version":1,"settings":{"compact":true},"pad":"${'x'.repeat(SETTINGS_FILE_MAX_BYTES)}"}`,
    ]) {
      expect(parseSettingsFile(text), text.slice(0, 80)).toBeNull();
    }
  });
});

describe('diagnostics (I6)', () => {
  const state: UiState = {
    status: 'ready',
    settings: PRIVATE,
    user: 'Alice Example',
    vaults: [{ vault_id: VAULT, label: 'Family passwords' } as never],
    engine: {
      unlocked: true,
      vaultId: VAULT,
      openVaultIds: [VAULT, 'b'.repeat(32)],
      offline: false,
      sync: 'saved',
      notices: [],
      entries: 1234,
      pending: false,
      pendingUnreadable: false,
    },
    quick: { pin: { vaultId: VAULT, attemptsLeft: 5 }, passkeyVaults: [VAULT] },
  };
  const input: DiagnosticsInput = {
    version: '1.2.3',
    testBuild: false,
    browser: 'Google Chrome 158 / Windows',
    uiLanguage: 'ko',
    state,
    signIn: 'oauth',
    serversAllowed: 2,
    integration: { pages: true, httpAuth: false },
  };

  it('tells versions, states and changed switches', () => {
    const report = diagnosticsReport(input);
    expect(report).toContain('extension: 1.2.3');
    expect(report).toContain('status: ready');
    expect(report).toContain('servers: 2 (access allowed: 2)');
    expect(report).toContain('page integration: yes');
    expect(report).toContain('open vaults: 2');
    expect(report).toContain('site rules: 1');
    expect(report).toContain('autoLockMinutes=30');
    expect(report).toContain('theme=dark');
    expect(report).toContain('monochromeIcon=true');
  });

  it('never has addresses, names, ids, sites or entry counts', () => {
    const report = diagnosticsReport(input);
    for (const secret of [
      'ha.example.com',
      'homeassistant.example.net',
      'example.org',
      'secret-bank',
      'intranet',
      'user@example.com',
      'Laptop',
      'Alice',
      'Family passwords',
      VAULT,
      'b'.repeat(32),
      GROUP,
      '1234',
    ]) {
      expect(report, secret).not.toContain(secret);
    }
  });

  it('lists only switches and fixed choices among the changed settings', () => {
    const changed = changedSettings(PRIVATE);
    expect(changed.every((item) => /^[a-zA-Z]+=(true|false|\d+|[a-z_]+)$/.test(item))).toBe(true);
    expect(changed.some((item) => item.startsWith('servers'))).toBe(false);
    expect(changed.some((item) => item.startsWith('defaultGroup'))).toBe(false);
    expect(changedSettings(DEFAULT_SETTINGS as ExtensionSettings)).toEqual([]);
  });
});
