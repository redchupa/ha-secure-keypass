/**
 * Settings file (M7, KeePassXC-Browser "Export/Import settings"): the
 * extension's preferences as JSON, to move them to another browser.
 *
 * Nothing secret is in it: no sign-in, token, key file, PIN or vault data
 * (those are not settings). This browser's own name and its vault choice
 * stay out too. On import every value is checked like stored settings; a
 * value that would not survive that check is skipped, never replaced.
 */
import { DEFAULT_SETTINGS, sanitizeSettings, type ExtensionSettings } from './settings';

export const SETTINGS_FILE_FORMAT = 'ha-secure-keypass/extension-settings';
export const SETTINGS_FILE_VERSION = 1;
export const SETTINGS_FILE_MAX_BYTES = 512 * 1024;
export const SETTINGS_FILE_NAME = 'ha-secure-keypass-extension-settings.json';

/** Settings of this browser alone. */
const LOCAL_ONLY: readonly (keyof ExtensionSettings)[] = ['deviceName', 'vaultId'];

type Shared = Omit<ExtensionSettings, 'deviceName' | 'vaultId'>;

function sharedSettings(settings: ExtensionSettings): Shared {
  const copy: Record<string, unknown> = { ...settings };
  for (const key of LOCAL_ONLY) delete copy[key];
  return copy as Shared;
}

export function settingsFile(settings: ExtensionSettings): string {
  const file = {
    format: SETTINGS_FILE_FORMAT,
    version: SETTINGS_FILE_VERSION,
    settings: sharedSettings(settings),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Deep equality of JSON values, ignoring object key order. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => sameValue(item, b[index]))
    );
  }
  if (isObject(a) || isObject(b)) {
    if (!isObject(a) || !isObject(b)) return false;
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
    );
  }
  return a === b;
}

/**
 * The settings a file sets, each one valid as it is; null when the file is
 * not a settings file or sets nothing usable.
 */
export function parseSettingsFile(text: string): Partial<ExtensionSettings> | null {
  if (text.length > SETTINGS_FILE_MAX_BYTES) return null;
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isObject(data) ||
    data.format !== SETTINGS_FILE_FORMAT ||
    typeof data.version !== 'number' ||
    !Number.isInteger(data.version) ||
    data.version < 1 ||
    !isObject(data.settings)
  ) {
    return null;
  }
  const raw = data.settings;
  const clean = sanitizeSettings(raw) as unknown as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof ExtensionSettings)[]) {
    if (LOCAL_ONLY.includes(key) || !Object.hasOwn(raw, key)) continue;
    if (sameValue(clean[key], raw[key])) patch[key] = clean[key];
  }
  return Object.keys(patch).length > 0 ? (patch as Partial<ExtensionSettings>) : null;
}
