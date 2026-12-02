/**
 * TOTP (RFC 6238) compatible with KeePassXC src/core/Totp.cpp.
 *
 * Storage formats read, in KeePassXC's order (Entry::updateTotp):
 *   1. `TOTP Seed` + `TOTP Settings` ("30;6", "30;S" for Steam) — legacy
 *   2. `otp` = `otpauth://totp/…` URI, or KeeOtp `key=…&size=…&step=…`
 *   3. KeePass 2 `TimeOtp-Secret-Base32`, `TimeOtp-Algorithm|Length|Period`
 * New settings are written as an `otp` URI (protected), like KeePassXC.
 *
 * The HMAC comes from WebCrypto; this module only does the RFC 4226 dynamic
 * truncation and the digit/Steam encoding on top (PLAN.md I7).
 */

export type TotpAlgorithm = 'SHA1' | 'SHA256' | 'SHA512';
export type TotpFormat = 'otpauth' | 'keeotp' | 'legacy';
export type TotpEncoder = 'default' | 'steam';

export interface TotpSettings {
  /** Base32 secret as entered (sanitised before use). */
  secret: string;
  algorithm: TotpAlgorithm;
  digits: number;
  period: number;
  encoder: TotpEncoder;
  format: TotpFormat;
}

export const TOTP_ATTRIBUTE = 'otp';
export const TOTP_SEED = 'TOTP Seed';
export const TOTP_SETTINGS = 'TOTP Settings';
export const KP2_SECRET = 'TimeOtp-Secret-Base32';
export const KP2_ALGORITHM = 'TimeOtp-Algorithm';
export const KP2_LENGTH = 'TimeOtp-Length';
export const KP2_PERIOD = 'TimeOtp-Period';

export const DEFAULT_DIGITS = 6;
export const DEFAULT_PERIOD = 30;
export const STEAM_DIGITS = 5;
const STEAM_ALPHABET = '23456789BCDFGHJKMNPQRTVWXY';

/** Attribute names that carry TOTP settings (any of them means "has TOTP"). */
export const TOTP_FIELD_NAMES = [TOTP_ATTRIBUTE, TOTP_SETTINGS, KP2_SECRET] as const;

export function defaultTotp(secret = ''): TotpSettings {
  return {
    secret,
    algorithm: 'SHA1',
    digits: DEFAULT_DIGITS,
    period: DEFAULT_PERIOD,
    encoder: 'default',
    format: 'otpauth',
  };
}

