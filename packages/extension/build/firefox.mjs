/**
 * The Firefox version of the extension (M10, user decision "Firefox만 MV2 +
 * 지속 배경 페이지"): the same code as the Chrome build, with a Manifest V2
 * manifest made from the Manifest V3 one.
 *
 * - Background: a persistent background page (`background.html`) that runs
 *   the background script and holds the vault engine in a frame of its own
 *   (`offscreen.html`), so the engine stays in memory as the offscreen
 *   document does in Chrome and talks to the background script the same way
 *   (runtime messages).
 * - `firefox-shim.js` runs before every page's own script: the code uses the
 *   promise-based `chrome.*` names of Chrome's Manifest V3, Firefox gives
 *   promises under `browser.*` and calls the toolbar button `browserAction`.
 * - No page integration (KeePassXC-Browser-style icons, login menu, save
 *   banner): Firefox has no IntersectionObserver v2, which the click-jacking
 *   guard of those frames relies on, so nothing is drawn in web pages. Filling
 *   goes through the toolbar popup, the context menu and the shortcuts; the
 *   shortcuts that only drive the page script are left out.
 * - The add-on id is fixed: the OAuth redirect address
 *   (`https://<hash of the id>.extensions.allizom.org/`) and so the client id
 *   Home Assistant sees come from it.
 */

/** The add-on id (a GUID, so it names no person or domain). Never change it. */
export const GECKO_ID = '{9128088d-06ef-4c75-900d-0e99bd7048ec}';

/**
 * Firefox 153: `documentIds` in `scripting.executeScript` targets and
 * `documentId` in its results (card and identity fills, M10).
 */
export const FIREFOX_MIN_VERSION = '153.0';

/**
 * The data Firefox lists at install as leaving the browser
 * (`data_collection_permissions`, which AMO requires of new add-ons). AMO
 * counts any data "handled outside of the add-on or the local browser", so
 * the user's own Home Assistant counts even though the vault reaches it
 * encrypted: the vault holds logins (authentication), identities (personal
 * information) and cards (payment information). Nothing goes to the
 * developer or anyone else; PRIVACY.md says the same.
 */
export const DATA_COLLECTION = {
  required: ['authenticationInfo', 'personallyIdentifyingInfo', 'financialAndPaymentInfo'],
};

/** The script that runs before every page's own script. */
export const SHIM_FILE = 'firefox-shim.js';

/** Shortcuts that only drive the page script (none in Firefox). */
export const PAGE_ONLY_COMMANDS = ['redetect-fields', 'choose-credential-fields'];

/** Permissions Firefox does not know (the offscreen document, Chrome's auth provider). */
const CHROME_ONLY = new Set(['offscreen', 'webRequestAuthProvider']);
/** Optional permissions left out: HTTP authentication is not in the Firefox build. */
const NOT_OFFERED = new Set(['webRequest', 'webRequestAuthProvider']);

/**
 * The Manifest V2 manifest for Firefox, made from the Manifest V3 manifest
 * (after any test-build changes to it).
 */
export function firefoxManifest(mv3) {
  const {
    manifest_version: _version,
    minimum_chrome_version: _minimumChrome,
    key: _key,
    background: _background,
    web_accessible_resources: _resources,
    action,
    content_security_policy: csp,
    permissions = [],
    host_permissions: hosts = [],
    optional_permissions: optional = [],
    optional_host_permissions: optionalHosts = [],
    commands = {},
    ...rest
  } = mv3;
  return {
    manifest_version: 2,
    ...rest,
    browser_specific_settings: {
      gecko: {
        id: GECKO_ID,
        strict_min_version: FIREFOX_MIN_VERSION,
        data_collection_permissions: DATA_COLLECTION,
      },
    },
    // Manifest V2 keeps host permissions with the others.
    permissions: [...permissions.filter((name) => !CHROME_ONLY.has(name)), ...hosts],
    optional_permissions: [...optionalHosts, ...optional.filter((name) => !NOT_OFFERED.has(name))],
    background: { page: 'background.html', persistent: true },
    browser_action: { ...action },
    content_security_policy: csp.extension_pages,
    commands: Object.fromEntries(
      Object.entries(commands).filter(([name]) => !PAGE_ONLY_COMMANDS.includes(name)),
    ),
  };
}

/** The background page: the shim, the background script, the engine's frame. */
export function backgroundPage() {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>HA Secure KeyPass</title>
    <script src="${SHIM_FILE}"></script>
    <script type="module" src="background.js"></script>
  </head>
  <body>
    <iframe src="offscreen.html" title="engine"></iframe>
  </body>
</html>
`;
}

/** An extension page with the shim loaded before anything else in it. */
export function withShim(html) {
  if (html.includes(`src="${SHIM_FILE}"`)) return html;
  const head = html.match(/<head[^>]*>/i);
  if (!head) throw new Error('extension page without <head>');
  const at = head.index + head[0].length;
  return `${html.slice(0, at)}\n    <script src="${SHIM_FILE}"></script>${html.slice(at)}`;
}
