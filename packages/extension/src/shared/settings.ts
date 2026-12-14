/**
 * Extension settings, kept in chrome.storage.local (trusted contexts only).
 * Every value read back is validated; unknown keys are dropped.
 *
 * M4 adds KeePassXC-Browser's page integration settings (background/page.js
 * `defaultSettings`). Everything that fills or submits on its own is off by
 * default (invariant I10). M7 adds its appearance settings (`colorTheme`,
 * compact mode, `useMonochromeToolbarIcon`), M8 its passkey settings
 * (`passkeys` off by default, `passkeysFallback`, `defaultPasskeyGroup`).
 */
import { FIXED_THEME_IDS } from '@haskp/core/theme';
import { LANGUAGES as UI_LANGUAGES } from '@haskp/core/i18n';
import {
  sanitizeCustomFields,
  sanitizeSitePreferences,
  type CustomFields,
  type SitePreference,
} from './site-rules';

export const LANGUAGES = ['auto', ...UI_LANGUAGES] as const;
export type LanguageSetting = (typeof LANGUAGES)[number];

/** Minutes without using the extension before it locks; 8 hours covers a working day. */
export const AUTO_LOCK_CHOICES = [1, 5, 15, 30, 60, 240, 480] as const;
export const CLIPBOARD_CHOICES = [0, 10, 30, 60] as const;
export const MAX_SERVERS = 5;
export const DEVICE_NAME_MAX = 64;
export const BANNER_POSITIONS = ['top', 'bottom'] as const;
export type BannerPosition = (typeof BANNER_POSITIONS)[number];
export const CREDENTIAL_SORTING = ['priority', 'title', 'username', 'group_title'] as const;
export type CredentialSorting = (typeof CREDENTIAL_SORTING)[number];
/** "system" follows the browser's light or dark mode; M11 adds the fixed themes. */
export const THEMES = ['system', 'light', 'dark', ...FIXED_THEME_IDS] as const;
export type Theme = (typeof THEMES)[number];
/** KDBX group ids are base64 UUIDs. */
const GROUP_ID = /^[A-Za-z0-9+/]{22}==$/;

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

  // ------------------------------------------- matching (M4, KeePassXC)
  /** Only the best-matching logins (Browser_BestMatchOnly). */
  bestMatchOnly: boolean;
  /** Offer expired logins too (Browser_AllowExpiredCredentials). */
  allowExpired: boolean;
  /** Logins of every open vault, not just the one unlocked (Browser_SearchInAllDatabases, M9). */
  searchAllVaults: boolean;
  /** Ask before a login is used on a site for the first time; remembered in the entry (KeePassXC Allow/Deny). */
  accessConfirmation: boolean;
  credentialSorting: CredentialSorting;
  showGroupNameInAutocomplete: boolean;

  // ------------------------------------ page integration (M4, tier 2)
  /** Icons in login fields (showLoginFormIcon). */
  showLoginFormIcon: boolean;
  /** Clicking a username field opens the login menu (autoCompleteUsernames). */
  autoCompleteUsernames: boolean;
  /** Icons in one-time-code fields (showOTPIcon). */
  showOTPIcon: boolean;
  /** Generator icons in new-password fields (usePasswordGeneratorIcons). */
  usePasswordGeneratorIcons: boolean;
  /** Offer to save or update a login after the page sends it (showLoginNotifications). */
  showLoginNotifications: boolean;
  bannerPosition: BannerPosition;
  /** KeePassXC-Browser's list of two-step login sites (usePredefinedSites). */
  usePredefinedSites: boolean;
  /** Fill when a page has exactly one login (autoFillSingleEntry, I10: off). */
  autoFillSingleEntry: boolean;
  /** Fill the code when exactly one login has TOTP (autoFillSingleTotp, I10: off). */
  autoFillSingleTotp: boolean;
  /** Submit the form after filling (autoSubmit, I10: off). */
  autoSubmit: boolean;

  // ------------------------------------------------------- saving (M4)
  /** Save the page origin, not the full address (saveDomainOnly). */
  saveDomainOnly: boolean;
  /** Group for new logins; null = "HA Secure KeyPass" (defaultGroup). */
  defaultGroup: string | null;
  /** Ask for the group every time (defaultGroupAlwaysAsk). */
  defaultGroupAlwaysAsk: boolean;
  /** Store the tab's icon with a new login (downloadFaviconAfterSave). */
  downloadFavicon: boolean;

  // ------------------------------------------- HTTP authentication (M4)
  /** Offer logins in HTTP authentication prompts (needs an optional permission). */
  httpAuth: boolean;
  /** Send right away when exactly one login matches (autoFillAndSend, I10: off). */
  autoFillAndSend: boolean;

  // ------------------------------------------------------------ passkeys (M8)
  /** Answer the pages' passkey requests from the vault (passkeys, off by default). */
  passkeys: boolean;
  /** Hand requests the vault cannot answer to the browser (passkeysFallback). */
  passkeysFallback: boolean;
  /** Group for new passkeys; null = the group for new logins (defaultPasskeyGroup). */
  defaultPasskeyGroup: string | null;
  /** Passkeys on http://localhost too (KeePassXC Browser_AllowLocalhostWithPasskeys). */
  passkeysAllowLocalhost: boolean;

  // ------------------------------------------------------ site rules (M4)
  sitePreferences: SitePreference[];
  /** Login fields picked by hand, by page (origin + path). */
  customFields: Record<string, CustomFields>;

  // ------------------------------------------------------ appearance (M7)
  /** Light, dark or the browser's mode (colorTheme). */
  theme: Theme;
  /** Denser popup and pages: smaller controls and gaps. */
  compact: boolean;
  /** A black or white toolbar icon instead of the blue one (useMonochromeToolbarIcon). */
  monochromeIcon: boolean;
  /**
   * M11 step 4: the look of the signed-in Home Assistant account (theme and
   * density from the panel); off = this browser's own `theme` and `compact`.
   */
  followAccountLook: boolean;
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
  bestMatchOnly: false,
  allowExpired: false,
  searchAllVaults: true,
  accessConfirmation: false,
  credentialSorting: 'priority',
  showGroupNameInAutocomplete: true,
  showLoginFormIcon: true,
  autoCompleteUsernames: true,
  showOTPIcon: true,
  usePasswordGeneratorIcons: false,
  showLoginNotifications: true,
  bannerPosition: 'top',
  usePredefinedSites: true,
  autoFillSingleEntry: false,
  autoFillSingleTotp: false,
  autoSubmit: false,
  saveDomainOnly: true,
  defaultGroup: null,
  defaultGroupAlwaysAsk: false,
  downloadFavicon: false,
  httpAuth: false,
  autoFillAndSend: false,
  passkeys: false,
  passkeysFallback: true,
  defaultPasskeyGroup: null,
  passkeysAllowLocalhost: false,
  sitePreferences: [],
  customFields: {},
  theme: 'system',
  compact: false,
  monochromeIcon: false,
  followAccountLook: true,
} satisfies ExtensionSettings);

