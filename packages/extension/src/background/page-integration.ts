/**
 * Page integration in the service worker (M4, PLAN.md §4.8 "2단계 기능").
 *
 * - Tier 2: with host access to every site the content script is registered
 *   for all frames; without it nothing runs in pages (tier 1, M2).
 * - Content scripts get counts and settings (`cs.hello`), never logins. The
 *   page URL, origin, tab and document always come from `sender` (I4).
 * - The login menu is an extension page; a menu session (random token) ties
 *   it to the frame that opened it. One entry's values go to that one
 *   document (I3) after the engine checked the entry against the frame URL.
 * - Sent forms wait in `chrome.storage.session` (memory only, trusted
 *   contexts) for the save banner: 60 seconds or 3 page loads in the tab.
 */
import { displayHost } from '@haskp/core/urlmatch/idn';
import { originOf } from '@haskp/core/urlmatch/origin';
import { t } from '../shared/i18n';
import { ExtensionError, type GroupChoice, type LoginSummary } from '../shared/messages';
import type {
  BannerData,
  ContentCommand,
  ContentConfig,
  ContentRequest,
  IntegrationState,
  MenuData,
  MenuLogin,
  MenuMode,
  PageRequest,
} from '../shared/page-messages';
import type { ExtensionSettings } from '../shared/settings';
import {
  customFieldsKey,
  siteBehaviour,
  sitePatternFor,
  type CustomFields,
  type SiteBehaviour,
} from '../shared/site-rules';
import { engineStatusIfRunning, toEngine } from './engine-link';
import { faviconPng } from './favicon';
import { loadAuth, loadSettings, saveSettings } from './store';

/** "Every site" for tier 2 (test builds use their test hosts). */
export const PAGE_HOSTS: string[] = __HASKP_PAGE_HOSTS__;
const SCRIPT_ID = 'haskp-page';
const PENDING_TTL_MS = 60_000;
const REDIRECT_ALLOWANCE = 3;
const MENU_TTL_MS = 10 * 60_000;
const MAX_MENUS = 20;

// ------------------------------------------------------------------ tier 2

export async function pagesEnabled(): Promise<boolean> {
  // Firefox (M10): no page integration (no IntersectionObserver v2 for the
  // click-jacking guard of the page frames, build/firefox.mjs).
  if (__HASKP_FIREFOX__) return false;
  try {
    return await chrome.permissions.contains({ origins: PAGE_HOSTS });
  } catch {
    return false;
  }
}

/** Registers the content script when tier 2 is on, removes it otherwise. */
export async function syncContentScripts(): Promise<void> {
  const enabled = await pagesEnabled();
  const existing = await chrome.scripting
    .getRegisteredContentScripts({ ids: [SCRIPT_ID] })
    .catch(() => []);
  if (!enabled) {
    if (existing.length > 0) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
    return;
  }
  if (existing.length > 0) return;
  await chrome.scripting.registerContentScripts([
    {
      id: SCRIPT_ID,
      js: ['content.js'],
      matches: PAGE_HOSTS,
      allFrames: true,
      matchOriginAsFallback: true,
      runAt: 'document_idle',
      persistAcrossSessions: true,
    },
  ]);
  // Pages already open get it now (it guards against running twice).
  const tabs = await chrome.tabs.query({}).catch(() => []);
  await Promise.all(
    tabs
      .filter((tab) => tab.id !== undefined && /^https?:/.test(tab.url ?? ''))
      .map((tab) =>
        chrome.scripting
          .executeScript({ target: { tabId: tab.id!, allFrames: true }, files: ['content.js'] })
          .catch(() => undefined),
      ),
  );
}

/** Asks every page script to fetch its state again (lock, unlock, settings). */
export async function broadcastRefresh(): Promise<void> {
  if (!(await pagesEnabled())) return;
  const tabs = await chrome.tabs.query({}).catch(() => []);
  const command: ContentCommand = { kind: 'refresh' };
  await Promise.all(
    tabs
      .filter((tab) => tab.id !== undefined)
      .map((tab) => chrome.tabs.sendMessage(tab.id!, command).catch(() => undefined)),
  );
}

