/**
 * Which pages may use passkeys, and for which relying party ID: the origin
 * rules, the "is a registrable domain suffix of or is equal to" check from
 * HTML, the request limits and the algorithm and credential lists of
 * WebAuthn Level 3 (§5.1.3, §5.1.4, §5.11). The page's origin always comes
 * from the service worker's `sender` (I4), never from the page.
 *
 * Port of KeePassXC src/browser/PasskeyUtils.cpp, Copyright (C) KeePassXC
 * Team, GPL-3.0-or-later. The public suffix list comes from `tldts` with
 * private domains, as in `urlmatch`.
 */
import { getDomain, getPublicSuffix, parse } from 'tldts';
import { fromBase64Any } from './bytes';
import { ALG_ES256, type PasskeyAlgorithm } from './keys';

const TLD_OPTIONS = { allowPrivateDomains: true } as const;

/** WebAuthn §5.11.1 maxLabels for related origin requests. */
export const MAX_RELATED_ORIGIN_LABELS = 5;

/** Transports a stored passkey answers to (PasskeyUtils::getAllowedCredentialsFromAssertionOptions). */
const SUPPORTED_TRANSPORTS = ['internal', 'nfc', 'usb'];

/** UrlTools::domainHasIllegalCharacters. */
const ILLEGAL_DOMAIN_CHARACTERS = /[\s^#|/:<>?@[\]\\]/;

function isIpAddress(host: string): boolean {
  if (host.startsWith('[') && host.endsWith(']')) return true;
  if (host.includes(':')) return true;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

/** The host of `https://<input>/` in canonical form (lower case, Punycode), or null. */
export function canonicalHost(input: string): string | null {
  if (!input || ILLEGAL_DOMAIN_CHARACTERS.test(input) || input.includes('%')) return null;
  try {
    return new URL(`https://${input}/`).hostname;
  } catch {
    return null;
  }
}

/**
 * PasskeyUtils::isDomain: an ASCII host name without a trailing dot that is
 * not an IP address.
 */
export function isPasskeyDomain(host: string): boolean {
  if (!host || host.endsWith('.') || !/^[\x21-\x7e]+$/.test(host)) return false;
  if (ILLEGAL_DOMAIN_CHARACTERS.test(host) || isIpAddress(host)) return false;
  return canonicalHost(host) === host;
}

/** The public suffix KeePassXC compares with (UrlTools::getTopLevelDomainFromUrl). */
function publicSuffix(host: string): string {
  return getPublicSuffix(host, TLD_OPTIONS) ?? '';
}

/**
 * HTML "is a registrable domain suffix of or is equal to", as
 * PasskeyUtils::isRegistrableDomainSuffix implements it.
 */
export function isRegistrableDomainSuffix(hostSuffixString: string, originalHost: string): boolean {
  if (!hostSuffixString || !isPasskeyDomain(originalHost)) return false;
  const hostSuffix = canonicalHost(hostSuffixString);
  if (hostSuffix === null) return false;
  if (hostSuffix === originalHost) return true;
  if (!isPasskeyDomain(hostSuffix)) return false;
  const prefixed = `.${hostSuffix}`;
  if (!originalHost.endsWith(prefixed)) return false;
  if (hostSuffix === publicSuffix(hostSuffix)) return false;
  const originalPublicSuffix = publicSuffix(originalHost);
  if (!originalPublicSuffix || originalPublicSuffix.endsWith(prefixed)) return false;
  return hostSuffix.endsWith(`.${originalPublicSuffix}`);
}

/**
 * Whether passkeys may be used on `origin` at all
 * (PasskeyUtils::isOriginAllowedWithLocalhost): HTTPS, or `http://localhost`
 * and its subdomains when the "allow localhost" setting is on. KeePassXC also
 * lets `file://` through with that setting; a file page has an opaque origin
 * a passkey cannot be bound to, so it is left out here.
 */
export function isPasskeyOriginAllowed(origin: string, allowLocalhost: boolean): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  if (url.protocol === 'https:') return true;
  if (!allowLocalhost || url.protocol !== 'http:') return false;
  const host = url.hostname;
  return (
    host === 'localhost' ||
    host === 'localhost.' ||
    host.endsWith('.localhost') ||
    host.endsWith('.localhost.')
  );
}

/** PasskeyUtils::getEffectiveDomain: the origin's host when it is a domain. */
export function effectiveDomain(origin: string): string | null {
  try {
    const host = new URL(origin).hostname;
    return isPasskeyDomain(host) ? host : null;
  } catch {
    return null;
  }
}

export type RpIdCheck =
  { ok: true; rpId: string } | { ok: false; reason: 'origin_not_allowed' | 'rp_id_mismatch' };

/**
 * PasskeyUtils::validateRpId: the RP ID is the page's effective domain unless
 * the page names one; a named RP ID must be a registrable domain suffix of
 * the effective domain (or equal to it). The result is in canonical form.
 */
export function resolveRpId(requested: string | undefined, origin: string): RpIdCheck {
  const domain = effectiveDomain(origin);
  if (!domain) return { ok: false, reason: 'origin_not_allowed' };
  if (requested === undefined) return { ok: true, rpId: domain };
  if (!isRegistrableDomainSuffix(requested, domain)) return { ok: false, reason: 'rp_id_mismatch' };
  return { ok: true, rpId: canonicalHost(requested) ?? domain };
}

/**
 * Where the RP's related origins document is (WebAuthn §5.11.1), or null when
 * the RP ID is not a name under a known public suffix (`localhost`, single
 * labels, unknown top-level domains, IP addresses): those are refused without
 * a request.
 */
export function relatedOriginsUrl(rpId: string): string | null {
  if (!isPasskeyDomain(rpId)) return null;
  const parsed = parse(rpId, TLD_OPTIONS);
  if (!parsed.domain || !(parsed.isIcann || parsed.isPrivate)) return null;
  return `https://${rpId}/.well-known/webauthn`;
}

/** "Registrable origin label": the first label of the registrable domain. */
function registrableOriginLabel(host: string): string | null {
  const domain = getDomain(host, TLD_OPTIONS);
  const suffix = getPublicSuffix(host, TLD_OPTIONS);
  if (!domain || !suffix || domain.length <= suffix.length + 1) return null;
  return domain.slice(0, domain.length - suffix.length - 1) || null;
}

/**
 * WebAuthn §5.11.1 related origins validation: whether the RP's
 * `/.well-known/webauthn` document (already parsed as JSON) lists
 * `callerOrigin`, counting at most five registrable origin labels.
 */
export function relatedOriginsAllow(callerOrigin: string, document: unknown): boolean {
  if (typeof document !== 'object' || document === null) return false;
  const origins = (document as { origins?: unknown }).origins;
  if (!Array.isArray(origins)) return false;
  const labelsSeen = new Set<string>();
  for (const item of origins) {
    if (typeof item !== 'string') continue;
    let url: URL;
    try {
      url = new URL(item);
    } catch {
      continue;
    }
    const label = registrableOriginLabel(url.hostname);
    if (!label) continue;
    if (labelsSeen.size >= MAX_RELATED_ORIGIN_LABELS && !labelsSeen.has(label)) continue;
    if (url.origin === callerOrigin && url.origin !== 'null') return true;
    if (labelsSeen.size < MAX_RELATED_ORIGIN_LABELS) labelsSeen.add(label);
  }
  return false;
}

/** PasskeyUtils::checkLimits: a challenge of at least 16 base64url characters. */
export function isValidChallenge(challenge: string): boolean {
  return /^[A-Za-z0-9_-]{16,4096}$/.test(challenge);
}

/** PasskeyUtils::checkLimits: a user handle of 1 to 64 bytes. */
export function isValidUserHandle(userHandle: string): boolean {
  const bytes = fromBase64Any(userHandle);
  return bytes !== null && bytes.length >= 1 && bytes.length <= 64;
}

export interface CredentialParameter {
  type: string;
  alg: number;
}

/**
 * The algorithm for a new passkey (PasskeyUtils::parseCredentialTypes and
 * BrowserPasskeys::getAlgorithmFromPublicKey): the first `public-key` entry
 * of the page's list that this browser supports; ES256 when the list is
 * empty; null when nothing on a non-empty list is supported.
 */
export function chooseAlgorithm(
  params: readonly CredentialParameter[],
  supported: readonly PasskeyAlgorithm[],
): PasskeyAlgorithm | null {
  if (params.length === 0) return ALG_ES256;
  for (const param of params) {
    const alg = param.alg as PasskeyAlgorithm;
    if (param.type === 'public-key' && supported.includes(alg)) return alg;
  }
  return null;
}

export interface CredentialDescriptor {
  type: string;
  id: string;
  transports?: readonly string[];
}

/**
 * Credential ids a stored passkey may answer for
 * (PasskeyUtils::getAllowedCredentialsFromAssertionOptions).
 */
export function allowedCredentialIds(list: readonly CredentialDescriptor[]): string[] {
  return list
    .filter(
      (descriptor) =>
        descriptor.type === 'public-key' &&
        descriptor.id.length > 0 &&
        (!descriptor.transports?.length ||
          descriptor.transports.some((transport) => SUPPORTED_TRANSPORTS.includes(transport))),
    )
    .map((descriptor) => descriptor.id);
}