/** The boolean settings and their defaults (validated the same way). */
const BOOLEAN_SETTINGS = [
  'lockOnScreenLock',
  'matchScheme',
  'bestMatchOnly',
  'allowExpired',
  'searchAllVaults',
  'accessConfirmation',
  'showGroupNameInAutocomplete',
  'showLoginFormIcon',
  'autoCompleteUsernames',
  'showOTPIcon',
  'usePasswordGeneratorIcons',
  'showLoginNotifications',
  'usePredefinedSites',
  'autoFillSingleEntry',
  'autoFillSingleTotp',
  'autoSubmit',
  'saveDomainOnly',
  'defaultGroupAlwaysAsk',
  'downloadFavicon',
  'httpAuth',
  'autoFillAndSend',
  'passkeys',
  'passkeysFallback',
  'passkeysAllowLocalhost',
  'compact',
  'monochromeIcon',
] as const satisfies readonly (keyof ExtensionSettings)[];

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

function oneOf<T extends number | string>(choices: readonly T[], value: unknown, fallback: T): T {
  return choices.includes(value as T) ? (value as T) : fallback;
}

/** Validates a stored or incoming settings object, filling defaults. */
export function sanitizeSettings(raw: unknown): ExtensionSettings {
  const input = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const booleans = Object.fromEntries(
    BOOLEAN_SETTINGS.map((key) => [
      key,
      typeof input[key] === 'boolean' ? input[key] : DEFAULT_SETTINGS[key],
    ]),
  ) as Pick<ExtensionSettings, (typeof BOOLEAN_SETTINGS)[number]>;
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
    clipboardClearSeconds: oneOf(CLIPBOARD_CHOICES, input.clipboardClearSeconds, 10),
    ...booleans,
    credentialSorting: oneOf(
      CREDENTIAL_SORTING,
      input.credentialSorting,
      DEFAULT_SETTINGS.credentialSorting,
    ),
    bannerPosition: oneOf(BANNER_POSITIONS, input.bannerPosition, DEFAULT_SETTINGS.bannerPosition),
    defaultGroup:
      typeof input.defaultGroup === 'string' && GROUP_ID.test(input.defaultGroup)
        ? input.defaultGroup
        : null,
    defaultPasskeyGroup:
      typeof input.defaultPasskeyGroup === 'string' && GROUP_ID.test(input.defaultPasskeyGroup)
        ? input.defaultPasskeyGroup
        : null,
    sitePreferences: sanitizeSitePreferences(input.sitePreferences),
    customFields: sanitizeCustomFields(input.customFields),
    theme: oneOf(THEMES, input.theme, DEFAULT_SETTINGS.theme),
    // Before M11 there was only this browser's look: someone who chose one keeps it.
    followAccountLook:
      typeof input.followAccountLook === 'boolean'
        ? input.followAccountLook
        : !(
            (typeof input.theme === 'string' && input.theme !== 'system') ||
            input.compact === true
          ),
  };
}

/** A short default device name such as "Chrome · Windows". */
/** The system named in a user agent string (Firefox has no userAgentData, M10). */
function platformOf(userAgent: string): string {
  if (/Android/.test(userAgent)) return 'Android';
  if (/Windows/.test(userAgent)) return 'Windows';
  if (/Mac OS X|Macintosh/.test(userAgent)) return 'macOS';
  if (/CrOS/.test(userAgent)) return 'ChromeOS';
  if (/Linux/.test(userAgent)) return 'Linux';
  return 'Browser';
}

export function defaultDeviceName(): string {
  const data = (
    navigator as Navigator & { userAgentData?: { brands?: { brand: string }[]; platform?: string } }
  ).userAgentData;
  const userAgent = navigator.userAgent ?? '';
  const brand =
    data?.brands?.map((item) => item.brand).find((name) => !/not.?a.?brand|chromium/i.test(name)) ??
    (/Firefox\//.test(userAgent) ? 'Firefox' : 'Chrome');
  const platform = data?.platform || platformOf(userAgent);
  return cleanDeviceName(`${brand} · ${platform}`);
}