// ----------------------------------------------------------------- senders

export interface FrameSender {
  tabId: number;
  frameId: number;
  documentId: string;
  /** The frame's address, from Chrome (I4). */
  url: string;
  origin: string;
  /** The tab's page address (undefined when Chrome does not tell us). */
  topUrl: string | undefined;
}

/** A content script in a web page, as Chrome describes it, else null. */
export function frameOf(sender: chrome.runtime.MessageSender): FrameSender | null {
  const tabId = sender.tab?.id;
  if (sender.id !== chrome.runtime.id || tabId === undefined || tabId < 0) return null;
  if (typeof sender.frameId !== 'number' || typeof sender.documentId !== 'string') return null;
  const url = sender.url ?? '';
  const origin = originOf(url);
  if (!origin) return null;
  return {
    tabId,
    frameId: sender.frameId,
    documentId: sender.documentId,
    url,
    origin,
    topUrl: sender.frameId === 0 ? url : sender.tab?.url,
  };
}

/** Where the menu, banner and HTTP authentication pages live (any session URL). */
export function extensionPageOf(
  sender: chrome.runtime.MessageSender,
): 'menu' | 'banner' | 'auth' | null {
  if (sender.id !== chrome.runtime.id || !sender.url) return null;
  let url: URL;
  try {
    url = new URL(sender.url);
  } catch {
    return null;
  }
  if (url.protocol !== 'chrome-extension:') return null;
  if (url.pathname === '/menu.html' && sender.tab?.id !== undefined) return 'menu';
  if (url.pathname === '/banner.html' && sender.tab?.id !== undefined) return 'banner';
  if (url.pathname === '/httpauth.html') return 'auth';
  return null;
}

// ------------------------------------------------------------------- state

async function integrationState(settings: ExtensionSettings): Promise<IntegrationState> {
  if (settings.servers.length === 0 || !(await loadAuth())) return 'signed_out';
  return (await engineStatusIfRunning().catch(() => null))?.unlocked ? 'ready' : 'locked';
}

function siteFor(settings: ExtensionSettings, frame: FrameSender): SiteBehaviour {
  return siteBehaviour(
    settings.sitePreferences,
    frame.topUrl ?? frame.url,
    settings.usePredefinedSites,
  );
}

/** Site name shown in the menu and banner (an IDN in Unicode only when safe). */
function hostOf(url: string): string {
  try {
    return displayHost(new URL(url).host);
  } catch {
    return url;
  }
}

/** The page is a frame of another origin than the tab's page. */
function crossOriginOf(frame: FrameSender): { frame: string; top: string } | null {
  if (frame.frameId === 0) return null;
  const top = frame.topUrl ? originOf(frame.topUrl) : null;
  return top === frame.origin ? null : { frame: frame.origin, top: top ?? '?' };
}

async function loginsFor(url: string): Promise<LoginSummary[]> {
  return toEngine<LoginSummary[]>({ op: 'logins', url });
}

function labels(): ContentConfig['labels'] {
  return {
    login: t('ext.page.icon_login'),
    totp: t('ext.page.icon_totp'),
    generator: t('ext.page.icon_generator'),
    menu: t('ext.page.menu_title'),
    banner: t('ext.page.banner_title'),
    chooser: {
      username: t('ext.page.choose_username'),
      password: t('ext.page.choose_password'),
      totp: t('ext.page.choose_totp'),
      fields: t('ext.page.choose_fields'),
      skip: t('ext.page.choose_skip'),
      save: t('common.save'),
      clear: t('ext.page.choose_clear'),
      cancel: t('common.cancel'),
    },
  };
}

// ---------------------------------------------------------------- cs.hello

