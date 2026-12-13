/**
 * "My themes" (M11 step 4): themes a user makes, saves (up to ten, in their
 * Home Assistant settings), exports to a file and shares as a short code.
 *
 * A theme is colours and a name, never a secret. It still arrives from the
 * server, files and other people, so every way in checks it here: the shape,
 * `#rrggbb` colours only, a plain name, and the same WCAG AA rules the built-in
 * themes meet (`checkTokens`). The server checks the same rules again.
 */
import { fromBase64Any, toBase64Url } from '../passkeys/bytes';
import {
  checkTokens,
  DENSITIES,
  isHexColor,
  isModeThemeId,
  isThemeId,
  TOKEN_NAMES,
  type ContrastFailure,
  type Density,
  type ModeThemeId,
  type ThemeId,
  type ThemeTokens,
} from './index';

export const CUSTOM_THEME_MAX = 10;
export const CUSTOM_NAME_MAX = 40;
export const CUSTOM_PREFIX = 'custom:';
const CUSTOM_ID = /^[a-z0-9]{1,16}$/;
// Control characters and the bidirectional overrides have no place in a name.
// eslint-disable-next-line no-control-regex
const BAD_NAME = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

export interface CustomTheme {
  id: string;
  name: string;
  dark: boolean;
  tokens: ThemeTokens;
}

/** A theme without its id: what files and share codes carry. */
export type ThemeDraft = Omit<CustomTheme, 'id'>;

export type CustomThemeRef = `custom:${string}`;

export const isCustomThemeId = (v: unknown): v is string =>
  typeof v === 'string' && CUSTOM_ID.test(v);

export const isCustomRef = (v: unknown): v is CustomThemeRef =>
  typeof v === 'string' &&
  v.startsWith(CUSTOM_PREFIX) &&
  CUSTOM_ID.test(v.slice(CUSTOM_PREFIX.length));

export const customRef = (id: string): CustomThemeRef => `${CUSTOM_PREFIX}${id}`;

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  Object.getPrototypeOf(v) === Object.prototype;

export const isThemeName = (v: unknown): v is string =>
  typeof v === 'string' &&
  v === v.trim() &&
  v.length >= 1 &&
  [...v].length <= CUSTOM_NAME_MAX &&
  !BAD_NAME.test(v);

/** Exactly the fifteen tokens, each `#rrggbb`. */
export function isTokenSet(v: unknown): v is ThemeTokens {
  if (!isPlainObject(v)) return false;
  const keys = Object.keys(v);
  return (
    keys.length === TOKEN_NAMES.length &&
    TOKEN_NAMES.every((name) => Object.hasOwn(v, name) && isHexColor(v[name]))
  );
}

/** A well-formed draft (any colours); `readable` tells whether it may be used. */
function isDraftShape(v: unknown): v is ThemeDraft {
  return (
    isPlainObject(v) && isThemeName(v.name) && typeof v.dark === 'boolean' && isTokenSet(v.tokens)
  );
}

export const readable = (tokens: ThemeTokens): boolean => checkTokens(tokens).length === 0;

export function isCustomTheme(v: unknown): v is CustomTheme {
  if (!isPlainObject(v)) return false;
  const keys = Object.keys(v).sort().join(',');
  return (
    keys === 'dark,id,name,tokens' &&
    isCustomThemeId(v.id) &&
    isDraftShape(v) &&
    readable(v.tokens as ThemeTokens)
  );
}

export function isCustomThemes(v: unknown): v is CustomTheme[] {
  return (
    Array.isArray(v) &&
    v.length <= CUSTOM_THEME_MAX &&
    v.every(isCustomTheme) &&
    new Set(v.map((theme) => (theme as CustomTheme).id)).size === v.length
  );
}

/** A fresh id that is not in `taken` (not a secret; only unique). */
export function newCustomThemeId(taken: Iterable<string> = []): string {
  const used = new Set(taken);
  const letters = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const id = [...bytes].map((b) => letters[b % letters.length]).join('');
    if (!used.has(id)) return id;
  }
}

/** What reading a share code or file gave. */
export type ThemeImport =
  | { ok: true; theme: ThemeDraft }
  | { ok: false; reason: 'format' }
  | { ok: false; reason: 'unreadable'; theme: ThemeDraft; failures: ContrastFailure[] };

function judged(draft: ThemeDraft): ThemeImport {
  const failures = checkTokens(draft.tokens);
  return failures.length === 0
    ? { ok: true, theme: draft }
    : { ok: false, reason: 'unreadable', theme: draft, failures };
}

// ---------------------------------------------------------------- share code

/**
 * A share code: `HKP1-` and base64url of one flag byte (bit 0 = dark), the
 * fifteen colours as three bytes each, then the name in UTF-8. About ninety
 * characters, short enough for a chat message.
 */
