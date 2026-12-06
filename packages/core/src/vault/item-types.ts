/**
 * Item types (PLAN.md §6 M10, PARITY N "항목 유형"): logins, payment cards,
 * identities, secure notes and Wi-Fi networks in one KDBX file.
 *
 * The type is the entry custom data `HASKP_TYPE` (PLAN.md §4.4); a login has
 * none. Typed values are ordinary string fields named the way KeePassXC's own
 * importers name them (`card_number`, `card_code`, `identity_email`, …, as in
 * BitwardenReader and ProtonPassReader), so KeePassXC and other KeePass
 * clients show and keep them as attributes. A Wi-Fi network keeps its name
 * and password in UserName and Password, as Proton Pass exports do.
 *
 * This file has no kdbxweb import: the extension's pages and service worker
 * use these definitions without the KDBX code.
 */

export const ITEM_TYPES = ['login', 'card', 'identity', 'note', 'wifi'] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

/** Entry custom data key holding the type; absent for logins. */
export const TYPE_KEY = 'HASKP_TYPE';

export function isItemType(value: unknown): value is ItemType {
  return typeof value === 'string' && (ITEM_TYPES as readonly string[]).includes(value);
}

/** The type a stored `HASKP_TYPE` value stands for; unknown values (a later version) act as logins. */
export function typeFromStored(value: string | undefined): ItemType {
  return isItemType(value) ? value : 'login';
}

/**
 * KeePass standard icon a new item of each type gets (KDBX IconID): Key,
 * Money, Identity, Notepad, IRCommunication. The user may pick another.
 */
export const TYPE_ICONS: Readonly<Record<ItemType, number>> = Object.freeze({
  login: 0,
  card: 66,
  identity: 9,
  note: 7,
  wifi: 12,
});

/**
 * HTML autocomplete tokens (WHATWG "autofill detail tokens") a typed value
 * can fill. Composite page fields (`cc-exp`, `name`, `street-address`,
 * `bday-day`, …) are built on the page from these.
 */
export const FILL_TOKENS = [
  'cc-name',
  'cc-number',
  'cc-exp-month',
  'cc-exp-year',
  'cc-csc',
  'cc-type',
  'honorific-prefix',
  'given-name',
  'additional-name',
  'family-name',
  'organization',
  'email',
  'tel',
  'address-line1',
  'address-line2',
  'address-line3',
  'address-level2',
  'address-level1',
  'postal-code',
  'country',
  'bday',
] as const;
export type FillToken = (typeof FILL_TOKENS)[number];

export function isFillToken(value: unknown): value is FillToken {
  return typeof value === 'string' && (FILL_TOKENS as readonly string[]).includes(value);
}

/** How a typed field is shown and edited. */
export type FieldKind =
  'text' | 'concealed' | 'email' | 'tel' | 'url' | 'month' | 'year' | 'date' | 'choice' | 'flag';

export interface TypedField {
  /** KDBX field name: an attribute, or UserName / Password / URL for Wi-Fi. */
  name: string;
  /** i18n key below `types.field.` */
  label: string;
  kind: FieldKind;
  /** Stored as a protected value (memory protection), shown masked. */
  protect?: boolean;
  /** Suggestions for `choice` (any other text is kept as typed). */
  choices?: readonly string[];
  /** The page field this value fills (cards and identities). */
  fill?: FillToken;
}

/** Card brands as Bitwarden names them (its export is the most common import). */
export const CARD_BRANDS = [
  'Visa',
  'Mastercard',
  'Amex',
  'Discover',
  'Diners Club',
  'JCB',
  'Maestro',
  'UnionPay',
  'RuPay',
  'Other',
] as const;

export const WIFI_SECURITY = ['WPA3', 'WPA2', 'WPA', 'WEP', 'None'] as const;