export async function contentHello(frame: FrameSender, refresh = false): Promise<ContentConfig> {
  const settings = await loadSettings();
  const site = siteFor(settings, frame);
  const enabled = await pagesEnabled();
  const active = enabled && site.ignore !== 'full' && site.ignore !== 'normal';
  const state = await integrationState(settings);
  let logins: LoginSummary[] = [];
  if (active && state === 'ready') logins = await loginsFor(frame.url).catch(() => []);
  const banner = active && frame.frameId === 0 ? await bannerOnLoad(frame, refresh) : null;
  return {
    active,
    state,
    logins: logins.length,
    totp: logins.filter((login) => login.hasTotp).length,
    site,
    icons: {
      login: settings.showLoginFormIcon,
      otp: settings.showOTPIcon,
      generator: settings.usePasswordGeneratorIcons,
    },
    menuOnClick: settings.autoCompleteUsernames,
    watchSubmit: settings.showLoginNotifications,
    customFields: settings.customFields[customFieldsKey(frame.url)] ?? null,
    banner: banner ? settings.bannerPosition : null,
    autoFill: settings.autoFillSingleEntry && state === 'ready' && logins.length === 1,
    autoFillTotp:
      settings.autoFillSingleTotp &&
      state === 'ready' &&
      logins.filter((login) => login.hasTotp).length === 1,
    labels: labels(),
  };
}

// ------------------------------------------------------------ menu sessions

interface MenuSession {
  token: string;
  tabId: number;
  frameId: number;
  documentId: string;
  url: string;
  origin: string;
  mode: MenuMode;
  crossOrigin: { frame: string; top: string } | null;
  allowIframes: boolean;
  created: number;
}

const MENUS_KEY = 'haskp.menus';

async function loadMenus(): Promise<MenuSession[]> {
  const { [MENUS_KEY]: menus } = await chrome.storage.session.get(MENUS_KEY);
  const now = Date.now();
  return Array.isArray(menus)
    ? (menus as MenuSession[]).filter((menu) => now - menu.created < MENU_TTL_MS)
    : [];
}

async function saveMenus(menus: MenuSession[]): Promise<void> {
  await chrome.storage.session.set({ [MENUS_KEY]: menus.slice(-MAX_MENUS) });
}

export async function openMenu(frame: FrameSender, mode: MenuMode): Promise<{ token: string }> {
  const settings = await loadSettings();
  const site = siteFor(settings, frame);
  if (!(await pagesEnabled()) || site.ignore === 'full' || site.ignore === 'normal') {
    throw new ExtensionError('ignored');
  }
  const session: MenuSession = {
    token: crypto.randomUUID(),
    tabId: frame.tabId,
    frameId: frame.frameId,
    documentId: frame.documentId,
    url: frame.url,
    origin: frame.origin,
    mode,
    crossOrigin: crossOriginOf(frame),
    allowIframes: site.allowIframes,
    created: Date.now(),
  };
  const menus = (await loadMenus()).filter((menu) => menu.tabId !== frame.tabId);
  await saveMenus([...menus, session]);
  return { token: session.token };
}

/** The menu session, only for the menu page in that same tab. */
async function menuSession(
  token: string,
  sender: chrome.runtime.MessageSender,
): Promise<MenuSession> {
  const session = (await loadMenus()).find((menu) => menu.token === token);
  if (!session || session.tabId !== sender.tab?.id) throw new ExtensionError('menu_expired');
  return session;
}

async function dropMenu(session: MenuSession): Promise<void> {
  await saveMenus((await loadMenus()).filter((menu) => menu.token !== session.token));
  await toDocument(session, { kind: 'menu_close' }).catch(() => undefined);
}

function toDocument<T>(
  target: { tabId: number; documentId: string },
  command: ContentCommand,
): Promise<T> {
  return chrome.tabs.sendMessage(target.tabId, command, { documentId: target.documentId });
}

async function menuData(session: MenuSession): Promise<MenuData> {
  const settings = await loadSettings();
  const state = await integrationState(settings);
  let logins: MenuLogin[] = [];
  if (state === 'ready' && session.mode !== 'generator') {
    const found = await loginsFor(session.url);
    const relevant = session.mode === 'totp' ? found.filter((login) => login.hasTotp) : found;
    logins = await Promise.all(
      sortLogins(relevant, settings).map(async (login) => ({
        ...login,
        confirm:
          settings.accessConfirmation &&
          (
            await toEngine<{ access: string }>({
              op: 'access',
              entryId: login.id,
              url: session.url,
            })
          ).access !== 'allowed',
      })),
    );
  }
  return {
    mode: session.mode,
    state,
    site: hostOf(session.url),
    crossOrigin: session.allowIframes ? null : session.crossOrigin,
    logins,
    showGroupName: settings.showGroupNameInAutocomplete,
  };
}

