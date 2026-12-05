/**
 * Site rules (PLAN.md §4.8 "사이트 규칙", PARITY G-2): per-site preferences
 * with KeePassXC-Browser's meaning, and login fields the user picked by hand.
 *
 * Pattern matching follows KeePassXC-Browser `siteMatch` (common/global.js):
 * scheme must match, a port only when the pattern names one, `*` is a
 * wildcard in host and path, and `https://*.example.com` also matches
 * `https://example.com`. Unlike the original, every other regular-expression
 * character is escaped, so `.` is a dot.
 *
 * The predefined site lists come from KeePassXC-Browser 1.10.4.1
 * (keepassxc-browser/common/sites.js), GPL-3.0-or-later,
 * Copyright (C) KeePassXC Team. See NOTICE.
 */

export const IGNORE_LEVELS = ['nothing', 'normal', 'autosubmit', 'passkeys', 'full'] as const;
/**
 * - nothing: everything on
 * - normal: no icons, menus, banners or automatic filling (fill from the toolbar still works)
 * - autosubmit: everything except automatic submit
 * - passkeys: everything except passkeys (the browser answers them; M8, ignorePasskeys)
 * - full: the content script does nothing at all on the page, passkeys included
 */
export type IgnoreLevel = (typeof IGNORE_LEVELS)[number];

export interface SitePreference {
  /** URL pattern, e.g. `https://example.com/*` or `https://*.example.com/login`. */
  url: string;
  ignore: IgnoreLevel;
  /** A lone username field is a login field (first step of a two-step login). */
  usernameOnly: boolean;
  /** Also search closed-off places: every open shadow root, hidden-then-shown fields. */
  improvedFieldDetection: boolean;
  /** Fill cross-origin iframes of this site without asking. */
  allowIframes: boolean;
}

export interface SiteBehaviour {
  ignore: IgnoreLevel;
  usernameOnly: boolean;
  improvedFieldDetection: boolean;
  allowIframes: boolean;
}

export const MAX_SITE_PREFERENCES = 500;
export const MAX_PATTERN_LENGTH = 500;

/** KeePassXC-Browser PREDEFINED_SITELIST: two-step logins, username field alone. */
export const PREDEFINED_SITES = [
  'https://accounts.google.com/*',
  'https://www.paypal.com/*/cgi-bin/webscr*',
  'https://www.paypal.com/*/checkoutnow*',
  'https://www.paypal.com/*/signin*',
  'https://www.paypal.com/cgi-bin/webscr*',
  'https://www.paypal.com/checkoutnow*',
  'https://www.paypal.com/signin*',
  'https://outlook.live.com/*',
  'https://login.live.com/*',
  'https://odc.officeapps.live.com/*',
  'https://login.microsoftonline.*/*',
  'https://www.amazon.*/ap/*',
  'https://signin.aws.amazon.com/*',
  'https://www.upwork.com/ab/*',
  'https://home.personalcapital.com/*',
  'https://auth.services.adobe.com/*',
  'https://idmsa.apple.com/*',
  'https://secure.soundcloud.com/*',
  'https://icloud.com/*',
  'https://signin.benl.ebay.be/*',
  'https://signin.ebay.*/*',
  'https://www.ebay.*/signin/*',
  'https://login.yahoo.com/*',
  'https://id.atlassian.com/*',
  'https://www.fidelity.com/*',
  'https://twitter.com/i/flow/login',
  'https://login3.id.hp.com/*',
  'https://secure.fnac.com/identity/server/gateway/*',
  'https://*.openai.com/u/login/*',
  'https://www.patreon.com/login',
  'https://*.wordpress.com/log-in/',
] as const;

/** KeePassXC-Browser IMPROVED_DETECTION_PREDEFINED_SITELIST. */
export const IMPROVED_DETECTION_SITES = [
  'https://auth.max.com/',
  'https://login.qt.io/login',
  'https://secure.chase.com/*',
  'https://www.reddit.com/',
  'https://old.reddit.com/login/*',
  'https://www.icloud.com/',
] as const;

const WILDCARD = '\u0000';

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wildcardMatch(pattern: string, value: string, host: boolean): boolean {
  if (pattern === value) return true;
  if (!pattern.includes(WILDCARD)) return false;
  let source = escapeRegExp(pattern);
  // `*.` in a host may also match nothing: *.example.com covers example.com.
  if (host) source = source.replaceAll(`${WILDCARD}\\.`, '(?:.*\\.)?');
  source = source.replaceAll(WILDCARD, '.*');
  return new RegExp(`^${source}$`, 'i').test(value);
}

