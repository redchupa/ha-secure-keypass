/*
 * Firefox build only (M10): runs before every extension page's own script.
 * The extension's code uses the promise-based `chrome.*` names of Chrome's
 * Manifest V3. Firefox gives promises under `browser.*` (its `chrome.*` takes
 * callbacks) and calls the toolbar button `browserAction` in Manifest V2.
 */
(() => {
  'use strict';
  const api = globalThis.browser;
  if (typeof api !== 'object' || api === null || !api.runtime) return;
  globalThis.chrome = new Proxy(api, {
    get(target, name) {
      if (name === 'action') return target.action ?? target.browserAction;
      return target[name];
    },
  });
})();