/** KeePassXC-Browser credentialSorting (priority keeps the matcher's order). */
export function sortLogins<T extends LoginSummary>(
  logins: readonly T[],
  settings: ExtensionSettings,
): T[] {
  const by = (key: (login: T) => string) =>
    [...logins].sort((a, b) => key(a).localeCompare(key(b)));
  switch (settings.credentialSorting) {
    case 'title':
      return by((login) => login.title.toLowerCase());
    case 'username':
      return by((login) => login.userName.toLowerCase());
    case 'group_title':
      return by((login) => `${login.groupName}\u0000${login.title}`.toLowerCase());
    default:
      return [...logins];
  }
}

/** Checks before any value leaves the engine for a menu's page. */
async function confirmFill(
  session: MenuSession,
  entryId: string,
  confirmed: boolean,
  remember: boolean,
  settings: ExtensionSettings,
): Promise<void> {
  if (session.crossOrigin && !session.allowIframes && !confirmed) {
    throw new ExtensionError('confirm_frame');
  }
  if (!settings.accessConfirmation) return;
  const { access } = await toEngine<{ access: string }>({
    op: 'access',
    entryId,
    url: session.url,
  });
  if (access === 'allowed') return;
  if (!confirmed) throw new ExtensionError('confirm_access');
  if (remember) {
    await toEngine({ op: 'remember_access', entryId, url: session.url, allow: true });
  }
}

async function submitAfterFill(
  settings: ExtensionSettings,
  site: SiteBehaviour,
  entryId: string,
): Promise<boolean> {
  if (!settings.autoSubmit || site.ignore === 'autosubmit') return false;
  const { skip } = await toEngine<{ skip: boolean }>({ op: 'skip_submit', entryId });
  return !skip;
}

function ensureFilled(result: { filled?: number; reason?: string } | undefined): void {
  if (!result || !result.filled) throw new ExtensionError(result?.reason ?? 'no_fields');
}

/**
 * The menu measured its content: the document that opened it (the session's,
 * from `sender` when the menu was opened) sizes the frame. The reply is the
 * height that document applied, so the menu knows whether to wait for it.
 */
async function resizeMenu(
  session: MenuSession,
  height: number,
): Promise<{ height: number | null }> {
  const reply = await toDocument<unknown>(session, {
    kind: 'menu_resize',
    token: session.token,
    height,
  }).catch(() => null);
  const applied =
    typeof reply === 'object' && reply !== null ? (reply as { height?: unknown }).height : null;
  return { height: Number.isSafeInteger(applied) ? (applied as number) : null };
}