const CARD_FIELDS: readonly TypedField[] = [
  { name: 'card_cardholderName', label: 'cardholder', kind: 'text', fill: 'cc-name' },
  {
    name: 'card_number',
    label: 'card_number',
    kind: 'concealed',
    protect: true,
    fill: 'cc-number',
  },
  { name: 'card_expMonth', label: 'exp_month', kind: 'month', fill: 'cc-exp-month' },
  { name: 'card_expYear', label: 'exp_year', kind: 'year', fill: 'cc-exp-year' },
  { name: 'card_code', label: 'security_code', kind: 'concealed', protect: true, fill: 'cc-csc' },
  { name: 'card_brand', label: 'brand', kind: 'choice', choices: CARD_BRANDS, fill: 'cc-type' },
  { name: 'card_pin', label: 'pin', kind: 'concealed', protect: true },
];

const IDENTITY_FIELDS: readonly TypedField[] = [
  { name: 'identity_title', label: 'honorific', kind: 'text', fill: 'honorific-prefix' },
  { name: 'identity_firstName', label: 'first_name', kind: 'text', fill: 'given-name' },
  { name: 'identity_middleName', label: 'middle_name', kind: 'text', fill: 'additional-name' },
  { name: 'identity_lastName', label: 'last_name', kind: 'text', fill: 'family-name' },
  { name: 'identity_company', label: 'company', kind: 'text', fill: 'organization' },
  { name: 'identity_email', label: 'email', kind: 'email', fill: 'email' },
  { name: 'identity_phone', label: 'phone', kind: 'tel', fill: 'tel' },
  { name: 'identity_address1', label: 'address1', kind: 'text', fill: 'address-line1' },
  { name: 'identity_address2', label: 'address2', kind: 'text', fill: 'address-line2' },
  { name: 'identity_address3', label: 'address3', kind: 'text', fill: 'address-line3' },
  { name: 'identity_city', label: 'city', kind: 'text', fill: 'address-level2' },
  { name: 'identity_state', label: 'state', kind: 'text', fill: 'address-level1' },
  { name: 'identity_postalCode', label: 'postal_code', kind: 'text', fill: 'postal-code' },
  { name: 'identity_country', label: 'country', kind: 'text', fill: 'country' },
  { name: 'identity_birthDate', label: 'birth_date', kind: 'date', fill: 'bday' },
  { name: 'identity_ssn', label: 'ssn', kind: 'concealed', protect: true },
  { name: 'identity_passportNumber', label: 'passport', kind: 'concealed', protect: true },
  { name: 'identity_licenseNumber', label: 'license', kind: 'concealed', protect: true },
];

const WIFI_FIELDS: readonly TypedField[] = [
  { name: 'UserName', label: 'ssid', kind: 'text' },
  { name: 'Password', label: 'wifi_password', kind: 'concealed', protect: true },
  { name: 'wifi_security', label: 'wifi_security', kind: 'choice', choices: WIFI_SECURITY },
  { name: 'wifi_hidden', label: 'wifi_hidden', kind: 'flag' },
  { name: 'URL', label: 'router_url', kind: 'url' },
];

const FIELDS: Readonly<Record<ItemType, readonly TypedField[]>> = Object.freeze({
  login: [],
  card: CARD_FIELDS,
  identity: IDENTITY_FIELDS,
  note: [],
  wifi: WIFI_FIELDS,
});

/** The typed fields of a type, in display order (a login has only the standard fields). */
export function typeFields(type: ItemType): readonly TypedField[] {
  return FIELDS[type];
}

const STANDARD_USE: Readonly<Record<ItemType, readonly string[]>> = Object.freeze({
  login: ['UserName', 'Password', 'URL'],
  card: [],
  identity: [],
  note: [],
  wifi: ['UserName', 'Password', 'URL'],
});

/** Standard fields (besides Title and Notes) a type shows in its own form. */
export function usesStandardField(type: ItemType, name: string): boolean {
  return STANDARD_USE[type].includes(name);
}

/** Attribute names a type's form edits (hidden from the generic attribute list). */
export function typedAttributeNames(type: ItemType): Set<string> {
  return new Set(
    FIELDS[type]
      .map((field) => field.name)
      .filter((name) => !['Title', 'UserName', 'Password', 'URL', 'Notes'].includes(name)),
  );
}

