/**
 * Extension settings, kept in chrome.storage.local (trusted contexts only).
 * Every value read back is validated; unknown keys are dropped.
 */

export const LANGUAGES = ['auto', 'en', 'ko'] as const;
export type LanguageSetting = (typeof LANGUAGES)[number];

export const AUTO_LOCK_CHOICES = [1, 5, 15, 30, 60, 240] as const;
export const CLIPBOARD_CHOICES = [0, 10, 30, 60] as const;
export const MAX_SERVERS = 5;
export const DEVICE_NAME_MAX = 64;

export interface ExtensionSettings {
  /** Home Assistant origins, tried in order (internal and external address). */
  servers: string[];
  /** Name shown in the panel's "Connected browsers". */
  deviceName: string;
  /** Vault this browser opens. */
  vaultId: string | null;
  language: LanguageSetting;
  /** Lock after this many minutes without using the extension. */
  autoLockMinutes: number;
  /** Lock when the computer is locked (chrome.idle "locked"). */
  lockOnScreenLock: boolean;
  /** Clear a copied password after this many seconds (0 = never). */
  clipboardClearSeconds: number;
  /** KeePassXC "Match URL scheme". */
  matchScheme: boolean;
}

export const DEFAULT_SETTINGS: Readonly<ExtensionSettings> = Object.freeze({
  servers: [],
  deviceName: '',
  vaultId: null,
  language: 'auto',
  autoLockMinutes: 15,
  lockOnScreenLock: true,
  clipboardClearSeconds: 10,
  matchScheme: true,
});

const VAULT_ID = /^[0-9a-f]{32}$/;

/** `http(s)://host[:port]` with nothing else, as produced by `URL.origin`. */
export function isServerOrigin(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 255) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
  } catch {
    return false;
  }
}

/** Normalises user input to an origin; throws on anything but http(s). */
export function serverOriginFrom(input: string): string {
  const url = new URL(input.trim());
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('scheme');
  return url.origin;
}

export function cleanDeviceName(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, DEVICE_NAME_MAX);
}

function oneOf<T extends number>(choices: readonly T[], value: unknown, fallback: T): T {
  return choices.includes(value as T) ? (value as T) : fallback;
}

/** Validates a stored or incoming settings object, filling defaults. */
export function sanitizeSettings(raw: unknown): ExtensionSettings {
  const input = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const servers = Array.isArray(input.servers)
    ? [...new Set(input.servers.filter(isServerOrigin))].slice(0, MAX_SERVERS)
    : [];
  return {
    servers,
    deviceName:
      typeof input.deviceName === 'string'
        ? cleanDeviceName(input.deviceName)
        : DEFAULT_SETTINGS.deviceName,
    vaultId:
      typeof input.vaultId === 'string' && VAULT_ID.test(input.vaultId) ? input.vaultId : null,
    language: LANGUAGES.includes(input.language as LanguageSetting)
      ? (input.language as LanguageSetting)
      : DEFAULT_SETTINGS.language,
    autoLockMinutes: oneOf(AUTO_LOCK_CHOICES, input.autoLockMinutes, 15),
    lockOnScreenLock:
      typeof input.lockOnScreenLock === 'boolean'
        ? input.lockOnScreenLock
        : DEFAULT_SETTINGS.lockOnScreenLock,
    clipboardClearSeconds: oneOf(CLIPBOARD_CHOICES, input.clipboardClearSeconds, 10),
    matchScheme:
      typeof input.matchScheme === 'boolean' ? input.matchScheme : DEFAULT_SETTINGS.matchScheme,
  };
}

/** A short default device name such as "Chrome · Windows". */
export function defaultDeviceName(): string {
  const data = (
    navigator as Navigator & { userAgentData?: { brands?: { brand: string }[]; platform?: string } }
  ).userAgentData;
  const brand =
    data?.brands?.map((item) => item.brand).find((name) => !/not.?a.?brand|chromium/i.test(name)) ??
    'Chrome';
  const platform = data?.platform || 'Browser';
  return cleanDeviceName(`${brand} · ${platform}`);
}
