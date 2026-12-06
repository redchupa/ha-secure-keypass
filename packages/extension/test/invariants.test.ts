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
  fillTabItem,
  isSecureOrigin,
  readTab,
  tabLogins,
  type EngineApi,
  type FrameProbe,
  type TabsApi,
} from '../src/background/tabs';
import { parseEngineRequest, parseUiRequest } from '../src/shared/messages';
import {
  fillLoginFields,
  itemFields,
  probeLoginFields,
  readLoginFields,
  type ItemFieldsResult,
} from '../src/shared/page-functions';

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

// ------------------------------------------------------------ M10 items

const CARD_NUMBER = '4111111111111111';

interface ItemFrameStub {
  frameId: number;
  documentId: string;
  result: ItemFieldsResult;
}

const itemFrame = (
  frameId: number,
  origin: string,
  tokens: string[],
  secure = origin.startsWith('https:'),
): ItemFrameStub => ({
  frameId,
  documentId: `doc-${frameId}`,
  result: { origin, secure, tokens, filled: 0 },
});

/** Tabs whose item probe reports these frames; every fill fills one field per value sent. */
function itemTabs(urls: string[], frames: ItemFrameStub[]): TabsApi & { calls: Call[] } {
  const calls: Call[] = [];
  let reads = 0;
  return {
    calls,
    get: async (tabId) =>
      ({ id: tabId, url: urls[Math.min(reads++, urls.length - 1)] }) as chrome.tabs.Tab,
    query: async () => [{ id: 7, url: urls[0] } as chrome.tabs.Tab],
    executeScript: async (injection) => {
      const args = injection.args as unknown[] | undefined;
      calls.push({ target: injection.target, func: injection.func.name, args });
      if (args?.[0] === 'probe') return frames as never;
      const values = (args?.[2] ?? {}) as Record<string, string>;
      return [
        {
          frameId: 0,
          documentId: injection.target.documentIds?.[0],
          result: { filled: Object.keys(values).length },
        },
      ] as never;
    },
  };
}

function itemEngine(type: 'card' | 'identity' | 'login'): EngineApi & { asked: string[][] } {
  const asked: string[][] = [];
  const all: Record<string, string> = {
    'cc-name': 'Test User',
    'cc-number': CARD_NUMBER,
    'cc-exp-month': '09',
    'cc-exp-year': '2031',
    'cc-csc': '123',
    'given-name': 'Jane',
    'family-name': 'Doe',
    email: 'user@example.com',
  };
  return {
    asked,
    logins: async () => [],
    fillValues: async () => ({ userName: '', password: '' }),
    itemValues: async (_entryId, tokens) => {
      asked.push([...tokens]);
      const values: Record<string, string> = {};
      for (const token of tokens) if (all[token]) values[token] = all[token]!;
      return { type, values };
    },
  };
}

const sentValues = (calls: Call[]) =>
  calls.filter((call) => call.args?.[0] === 'fill').map((call) => call.args?.[2]);