export async function handleMenu(
  request: Extract<PageRequest, { kind: `menu.${string}` }>,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  const session = await menuSession(request.token, sender);
  if (request.kind === 'menu.resize') return resizeMenu(session, request.height);
  const settings = await loadSettings();
  switch (request.kind) {
    case 'menu.data':
      return menuData(session);
    case 'menu.fill': {
      if ((await integrationState(settings)) !== 'ready') throw new ExtensionError('locked');
      await confirmFill(session, request.entryId, request.confirmed, request.remember, settings);
      const values = await toEngine<{ userName: string; password: string; stringFields: string[] }>(
        { op: 'fill_values', entryId: request.entryId, url: session.url },
      );
      const site = siteBehaviour(
        settings.sitePreferences,
        session.url,
        settings.usePredefinedSites,
      );
      const submit = await submitAfterFill(settings, site, request.entryId);
      const result = await toDocument<{ filled?: number; reason?: string }>(session, {
        kind: 'fill',
        origin: session.origin,
        userName: values.userName,
        password: values.password,
        stringFields: values.stringFields,
        mode: request.mode,
        submit,
      });
      ensureFilled(result);
      await dropMenu(session);
      return { ok: true };
    }
    case 'menu.totp': {
      if ((await integrationState(settings)) !== 'ready') throw new ExtensionError('locked');
      await confirmFill(session, request.entryId, request.confirmed, false, settings);
      const { code } = await toEngine<{ code: string }>({
        op: 'totp',
        entryId: request.entryId,
        url: session.url,
      });
      ensureFilled(
        await toDocument<{ filled?: number; reason?: string }>(session, {
          kind: 'fill_totp',
          origin: session.origin,
          code,
        }),
      );
      await dropMenu(session);
      return { ok: true };
    }
    case 'menu.generated': {
      if (session.crossOrigin && !session.allowIframes && !request.confirmed) {
        throw new ExtensionError('confirm_frame');
      }
      ensureFilled(
        await toDocument<{ filled?: number; reason?: string }>(session, {
          kind: 'fill_password',
          origin: session.origin,
          password: request.password,
        }),
      );
      await dropMenu(session);
      return { ok: true };
    }
    case 'menu.deny':
      await toEngine({
        op: 'remember_access',
        entryId: request.entryId,
        url: session.url,
        allow: false,
      });
      return menuData(session);
    case 'menu.close':
      await dropMenu(session);
      return { ok: true };
    case 'menu.unlock': {
      // The popup unlocks (master password, PIN or passkey) and then lists
      // this page's logins, so the menu closes once it is open.
      const opened = await openToolbarPopup(sender.tab?.windowId);
      if (opened) await dropMenu(session);
      return { opened };
    }
  }
}

/**
 * The toolbar popup on the menu's window. Chrome before 127 opens it only for
 * extensions installed by policy, so this can be refused: the menu then says
 * where the toolbar button is.
 */
async function openToolbarPopup(windowId: number | undefined): Promise<boolean> {
  try {
    await chrome.action.openPopup(windowId === undefined ? {} : { windowId });
    return true;
  } catch {
    return false;
  }
}

// -------------------------------------------------------- automatic filling

/**
 * Fill on load (autoFillSingleEntry; for a one-time code field
 * autoFillSingleTotp), both off by default (I10). Same-origin frames only.
 */
export async function contentAutofill(frame: FrameSender, totp = false): Promise<unknown> {
  const settings = await loadSettings();
  const site = siteFor(settings, frame);
  const wanted = totp ? settings.autoFillSingleTotp : settings.autoFillSingleEntry;
  if (!wanted || site.ignore === 'normal' || site.ignore === 'full') return { filled: 0 };
  if ((await integrationState(settings)) !== 'ready') return { filled: 0 };
  if (totp) {
    const withTotp = (await loginsFor(frame.url)).filter((login) => login.hasTotp);
    if (withTotp.length !== 1 || crossOriginOf(frame)) return { filled: 0 };
    const { code } = await toEngine<{ code: string }>({
      op: 'totp',
      entryId: withTotp[0]!.id,
      url: frame.url,
    });
    return toDocument(frame, { kind: 'fill_totp', origin: frame.origin, code });
  }
  const logins = await loginsFor(frame.url);
  if (logins.length !== 1 || crossOriginOf(frame)) return { filled: 0 };
  const [login] = logins as [LoginSummary];
  if (settings.accessConfirmation) {
    const { access } = await toEngine<{ access: string }>({
      op: 'access',
      entryId: login.id,
      url: frame.url,
    });
    if (access !== 'allowed') return { filled: 0 };
  }
  const values = await toEngine<{ userName: string; password: string; stringFields: string[] }>({
    op: 'fill_values',
    entryId: login.id,
    url: frame.url,
  });
  const submit = await submitAfterFill(settings, site, login.id);
  return toDocument(frame, {
    kind: 'fill',
    origin: frame.origin,
    userName: values.userName,
    password: values.password,
    stringFields: values.stringFields,
    mode: 'both',
    submit,
  });
}

// ------------------------------------------------------------ pending saves

