/**
 * URL matching rules of KeePassXC's browser integration, used to find the
 * logins for the page in the current tab (PLAN.md §4.8).
 *
 * Ported from KeePassXC (https://keepassxc.org), GPL-2.0-or-later / GPL-3.0:
 *   src/browser/BrowserService.cpp  handleURL, handleURLWithWildcards,
 *                                   sortPriority, searchEntries, sortEntries
 *   src/gui/UrlTools.cpp            getBaseDomainFromUrl, getTopLevelDomainFromUrl,
 *                                   isIpAddress, isUrlIdentical, isUrlValid
 *   Copyright (C) KeePassXC Team <team@keepassxc.org>
 *
 * Differences from the original, all deliberate:
 * - URLs are parsed with the WHATWG URL parser (what Chrome reports for tabs)
 *   instead of QUrl. Strings without a scheme default to https, like
 *   QUrl::fromUserInput + the "https by default" rule.
 * - The public suffix list comes from `tldts` with private domains enabled,
 *   so `alice.github.io` and `bob.github.io` never share a base domain.
 * - An explicit entry port is compared with the page's effective port, so
 *   `https://example.com:443` matches `https://example.com/`.
 * - Wildcard patterns are validated first (no `**`, no `*.*`, no wildcard in
 *   the registrable domain). KeePassXC rejects some of these only because
 *   QUrl fails on overlong host labels.
 */
import { getDomain, getPublicSuffix } from 'tldts';

const TLD_OPTIONS = { allowPrivateDomains: true } as const;

/** Stands in for `*` while a pattern goes through the URL parser (valid in hosts and paths). */
const WILDCARD = 'haskp-wildcard-7f3c';
const SCHEME_PREFIX = /^[a-zA-Z][\w+.-]*:\/\//;
const SINGLE_SLASH_SCHEME = /^[a-zA-Z][\w+.-]*:\/(?!\/)/;
const ILLEGAL_CHARACTERS = /[<>^`{|}]/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

// ------------------------------------------------------------------ hosts

function stripBrackets(host: string): string {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

/** IPv4 or IPv6 address, with or without brackets (UrlTools::isIpAddress). */
export function isIpAddress(host: string): boolean {
  const bare = stripBrackets(host.trim());
  if (IPV4.test(bare)) return true;
  if (!bare.includes(':')) return false;
  try {
    return new URL(`http://[${bare}]/`).hostname.length > 2;
  } catch {
    return false;
  }
}

function hostOf(urlOrHost: string): string {
  const parsed = parseUserInput(urlOrHost);
  return parsed ? parsed.hostname : urlOrHost.trim().toLowerCase();
}

/** Public suffix, e.g. `co.uk` for `another.example.co.uk`; an IP stays itself. */
export function topLevelDomain(urlOrHost: string): string {
  const host = hostOf(urlOrHost);
  if (isIpAddress(host)) return stripBrackets(host);
  return getPublicSuffix(host, TLD_OPTIONS) ?? host;
}

/** Registrable domain, e.g. `example.co.uk`; an IP or a bare suffix stays itself. */
export function baseDomain(urlOrHost: string): string {
  const host = hostOf(urlOrHost);
  if (isIpAddress(host)) return stripBrackets(host);
  return getDomain(host, TLD_OPTIONS) ?? host;
}

// ---------------------------------------------------------------- parsing

