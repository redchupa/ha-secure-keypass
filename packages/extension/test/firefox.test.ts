/**
 * The Firefox build (M10, user decision "Firefox만 MV2 + 지속 배경 페이지"):
 * the Manifest V2 manifest made from the Manifest V3 one, the background page,
 * the shim that gives the code its `chrome.*` names, and the two things that
 * differ from Chrome at run time (host patterns, the OAuth client id).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  backgroundPage,
  FIREFOX_MIN_VERSION,
  firefoxManifest,
  GECKO_ID,
  PAGE_ONLY_COMMANDS,
  SHIM_FILE,
  withShim,
} from '../build/firefox.mjs';
import { clientIdFor, clientIdForRedirect, hostPermissionFor } from '../src/shared/oauth';
import { defaultDeviceName } from '../src/shared/settings';

const EXTENSION = resolve(import.meta.dirname, '..');
const source = JSON.parse(readFileSync(resolve(EXTENSION, 'manifest.json'), 'utf8')) as Record<
  string,
  any
>;
const STRICT_CSP = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'";

describe('Firefox manifest (Manifest V2)', () => {
  const built = firefoxManifest(source) as Record<string, any>;

  it('keeps the strict extension CSP of I5 and exposes nothing to web pages', () => {
    expect(built.manifest_version).toBe(2);
    expect(built.content_security_policy).toBe(STRICT_CSP);
    expect(built).not.toHaveProperty('web_accessible_resources');
    expect(built).not.toHaveProperty('externally_connectable');
    expect(built).not.toHaveProperty('content_scripts');
  });

  it('drops what only Chrome knows and leaves the source untouched', () => {
    for (const key of [
      'minimum_chrome_version',
      'key',
      'action',
      'host_permissions',
      'optional_host_permissions',
    ]) {
      expect(built, key).not.toHaveProperty(key);
    }
    expect(built.permissions).not.toContain('offscreen');
    expect(source.manifest_version).toBe(3);
    expect(source.permissions).toContain('offscreen');
  });

  it('asks for the same permissions, hosts optional, no HTTP authentication', () => {
    expect(new Set(built.permissions)).toEqual(
      new Set((source.permissions as string[]).filter((name) => name !== 'offscreen')),
    );
    expect(built.optional_permissions).toEqual(['http://*/*', 'https://*/*', 'privacy']);
  });

  it('moves a test build’s host permissions into permissions', () => {
    const test = firefoxManifest({ ...source, host_permissions: ['http://127.0.0.1/*'] }) as Record<
      string,
      any
    >;
    expect(test.permissions).toContain('http://127.0.0.1/*');
    expect(test).not.toHaveProperty('host_permissions');
  });

  it('runs a persistent background page and names the add-on with a GUID', () => {
    expect(built.background).toEqual({ page: 'background.html', persistent: true });
    expect(built.browser_action).toEqual(source.action);
    expect(built.browser_specific_settings).toEqual({
      gecko: {
        id: GECKO_ID,
        strict_min_version: FIREFOX_MIN_VERSION,
        // The vault goes to the user's own Home Assistant (encrypted): AMO
        // counts that, so the install prompt names what the vault can hold.
        data_collection_permissions: {
          required: ['authenticationInfo', 'personallyIdentifyingInfo', 'financialAndPaymentInfo'],
        },
      },
    });
    expect(GECKO_ID).toMatch(/^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/);
    expect(FIREFOX_MIN_VERSION).toBe('153.0');
  });

  it('keeps every shortcut but the two that only drive the page script', () => {
    expect(Object.keys(built.commands).sort()).toEqual(
      Object.keys(source.commands)
        .filter((name) => !PAGE_ONLY_COMMANDS.includes(name))
        .sort(),
    );
    expect(PAGE_ONLY_COMMANDS).toEqual(['redetect-fields', 'choose-credential-fields']);
  });
});

describe('Firefox pages', () => {
  it('loads the shim first, then the background script, and holds the engine in a frame', () => {
    const html = backgroundPage();
    const sources = [...html.matchAll(/<script([^>]*)>/g)].map((m) => m[1]);
    expect(sources).toEqual([` src="${SHIM_FILE}"`, ' type="module" src="background.js"']);
    expect(html).toContain('<iframe src="offscreen.html"');
    expect(html).not.toMatch(/<script>[^<]/);
  });

  it('puts the shim at the top of every page, once', () => {
    const page =
      '<!doctype html>\n<html>\n  <head>\n    <script type="module" src="./popup.js"></script>';
    const shimmed = withShim(page);
    expect(shimmed.indexOf(SHIM_FILE)).toBeLessThan(shimmed.indexOf('popup.js'));
    expect(withShim(shimmed)).toBe(shimmed);
    expect(() => withShim('<p>no head</p>')).toThrow(/without <head>/);
  });

  it('the shim names Firefox’s promise API as chrome, with action for browserAction', () => {
    const shim = readFileSync(resolve(EXTENSION, 'build', SHIM_FILE), 'utf8');
    const browserAction = { setBadgeText: () => undefined };
    const firefox: Record<string, any> = {
      browser: { runtime: { id: 'x' }, browserAction, storage: {} },
    };
    firefox.globalThis = firefox;
    runInNewContext(shim, firefox);
    expect(firefox.chrome.runtime).toBe(firefox.browser.runtime);
    expect(firefox.chrome.action).toBe(browserAction);
    expect(firefox.chrome.storage).toBe(firefox.browser.storage);

    // In Chrome (no `browser`) the shim changes nothing.
    const chrome: Record<string, any> = { chrome: { runtime: {} } };
    chrome.globalThis = chrome;
    const before = chrome.chrome;
    runInNewContext(shim, chrome);
    expect(chrome.chrome).toBe(before);
  });
});

describe('what differs at run time', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks Firefox for a host without its port (match patterns take none)', () => {
    expect(hostPermissionFor('http://ha.example:8123', false)).toBe('http://ha.example:8123/*');
    expect(hostPermissionFor('http://ha.example:8123', true)).toBe('http://ha.example/*');
    expect(hostPermissionFor('https://ha.example.com', true)).toBe('https://ha.example.com/*');
    expect(hostPermissionFor('https://ha.example.com', false)).toBe('https://ha.example.com/*');
    // Unit tests run the Chrome code path.
    expect(hostPermissionFor('http://ha.example:8123')).toBe('http://ha.example:8123/*');
  });

  it('takes the client id from the browser’s redirect address', () => {
    const id = 'onfkapiodcjnciimcdbocncnjpalhgbb';
    expect(clientIdForRedirect(`https://${id}.chromiumapp.org/cb`)).toBe(clientIdFor(id));
    expect(
      clientIdForRedirect(
        'https://0123456789abcdef0123456789abcdef01234567.extensions.allizom.org/cb',
      ),
    ).toBe('https://0123456789abcdef0123456789abcdef01234567.extensions.allizom.org/');
    expect(() => clientIdForRedirect('http://x.example/cb')).toThrow(/https/);
  });

  it('names a Firefox browser Firefox', () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:153.0) Gecko/20100101 Firefox/153.0',
    });
    expect(defaultDeviceName()).toBe('Firefox · Linux');
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/158.0',
      userAgentData: {
        brands: [{ brand: 'Not.A/Brand' }, { brand: 'Chromium' }, { brand: 'Microsoft Edge' }],
        platform: 'Windows',
      },
    });
    expect(defaultDeviceName()).toBe('Microsoft Edge · Windows');
  });
});
