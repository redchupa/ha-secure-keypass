/**
 * HIBP range requests for the sandboxed frame (M6). The frame has no network
 * (CSP `connect-src 'none'`), so the shell asks
 * `https://api.pwnedpasswords.com/range/<prefix>` for it. Only the five-digit
 * SHA-1 prefix arrives here; the answer is the public list of suffixes with
 * that prefix, which the frame searches for the rest of the hash.
 *
 * `Add-Padding: true` makes every answer about the same size, so the
 * response length does not hint at the prefix. No cookies, no referrer and
 * no redirects; the browser still names the Home Assistant origin in the
 * CORS `Origin` header (SECURITY.md).
 */
import {
  cleanRange,
  HIBP_RANGE_URL,
  isHibpPrefix,
  MAX_RANGE_BYTES,
} from '@haskp/core/reports/hibp-range';

export const HIBP_FETCH_TIMEOUT_MS = 20_000;

export type HibpRangeResult = { ok: true; body: string } | { ok: false; code: string };

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export async function fetchHibpRange(
  prefix: string,
  fetcher: Fetcher = (url, init) => fetch(url, init),
  timeoutMs = HIBP_FETCH_TIMEOUT_MS,
): Promise<HibpRangeResult> {
  if (!isHibpPrefix(prefix)) return { ok: false, code: 'bad_prefix' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetcher(`${HIBP_RANGE_URL}${prefix}`, {
      method: 'GET',
      headers: { 'Add-Padding': 'true' },
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    if (response.status === 429) return { ok: false, code: 'rate_limited' };
    if (!response.ok) return { ok: false, code: 'bad_status' };
    const declared = Number(response.headers.get('Content-Length') ?? 0);
    if (declared > MAX_RANGE_BYTES) return { ok: false, code: 'too_large' };
    const text = await response.text();
    if (text.length > MAX_RANGE_BYTES) return { ok: false, code: 'too_large' };
    const body = cleanRange(text);
    // Every prefix has hundreds of known suffixes: an empty list is not an answer.
    return body ? { ok: true, body } : { ok: false, code: 'bad_response' };
  } catch {
    return { ok: false, code: controller.signal.aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
}