/** Text between `scheme://` (or the start) and the path, without user info. */
function rawAuthority(raw: string): string {
  const withoutScheme = raw.replace(SCHEME_PREFIX, '').replace(/^\/\//, '');
  const end = withoutScheme.search(/[/?#]/);
  const authority = end === -1 ? withoutScheme : withoutScheme.slice(0, end);
  return authority.slice(authority.lastIndexOf('@') + 1);
}

/** Port written in the URL text, even when it is the scheme's default. */
function explicitPort(raw: string): number | null {
  const match = /:(\d{1,5})$/.exec(rawAuthority(raw.trim()));
  return match ? Number(match[1]) : null;
}

function effectivePort(url: URL): number | null {
  if (url.port) return Number(url.port);
  if (url.protocol === 'https:') return 443;
  if (url.protocol === 'http:') return 80;
  return null;
}

/**
 * Like QUrl::fromUserInput with https as the default scheme: `github.com/x`,
 * `//github.com` and `https://github.com` all parse; `https:///x` (empty
 * host) and `http:/x` (one slash) do not.
 */
export function parseUserInput(input: string): URL | null {
  const raw = input.trim();
  if (!raw) return null;
  let text: string;
  if (SCHEME_PREFIX.test(raw)) {
    const isFile = /^file:/i.test(raw);
    if (!isFile && rawAuthority(raw) === '') return null;
    text = raw;
  } else if (raw.startsWith('//')) {
    text = `https:${raw}`;
  } else if (SINGLE_SLASH_SCHEME.test(raw)) {
    return null;
  } else {
    text = `https://${raw}`;
  }
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

// --------------------------------------------------------------- validity

function wildcardHostAllowed(host: string): boolean {
  const labels = host.split('.');
  if (labels.every((label) => label === WILDCARD)) return false;
  // IPv4 patterns such as 192.0.2.* (only numbers and whole-label wildcards).
  if (labels.every((label) => label === WILDCARD || /^\d{1,3}$/.test(label))) {
    return labels.length <= 4;
  }
  // The wildcard must stay out of the registrable domain (no *.com, example.*).
  const domain = getDomain(host, TLD_OPTIONS);
  return domain !== null && !domain.includes(WILDCARD);
}

/**
 * UrlTools::isUrlValid. With `loose`, wildcards and `"exact"` URLs (the
 * syntax of additional URLs) are allowed, but not bare wildcards, `**`,
 * `*.*` or wildcards in the top-level or registrable domain.
 */
export function isUrlValid(urlField: string, loose = false): boolean {
  const lower = urlField.toLowerCase();
  if (
    urlField === '' ||
    lower.startsWith('cmd://') ||
    lower.startsWith('kdbx://') ||
    lower.startsWith('{ref:a')
  ) {
    return true;
  }
  let url = urlField.trim();
  let wildcard = false;
  if (loose) {
    if (url.startsWith('"') && url.endsWith('"')) {
      if (url.includes('*') || url.length <= 2) return false;
      url = url.slice(1, -1);
    } else {
      if (url.replaceAll('*', '') === '' || url.includes('**') || url.includes('*.*')) {
        return false;
      }
      wildcard = url.includes('*');
      url = url.replaceAll('*', WILDCARD);
    }
  }
  if (ILLEGAL_CHARACTERS.test(url) || url.includes('*')) return false;
  const parsed = parseUserInput(url);
  if (!parsed) return false;
  if (parsed.protocol !== 'file:' && parsed.hostname === '') return false;
  if (wildcard && parsed.hostname.includes(WILDCARD) && !wildcardHostAllowed(parsed.hostname)) {
    return false;
  }
  return true;
}

function trimUrl(url: string): string {
  const trimmed = url.trim().replaceAll('*', WILDCARD);
  return trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed;
}

/** UrlTools::isUrlIdentical: equal apart from surrounding spaces and a trailing slash. */
export function isUrlIdentical(first: string, second: string): boolean {
  if (!first || !second) return false;
  const a = trimUrl(first);
  const b = trimUrl(second);
  if (a === b) return true;
  if (!SCHEME_PREFIX.test(a) || !SCHEME_PREFIX.test(b)) return false;
  try {
    const x = new URL(a);
    const y = new URL(b);
    const strip = (url: URL) => url.href.replace(/\/(?=[?#]|$)/, '');
    return strip(x) === strip(y);
  } catch {
    return false;
  }
}

// --------------------------------------------------------------- matching

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchPart(entryPartInput: string, sitePartInput: string, isHost: boolean): boolean {
  let entryPart = entryPartInput;
  let sitePart = sitePartInput;
  if (entryPart === sitePart) return true;
  if (!isHost) {
    if (entryPart === '/') entryPart = '';
    if (sitePart === '/') sitePart = '';
  }
  if (!entryPart.includes(WILDCARD) && entryPart !== sitePart) return false;
  // Any path when the pattern has none; "/*" also matches an empty path.
  if (!isHost && (entryPart === '' || (entryPart === `/${WILDCARD}` && sitePart === ''))) {
    return true;
  }
  const pattern = `^${escapeRegex(entryPart).replaceAll(WILDCARD, '(.*?)')}$`;
  return new RegExp(pattern).test(sitePart);
}

/** The parts of a wildcard pattern the matcher compares. */
export interface UrlPattern {
  protocol: string;
  hostname: string;
  pathname: string;
}

/** BrowserService::handleURLWithWildcards: hosts and paths must match the pattern. */
export function handleUrlWithWildcards(entry: UrlPattern, siteUrl: string): boolean {
  const site = parseUserInput(siteUrl);
  if (!site) return false;
  return (
    matchPart(entry.hostname, site.hostname, true) &&
    matchPart(entry.pathname, site.pathname, false)
  );
}

/**
 * Parses a pattern with `*` replaced by a parser-safe token. Hosts that end
 * in a number (`10.1.*.3`) are not valid URLs, so their host is kept as text.
 */
export function parseWildcardPattern(pattern: string): UrlPattern | null {
  const text = pattern.trim().replaceAll('*', WILDCARD);
  const direct = parseUserInput(text);
  if (direct) {
    return { protocol: direct.protocol, hostname: direct.hostname, pathname: direct.pathname };
  }
  const rawHost = rawAuthority(text).replace(/:\d{1,5}$/, '');
  const host = rawHost.toLowerCase();
  if (!host.includes(WILDCARD) || !/^[0-9a-z.-]+$/.test(host)) return null;
  const placeholder = parseUserInput(text.replace(rawHost, 'pattern.invalid'));
  if (!placeholder) return null;
  return { protocol: placeholder.protocol, hostname: host, pathname: placeholder.pathname };
}

export interface HandleUrlOptions {
  /** Group option "BrowserOmitWww": compare `www.example.com` as `example.com`. */
  omitWww?: boolean;
  /** Additional URLs allow `*` wildcards and `"exact"` URLs. */
  allowWildcards?: boolean;
  /** KeePassXC "Match URL scheme" (default on). */
  matchScheme?: boolean;
}

/**
 * BrowserService::handleURL: does one entry URL apply to the page?
 *
 * Without wildcards the entry host must be the page host or a parent of it
 * within the same registrable domain (`example.com` covers `login.example.com`,
 * never the other way round, never `example.com.evil.org`). An explicit port
 * must match, and with `matchScheme` so must the scheme.
 */
export function handleUrl(
  entryUrl: string,
  siteUrl: string,
  formUrl: string,
  options: HandleUrlOptions = {},
): boolean {
  const { omitWww = false, allowWildcards = false, matchScheme = true } = options;
  if (!entryUrl || ILLEGAL_CHARACTERS.test(entryUrl)) return false;
  // Local pages need an exact match with the form URL.
  if (siteUrl.startsWith('file://')) return entryUrl === formUrl;

  let isWildcard = false;
  let text = entryUrl;
  if (allowWildcards) {
    if (entryUrl.startsWith('"') && entryUrl.endsWith('"')) {
      return entryUrl.length > 2 && entryUrl.slice(1, -1) === siteUrl;
    }
    isWildcard = entryUrl.includes('*');
    if (isWildcard) {
      if (!isUrlValid(entryUrl, true)) return false;
      text = entryUrl.replaceAll('*', WILDCARD);
    }
  }

  // Entry URLs without a scheme count as https (QUrl::fromUserInput + setScheme).
  const entry: UrlPattern | null = isWildcard
    ? parseWildcardPattern(entryUrl)
    : parseUserInput(text);
  const site = parseUserInput(siteUrl);
  if (!entry || !site) return false;

  let entryHost = entry.hostname;
  if (omitWww && entryHost.startsWith('www.')) entryHost = entryHost.slice(4);
  if (!entryHost) return false;

  const port = explicitPort(text);
  if (port !== null && port > 0 && port !== effectivePort(site)) return false;
  if (matchScheme && entry.protocol !== site.protocol) return false;

  if (isWildcard) {
    return handleUrlWithWildcards({ ...entry, hostname: entryHost }, siteUrl);
  }

  const siteHost = site.hostname;
  if (baseDomain(siteHost) !== baseDomain(entryHost)) return false;
  return siteHost === entryHost || siteHost.endsWith(`.${entryHost}`);
}

// ---------------------------------------------------------------- priority

function withoutHashAndUserInfo(input: string): URL | null {
  const url = parseUserInput(input);
  if (!url) return null;
  url.hash = '';
  url.username = '';
  url.password = '';
  return url;
}

function sameUrl(a: URL, b: URL | null, ignoreQuery: boolean): boolean {
  if (!b) return false;
  if (ignoreQuery) {
    return a.origin === b.origin && a.pathname === b.pathname;
  }
  return a.href === b.href;
}

/** QUrl::isParentOf: same scheme and authority, path is a proper parent. */
function isParentOf(parent: URL, child: URL | null): boolean {
  if (!child || parent.protocol !== child.protocol || parent.host !== child.host) return false;
  const ours = parent.pathname;
  const theirs = child.pathname;
  if (!theirs.startsWith(ours) || theirs.length <= ours.length) return false;
  return ours.endsWith('/') || theirs[ours.length] === '/';
}

/**
 * BrowserService::sortPriority: 100 exact, 90 exact without query, 85 parent
 * path, 80 same host (70 via the form URL), 60 subdomain of the entry host
 * (50 via the form URL), 0 otherwise. The best of all entry URLs counts.
 */
export function sortPriority(urls: readonly string[], siteUrl: string, formUrl: string): number {
  const site = withoutHashAndUserInfo(siteUrl);
  if (!site) return 0;
  const form = withoutHashAndUserInfo(formUrl);
  const priority = (given: string): number => {
    const url = withoutHashAndUserInfo(given);
    if (!url) return 0;
    const host = url.hostname;
    if ((!host.includes('.') && host !== 'localhost') || url.protocol !== site.protocol) return 0;
    if (sameUrl(url, site, false) || sameUrl(url, form, false)) return 100;
    if (sameUrl(url, site, true) || sameUrl(url, form, true)) return 90;
    if (isParentOf(url, site) || isParentOf(url, form)) return 85;
    if (host === site.hostname) return 80;
    if (form && host === form.hostname) return 70;
    if (site.hostname.endsWith(host)) return 60;
    if (form && form.hostname.endsWith(host)) return 50;
    return 0;
  };
  return urls.reduce((best, url) => Math.max(best, priority(url)), 0);
}

// ---------------------------------------------------------- whole entries

/** What the matcher needs to know about one entry (no secrets). */
export interface MatchCandidate<T = unknown> {
  /** Entry `URL` field. */
  url: string;
  /** `KP2A_URL*` attributes; wildcards and "exact" URLs allowed. */
  additionalUrls: readonly string[];
  /** Resolved group option `BrowserOmitWww`. */
  omitWww: boolean;
  /** `BrowserHideEntry` on the entry or its groups. */
  hidden: boolean;
  /** `BrowserOnlyHttpAuth`: never offered for page forms. */
  onlyHttpAuth: boolean;
  expired: boolean;
  /** Caller's handle (e.g. the entry id). */
  ref: T;
}

export interface MatchSettings {
  matchScheme: boolean;
  bestMatchOnly: boolean;
  allowExpired: boolean;
}

export const DEFAULT_MATCH_SETTINGS: Readonly<MatchSettings> = Object.freeze({
  matchScheme: true,
  bestMatchOnly: false,
  allowExpired: false,
});

export interface Match<T> {
  ref: T;
  priority: number;
  /** The entry URL is https but the page is plain http (PLAN.md §4.8). */
  insecure: boolean;
}

/** BrowserService::shouldIncludeEntry for one candidate. */
export function candidateMatches(
  candidate: MatchCandidate,
  siteUrl: string,
  formUrl: string,
  settings: MatchSettings = DEFAULT_MATCH_SETTINGS,
): boolean {
  const base = { omitWww: candidate.omitWww, matchScheme: settings.matchScheme };
  if (handleUrl(candidate.url, siteUrl, formUrl, base)) return true;
  return candidate.additionalUrls.some((extra) =>
    handleUrl(extra, siteUrl, formUrl, { ...base, allowWildcards: true }),
  );
}

function isWebPage(siteUrl: string): boolean {
  const site = parseUserInput(siteUrl);
  return site !== null && ['http:', 'https:', 'file:'].includes(site.protocol);
}

/**
 * BrowserService::searchEntries: candidates that apply to the page, in vault
 * order. Hidden, HTTP-auth-only and (by default) expired entries are left out.
 */
export function searchEntries<T>(
  candidates: readonly MatchCandidate<T>[],
  siteUrl: string,
  formUrl = siteUrl,
  settings: MatchSettings = DEFAULT_MATCH_SETTINGS,
): MatchCandidate<T>[] {
  if (!isWebPage(siteUrl)) return [];
  return candidates.filter(
    (candidate) =>
      !candidate.hidden &&
      !candidate.onlyHttpAuth &&
      (settings.allowExpired || !candidate.expired) &&
      candidateMatches(candidate, siteUrl, formUrl, settings),
  );
}

/**
 * BrowserService::sortEntries: best priority first (stable inside a
 * priority); with `bestMatchOnly` only the top priority group remains.
 */
export function sortEntries<T>(
  found: readonly MatchCandidate<T>[],
  siteUrl: string,
  formUrl = siteUrl,
  settings: MatchSettings = DEFAULT_MATCH_SETTINGS,
): Match<T>[] {
  const site = parseUserInput(siteUrl);
  const matches = found.map((candidate) => {
    const urls = [candidate.url, ...candidate.additionalUrls].filter(Boolean);
    const insecure =
      site?.protocol === 'http:' && urls.some((url) => /^https:\/\//i.test(url.trim()));
    return { ref: candidate.ref, priority: sortPriority(urls, siteUrl, formUrl), insecure };
  });
  matches.sort((a, b) => b.priority - a.priority);
  if (settings.bestMatchOnly && matches.length > 0) {
    const top = matches[0]?.priority ?? 0;
    return matches.filter((match) => match.priority === top);
  }
  return matches;
}

/** Logins for a page, best first: searchEntries + sortEntries. */
export function findMatches<T>(
  candidates: readonly MatchCandidate<T>[],
  siteUrl: string,
  formUrl = siteUrl,
  settings: MatchSettings = DEFAULT_MATCH_SETTINGS,
): Match<T>[] {
  return sortEntries(
    searchEntries(candidates, siteUrl, formUrl, settings),
    siteUrl,
    formUrl,
    settings,
  );
}

export { originOf } from './origin';