interface PendingSave {
  tabId: number;
  origin: string;
  /** Page address without query and fragment. */
  url: string;
  userName: string;
  password: string;
  /** Username of a two-step login waiting for its password page. */
  step: 'username' | 'complete';
  time: number;
  navigations: number;
}

const pendingKey = (tabId: number) => `haskp.pending.${tabId}`;

async function loadPending(tabId: number): Promise<PendingSave | null> {
  const key = pendingKey(tabId);
  const { [key]: pending } = await chrome.storage.session.get(key);
  if (!pending || typeof pending !== 'object') return null;
  const value = pending as PendingSave;
  if (Date.now() - value.time > PENDING_TTL_MS || value.navigations > REDIRECT_ALLOWANCE) {
    await chrome.storage.session.remove(key);
    return null;
  }
  return value;
}

async function savePending(pending: PendingSave): Promise<void> {
  await chrome.storage.session.set({ [pendingKey(pending.tabId)]: pending });
}

export async function dropPending(tabId: number): Promise<void> {
  await chrome.storage.session.remove(pendingKey(tabId));
}

function withoutQuery(url: string): string {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}`;
}

/** A form was sent: keep it for the banner (two-step logins: username first). */
export async function contentSubmitted(
  frame: FrameSender,
  userName: string,
  password: string,
): Promise<{ ok: boolean }> {
  const settings = await loadSettings();
  const site = siteFor(settings, frame);
  if (!settings.showLoginNotifications || site.ignore === 'normal' || site.ignore === 'full') {
    return { ok: false };
  }
  const previous = await loadPending(frame.tabId);
  if (!password) {
    if (!userName) return { ok: false };
    await savePending({
      tabId: frame.tabId,
      origin: frame.origin,
      url: withoutQuery(frame.url),
      userName,
      password: '',
      step: 'username',
      time: Date.now(),
      navigations: 0,
    });
    return { ok: true };
  }
  const name =
    userName ||
    (previous?.step === 'username' && previous.origin === frame.origin ? previous.userName : '');
  const pending: PendingSave = {
    tabId: frame.tabId,
    origin: frame.origin,
    url: withoutQuery(frame.url),
    userName: name,
    password,
    step: 'complete',
    time: Date.now(),
    navigations: 0,
  };
  await savePending(pending);
  const decision = await bannerDecision(pending, settings);
  if (decision.kind === 'none') {
    await dropPending(frame.tabId);
    return { ok: true };
  }
  // A page that stays (single-page app) shows it now; after a navigation the
  // new page's script asks (cs.hello).
  await chrome.tabs
    .sendMessage(
      frame.tabId,
      { kind: 'banner_show', position: settings.bannerPosition } satisfies ContentCommand,
      { frameId: 0 },
    )
    .catch(() => undefined);
  return { ok: true };
}

/** On each top-frame load: count the navigation, show the banner while it lasts. */
async function bannerOnLoad(frame: FrameSender, refresh: boolean): Promise<boolean> {
  const pending = await loadPending(frame.tabId);
  if (!pending || pending.step !== 'complete') return false;
  if (refresh) return true;
  pending.navigations++;
  if (pending.navigations > REDIRECT_ALLOWANCE) {
    await dropPending(frame.tabId);
    return false;
  }
  await savePending(pending);
  return true;
}

interface Decision {
  kind: BannerData['kind'];
  entryId: string | null;
}

async function bannerDecision(
  pending: PendingSave,
  settings: ExtensionSettings,
): Promise<Decision> {
  if ((await integrationState(settings)) !== 'ready') return { kind: 'locked', entryId: null };
  const logins = await loginsFor(pending.url).catch(() => [] as LoginSummary[]);
  const same = logins.find((login) => login.userName === pending.userName);
  if (!same) return { kind: 'save', entryId: null };
  const { same: unchanged } = await toEngine<{ same: boolean }>({
    op: 'compare',
    entryId: same.id,
    password: pending.password,
  });
  return unchanged ? { kind: 'none', entryId: null } : { kind: 'update', entryId: same.id };
}

export async function handleBanner(
  request: Extract<PageRequest, { kind: `banner.${string}` }>,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  const tabId = sender.tab?.id;
  if (tabId === undefined) throw new ExtensionError('no_tab');
  const settings = await loadSettings();
  const pending = await loadPending(tabId);
  const close = () =>
    chrome.tabs
      .sendMessage(tabId, { kind: 'banner_close' } satisfies ContentCommand, { frameId: 0 })
      .catch(() => undefined);
  if (!pending || pending.step !== 'complete') {
    if (request.kind === 'banner.action') await close();
    return {
      kind: 'none',
      site: '',
      userName: '',
      groups: null,
      defaultGroup: null,
    } satisfies BannerData;
  }
  const decision = await bannerDecision(pending, settings);
  if (request.kind === 'banner.data') {
    const groups =
      decision.kind === 'save' && settings.defaultGroupAlwaysAsk
        ? await toEngine<GroupChoice[]>({ op: 'groups' })
        : null;
    return {
      kind: decision.kind,
      site: hostOf(pending.origin),
      userName: pending.userName,
      groups,
      defaultGroup: settings.defaultGroup,
    } satisfies BannerData;
  }
  switch (request.action) {
    case 'save': {
      if (decision.kind !== 'save')
        throw new ExtensionError(decision.kind === 'locked' ? 'locked' : 'generic');
      const url = settings.saveDomainOnly ? pending.origin : pending.url;
      const icon = settings.downloadFavicon
        ? await faviconPng(tabId).catch(() => undefined)
        : undefined;
      await toEngine({
        op: 'add',
        fields: {
          title: new URL(pending.origin).hostname,
          url,
          userName: pending.userName,
          password: pending.password,
          notes: '',
        },
        groupId: request.groupId ?? settings.defaultGroup,
        ...(icon ? { icon } : {}),
      });
      break;
    }
    case 'update':
      if (decision.kind !== 'update' || !decision.entryId) throw new ExtensionError('generic');
      await toEngine({
        op: 'update',
        entryId: decision.entryId,
        fields: { password: pending.password },
      });
      break;
    case 'never':
      await saveSettings({
        ...settings,
        sitePreferences: [
          ...settings.sitePreferences.filter((rule) => rule.url !== sitePatternFor(pending.origin)),
          {
            url: sitePatternFor(pending.origin),
            ignore: 'normal',
            usernameOnly: false,
            improvedFieldDetection: false,
            allowIframes: false,
          },
        ],
      });
      break;
    case 'close':
      break;
  }
  await dropPending(tabId);
  await close();
  return { ok: true };
}

// ------------------------------------------------------------ custom fields

export async function contentCustomFields(
  frame: FrameSender,
  fields: CustomFields | null,
): Promise<{ ok: boolean }> {
  const settings = await loadSettings();
  const key = customFieldsKey(frame.url);
  const customFields = { ...settings.customFields };
  if (fields) customFields[key] = fields;
  else delete customFields[key];
  await saveSettings({ ...settings, customFields });
  return { ok: true };
}

export async function handleContent(request: ContentRequest, frame: FrameSender): Promise<unknown> {
  switch (request.kind) {
    case 'cs.hello':
      return contentHello(frame, request.refresh === true);
    case 'cs.menu':
      return openMenu(frame, request.mode);
    case 'cs.submitted':
      return contentSubmitted(frame, request.userName, request.password);
    case 'cs.custom_fields':
      return contentCustomFields(frame, request.fields);
    case 'cs.autofill':
      return contentAutofill(frame, request.totp === true);
    case 'cs.unlock': {
      // The popup asks for the master password (or PIN or passkey) itself;
      // nothing about the vault goes to the page.
      const tab = await chrome.tabs.get(frame.tabId).catch(() => undefined);
      return { opened: await openToolbarPopup(tab?.windowId) };
    }
  }
}

/** Popup / shortcut commands for the page script of a tab's top frame. */
export async function commandTab(tabId: number, command: ContentCommand): Promise<unknown> {
  if (!(await pagesEnabled())) throw new ExtensionError('pages_off');
  try {
    return await chrome.tabs.sendMessage(tabId, command, { frameId: 0 });
  } catch {
    throw new ExtensionError('no_access');
  }
}