function algorithmByName(name: string): TotpAlgorithm {
  const upper = name.toUpperCase();
  if (upper === 'SHA512' || upper === 'HMAC-SHA-512') return 'SHA512';
  if (upper === 'SHA256' || upper === 'HMAC-SHA-256') return 'SHA256';
  return 'SHA1';
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function toUint(value: string | null | undefined, fallback: number): number {
  if (value === null || value === undefined || !/^\s*\d+\s*$/.test(value)) return fallback;
  return Number.parseInt(value, 10);
}

/** Totp::parseSettings — `raw` is an `otp` value or `TOTP Settings`, `key` the seed. */
export function parseTotpSettings(raw: string, key = ''): TotpSettings | null {
  if (!raw && !key) return null;
  const settings = defaultTotp(key);
  if (/^otpauth:\/\//i.test(raw)) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    const query = url.searchParams;
    settings.format = 'otpauth';
    settings.secret = query.get('secret') ?? '';
    settings.digits = toUint(query.get('digits'), settings.digits);
    settings.period = toUint(query.get('period'), settings.period);
    if (query.get('encoder') === 'steam') settings.encoder = 'steam';
    if (query.has('algorithm')) settings.algorithm = algorithmByName(query.get('algorithm')!);
  } else {
    const query = new URLSearchParams(raw);
    if (query.has('key')) {
      settings.format = 'keeotp';
      settings.secret = query.get('key') ?? '';
      settings.digits = toUint(query.get('size'), settings.digits);
      settings.period = toUint(query.get('step'), settings.period);
      if (query.has('otpHashMode')) settings.algorithm = algorithmByName(query.get('otpHashMode')!);
    } else {
      if (!settings.secret) return null;
      settings.format = 'legacy';
      const parts = raw.split(';');
      if (parts.length >= 2) {
        if (parts[1] === 'S') {
          settings.encoder = 'steam';
          settings.digits = STEAM_DIGITS;
        } else {
          settings.period = toUint(parts[0], 0);
          settings.digits = toUint(parts[1], 0);
        }
      }
    }
  }
  if (settings.encoder === 'steam') settings.digits = STEAM_DIGITS;
  settings.digits = clamp(settings.digits, 1, 10);
  settings.period = clamp(settings.period, 1, 86_400);
  return settings;
}

/** Totp::fromKeePass2Totp. */
export function fromKeePass2(
  secret: string,
  algorithm: string,
  length: string,
  period: string,
): TotpSettings | null {
  if (!secret) return null;
  const settings = defaultTotp(secret);
  if (algorithm) settings.algorithm = algorithmByName(algorithm);
  if (length) settings.digits = toUint(length, settings.digits);
  if (period) settings.period = toUint(period, settings.period);
  settings.digits = clamp(settings.digits, 1, 10);
  settings.period = clamp(settings.period, 1, 86_400);
  return settings;
}

/** Entry::updateTotp: reads TOTP settings from an entry's attributes. */
export function readTotp(field: (name: string) => string | undefined): TotpSettings | null {
  const legacy = field(TOTP_SETTINGS);
  if (legacy !== undefined) return parseTotpSettings(legacy, field(TOTP_SEED) ?? '');
  const otp = field(TOTP_ATTRIBUTE);
  if (otp !== undefined) return parseTotpSettings(otp);
  const kp2 = field(KP2_SECRET);
  if (kp2 !== undefined) {
    return fromKeePass2(
      kp2,
      field(KP2_ALGORITHM) ?? '',
      field(KP2_LENGTH) ?? '',
      field(KP2_PERIOD) ?? '',
    );
  }
  return null;
}

export function hasTotpFields(names: Iterable<string>): boolean {
  for (const name of names) {
    if ((TOTP_FIELD_NAMES as readonly string[]).includes(name)) return true;
  }
  return false;
}

// ------------------------------------------------------------------- base32

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Base32::sanitizeInput: 0→O, 1→L, 8→B, drops anything not base32, upper-cases. */
export function sanitizeBase32(input: string): string {
  let out = '';
  for (const char of input) {
    if (char === '0') out += 'O';
    else if (char === '1') out += 'L';
    else if (char === '8') out += 'B';
    else if (/[A-Za-z2-7]/.test(char)) out += char.toUpperCase();
  }
  return out;
}

export function base32Decode(input: string): Uint8Array<ArrayBuffer> | null {
  const clean = sanitizeBase32(input);
  if (!clean) return null;
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of clean) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(bytes);
}