describe('I3 for cards and identities (M10)', () => {
  const SHOP = 'https://shop.example.com';
  const PAY = 'https://pay.example.net';

  it('the probe carries no values; values are asked for only after the frames are known', async () => {
    const tabs = itemTabs([`${SHOP}/checkout`], [itemFrame(0, SHOP, ['cc-number', 'cc-exp'])]);
    const engine = itemEngine('card');
    expect(await fillTabItem(tabs, engine, 7, 'card-1')).toEqual({ filled: 3 });
    const [probe, fill] = tabs.calls;
    expect(probe).toEqual({
      target: { tabId: 7, allFrames: true },
      func: 'itemFields',
      args: ['probe', '', {}],
    });
    // First the type only, then exactly the stored tokens the page's fields need.
    expect(engine.asked).toEqual([[], ['cc-number', 'cc-exp-month', 'cc-exp-year']]);
    expect(fill?.target).toEqual({ tabId: 7, documentIds: ['doc-0'] });
    expect(fill?.args).toEqual([
      'fill',
      SHOP,
      { 'cc-number': CARD_NUMBER, 'cc-exp-month': '09', 'cc-exp-year': '2031' },
    ]);
  });

  it('tells the popup which kinds of item the page has fields for, with no values', async () => {
    const tabs = itemTabs(
      [`${SHOP}/checkout`],
      [itemFrame(0, SHOP, ['email', 'name']), itemFrame(4, PAY, ['cc-number'])],
    );
    const engine = itemEngine('card');
    expect(await tabLogins(tabs, engine, 7)).toMatchObject({
      origin: SHOP,
      forms: { card: true, identity: true },
    });
    expect(engine.asked).toEqual([]);
    expect(tabs.calls.map((call) => call.args)).toEqual([['probe', '', {}]]);
    // A page the extension cannot reach offers no items, and the logins still load.
    const blocked: TabsApi = {
      ...itemTabs([`${SHOP}/checkout`], []),
      executeScript: async () => {
        throw new Error('Cannot access contents of the page');
      },
    };
    expect(await tabLogins(blocked, engine, 7)).toMatchObject({
      origin: SHOP,
      logins: [],
      forms: { card: false, identity: false },
    });
  });

  it('asks before other sites’ frames, and then gives each frame only its own fields', async () => {
    const frames = [
      itemFrame(0, SHOP, ['cc-name', 'email', 'given-name']),
      itemFrame(4, PAY, ['cc-number', 'cc-csc']),
      itemFrame(6, 'https://ads.example.org', ['email']),
    ];
    const tabs = itemTabs([`${SHOP}/checkout`], frames);
    const engine = itemEngine('card');
    // The ad frame has no card fields: it is neither asked about nor filled.
    expect(await fillTabItem(tabs, engine, 7, 'card-1')).toEqual({ confirm: [PAY] });
    expect(engine.asked).toEqual([[]]);
    expect(JSON.stringify(tabs.calls)).not.toContain(CARD_NUMBER);

    const allowed = itemTabs([`${SHOP}/checkout`], frames);
    expect(await fillTabItem(allowed, engine, 7, 'card-1', [PAY])).toEqual({ filled: 3 });
    const fills = allowed.calls.filter((call) => call.args?.[0] === 'fill');
    expect(fills.map((call) => call.target.documentIds)).toEqual([['doc-0'], ['doc-4']]);
    expect(sentValues(allowed.calls)).toEqual([
      { 'cc-name': 'Test User' },
      { 'cc-number': CARD_NUMBER, 'cc-csc': '123' },
    ]);
    // Allowing a site the page does not show changes nothing.
    const other = itemTabs([`${SHOP}/checkout`], frames);
    expect(await fillTabItem(other, engine, 7, 'card-1', ['https://evil.example.org'])).toEqual({
      confirm: [PAY],
    });
  });

  it('an identity goes to its own fields; card fields get nothing', async () => {
    const tabs = itemTabs(
      [`${SHOP}/checkout`],
      [itemFrame(0, SHOP, ['name', 'email', 'cc-number'])],
    );
    const engine = itemEngine('identity');
    await fillTabItem(tabs, engine, 7, 'me-1');
    expect(engine.asked).toEqual([[], ['given-name', 'additional-name', 'family-name', 'email']]);
    expect(sentValues(tabs.calls)).toEqual([
      { 'given-name': 'Jane', 'family-name': 'Doe', email: 'user@example.com' },
    ]);
  });

  it('a frame with no site of its own (sandboxed, data:) is never offered, asked about or filled', async () => {
    const frames = [itemFrame(0, SHOP, ['email']), itemFrame(5, 'null', ['given-name'], true)];
    const tabs = itemTabs([`${SHOP}/checkout`], frames);
    const engine = itemEngine('identity');
    expect(await fillTabItem(tabs, engine, 7, 'me-1', ['null'])).toEqual({ filled: 1 });
    expect(engine.asked).toEqual([[], ['email']]);
    expect(sentValues(tabs.calls)).toEqual([{ email: 'user@example.com' }]);
    // Alone, such a frame offers nothing to the popup and takes nothing.
    const only = itemTabs([`${SHOP}/checkout`], [itemFrame(5, 'null', ['email'], true)]);
    expect(await tabLogins(only, engine, 7)).toMatchObject({
      forms: { card: false, identity: false },
    });
    await expect(fillTabItem(only, engine, 7, 'me-1', ['null'])).rejects.toMatchObject({
      code: 'no_fields',
    });
    expect(sentValues(only.calls)).toEqual([]);
  });

  it('card values go only to secure pages and frames', async () => {
    const http = itemTabs(
      ['http://shop.example.com/checkout'],
      [itemFrame(0, 'http://shop.example.com', ['cc-number'])],
    );
    const engine = itemEngine('card');
    await expect(fillTabItem(http, engine, 7, 'card-1')).rejects.toMatchObject({
      code: 'card_insecure',
    });
    expect(sentValues(http.calls)).toEqual([]);
    // A frame that is not a secure context (its own scheme or a parent) gets nothing either.
    const mixed = itemTabs(
      [`${SHOP}/checkout`],
      [itemFrame(0, SHOP, ['cc-name']), itemFrame(3, PAY, ['cc-number'], false)],
    );
    expect(await fillTabItem(mixed, engine, 7, 'card-1')).toEqual({ filled: 1 });
    expect(sentValues(mixed.calls)).toEqual([{ 'cc-name': 'Test User' }]);
    // Identities still fill on plain http pages, like browsers' own address autofill.
    const address = itemTabs(
      ['http://shop.example.com/checkout'],
      [itemFrame(0, 'http://shop.example.com', ['email'], false)],
    );
    expect(await fillTabItem(address, itemEngine('identity'), 7, 'me-1')).toEqual({ filled: 1 });
    expect(isSecureOrigin('https://shop.example.com')).toBe(true);
    expect(isSecureOrigin('http://localhost:8123')).toBe(true);
    expect(isSecureOrigin('http://127.0.0.1:8080')).toBe(true);
    expect(isSecureOrigin('http://[::1]:8080')).toBe(true);
    expect(isSecureOrigin('http://shop.example.com')).toBe(false);
    expect(isSecureOrigin('http://localhost.example.com')).toBe(false);
  });

  it('stops when the tab navigated meanwhile, and refuses logins and pages without fields', async () => {
    const moved = itemTabs(
      [`${SHOP}/checkout`, 'https://evil.example.org/'],
      [itemFrame(0, SHOP, ['cc-number'])],
    );
    await expect(fillTabItem(moved, itemEngine('card'), 7, 'card-1')).rejects.toMatchObject({
      code: 'page_changed',
    });
    expect(sentValues(moved.calls)).toEqual([]);
    const login = itemTabs([`${SHOP}/checkout`], [itemFrame(0, SHOP, ['cc-number'])]);
    await expect(fillTabItem(login, itemEngine('login'), 7, 'shop-1')).rejects.toMatchObject({
      code: 'not_fillable',
    });
    expect(login.calls).toEqual([]);
    const none = itemTabs([`${SHOP}/checkout`], [itemFrame(0, SHOP, ['email'])]);
    await expect(fillTabItem(none, itemEngine('card'), 7, 'card-1')).rejects.toMatchObject({
      code: 'no_fields',
    });
  });

  it('the page function is self-contained and checks the frame origin before filling', () => {
    expect(itemFields.length).toBe(3);
    expect(itemFields.toString()).toMatch(/location\.origin\s*!==\s*expectedOrigin/);
    expect(itemFields.toString()).not.toMatch(/\bimport\b|\brequire\(/);
  });

  it('fill requests name a tab, an entry and allowed page origins only', () => {
    const base = { to: 'background', kind: 'tab.fill_item', tabId: 7, entryId: 'card-1' };
    expect(parseUiRequest(base)).toEqual({ kind: 'tab.fill_item', tabId: 7, entryId: 'card-1' });
    expect(parseUiRequest({ ...base, allow: [PAY] })).not.toBeNull();
    for (const allow of [
      [],
      ['javascript:alert(1)'],
      [`${PAY}/path`],
      ['*'],
      'x',
      Array(21).fill(PAY),
    ]) {
      expect(parseUiRequest({ ...base, allow }), JSON.stringify(allow)).toBeNull();
    }
    expect(parseUiRequest({ ...base, url: SHOP })).toBeNull();
    expect(parseUiRequest({ ...base, values: { 'cc-number': CARD_NUMBER } })).toBeNull();
    const ask = { to: 'offscreen', request: { op: 'item_values', entryId: 'card-1', tokens: [] } };
    expect(parseEngineRequest(ask)).not.toBeNull();
    expect(
      parseEngineRequest({
        ...ask,
        request: { ...ask.request, tokens: ['cc-number', 'password'] },
      }),
    ).toBeNull();
    expect(
      parseUiRequest({ to: 'background', kind: 'entry.reveal_field', entryId: 'e', field: '../x' }),
    ).toBeNull();
    expect(
      parseUiRequest({ to: 'background', kind: 'entry.search', query: '', type: 'bank' }),
    ).toBeNull();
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
