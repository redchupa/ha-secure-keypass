/**
 * Page integration messages (M4, PLAN.md §4.8 "2단계 기능"):
 *
 *   content script ──ContentRequest──▶ service worker ──ContentCommand──▶ one document
 *   menu / banner / HTTP auth pages ──PageRequest──▶ service worker
 *
 * The content script runs in web pages, so everything it sends is untrusted
 * input: the service worker takes the page URL, origin, tab and document from
 * `sender` (invariant I4) and answers with counts and settings only. Login
 * lists go to the menu, an extension page in an iframe the page cannot read;
 * one entry's values go, at fill time, to the one document that asked (I3).
 */
import type { LoginSummary } from '@haskp/core/vault';
import { isMenuHeight, isMenuToken } from './menu-frame';
import { ENTRY_LIMITS, matches, shapeOf } from './messages';
import type { BannerPosition } from './settings';
import type { CustomFields, SiteBehaviour } from './site-rules';

type Check = (value: unknown) => boolean;

const text =
  (max: number): Check =>
  (value) =>
    typeof value === 'string' && value.length <= max;
const nonEmpty =
  (max: number): Check =>
  (value) =>
    typeof value === 'string' && value.length > 0 && value.length <= max;
const isBoolean: Check = (value) => typeof value === 'boolean';
const isToken: Check = isMenuToken;
const isEntryId: Check = nonEmpty(64);
const isGroupId: Check = (value) =>
  value === null || (typeof value === 'string' && /^[A-Za-z0-9+/]{22}==$/.test(value));

export type IntegrationState = 'locked' | 'ready' | 'signed_out';
export type MenuMode = 'login' | 'totp' | 'generator';
export type FillMode = 'both' | 'password' | 'username';
const MENU_MODES: readonly MenuMode[] = ['login', 'totp', 'generator'];
const FILL_MODES: readonly FillMode[] = ['both', 'password', 'username'];
const isMenuMode: Check = (value) => MENU_MODES.includes(value as MenuMode);
const isFillMode: Check = (value) => FILL_MODES.includes(value as FillMode);

// ------------------------------------------------------ content script

/** content script → service worker (sender = the frame) */
export type ContentRequest =
  /** `refresh`: the same page asks again (lock, unlock), not a new page load. */
  | { kind: 'cs.hello'; refresh?: boolean }
  | { kind: 'cs.menu'; mode: MenuMode; keyboard?: boolean }
  | { kind: 'cs.submitted'; userName: string; password: string }
  | { kind: 'cs.custom_fields'; fields: CustomFields | null }
  | { kind: 'cs.autofill'; totp?: boolean }
  /** The field icon of a locked vault: open the toolbar popup to unlock. */
  | { kind: 'cs.unlock' };

/** Reply to `cs.hello`: what the page script may show. Counts only, never logins. */
export interface ContentConfig {
  /** Page integration on and the site not fully ignored. */
  active: boolean;
  state: IntegrationState;
  /** Logins for this frame's address. */
  logins: number;
  /** Of those, logins with TOTP. */
  totp: number;
  site: SiteBehaviour;
  icons: { login: boolean; otp: boolean; generator: boolean };
  /** Clicking a username field opens the menu. */
  menuOnClick: boolean;
  /** Report form submissions (save banner on, site not ignored). */
  watchSubmit: boolean;
  customFields: CustomFields | null;
  /** Show the save banner now (top frame only). */
  banner: BannerPosition | null;
  /** Fill on load: exactly one login and the user turned it on (I10: off). */
  autoFill: boolean;
  /** Fill a one-time code field: exactly one login with TOTP, turned on (I10: off). */
  autoFillTotp: boolean;
  /** Texts the page script shows (it bundles no translations). */
  labels: ContentLabels;
}

export interface ContentLabels {
  login: string;
  totp: string;
  generator: string;
  menu: string;
  banner: string;
  chooser: {
    username: string;
    password: string;
    totp: string;
    fields: string;
    skip: string;
    save: string;
    clear: string;
    cancel: string;
  };
}

const isSelectorOrNull: Check = (value) =>
  value === null || (typeof value === 'string' && value.length > 0 && value.length <= 1000);
const isCustomFields: Check = (value) =>
  value === null ||
  matches(value, {
    username: isSelectorOrNull,
    password: isSelectorOrNull,
    totp: isSelectorOrNull,
    fields: (v) =>
      Array.isArray(v) &&
      v.length <= 10 &&
      v.every((s) => typeof s === 'string' && s.length <= 1000),
  });

const CONTENT_SHAPES: Record<
  ContentRequest['kind'],
  [Record<string, Check>, Record<string, Check>?]
> = {
  'cs.hello': [{}, { refresh: isBoolean }],
  'cs.menu': [{ mode: isMenuMode }, { keyboard: isBoolean }],
  'cs.submitted': [
    {
      userName: text(ENTRY_LIMITS.userName),
      password: text(ENTRY_LIMITS.password),
    },
  ],
  'cs.custom_fields': [{ fields: isCustomFields }],
  'cs.autofill': [{}, { totp: isBoolean }],
  'cs.unlock': [{}],
};

export function parseContentRequest(message: unknown): ContentRequest | null {
  if (typeof message !== 'object' || message === null) return null;
  const value = message as Record<string, unknown>;
  if (value.to !== 'background' || typeof value.kind !== 'string') return null;
  const shape = shapeOf(CONTENT_SHAPES, value.kind);
  if (!shape) return null;
  const { to: _to, ...rest } = value;
  return matches(rest, { kind: () => true, ...shape[0] }, shape[1])
    ? (rest as unknown as ContentRequest)
    : null;
}