export function base32Encode(bytes: Uint8Array): string {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

export function validateTotp(settings: TotpSettings): string | null {
  const key = base32Decode(settings.secret);
  if (!key || key.length === 0) return 'totp_invalid_key';
  if (!Number.isInteger(settings.period) || settings.period < 1 || settings.period > 86_400) {
    return 'totp_invalid_period';
  }
  if (!Number.isInteger(settings.digits) || settings.digits < 1 || settings.digits > 10) {
    return 'totp_invalid_digits';
  }
  return null;
}

// ------------------------------------------------------------------ writing

function percent(value: string): string {
  // QUrl::toPercentEncoding leaves only unreserved characters.
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Totp::writeSettings. `forceOtp` always returns an otpauth URI (QR, CSV export). */
export function writeTotpSettings(
  settings: TotpSettings,
  title: string,
  userName: string,
  forceOtp = false,
): string {
  const secret = sanitizeBase32(settings.secret);
  if (settings.format === 'otpauth' || forceOtp) {
    const issuer = title ? percent(title) : 'KeePassXC';
    const account = userName ? percent(userName) : 'none';
    let uri =
      `otpauth://totp/${issuer}:${account}?secret=${percent(secret)}` +
      `&period=${settings.period}&digits=${settings.digits}&issuer=${issuer}`;
    if (settings.encoder === 'steam') uri += '&encoder=steam';
    if (settings.algorithm !== 'SHA1') uri += `&algorithm=${settings.algorithm}`;
    return uri;
  }
  if (settings.format === 'keeotp') {
    let text = `key=${secret}&size=${settings.digits}&step=${settings.period}`;
    if (settings.algorithm !== 'SHA1') text += `&otpHashMode=${settings.algorithm}`;
    return text;
  }
  return settings.encoder === 'steam'
    ? `${settings.period};S`
    : `${settings.period};${settings.digits}`;
}

export interface TotpAttributeChange {
  set: { name: string; value: string; protected: boolean }[];
  remove: string[];
}

/** Entry::setTotp: the attributes to write (or `null` settings to remove TOTP). */
export function totpAttributes(
  settings: TotpSettings | null,
  title: string,
  userName: string,
): TotpAttributeChange {
  const remove = [TOTP_ATTRIBUTE, TOTP_SEED, TOTP_SETTINGS];
  if (!settings || !settings.secret) return { set: [], remove };
  const text = writeTotpSettings(settings, title, userName);
  if (settings.format !== 'legacy') {
    return { set: [{ name: TOTP_ATTRIBUTE, value: text, protected: true }], remove };
  }
  return {
    set: [
      { name: TOTP_SEED, value: settings.secret, protected: true },
      { name: TOTP_SETTINGS, value: text, protected: false },
    ],
    remove,
  };
}

// --------------------------------------------------------------- generation

const HASH: Record<TotpAlgorithm, string> = {
  SHA1: 'SHA-1',
  SHA256: 'SHA-256',
  SHA512: 'SHA-512',
};

/** RFC 4226/6238 code for `timeSeconds` (seconds since the epoch). */
export async function generateTotp(
  settings: TotpSettings,
  timeSeconds = Math.floor(Date.now() / 1000),
): Promise<string> {
  const error = validateTotp(settings);
  if (error) throw new RangeError(error);
  const key = base32Decode(settings.secret)!;
  const counter = Math.floor(timeSeconds / settings.period);
  const message = new Uint8Array(8);
  new DataView(message.buffer).setBigUint64(0, BigInt(counter));
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    key,
    { name: 'HMAC', hash: HASH[settings.algorithm] },
    false,
    ['sign'],
  );
  const hmac = new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, message));
  const offset = hmac[hmac.length - 1]! & 0xf;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    (hmac[offset + 1]! << 16) |
    (hmac[offset + 2]! << 8) |
    hmac[offset + 3]!;

  const steam = settings.encoder === 'steam';
  const alphabet = steam ? STEAM_ALPHABET : '0123456789';
  const digits = steam ? STEAM_DIGITS : settings.digits;
  let value = BigInt(binary) % BigInt(alphabet.length) ** BigInt(digits);
  const out = Array.from({ length: digits }, () => alphabet[0]!);
  // Default encoder: most significant digit first; Steam fills from the start.
  let position = steam ? 0 : digits - 1;
  const step = steam ? 1 : -1;
  const base = BigInt(alphabet.length);
  while (value > 0n) {
    out[position] = alphabet[Number(value % base)]!;
    value /= base;
    position += step;
  }
  return out.join('');
}

/** Seconds left in the current period. */
export function secondsRemaining(period: number, nowMs = Date.now()): number {
  const seconds = Math.floor(nowMs / 1000);
  return period - (seconds % period);
}

/**
 * otpauth URI for the QR code (Totp export). Always ASCII: every non-ASCII
 * character is percent-encoded, which the QR byte mode needs.
 */
export function otpauthUri(settings: TotpSettings, title: string, userName: string): string {
  return writeTotpSettings(settings, title, userName, true);
}