/** KeePassXC-Browser siteMatch(site, url). */
export function siteMatch(pattern: string, url: string): boolean {
  let site: URL;
  let current: URL;
  try {
    // A wildcard host is not a valid URL host; stand in a letter run for parsing.
    const marked = pattern.replaceAll('*', 'haskpwildcard');
    site = new URL(marked);
    current = new URL(url);
  } catch {
    return false;
  }
  if (site.protocol !== current.protocol) return false;
  if (site.port && site.port !== current.port) return false;
  const unmark = (text: string) => text.replaceAll('haskpwildcard', WILDCARD);
  return (
    wildcardMatch(unmark(site.hostname), current.hostname, true) &&
    wildcardMatch(unmark(site.pathname), current.pathname, false)
  );
}

/** The rule "never for this site" adds: the page origin and everything under it. */
export function sitePatternFor(url: string): string {
  return `${new URL(url).origin}/*`;
}

/**
 * What applies to a page: the user's first matching rule (in list order),
 * then the predefined lists.
 */
export function siteBehaviour(
  preferences: readonly SitePreference[],
  url: string,
  usePredefined: boolean,
): SiteBehaviour {
  const rule = preferences.find((preference) => siteMatch(preference.url, url));
  const predefinedUsernameOnly =
    usePredefined && PREDEFINED_SITES.some((pattern) => siteMatch(pattern, url));
  const predefinedImproved =
    usePredefined && IMPROVED_DETECTION_SITES.some((pattern) => siteMatch(pattern, url));
  return {
    ignore: rule?.ignore ?? 'nothing',
    usernameOnly: (rule?.usernameOnly ?? false) || predefinedUsernameOnly,
    improvedFieldDetection: (rule?.improvedFieldDetection ?? false) || predefinedImproved,
    allowIframes: rule?.allowIframes ?? false,
  };
}

export function isValidPattern(pattern: unknown): pattern is string {
  if (typeof pattern !== 'string' || pattern.length === 0 || pattern.length > MAX_PATTERN_LENGTH) {
    return false;
  }
  try {
    const url = new URL(pattern.replaceAll('*', 'haskpwildcard'));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function sanitizeSitePreferences(raw: unknown): SitePreference[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SitePreference[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const value = item as Record<string, unknown>;
    if (!isValidPattern(value.url) || seen.has(value.url)) continue;
    seen.add(value.url);
    out.push({
      url: value.url,
      ignore: IGNORE_LEVELS.includes(value.ignore as IgnoreLevel)
        ? (value.ignore as IgnoreLevel)
        : 'nothing',
      usernameOnly: value.usernameOnly === true,
      improvedFieldDetection: value.improvedFieldDetection === true,
      allowIframes: value.allowIframes === true,
    });
    if (out.length >= MAX_SITE_PREFERENCES) break;
  }
  return out;
}

// ------------------------------------------------------------ custom fields

/** Login fields the user picked on a page (KeePassXC-Browser "Choose custom login fields"). */
export interface CustomFields {
  username: string | null;
  password: string | null;
  totp: string | null;
  /** Fields for `KPH: …` string attributes, in order. */
  fields: string[];
}

export const MAX_CUSTOM_FIELD_SITES = 500;
export const MAX_SELECTOR_LENGTH = 1000;
export const MAX_STRING_FIELDS = 10;

/** Custom fields belong to a page: origin and path, without query (KeePassXC-Browser getDocumentLocation). */
export function customFieldsKey(url: string): string {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}`;
}

const isSelector = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_SELECTOR_LENGTH;

export function sanitizeCustomFields(raw: unknown): Record<string, CustomFields> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const out: Record<string, CustomFields> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_CUSTOM_FIELD_SITES) break;
    let valid = false;
    try {
      valid = customFieldsKey(key) === key && /^https?:/.test(key);
    } catch {
      valid = false;
    }
    if (!valid || typeof value !== 'object' || value === null) continue;
    const item = value as Record<string, unknown>;
    const fields = Array.isArray(item.fields)
      ? item.fields.filter(isSelector).slice(0, MAX_STRING_FIELDS)
      : [];
    const entry: CustomFields = {
      username: isSelector(item.username) ? item.username : null,
      password: isSelector(item.password) ? item.password : null,
      totp: isSelector(item.totp) ? item.totp : null,
      fields,
    };
    if (entry.username || entry.password || entry.totp || entry.fields.length > 0) {
      out[key] = entry;
    }
  }
  return out;
}
