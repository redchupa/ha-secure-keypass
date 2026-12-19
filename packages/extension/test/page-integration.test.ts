/**
 * Page integration (M4): site rules, settings defaults (I10), the content
 * script and in-page messages (I3, I4), sender checks, sorting, badge counts
 * and the pending-save logic (two-step logins, update versus save).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LoginSummary } from '@haskp/core/vault';
import { countText } from '../src/background/badge';
import { menuHeightEstimate, parseMenuResize } from '../src/shared/menu-frame';
import { parseContentRequest, parsePageRequest } from '../src/shared/page-messages';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../src/shared/settings';
import {
  customFieldsKey,
  sanitizeCustomFields,
  sanitizeSitePreferences,
  siteBehaviour,
  siteMatch,
  sitePatternFor,
} from '../src/shared/site-rules';

// ------------------------------------------------------------- chrome fake

const session = new Map<string, unknown>();
const engineCalls: { op: string }[] = [];
let engineReplies: Record<string, (request: Record<string, unknown>) => unknown> = {};
let unlocked = true;
let settingsStore: Record<string, unknown> = {};

vi.mock('../src/background/engine-link', () => ({
  toEngine: async (request: Record<string, unknown> & { op: string }) => {
    engineCalls.push(request);
    const reply = engineReplies[request.op];
    if (!reply) throw new Error(`unexpected engine op ${request.op}`);
    return reply(request);
  },
  engineStatusIfRunning: async () => ({ unlocked }),
}));

vi.mock('../src/background/store', () => ({
  loadSettings: async () => sanitizeSettings(settingsStore),
  saveSettings: async (settings: unknown) => {
    settingsStore = settings as Record<string, unknown>;
  },
  loadAuth: async () => ({ server: 'https://ha.example.com' }),
}));

const sentToTabs: unknown[] = [];

beforeEach(() => {
  session.clear();
  engineCalls.length = 0;
  sentToTabs.length = 0;
  unlocked = true;
  settingsStore = { servers: ['https://ha.example.com'] };
  engineReplies = {};
  vi.stubGlobal('chrome', {
    runtime: { id: 'extension-id' },
    permissions: { contains: async () => true },
    tabs: {
      sendMessage: async (...args: unknown[]) => {
        sentToTabs.push(args);
        return { ok: true };
      },
    },
    storage: {
      session: {
        get: async (key: string) => (session.has(key) ? { [key]: session.get(key) } : {}),
        set: async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) session.set(key, value);
        },
        remove: async (key: string) => void session.delete(key),
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const login = (id: string, userName: string, extra: Partial<LoginSummary> = {}): LoginSummary => ({
  id,
  title: id,
  userName,
  url: 'https://shop.example.com/',
  groupName: '',
  priority: 100,
  insecure: false,
  hasTotp: false,
  ...extra,
});

// --------------------------------------------------------------- site rules

describe('site rules (KeePassXC-Browser siteMatch, sitePreferences)', () => {
  it('matches scheme, port when given, wildcards in host and path', () => {
    expect(siteMatch('https://example.com/*', 'https://example.com/login?x=1')).toBe(true);
    expect(siteMatch('https://example.com/*', 'http://example.com/login')).toBe(false);
    expect(siteMatch('https://example.com:8443/*', 'https://example.com/login')).toBe(false);
    expect(siteMatch('https://example.com/*', 'https://example.com:8443/login')).toBe(true);
    expect(siteMatch('https://*.example.com/*', 'https://example.com/')).toBe(true);
    expect(siteMatch('https://*.example.com/*', 'https://a.b.example.com/')).toBe(true);
    expect(siteMatch('https://*.example.com/*', 'https://example.org/')).toBe(false);
    // A dot is a dot: example.com does not match exampleXcom.
    expect(siteMatch('https://example.com/*', 'https://exampleXcom/')).toBe(false);
    expect(siteMatch('https://example.com/login', 'https://example.com/login')).toBe(true);
    expect(siteMatch('https://example.com/login', 'https://example.com/login/2')).toBe(false);
    expect(siteMatch('not a url', 'https://example.com/')).toBe(false);
  });

  it('takes the first matching rule, then the predefined lists', () => {
    const rules = sanitizeSitePreferences([
      { url: 'https://shop.example.com/*', ignore: 'full' },
      { url: 'https://*.example.com/*', ignore: 'normal', usernameOnly: true },
    ]);
    expect(siteBehaviour(rules, 'https://shop.example.com/a', true).ignore).toBe('full');
    expect(siteBehaviour(rules, 'https://mail.example.com/', true)).toMatchObject({
      ignore: 'normal',
      usernameOnly: true,
    });
    expect(siteBehaviour([], 'https://accounts.google.com/signin', true).usernameOnly).toBe(true);
    expect(siteBehaviour([], 'https://accounts.google.com/signin', false).usernameOnly).toBe(false);
    expect(siteBehaviour([], 'https://secure.chase.com/x', true).improvedFieldDetection).toBe(true);
    expect(sitePatternFor('https://shop.example.com:8443/login?x')).toBe(
      'https://shop.example.com:8443/*',
    );
  });

  it('drops invalid and duplicate rules and bad custom fields', () => {
    expect(
      sanitizeSitePreferences([
        { url: 'javascript:alert(1)' },
        { url: 'https://a.example.com/*', ignore: 'evil' },
        { url: 'https://a.example.com/*' },
        'x',
      ]),
    ).toEqual([
      {
        url: 'https://a.example.com/*',
        ignore: 'nothing',
        usernameOnly: false,
        improvedFieldDetection: false,
        allowIframes: false,
      },
    ]);
    expect(customFieldsKey('https://a.example.com/login?next=1#x')).toBe(
      'https://a.example.com/login',
    );
    expect(
      sanitizeCustomFields({
        'https://a.example.com/login': { username: '#u', password: '#p', totp: null, fields: [] },
        'https://a.example.com/login?x': { username: '#u' },
        'javascript:x': { username: '#u' },
        'https://b.example.com/': { username: '', password: null, totp: null, fields: [] },
      }),
    ).toEqual({
      'https://a.example.com/login': { username: '#u', password: '#p', totp: null, fields: [] },
    });
  });
});

describe('settings defaults (I10: nothing fills or submits on its own)', () => {
  it('keeps automatic filling, submitting and HTTP sending off by default', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({
      autoFillSingleEntry: false,
      autoFillSingleTotp: false,
      autoSubmit: false,
      autoFillAndSend: false,
      httpAuth: false,
      accessConfirmation: false,
      downloadFavicon: false,
      saveDomainOnly: true,
    });
    expect(
      sanitizeSettings({ autoSubmit: 'yes', bannerPosition: 'left', defaultGroup: '../x' }),
    ).toMatchObject({ autoSubmit: false, bannerPosition: 'top', defaultGroup: null });
  });
});

// ------------------------------------------------------------------ messages

describe('page messages (I3, I4)', () => {
  it('content scripts send counts-only requests of an exact shape, never URLs', () => {
    expect(parseContentRequest({ to: 'background', kind: 'cs.hello' })).toEqual({
      kind: 'cs.hello',
    });
    expect(
      parseContentRequest({ to: 'background', kind: 'cs.hello', url: 'https://x' }),
    ).toBeNull();
    expect(
      parseContentRequest({ to: 'background', kind: 'cs.menu', mode: 'login' }),
    ).not.toBeNull();
    expect(parseContentRequest({ to: 'background', kind: 'cs.menu', mode: 'steal' })).toBeNull();
    // A locked vault's field icon asks for the toolbar popup: nothing else.
    expect(parseContentRequest({ to: 'background', kind: 'cs.unlock' })).toEqual({
      kind: 'cs.unlock',
    });
    expect(parseContentRequest({ to: 'background', kind: 'cs.unlock', windowId: 1 })).toBeNull();
    expect(
      parseContentRequest({ to: 'background', kind: 'cs.submitted', userName: 'u', password: 'p' }),
    ).not.toBeNull();
    expect(
      parseContentRequest({
        to: 'background',
        kind: 'cs.submitted',
        userName: 'u',
        password: 'x'.repeat(5000),
      }),
    ).toBeNull();
    // No content script request can ask for logins or values.
    expect(parseContentRequest({ to: 'background', kind: 'menu.fill' })).toBeNull();
    expect(
      parseContentRequest({ to: 'background', kind: 'entry.reveal', entryId: 'e' }),
    ).toBeNull();
  });

  it('each in-page page may send only its own requests', () => {
    const token = '12345678-1234-1234-1234-123456789abc';
    const fill = {
      to: 'background',
      kind: 'menu.fill',
      token,
      entryId: 'e1',
      mode: 'both',
      confirmed: false,
      remember: false,
    };
    expect(parsePageRequest(fill, 'menu')).not.toBeNull();
    expect(parsePageRequest(fill, 'banner')).toBeNull();
    expect(parsePageRequest({ ...fill, token: 'guess' }, 'menu')).toBeNull();
    expect(
      parsePageRequest(
        { to: 'background', kind: 'banner.action', action: 'save', groupId: null },
        'banner',
      ),
    ).not.toBeNull();
    expect(
      parsePageRequest(
        { to: 'background', kind: 'banner.action', action: 'save', groupId: null },
        'menu',
      ),
    ).toBeNull();
  });
});

describe('menu frame size (M7 follow-up)', () => {
  const token = '12345678-1234-1234-1234-123456789abc';
  const frame = {
    tabId: 7,
    frameId: 0,
    documentId: 'doc',
    url: 'https://shop.example.com/login',
    origin: 'https://shop.example.com',
    topUrl: 'https://shop.example.com/login',
  };

  it('opens at the height of the list it will show, at most 300 px', () => {
    // 2 px border, 45 px header, 8 px padding, then 46 px a login or 44 px a message.
    expect(menuHeightEstimate('login', 'ready', 1)).toBe(101);
    expect(menuHeightEstimate('login', 'ready', 2)).toBe(147);
    expect(menuHeightEstimate('totp', 'ready', 5)).toBe(285);
    expect(menuHeightEstimate('login', 'ready', 6)).toBe(300);
    expect(menuHeightEstimate('login', 'ready', 0)).toBe(99);
    // Locked: the message and the "Unlock" button under it.
    expect(menuHeightEstimate('login', 'locked', 3)).toBe(143);
    expect(menuHeightEstimate('totp', 'locked', 0)).toBe(143);
    expect(menuHeightEstimate('generator', 'signed_out', 0)).toBe(99);
    expect(menuHeightEstimate('generator', 'ready', 0)).toBe(185);
  });

  it('takes heights of an exact shape and range only', () => {
    const resize = { kind: 'menu_resize', token, height: 147 };
    expect(parseMenuResize(resize)).toEqual(resize);
    for (const height of [63, 301, 147.5, '147', null, Number.NaN]) {
      expect(parseMenuResize({ ...resize, height }), String(height)).toBeNull();
    }
    expect(parseMenuResize({ ...resize, token: 'guess' })).toBeNull();
    expect(parseMenuResize({ ...resize, kind: 'menu_close' })).toBeNull();
    expect(parseMenuResize({ ...resize, origin: 'https://x' })).toBeNull();
    expect(parseMenuResize({ kind: 'menu_resize', token })).toBeNull();

    const request = { to: 'background', kind: 'menu.resize', token, height: 300 };
    expect(parsePageRequest(request, 'menu')).toEqual({ kind: 'menu.resize', token, height: 300 });
    expect(parsePageRequest(request, 'banner')).toBeNull();
    expect(parsePageRequest({ ...request, height: 5000 }, 'menu')).toBeNull();
  });

  it("passes the menu's height to the document that opened it, not to another tab", async () => {
    const { handleMenu, openMenu } = await import('../src/background/page-integration');
    const { token: opened } = await openMenu(frame, 'login');
    const chromeFake = globalThis.chrome as unknown as {
      tabs: { sendMessage: (...args: unknown[]) => Promise<unknown> };
    };
    chromeFake.tabs.sendMessage = async (...args: unknown[]) => {
      sentToTabs.push(args);
      return { height: 140 };
    };
    const reply = await handleMenu(
      { kind: 'menu.resize', token: opened, height: 147 },
      { tab: { id: 7 } as chrome.tabs.Tab },
    );
    expect(reply).toEqual({ height: 140 });
    expect(sentToTabs).toEqual([
      [7, { kind: 'menu_resize', token: opened, height: 147 }, { documentId: 'doc' }],
    ]);
    // Sizing the menu asks the engine nothing.
    expect(engineCalls).toHaveLength(0);
    // A document that answers anything else: the menu does not wait for a size.
    chromeFake.tabs.sendMessage = async () => ({ height: '140' });
    expect(
      await handleMenu(
        { kind: 'menu.resize', token: opened, height: 147 },
        { tab: { id: 7 } as chrome.tabs.Tab },
      ),
    ).toEqual({ height: null });
    // The menu session belongs to tab 7.
    await expect(
      handleMenu(
        { kind: 'menu.resize', token: opened, height: 147 },
        { tab: { id: 8 } as chrome.tabs.Tab },
      ),
    ).rejects.toThrow('menu_expired');
  });

  describe('clickjacking guard while the frame takes a new size', () => {
    const listeners = new Map<string, () => void>();
    let observe: ((entries: unknown[]) => void) | undefined;
    const show = (visible: boolean): void =>
      observe!([
        { isIntersecting: visible, isVisible: visible, intersectionRatio: visible ? 1 : 0 },
      ]);

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      class Entry {}
      Object.defineProperty(Entry.prototype, 'isVisible', { value: false });
      vi.stubGlobal('IntersectionObserverEntry', Entry);
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          constructor(callback: (entries: unknown[]) => void) {
            observe = callback;
          }
          observe(): void {}
          disconnect(): void {}
        },
      );
      vi.stubGlobal('addEventListener', (type: string, listener: () => void) => {
        listeners.set(type, listener);
      });
      vi.stubGlobal('removeEventListener', (type: string) => listeners.delete(type));
      vi.stubGlobal('innerWidth', 340);
      vi.stubGlobal('innerHeight', 147);
    });

    afterEach(() => {
      vi.useRealTimers();
      listeners.clear();
    });

    it('is unarmed, without a warning, until the new size has settled', async () => {
      const { ARM_DELAY_MS, RESIZE_SETTLE_MS, VisibilityGuard } =
        await import('../src/shared/page-ui');
      const states: boolean[] = [];
      const guard = new VisibilityGuard({} as Element, (armed) => states.push(armed), {
        resizes: true,
      });
      show(true);
      vi.advanceTimersByTime(ARM_DELAY_MS - 50);
      expect(guard.armed).toBe(false);
      vi.advanceTimersByTime(100);
      expect(guard.armed).toBe(true);

      // The menu asks for another height: unarmed from that moment on.
      const release = guard.hold();
      expect([guard.armed, guard.settling, states.at(-1)]).toEqual([false, true, false]);
      // The frame takes it (a resize event), then the menu lets go, once only.
      vi.advanceTimersByTime(50);
      listeners.get('resize')!();
      release();
      release();
      vi.advanceTimersByTime(RESIZE_SETTLE_MS - 50);
      expect([guard.armed, guard.settling]).toEqual([false, true]);
      vi.advanceTimersByTime(100);
      expect([guard.armed, guard.settling, states.at(-1)]).toEqual([true, false, true]);

      // Hidden or covered by the page: unarmed and not settling (the menu warns).
      show(false);
      expect([guard.armed, guard.settling]).toEqual([false, false]);
      guard.disconnect();
      expect(listeners.has('resize')).toBe(false);
    });

    it('stays unarmed while the frame has a size its resize event has not reported', async () => {
      const { ARM_DELAY_MS, RESIZE_SETTLE_MS, VisibilityGuard } =
        await import('../src/shared/page-ui');
      const states: boolean[] = [];
      const guard = new VisibilityGuard({} as Element, (armed) => states.push(armed), {
        resizes: true,
      });
      show(true);
      vi.advanceTimersByTime(ARM_DELAY_MS + 50);
      expect(guard.armed).toBe(true);

      // The frame has its new height before the reply to the menu comes back,
      // and its resize event runs a few frames later (a click in between was
      // refused once the event came: seen in CI).
      const release = guard.hold();
      vi.stubGlobal('innerHeight', 300);
      release();
      expect([guard.armed, guard.settling, states.at(-1)]).toEqual([false, true, false]);
      vi.advanceTimersByTime(RESIZE_SETTLE_MS * 2);
      expect([guard.armed, states.at(-1)]).toEqual([false, false]);
      // The event: the settle time starts there.
      listeners.get('resize')!();
      vi.advanceTimersByTime(RESIZE_SETTLE_MS - 50);
      expect([guard.armed, guard.settling]).toEqual([false, true]);
      vi.advanceTimersByTime(100);
      expect([guard.armed, guard.settling, states.at(-1)]).toEqual([true, false, true]);
      guard.disconnect();
    });

    it('ignores resize events unless told the frame changes size (banner)', async () => {
      const { ARM_DELAY_MS, VisibilityGuard } = await import('../src/shared/page-ui');
      const guard = new VisibilityGuard({} as Element, () => undefined);
      expect(listeners.has('resize')).toBe(false);
      show(true);
      vi.advanceTimersByTime(ARM_DELAY_MS + 50);
      expect([guard.armed, guard.settling]).toEqual([true, false]);
      guard.disconnect();
    });
  });
});

describe('senders', () => {
  it('content scripts are web page frames; menu and banner are our pages in a tab', async () => {
    const { frameOf, extensionPageOf } = await import('../src/background/page-integration');
    const frame = frameOf({
      id: 'extension-id',
      tab: { id: 4, url: 'https://shop.example.com/' } as chrome.tabs.Tab,
      frameId: 2,
      documentId: 'doc',
      url: 'https://login.example.net/sso',
    });
    expect(frame).toMatchObject({
      tabId: 4,
      frameId: 2,
      origin: 'https://login.example.net',
      topUrl: 'https://shop.example.com/',
    });
    expect(
      frameOf({
        id: 'other',
        tab: { id: 4 } as chrome.tabs.Tab,
        frameId: 0,
        documentId: 'd',
        url: 'https://a.example.com/',
      }),
    ).toBeNull();
    expect(
      frameOf({ id: 'extension-id', frameId: 0, documentId: 'd', url: 'https://a.example.com/' }),
    ).toBeNull();
    expect(
      extensionPageOf({
        id: 'extension-id',
        tab: { id: 4 } as chrome.tabs.Tab,
        url: 'chrome-extension://dynamic-id/menu.html#token',
      }),
    ).toBe('menu');
    expect(
      extensionPageOf({
        id: 'extension-id',
        tab: { id: 4 } as chrome.tabs.Tab,
        url: 'https://x/menu.html',
      }),
    ).toBeNull();
  });
});

describe('sorting and badge', () => {
  it('sorts like KeePassXC-Browser credentialSorting', async () => {
    const { sortLogins } = await import('../src/background/page-integration');
    const logins = [
      login('b', 'zed', { title: 'Beta', groupName: 'Work' }),
      login('a', 'amy', { title: 'Alpha', groupName: 'Home' }),
    ];
    const order = (sorting: string) =>
      sortLogins(logins, sanitizeSettings({ credentialSorting: sorting })).map((l) => l.id);
    expect(order('priority')).toEqual(['b', 'a']);
    expect(order('title')).toEqual(['a', 'b']);
    expect(order('username')).toEqual(['a', 'b']);
    expect(order('group_title')).toEqual(['a', 'b']);
  });

  it('shows counts up to 9+', () => {
    expect(countText(0)).toBe('');
    expect(countText(3)).toBe('3');
    expect(countText(12)).toBe('9+');
  });
});

// -------------------------------------------------------------- pending saves

describe('pending saves (save banner)', () => {
  const frame = {
    tabId: 7,
    frameId: 0,
    documentId: 'doc',
    url: 'https://shop.example.com/login?next=/x',
    origin: 'https://shop.example.com',
    topUrl: 'https://shop.example.com/login?next=/x',
  };

  it('offers to save a new login, keeps the address without query', async () => {
    const { contentSubmitted, handleBanner } = await import('../src/background/page-integration');
    engineReplies = { logins: () => [] };
    await contentSubmitted(frame, 'new@example.com', 'pw');
    expect(sentToTabs.at(-1)).toEqual([
      7,
      { kind: 'banner_show', position: 'top' },
      { frameId: 0 },
    ]);
    const data = await handleBanner({ kind: 'banner.data' }, { tab: { id: 7 } as chrome.tabs.Tab });
    expect(data).toMatchObject({
      kind: 'save',
      site: 'shop.example.com',
      userName: 'new@example.com',
    });
    expect(JSON.stringify(data)).not.toContain('pw');

    let added: Record<string, unknown> | undefined;
    engineReplies.add = (request) => {
      added = request;
      return { entryId: 'n' };
    };
    await handleBanner(
      { kind: 'banner.action', action: 'save', groupId: null },
      { tab: { id: 7 } as chrome.tabs.Tab },
    );
    expect(added?.fields).toMatchObject({
      title: 'shop.example.com',
      url: 'https://shop.example.com',
      userName: 'new@example.com',
      password: 'pw',
    });
    expect(session.size).toBe(0);
  });

  it('carries the username of a two-step login to its password page', async () => {
    const { contentSubmitted, handleBanner } = await import('../src/background/page-integration');
    engineReplies = {
      logins: () => [login('e1', 'me@example.com')],
      compare: () => ({ same: false }),
    };
    await contentSubmitted(frame, 'me@example.com', '');
    expect(sentToTabs).toHaveLength(0);
    await contentSubmitted({ ...frame, url: 'https://shop.example.com/password' }, '', 'new-pw');
    const data = await handleBanner({ kind: 'banner.data' }, { tab: { id: 7 } as chrome.tabs.Tab });
    expect(data).toMatchObject({ kind: 'update', userName: 'me@example.com' });
    let updated: Record<string, unknown> | undefined;
    engineReplies.update = (request) => {
      updated = request;
      return { entryId: 'e1' };
    };
    await handleBanner(
      { kind: 'banner.action', action: 'update', groupId: null },
      { tab: { id: 7 } as chrome.tabs.Tab },
    );
    expect(updated).toMatchObject({ entryId: 'e1', fields: { password: 'new-pw' } });
  });

  it('offers nothing when the password is unchanged; "never" adds a site rule', async () => {
    const { contentSubmitted, handleBanner } = await import('../src/background/page-integration');
    engineReplies = {
      logins: () => [login('e1', 'me@example.com')],
      compare: () => ({ same: true }),
    };
    await contentSubmitted(frame, 'me@example.com', 'same');
    expect(sentToTabs).toHaveLength(0);
    expect(session.size).toBe(0);

    engineReplies.compare = () => ({ same: false });
    await contentSubmitted(frame, 'me@example.com', 'other');
    await handleBanner(
      { kind: 'banner.action', action: 'never', groupId: null },
      { tab: { id: 7 } as chrome.tabs.Tab },
    );
    expect(sanitizeSettings(settingsStore).sitePreferences).toEqual([
      expect.objectContaining({ url: 'https://shop.example.com/*', ignore: 'normal' }),
    ]);
  });

  it('keeps nothing when saving is off or the site is ignored; drops stale entries', async () => {
    const { contentSubmitted } = await import('../src/background/page-integration');
    settingsStore = { ...settingsStore, showLoginNotifications: false };
    expect(await contentSubmitted(frame, 'u', 'p')).toEqual({ ok: false });
    settingsStore = {
      servers: ['https://ha.example.com'],
      sitePreferences: [{ url: 'https://shop.example.com/*', ignore: 'full' }],
    };
    expect(await contentSubmitted(frame, 'u', 'p')).toEqual({ ok: false });
    expect(session.size).toBe(0);

    settingsStore = { servers: ['https://ha.example.com'] };
    engineReplies = { logins: () => [] };
    vi.useFakeTimers({ now: Date.now() });
    try {
      await contentSubmitted(frame, 'u', 'p');
      vi.setSystemTime(Date.now() + 61_000);
      const { handleBanner } = await import('../src/background/page-integration');
      expect(
        await handleBanner({ kind: 'banner.data' }, { tab: { id: 7 } as chrome.tabs.Tab }),
      ).toMatchObject({ kind: 'none' });
    } finally {
      vi.useRealTimers();
    }
  });
});