export const SHARE_PREFIX = 'HKP1-';
const COLOUR_BYTES = TOKEN_NAMES.length * 3;
/** The longest code a valid theme makes (40 four-byte characters). */
const SHARE_MAX =
  SHARE_PREFIX.length + Math.ceil(((1 + COLOUR_BYTES + 4 * CUSTOM_NAME_MAX) * 4) / 3);

export function themeShareCode(theme: ThemeDraft): string {
  const name = new TextEncoder().encode(theme.name);
  const bytes = new Uint8Array(1 + COLOUR_BYTES + name.length);
  bytes[0] = theme.dark ? 1 : 0;
  TOKEN_NAMES.forEach((token, i) => {
    const hex = theme.tokens[token];
    for (let j = 0; j < 3; j++)
      bytes[1 + i * 3 + j] = parseInt(hex.slice(1 + 2 * j, 3 + 2 * j), 16);
  });
  bytes.set(name, 1 + COLOUR_BYTES);
  return SHARE_PREFIX + toBase64Url(bytes);
}

export function parseThemeShareCode(code: string): ThemeImport {
  const text = code.trim();
  if (text.length > SHARE_MAX || !text.startsWith(SHARE_PREFIX))
    return { ok: false, reason: 'format' };
  const bytes = fromBase64Any(text.slice(SHARE_PREFIX.length));
  if (!bytes || bytes.length <= 1 + COLOUR_BYTES || bytes[0]! > 1)
    return { ok: false, reason: 'format' };
  const tokens = {} as Record<string, string>;
  TOKEN_NAMES.forEach((token, i) => {
    const part = bytes.subarray(1 + i * 3, 4 + i * 3);
    tokens[token] = `#${[...part].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  });
  let name: string;
  try {
    name = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(1 + COLOUR_BYTES));
  } catch {
    return { ok: false, reason: 'format' };
  }
  const draft = { name, dark: bytes[0] === 1, tokens: tokens as unknown as ThemeTokens };
  return isDraftShape(draft) ? judged(draft) : { ok: false, reason: 'format' };
}

// --------------------------------------------------------------------- file

export const THEME_FILE_FORMAT = 'ha-secure-keypass/theme';
export const THEME_FILE_VERSION = 1;
export const THEME_FILE_MAX_BYTES = 8 * 1024;

export function themeFile(theme: ThemeDraft): string {
  const { name, dark, tokens } = theme;
  return `${JSON.stringify(
    { format: THEME_FILE_FORMAT, version: THEME_FILE_VERSION, name, dark, tokens },
    null,
    2,
  )}\n`;
}

export function parseThemeFile(text: string): ThemeImport {
  if (text.length > THEME_FILE_MAX_BYTES) return { ok: false, reason: 'format' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'format' };
  }
  if (!isPlainObject(parsed) || parsed.format !== THEME_FILE_FORMAT || parsed.version !== 1) {
    return { ok: false, reason: 'format' };
  }
  const draft = { name: parsed.name, dark: parsed.dark, tokens: parsed.tokens };
  if (isPlainObject(draft.tokens)) {
    // Colours written in upper case are still the same colours.
    draft.tokens = Object.fromEntries(
      Object.entries(draft.tokens).map(([k, v]) => [
        k,
        typeof v === 'string' ? v.toLowerCase() : v,
      ]),
    );
  }
  return isDraftShape(draft) ? judged(draft) : { ok: false, reason: 'format' };
}

/** A name not used yet: "Name", "Name 2", "Name 3"… */
export function uniqueThemeName(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(name)) return name;
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`;
    const base = [...name]
      .slice(0, CUSTOM_NAME_MAX - suffix.length)
      .join('')
      .trimEnd();
    if (!used.has(base + suffix)) return base + suffix;
  }
}

// ----------------------------------------------------------- account look

/**
 * What the browser extension follows of the user's look (M11 step 4): the
 * theme choice, density and only the own themes that choice uses. It comes
 * with the vault list (`GET /vaults`) and holds no secrets.
 */
export interface AccountLook {
  theme: ThemeId;
  theme_light: ModeThemeId;
  theme_dark: ModeThemeId;
  density: Density;
  compact: boolean;
  custom_themes: CustomTheme[];
}

/** A checked account look, else null (an older server sends none). */
export function toAccountLook(value: unknown): AccountLook | null {
  if (!isPlainObject(value)) return null;
  const v = value;
  if (
    !isThemeId(v.theme) ||
    !isModeThemeId(v.theme_light) ||
    !isModeThemeId(v.theme_dark) ||
    !(DENSITIES as readonly unknown[]).includes(v.density) ||
    typeof v.compact !== 'boolean' ||
    !isCustomThemes(v.custom_themes)
  ) {
    return null;
  }
  return {
    theme: v.theme,
    theme_light: v.theme_light,
    theme_dark: v.theme_dark,
    density: v.density as Density,
    compact: v.compact,
    custom_themes: v.custom_themes,
  };
}
