/**
 * Extension invariants (PLAN.md §4.3):
 *
 * - I3: a page receives one entry's values, at fill time, in the one frame
 *   that was chosen by origin; probing pages carries no secrets.
 * - I4: the fill target comes from chrome.tabs, never from a message.
 * - I5: no remote code, eval or web-reachable entry points; the extension
 *   CSP is exactly `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  chooseFrame,
  fillTab,
  readTab,
  tabLogins,
  type EngineApi,
  type FrameProbe,
  type TabsApi,
} from '../src/background/tabs';
import { parseEngineRequest, parseUiRequest } from '../src/shared/messages';
import { fillLoginFields, probeLoginFields, readLoginFields } from '../src/shared/page-functions';

const EXTENSION = resolve(import.meta.dirname, '..');
const manifest = JSON.parse(readFileSync(resolve(EXTENSION, 'manifest.json'), 'utf8')) as Record<
  string,
  unknown
>;

const SECRET = 'Hunter2-Example-비밀';

interface Call {
  target: { tabId: number; allFrames?: boolean; documentIds?: string[] };
  func: string;
  args: unknown[] | undefined;
}

function fakeTabs(urls: string[], frames: FrameProbe[]): TabsApi & { calls: Call[] } {
  const calls: Call[] = [];
  let reads = 0;
  return {
    calls,
    get: async (tabId) =>
      ({
        id: tabId,
        url: urls[Math.min(reads++, urls.length - 1)],
        title: 'Shop',
      }) as chrome.tabs.Tab,
    query: async () => [{ id: 7, url: urls[0], title: 'Shop' } as chrome.tabs.Tab],
    executeScript: async (injection) => {
      calls.push({
        target: injection.target,
        func: injection.func.name,
        args: injection.args as unknown[] | undefined,
      });
      if (injection.func.name === 'probeLoginFields') {
        return frames.map((frame) => ({
          frameId: frame.frameId,
          documentId: frame.documentId,
          result: frame.result,
        })) as never;
      }
      if (injection.func.name === 'readLoginFields') {
        return [
          {
            frameId: 0,
            result: { origin: 'https://shop.example.com', userName: 'me', password: 'typed' },
          },
        ] as never;
      }
      return [
        { frameId: 0, documentId: injection.target.documentIds?.[0], result: { filled: 2 } },
      ] as never;
    },
  };
}

function fakeEngine(
  match: (entryId: string, url: string) => boolean,
): EngineApi & { asked: [string, string][] } {
  const asked: [string, string][] = [];
  return {
    asked,
    logins: async () => [],
    fillValues: async (entryId, url) => {
      asked.push([entryId, url]);
      if (!match(entryId, url))
        throw Object.assign(new Error('not_matching'), { code: 'not_matching' });
      return { userName: 'user@example.com', password: SECRET };
    },
  };
}

const TOP: FrameProbe = {
  frameId: 0,
  documentId: 'doc-top',
  result: { origin: 'https://shop.example.com', passwordFields: 1, userFields: 1 },
};
const AD: FrameProbe = {
  frameId: 3,
  documentId: 'doc-ad',
  result: { origin: 'https://ads.example.net', passwordFields: 1, userFields: 1 },
};
const SAME_ORIGIN_CHILD: FrameProbe = {
  frameId: 5,
  documentId: 'doc-child',
  result: { origin: 'https://shop.example.com', passwordFields: 1, userFields: 1 },
};

describe('I3: one entry, one frame, at fill time', () => {
  it('never picks a frame of another origin', () => {
    expect(chooseFrame([AD], 'https://shop.example.com')).toBeNull();
    expect(chooseFrame([AD, TOP], 'https://shop.example.com')?.documentId).toBe('doc-top');
    const noTopFields = { ...TOP, result: { ...TOP.result!, passwordFields: 0, userFields: 0 } };
    expect(
      chooseFrame([noTopFields, AD, SAME_ORIGIN_CHILD], 'https://shop.example.com')?.documentId,
    ).toBe('doc-child');
  });

  it('probes without secrets, then injects the values into the chosen document only', async () => {
    const tabs = fakeTabs(['https://shop.example.com/login'], [TOP, AD]);
    const engine = fakeEngine(() => true);
    await fillTab(tabs, engine, 7, 'entry-1');
    expect(tabs.calls).toHaveLength(2);
    const [probe, fill] = tabs.calls;
    expect(probe).toEqual({
      target: { tabId: 7, allFrames: true },
      func: 'probeLoginFields',
      args: undefined,
    });
    expect(fill?.target).toEqual({ tabId: 7, documentIds: ['doc-top'] });
    expect(fill?.args).toEqual(['https://shop.example.com', 'user@example.com', SECRET, 'both']);
  });

  it('asks the engine for values only after a fillable frame was found', async () => {
    const tabs = fakeTabs(['https://shop.example.com/login'], [AD]);
    const engine = fakeEngine(() => true);
    await expect(fillTab(tabs, engine, 7, 'entry-1')).rejects.toMatchObject({ code: 'no_fields' });
    expect(engine.asked).toEqual([]);
    expect(JSON.stringify(tabs.calls)).not.toContain(SECRET);
  });

  it('stops when the tab navigated to another site before typing', async () => {
    const tabs = fakeTabs(['https://shop.example.com/login', 'https://evil.example.org/'], [TOP]);
    await expect(
      fillTab(
        tabs,
        fakeEngine(() => true),
        7,
        'entry-1',
      ),
    ).rejects.toMatchObject({
      code: 'page_changed',
    });
    expect(JSON.stringify(tabs.calls)).not.toContain(SECRET);
  });

  it('page functions are self-contained and the probe takes no arguments', () => {
    expect(probeLoginFields.length).toBe(0);
    expect(readLoginFields.length).toBe(0);
    expect(fillLoginFields.length).toBe(3);
    // The fill re-checks the frame origin before touching any field.
    expect(fillLoginFields.toString()).toMatch(/location\.origin\s*!==\s*expectedOrigin/);
  });
});

describe('I4: the target page comes from chrome.tabs', () => {
  it('fill requests carry a tab and an entry, never a URL', () => {
    const base = { to: 'background', kind: 'tab.fill', tabId: 7, entryId: 'entry-1' };
    expect(parseUiRequest(base)).toEqual({ kind: 'tab.fill', tabId: 7, entryId: 'entry-1' });
    expect(parseUiRequest({ ...base, url: 'https://evil.example.org/' })).toBeNull();
    expect(parseUiRequest({ ...base, origin: 'https://evil.example.org' })).toBeNull();
    expect(
      parseUiRequest({ to: 'background', kind: 'tab.logins', url: 'https://evil.example.org/' }),
    ).toBeNull();
  });

  it('matches against the URL chrome.tabs reports', async () => {
    const tabs = fakeTabs(['https://shop.example.com/login'], [TOP]);
    const engine = fakeEngine((_id, url) => url === 'https://shop.example.com/login');
    await fillTab(tabs, engine, 7, 'entry-1');
    expect(engine.asked).toEqual([['entry-1', 'https://shop.example.com/login']]);
  });

  it('refuses an entry that does not belong to the page', async () => {
    const tabs = fakeTabs(
      ['https://evil.example.org/login'],
      [{ ...TOP, result: { ...TOP.result!, origin: 'https://evil.example.org' } }],
    );
    const engine = fakeEngine((_id, url) => url.startsWith('https://shop.example.com'));
    await expect(fillTab(tabs, engine, 7, 'entry-1')).rejects.toThrow(/not_matching/);
    expect(tabs.calls.map((call) => call.func)).toEqual(['probeLoginFields']);
  });

  it('reads the page URL (as origin) from chrome.tabs when saving a typed login', async () => {
    const tabs = fakeTabs(['https://shop.example.com/login?next=/cart'], [TOP]);
    expect(await readTab(tabs, 7)).toEqual({
      url: 'https://shop.example.com',
      title: 'Shop',
      userName: 'me',
      password: 'typed',
    });
  });

  it('offers no logins on browser pages', async () => {
    const tabs = fakeTabs(['chrome://settings/passwords'], []);
    const result = await tabLogins(
      tabs,
      fakeEngine(() => true),
      7,
    );
    expect(result).toMatchObject({ origin: null, logins: [] });
  });

  it('key files travel as bounded base64 with the unlock or for one vault', () => {
    const unlock = {
      to: 'background',
      kind: 'vault.unlock',
      vaultId: 'a'.repeat(32),
      password: 'p',
    };
    expect(parseUiRequest(unlock)).not.toBeNull();
    expect(parseUiRequest({ ...unlock, keyFile: 'AAEC', rememberKeyFile: true })).toEqual({
      kind: 'vault.unlock',
      vaultId: 'a'.repeat(32),
      password: 'p',
      keyFile: 'AAEC',
      rememberKeyFile: true,
    });
    expect(parseUiRequest({ ...unlock, keyFile: 'not base64!' })).toBeNull();
    expect(parseUiRequest({ ...unlock, keyFile: '' })).toBeNull();
    expect(parseUiRequest({ ...unlock, keyFile: 'A'.repeat(14 * 1024 * 1024) })).toBeNull();
    expect(parseUiRequest({ ...unlock, rememberKeyFile: 'yes' })).toBeNull();
    expect(
      parseUiRequest({
        to: 'background',
        kind: 'vault.key_file_set',
        vaultId: 'x',
        keyFile: 'AAEC',
      }),
    ).toBeNull();
    expect(
      parseEngineRequest({
        to: 'offscreen',
        request: { op: 'unlock', vaultId: 'b'.repeat(32), password: 'p', keyFile: 'AAEC' },
      }),
    ).not.toBeNull();
    expect(
      parseEngineRequest({
        to: 'offscreen',
        request: { op: 'key_file_forget', vaultId: 'b'.repeat(32), extra: 1 },
      }),
    ).toBeNull();
  });

  it('drops malformed and unknown messages', () => {
    expect(parseUiRequest({ to: 'background', kind: 'eval', code: 'x' })).toBeNull();
    expect(parseUiRequest({ to: 'offscreen', kind: 'state' })).toBeNull();
    expect(
      parseUiRequest({ to: 'background', kind: 'entry.copy', entryId: 'e', field: 'Notes' }),
    ).toBeNull();
    expect(
      parseEngineRequest({ to: 'offscreen', request: { op: 'fill_values', entryId: 'e' } }),
    ).toBeNull();
    expect(parseEngineRequest({ to: 'offscreen', request: { op: 'export_all' } })).toBeNull();
    expect(
      parseEngineRequest({
        to: 'offscreen',
        request: { op: 'fill_values', entryId: 'e', url: 'https://x.example/' },
      }),
    ).toEqual({ op: 'fill_values', entryId: 'e', url: 'https://x.example/' });
  });
});

describe('I5: no remote code, no web entry points', () => {
  it('uses the strict extension CSP', () => {
    expect(manifest.content_security_policy).toEqual({
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    });
  });

  it('exposes nothing to web pages but the menu and banner pages (M4)', () => {
    expect(manifest).not.toHaveProperty('externally_connectable');
    // The content script is registered at run time, only with tier 2 access.
    expect(manifest).not.toHaveProperty('content_scripts');
    expect(manifest).not.toHaveProperty('host_permissions');
    // Pages may frame the login menu and the save banner, under a URL that
    // changes every session; nothing else of the extension is reachable.
    expect(manifest.web_accessible_resources).toEqual([
      {
        resources: ['menu.html', 'menu.js', 'banner.html', 'banner.js', 'chunks/*', 'assets/*'],
        matches: ['http://*/*', 'https://*/*'],
        use_dynamic_url: true,
      },
    ]);
  });

  it('asks only for the tier-1 permissions; hosts and the rest are optional', () => {
    expect(new Set(manifest.permissions as string[])).toEqual(
      new Set([
        'storage',
        'activeTab',
        'scripting',
        'alarms',
        'idle',
        'offscreen',
        'identity',
        'contextMenus',
        'clipboardWrite',
      ]),
    );
    expect(manifest.optional_host_permissions).toEqual(['http://*/*', 'https://*/*']);
    // M4: HTTP authentication and Chrome's password saving, asked when turned on.
    expect(manifest.optional_permissions).toEqual([
      'webRequest',
      'webRequestAuthProvider',
      'privacy',
    ]);
  });

  it('loads its pages only from bundled files', () => {
    for (const page of [
      'popup.html',
      'options.html',
      'offscreen.html',
      'menu.html',
      'banner.html',
      'httpauth.html',
    ]) {
      const html = readFileSync(resolve(EXTENSION, 'src', page), 'utf8');
      const sources = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
      expect(sources.length, page).toBeGreaterThan(0);
      for (const src of sources) expect(src, page).toMatch(/^\.\//);
      expect(html, page).not.toMatch(/<link[^>]+href="https?:/);
    }
  });

  it('checks the built bundle for dynamic code when the build exists', () => {
    // The build itself fails on eval / new Function / remote script URLs
    // (vite.config.ts); this asserts the check is wired up.
    const config = readFileSync(resolve(EXTENSION, 'vite.config.ts'), 'utf8');
    expect(config).toMatch(/FORBIDDEN_CODE/);
    expect(config).toMatch(/invariant I5/);
  });
});
