/** Small pure parts of the extension: settings validation, toolbar states, versions. */
import { describe, expect, it } from 'vitest';
import { versionAtLeast } from '../src/background/auth';
import { badgeLook } from '../src/background/badge';
import {
  DEFAULT_SETTINGS,
  isServerOrigin,
  sanitizeSettings,
  serverOriginFrom,
} from '../src/shared/settings';

describe('settings', () => {
  it('fills defaults and drops unknown or invalid values', () => {
    expect(sanitizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(
      sanitizeSettings({
        servers: [
          'https://ha.example.com',
          'javascript:alert(1)',
          'https://ha.example.com',
          'http://h/x',
        ],
        deviceName: '  Work   laptop  ',
        vaultId: '../etc',
        language: 'xx',
        autoLockMinutes: 7,
        lockOnScreenLock: 'yes',
        clipboardClearSeconds: 30,
        matchScheme: false,
        evil: true,
      }),
    ).toEqual({
      ...DEFAULT_SETTINGS,
      servers: ['https://ha.example.com'],
      deviceName: 'Work laptop',
      clipboardClearSeconds: 30,
      matchScheme: false,
    });
  });

  it('accepts only bare http(s) origins as servers', () => {
    expect(serverOriginFrom(' https://ha.example.com:8123/lovelace/0 ')).toBe(
      'https://ha.example.com:8123',
    );
    expect(() => serverOriginFrom('ftp://ha.example.com')).toThrow();
    expect(isServerOrigin('https://ha.example.com:8123')).toBe(true);
    expect(isServerOrigin('https://ha.example.com/')).toBe(false);
    expect(isServerOrigin('chrome-extension://abc')).toBe(false);
  });
});

describe('toolbar icon state', () => {
  it('distinguishes the four states', () => {
    expect(badgeLook('ready')).toMatchObject({ icon: 'color', text: '' });
    expect(badgeLook('locked')).toMatchObject({ icon: 'gray', text: '' });
    expect(badgeLook('login_needed')).toMatchObject({ icon: 'gray', text: '!' });
    expect(badgeLook('not_configured')).toMatchObject({ icon: 'gray', text: '!' });
    expect(
      new Set(
        ['ready', 'locked', 'login_needed', 'not_configured'].map(
          (s) => badgeLook(s as never).titleKey,
        ),
      ).size,
    ).toBe(4);
  });
});

describe('version check', () => {
  it('compares dotted versions numerically', () => {
    expect(versionAtLeast('0.1.0', '0.1.0')).toBe(true);
    expect(versionAtLeast('0.10.0', '0.9.2')).toBe(true);
    expect(versionAtLeast('0.1.0', '0.2.0')).toBe(false);
    expect(versionAtLeast('1.0', '0.9.9')).toBe(true);
  });
});