/** Types whose values a page form can take (popup "Fill", page menus). */
export function isFillableType(type: ItemType): type is 'card' | 'identity' {
  return type === 'card' || type === 'identity';
}

// ------------------------------------------------------------------ cards

/** Digits of a card number as typed with spaces or dashes. */
export function cardDigits(number: string): string {
  return number.replace(/[\s.-]/g, '');
}

/** Luhn check (ISO/IEC 7812) for 12–19 digit numbers. */
export function luhnValid(number: string): boolean {
  const digits = cardDigits(number);
  if (!/^\d{12,19}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

/**
 * The network a card number belongs to, by its issuer prefix (IIN ranges as
 * the networks publish them), or null when it is not recognised.
 */
export function cardBrand(number: string): (typeof CARD_BRANDS)[number] | null {
  const digits = cardDigits(number);
  if (!/^\d{4,19}$/.test(digits)) return null;
  const n = (length: number) => Number(digits.slice(0, length));
  if (digits.startsWith('4')) return 'Visa';
  if ((n(2) >= 51 && n(2) <= 55) || (n(4) >= 2221 && n(4) <= 2720)) return 'Mastercard';
  if (n(2) === 34 || n(2) === 37) return 'Amex';
  if (
    digits.startsWith('6011') ||
    digits.startsWith('65') ||
    (n(3) >= 644 && n(3) <= 649) ||
    (digits.length >= 6 && n(6) >= 622126 && n(6) <= 622925)
  )
    return 'Discover';
  if (n(4) >= 3528 && n(4) <= 3589) return 'JCB';
  if ((n(3) >= 300 && n(3) <= 305) || n(2) === 36 || n(2) === 38 || n(2) === 39)
    return 'Diners Club';
  if (/^(5018|5020|5038|5893|6304|6759|676[1-3])/.test(digits)) return 'Maestro';
  if (digits.startsWith('62')) return 'UnionPay';
  return null;
}

/** The last four digits, for lists ("•••• 4242"); '' for short or empty numbers. */
export function cardLast4(number: string): string {
  const digits = cardDigits(number);
  return /^\d{8,19}$/.test(digits) ? digits.slice(-4) : '';
}

/** Groups of four (Amex 4-6-5, 14-digit Diners 4-6-4) for display and copying as shown. */
export function formatCardNumber(number: string): string {
  const digits = cardDigits(number);
  if (!/^\d+$/.test(digits)) return number;
  const brand = cardBrand(digits);
  if (
    (brand === 'Amex' && digits.length === 15) ||
    (brand === 'Diners Club' && digits.length === 14)
  )
    return [digits.slice(0, 4), digits.slice(4, 10), digits.slice(10)].join(' ');
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
}

/** `1` → `01`; anything that is not a month 1–12 comes back trimmed as it was. */
export function normalizeMonth(value: string): string {
  const text = value.trim();
  if (!/^\d{1,2}$/.test(text)) return text;
  const month = Number(text);
  return month >= 1 && month <= 12 ? String(month).padStart(2, '0') : text;
}

/** `27` → `2027`; four-digit years stay; anything else comes back trimmed. */
export function normalizeYear(value: string): string {
  const text = value.trim();
  if (/^\d{2}$/.test(text)) return `20${text}`;
  return text;
}

/**
 * Expiry written as one value (`MM/YY`, `MM/YYYY`, `YYYY-MM`, `MM-YYYY`,
 * `MMYY`), as some exports keep it; null when it cannot be read.
 */
export function parseExpiry(value: string): { month: string; year: string } | null {
  const text = value.trim();
  let match = /^(\d{4})[-/.](\d{1,2})$/.exec(text);
  if (match) return checkedExpiry(match[2]!, match[1]!);
  match = /^(\d{1,2})\s*[-/.]\s*(\d{2}|\d{4})$/.exec(text);
  if (match) return checkedExpiry(match[1]!, match[2]!);
  match = /^(\d{2})(\d{2})$/.exec(text);
  if (match) return checkedExpiry(match[1]!, match[2]!);
  return null;
}

function checkedExpiry(month: string, year: string): { month: string; year: string } | null {
  const normalMonth = normalizeMonth(month);
  const normalYear = normalizeYear(year);
  return /^(0[1-9]|1[0-2])$/.test(normalMonth) && /^\d{4}$/.test(normalYear)
    ? { month: normalMonth, year: normalYear }
    : null;
}

/**
 * The last second of the card's expiry month in local time (a card is good
 * through the end of the month it shows), or null for an unreadable expiry.
 */
export function cardExpiryEnd(month: string, year: string): number | null {
  const expiry = checkedExpiry(month, year);
  if (!expiry) return null;
  const y = Number(expiry.year);
  if (y < 2000 || y > 2199) return null;
  return new Date(y, Number(expiry.month), 1).getTime() - 1000;
}

// ------------------------------------------------------------------- names

const CJK = /[ᄀ-ᇿ぀-ヿ㄰-㆏㐀-鿿가-힯]/;

/**
 * A full name from its parts: family name first without spaces for Korean,
 * Japanese and Chinese names, else "given middle family".
 */
export function fullName(given: string, middle: string, family: string): string {
  const parts = [given, middle, family].map((part) => part.trim());
  if (parts.some((part) => CJK.test(part))) return [parts[2], parts[0], parts[1]].join('');
  return parts.filter(Boolean).join(' ');
}

// -------------------------------------------------------------------- Wi-Fi

/**
 * Text of a "join this network" QR code (the `WIFI:` format phone cameras
 * read). WPA, WPA2 and WPA3 personal all use `T:WPA`; an open network has
 * no password.
 */
export function wifiQrText(
  ssid: string,
  password: string,
  security: string,
  hidden: boolean,
): string {
  const escape = (value: string) => value.replace(/([\\;,:"])/g, '\\$1');
  const kind = /^wep$/i.test(security.trim())
    ? 'WEP'
    : /^(none|open|nopass)$/i.test(security.trim()) || password === ''
      ? 'nopass'
      : 'WPA';
  const parts = [`T:${kind}`, `S:${escape(ssid)}`];
  if (kind !== 'nopass') parts.push(`P:${escape(password)}`);
  if (hidden) parts.push('H:true');
  return `WIFI:${parts.join(';')};;`;
}

// ------------------------------------------------------------------- fill

/**
 * Tokens of the stored values a page needs for the field kinds it reported:
 * a composite field asks for its parts (`cc-exp` → month and year, `name` →
 * the name parts, `street-address` → the address lines, `bday-*` → `bday`).
 */
export function baseTokens(pageTokens: Iterable<string>): FillToken[] {
  const out = new Set<FillToken>();
  for (const token of pageTokens) {
    switch (token) {
      case 'cc-exp':
        out.add('cc-exp-month');
        out.add('cc-exp-year');
        break;
      case 'cc-given-name':
      case 'cc-family-name':
        out.add('cc-name');
        break;
      case 'name':
        out.add('given-name');
        out.add('additional-name');
        out.add('family-name');
        break;
      case 'street-address':
        out.add('address-line1');
        out.add('address-line2');
        out.add('address-line3');
        break;
      case 'country-name':
        out.add('country');
        break;
      case 'bday-day':
      case 'bday-month':
      case 'bday-year':
        out.add('bday');
        break;
      default:
        if (isFillToken(token)) out.add(token);
    }
  }
  return [...out];
}

/** Which item type a page token belongs to. */
export function tokenType(token: string): 'card' | 'identity' | null {
  if (token.startsWith('cc-')) return 'card';
  return [
    'honorific-prefix',
    'given-name',
    'additional-name',
    'family-name',
    'name',
    'organization',
    'email',
    'tel',
    'address-line1',
    'address-line2',
    'address-line3',
    'street-address',
    'address-level2',
    'address-level1',
    'postal-code',
    'country',
    'country-name',
    'bday',
    'bday-day',
    'bday-month',
    'bday-year',
  ].includes(token)
    ? 'identity'
    : null;
}
