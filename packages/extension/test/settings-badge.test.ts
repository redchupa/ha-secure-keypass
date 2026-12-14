/** Small pure parts of the extension: settings validation, toolbar states, versions. */
import { describe, expect, it } from 'vitest';
import { versionAtLeast } from '../src/background/auth';
import { badgeLook } from '../src/background/badge';
import { applyLanguage, minutesLabel } from '../src/shared/i18n';
import {
  AUTO_LOCK_CHOICES,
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

  it('keeps every offered lock time, up to 8 hours, and nothing else', () => {
    expect(AUTO_LOCK_CHOICES).toContain(480);
    for (const minutes of AUTO_LOCK_CHOICES) {
      expect(sanitizeSettings({ autoLockMinutes: minutes }).autoLockMinutes).toBe(minutes);
    }
    for (const minutes of [0, 7, 120, 481, 1440, '480']) {
      expect(sanitizeSettings({ autoLockMinutes: minutes }).autoLockMinutes).toBe(15);
    }
  });

  it('names whole hours in hours', () => {
    try {
      applyLanguage('en');
      expect(AUTO_LOCK_CHOICES.map(minutesLabel)).toEqual([
        '1 minute',
        '5 minutes',
        '15 minutes',
        '30 minutes',
        '1 hour',
        '4 hours',
        '8 hours',
      ]);
      applyLanguage('ko');
      expect(minutesLabel(480)).toBe('8시간');
      expect(minutesLabel(90)).toBe('90분');
    } finally {
      applyLanguage('en');
    }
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
