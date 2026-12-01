/** Kept apart from the matcher so the service worker does not load the suffix list. */

/** `scheme://host[:port]` of a page, or null for non-web pages. */
export function originOf(pageUrl: string): string | null {
  try {
    const url = new URL(pageUrl);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null;
  } catch {
    return null;
  }
}