/** service worker → content script, sent to one document. */
export type ContentCommand =
  | {
      kind: 'fill';
      /** The document must still have this origin (checked right before typing). */
      origin: string;
      userName: string;
      password: string;
      stringFields: string[];
      mode: FillMode;
      submit: boolean;
    }
  | { kind: 'fill_totp'; origin: string; code: string }
  | { kind: 'fill_password'; origin: string; password: string }
  | { kind: 'menu_close' }
  /** The open menu (`token`) asks for this frame height (parseMenuResize). */
  | { kind: 'menu_resize'; token: string; height: number }
  | { kind: 'banner_show'; position: BannerPosition }
  | { kind: 'banner_close' }
  /** Vault locked or unlocked, settings changed: ask `cs.hello` again. */
  | { kind: 'refresh' }
  | { kind: 'choose_fields' }
  | { kind: 'redetect' }
  | { kind: 'open_menu'; mode: MenuMode };

/** Checked by the content script with parseMenuResize (menu-frame.ts). */
export type MenuResize = Extract<ContentCommand, { kind: 'menu_resize' }>;

// ----------------------------------------------------------------- menu

export interface MenuLogin extends LoginSummary {
  /** Access confirmation is on and this login was not allowed on the site yet. */
  confirm: boolean;
}

export interface MenuData {
  mode: MenuMode;
  state: IntegrationState;
  /** Host of the frame the menu belongs to. */
  site: string;
  /** The form is in a frame of another origin than the page: the user confirms first. */
  crossOrigin: { frame: string; top: string } | null;
  logins: MenuLogin[];
  showGroupName: boolean;
}

export interface BannerData {
  kind: 'save' | 'update' | 'locked' | 'none';
  site: string;
  userName: string;
  /** Groups to pick from (always ask), else null. */
  groups: { id: string; path: string }[] | null;
  defaultGroup: string | null;
}

export interface AuthPrompt {
  url: string;
  realm: string;
  logins: LoginSummary[];
  state: IntegrationState;
}

/** menu, banner and HTTP authentication pages → service worker */
export type PageRequest =
  | { kind: 'menu.data'; token: string }
  | {
      kind: 'menu.fill';
      token: string;
      entryId: string;
      mode: FillMode;
      /** The user confirmed the cross-origin frame or first use on this site. */
      confirmed: boolean;
      /** Remember the access decision in the entry (KeePassXC Allow). */
      remember: boolean;
    }
  | { kind: 'menu.totp'; token: string; entryId: string; confirmed: boolean }
  | { kind: 'menu.generated'; token: string; password: string; confirmed: boolean }
  | { kind: 'menu.deny'; token: string; entryId: string }
  | { kind: 'menu.close'; token: string }
  /** Locked: open the toolbar popup to unlock (reply: whether Chrome opened it). */
  | { kind: 'menu.unlock'; token: string }
  /** The menu's content height (reply: the frame height applied, or null). */
  | { kind: 'menu.resize'; token: string; height: number }
  | { kind: 'banner.data' }
  | {
      kind: 'banner.action';
      action: 'save' | 'update' | 'never' | 'close';
      groupId: string | null;
    }
  | { kind: 'auth.data'; id: string }
  | { kind: 'auth.choose'; id: string; entryId: string }
  | { kind: 'auth.cancel'; id: string };

export type PageKind = 'menu' | 'banner' | 'auth';

const PAGE_SHAPES: Record<PageRequest['kind'], [PageKind, Record<string, Check>]> = {
  'menu.data': ['menu', { token: isToken }],
  'menu.fill': [
    'menu',
    {
      token: isToken,
      entryId: isEntryId,
      mode: isFillMode,
      confirmed: isBoolean,
      remember: isBoolean,
    },
  ],
  'menu.totp': ['menu', { token: isToken, entryId: isEntryId, confirmed: isBoolean }],
  'menu.generated': [
    'menu',
    { token: isToken, password: nonEmpty(ENTRY_LIMITS.password), confirmed: isBoolean },
  ],
  'menu.deny': ['menu', { token: isToken, entryId: isEntryId }],
  'menu.close': ['menu', { token: isToken }],
  'menu.unlock': ['menu', { token: isToken }],
  'menu.resize': ['menu', { token: isToken, height: isMenuHeight }],
  'banner.data': ['banner', {}],
  'banner.action': [
    'banner',
    {
      action: (v) => v === 'save' || v === 'update' || v === 'never' || v === 'close',
      groupId: isGroupId,
    },
  ],
  'auth.data': ['auth', { id: nonEmpty(64) }],
  'auth.choose': ['auth', { id: nonEmpty(64), entryId: isEntryId }],
  'auth.cancel': ['auth', { id: nonEmpty(64) }],
};

/** A well-formed request that the given page is allowed to send, else null. */
export function parsePageRequest(message: unknown, page: PageKind): PageRequest | null {
  if (typeof message !== 'object' || message === null) return null;
  const value = message as Record<string, unknown>;
  if (value.to !== 'background' || typeof value.kind !== 'string') return null;
  const entry = shapeOf(PAGE_SHAPES, value.kind);
  if (!entry || entry[0] !== page) return null;
  const { to: _to, ...rest } = value;
  return matches(rest, { kind: () => true, ...entry[1] }) ? (rest as unknown as PageRequest) : null;
}
