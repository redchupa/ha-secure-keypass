/**
 * The current tab: its logins, filling one, reading a typed login
 * (PLAN.md §4.8, "입력 흐름", tier-1 permissions activeTab + scripting).
 *
 * Invariant I4: the page URL always comes from chrome.tabs, never from a
 * message or from page script. Invariant I3: secret values are requested
 * from the engine only after a frame of the page's origin with login fields
 * was found, and are injected into that one document only.
 *
 * Cards and identities (M10) are not tied to a site, so they go to the
 * frames that show their kind of field: frames of the page's own origin,
 * and frames of other sites (payment providers) only after the user allowed
 * those sites in the popup. Each frame gets only the values its own fields
 * ask for, at fill time. Card values go only to secure pages and frames
 * (HTTPS or localhost), as browsers do with their own card autofill.
 */
import { originOf } from '@haskp/core/urlmatch/origin';
import {
  baseTokens,
  isFillableType,
  tokenType,
  type FillToken,
} from '@haskp/core/vault/item-types';
import {
  ExtensionError,
  type ItemFillReply,
  type ItemValues,
  type LoginSummary,
  type PageForm,
  type TabForms,
  type TabLogins,
} from '../shared/messages';
import {
  fillLoginFields,
  fillTotpField,
  itemFields,
  probeLoginFields,
  readLoginFields,
  type FillResult,
  type ItemFieldsResult,
  type ProbeResult,
  type ReadResult,
} from '../shared/page-functions';

/** What we need from chrome.scripting results (kept small for tests). */
export interface FrameProbe {
  frameId: number;
  documentId: string | undefined;
  result: ProbeResult | undefined;
}

export interface TabsApi {
  get(tabId: number): Promise<chrome.tabs.Tab>;
  query(info: chrome.tabs.QueryInfo): Promise<chrome.tabs.Tab[]>;
  executeScript<Args extends unknown[], Result>(injection: {
    target: { tabId: number; allFrames?: boolean; documentIds?: string[] };
    func: (...args: Args) => Result;
    args?: Args;
  }): Promise<{ frameId: number; documentId?: string; result?: Result }[]>;
}

export interface EngineApi {
  logins(url: string): Promise<LoginSummary[]>;
  fillValues(entryId: string, url: string): Promise<{ userName: string; password: string }>;
  /** Current TOTP code of an entry that applies to the page (M4). */
  totp?(entryId: string, url: string): Promise<{ code: string }>;
  /** A card's or identity's values for these tokens; with none, only its type (M10). */
  itemValues?(entryId: string, tokens: FillToken[]): Promise<ItemValues>;
}

export const chromeTabs: TabsApi = {
  get: (tabId) => chrome.tabs.get(tabId),
  query: (info) => chrome.tabs.query(info),
  executeScript: (injection) =>
    chrome.scripting.executeScript(
      injection as chrome.scripting.ScriptInjection<unknown[], unknown>,
    ) as never,
};

/** The tab the popup belongs to (or the one named by a test build). */
export async function resolveTab(tabs: TabsApi, tabId?: number): Promise<chrome.tabs.Tab> {
  const tab =
    tabId !== undefined
      ? await tabs.get(tabId)
      : (await tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (!tab || tab.id === undefined) throw new ExtensionError('no_tab');
  return tab;
}

export async function tabLogins(
  tabs: TabsApi,
  engine: EngineApi,
  tabId?: number,
): Promise<TabLogins> {
  const tab = await resolveTab(tabs, tabId);
  const url = tab.url ?? '';
  const origin = originOf(url);
  return {
    tabId: tab.id!,
    origin,
    insecure: origin?.startsWith('http:') ?? false,
    logins: origin ? await engine.logins(url) : [],
    forms: origin ? await itemForms(tabs, tab.id!) : { card: false, identity: false },
  };
}

/**
 * Picks the document to fill: same origin as the page, with login fields,
 * the top frame first. Frames of other origins never qualify (I3).
 */
export function chooseFrame(frames: readonly FrameProbe[], pageOrigin: string): FrameProbe | null {
  const candidates = frames.filter(
    (frame) =>
      frame.documentId !== undefined &&
      frame.result !== undefined &&
      frame.result.origin === pageOrigin &&
      frame.result.passwordFields + frame.result.userFields > 0,
  );
  const rank = (frame: FrameProbe): number =>
    (frame.result!.passwordFields > 0 ? 2 : 0) + (frame.frameId === 0 ? 1 : 0);
  return candidates.sort((a, b) => rank(b) - rank(a))[0] ?? null;
}

async function probe(tabs: TabsApi, tabId: number): Promise<FrameProbe[]> {
  try {
    const results = await tabs.executeScript({
      target: { tabId, allFrames: true },
      func: probeLoginFields,
    });
    return results.map((item) => ({
      frameId: item.frameId,
      documentId: item.documentId,
      result: item.result,
    }));
  } catch {
    // No access to this page (activeTab not granted, or a browser page).
    throw new ExtensionError('no_access');
  }
}

export async function fillTab(
  tabs: TabsApi,
  engine: EngineApi,
  tabId: number,
  entryId: string,
  mode: 'both' | 'password' | 'username' = 'both',
): Promise<FillResult> {
  const tab = await tabs.get(tabId);
  const url = tab.url ?? '';
  const origin = originOf(url);
  if (!origin) throw new ExtensionError('unsupported_page');

  const target = chooseFrame(await probe(tabs, tabId), origin);
  if (!target?.documentId) throw new ExtensionError('no_fields');

  // The engine refuses entries that do not apply to this URL.
  const values = await engine.fillValues(entryId, url);

  // The tab may have navigated meanwhile; the document id pins the target.
  if (originOf((await tabs.get(tabId)).url ?? '') !== origin)
    throw new ExtensionError('page_changed');
  let results;
  try {
    results = await tabs.executeScript({
      target: { tabId, documentIds: [target.documentId] },
      func: fillLoginFields,
      args: [origin, values.userName, values.password, mode],
    });
  } catch {
    throw new ExtensionError('page_changed');
  }
  const result = results[0]?.result;
  if (!result || result.filled === 0) throw new ExtensionError(result?.reason ?? 'no_fields');
  return result;
}

/** M4: the picked entry's current TOTP code into the page's code field (same checks as fillTab). */
export async function fillTabTotp(
  tabs: TabsApi,
  engine: EngineApi,
  tabId: number,
  entryId: string,
): Promise<FillResult> {
  const tab = await tabs.get(tabId);
  const url = tab.url ?? '';
  const origin = originOf(url);
  if (!origin || !engine.totp) throw new ExtensionError('unsupported_page');
  const frames = await probe(tabs, tabId);
  const target =
    frames.find((frame) => frame.frameId === 0 && frame.result?.origin === origin) ?? null;
  if (!target?.documentId) throw new ExtensionError('no_fields');
  const { code } = await engine.totp(entryId, url);
  if (originOf((await tabs.get(tabId)).url ?? '') !== origin)
    throw new ExtensionError('page_changed');
  let results;
  try {
    results = await tabs.executeScript({
      target: { tabId, documentIds: [target.documentId] },
      func: fillTotpField,
      args: [origin, code],
    });
  } catch {
    throw new ExtensionError('page_changed');
  }
  const result = results[0]?.result;
  if (!result || result.filled === 0) throw new ExtensionError(result?.reason ?? 'no_fields');
  return result;
}

/** "Get from this page": the login the user typed, with the URL from chrome.tabs. */
export async function readTab(tabs: TabsApi, tabId: number): Promise<PageForm> {
  const tab = await tabs.get(tabId);
  const url = tab.url ?? '';
  const origin = originOf(url);
  if (!origin) throw new ExtensionError('unsupported_page');
  let results: { frameId: number; result?: ReadResult }[];
  try {
    results = await tabs.executeScript({
      target: { tabId, allFrames: true },
      func: readLoginFields,
    });
  } catch {
    throw new ExtensionError('no_access');
  }
  const sameOrigin = results
    .filter((item) => item.result?.origin === origin)
    .sort((a, b) => {
      const score = (item: { frameId: number; result?: ReadResult }) =>
        (item.result?.password ? 2 : 0) + (item.frameId === 0 ? 1 : 0);
      return score(b) - score(a);
    });
  const best = sameOrigin[0]?.result;
  return {
    // Saved as the origin (KeePassXC-Browser "saveDomainOnly"), matching subpages too.
    url: origin,
    title: (tab.title ?? '').slice(0, 200) || new URL(origin).hostname,
    userName: best?.userName ?? '',
    password: best?.password ?? '',
  };
}

// ------------------------------------------------------------ M10 items

/** One frame's card and identity fields, as the probe saw them. */
export interface ItemFrame {
  frameId: number;
  documentId: string;
  result: ItemFieldsResult;
}

/**
 * A secure page origin for card values: HTTPS, or http on this computer
 * (localhost, 127.0.0.0/8, ::1), which browsers also treat as secure.
 */
export function isSecureOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol === 'https:') return true;
    if (url.protocol !== 'http:') return false;
    const host = url.hostname;
    return (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      /^127(\.\d{1,3}){3}$/.test(host) ||
      host === '[::1]'
    );
  } catch {
    return false;
  }
}

async function probeItems(tabs: TabsApi, tabId: number): Promise<ItemFrame[]> {
  let results;
  try {
    results = await tabs.executeScript({
      target: { tabId, allFrames: true },
      func: itemFields,
      args: ['probe', '', {}],
    });
  } catch {
    throw new ExtensionError('no_access');
  }
  return results.flatMap((item) =>
    item.documentId !== undefined &&
    item.result &&
    Array.isArray(item.result.tokens) &&
    // An opaque origin (a sandboxed or data: frame) names no site: the popup
    // could not ask about it, and the fill's origin check could not tell such
    // frames apart. Those frames are left out.
    originOf(item.result.origin) === item.result.origin
      ? [{ frameId: item.frameId, documentId: item.documentId, result: item.result }]
      : [],
  );
}

/** Which item kinds the page has fields for (the popup offers those items); none when unreachable. */
async function itemForms(tabs: TabsApi, tabId: number): Promise<TabForms> {
  const frames = await probeItems(tabs, tabId).catch(() => [] as ItemFrame[]);
  const kinds = new Set(frames.flatMap((frame) => frame.result.tokens.map(tokenType)));
  return { card: kinds.has('card'), identity: kinds.has('identity') };
}

/**
 * Fills a card or identity (M10). Frames of the page's own origin are
 * filled; frames of other sites only when the request lists them in
 * `allow`, otherwise the reply names them for the popup to ask. Values are
 * asked for only after the target frames are known, and each frame gets
 * only the values of its own fields.
 */
export async function fillTabItem(
  tabs: TabsApi,
  engine: EngineApi,
  tabId: number,
  entryId: string,
  allow: readonly string[] = [],
): Promise<ItemFillReply> {
  const tab = await tabs.get(tabId);
  const url = tab.url ?? '';
  const origin = originOf(url);
  if (!origin || !engine.itemValues) throw new ExtensionError('unsupported_page');
  // The item's type first (no values): which of the page's fields it is for.
  const { type } = await engine.itemValues(entryId, []);
  if (!isFillableType(type)) throw new ExtensionError('not_fillable');
  const ownTokens = (frame: ItemFrame) =>
    frame.result.tokens.filter((token) => tokenType(token) === type);
  let frames = (await probeItems(tabs, tabId)).filter((frame) => ownTokens(frame).length > 0);
  if (frames.length === 0) throw new ExtensionError('no_fields');
  if (type === 'card') {
    if (!isSecureOrigin(origin)) throw new ExtensionError('card_insecure');
    frames = frames.filter((frame) => frame.result.secure && isSecureOrigin(frame.result.origin));
    if (frames.length === 0) throw new ExtensionError('card_insecure');
  }
  const foreign = [
    ...new Set(
      frames.map((frame) => frame.result.origin).filter((frameOrigin) => frameOrigin !== origin),
    ),
  ];
  const ask = foreign.filter((frameOrigin) => !allow.includes(frameOrigin));
  if (ask.length > 0) return { confirm: ask };

  const targets = frames.map((frame) => ({ frame, tokens: baseTokens(ownTokens(frame)) }));
  const wanted = [...new Set(targets.flatMap((target) => target.tokens))];
  const { values } = await engine.itemValues(entryId, wanted);

  // The tab may have navigated meanwhile; the document ids pin the targets.
  if (originOf((await tabs.get(tabId)).url ?? '') !== origin)
    throw new ExtensionError('page_changed');
  let filled = 0;
  for (const { frame, tokens } of targets) {
    const own: Record<string, string> = {};
    for (const token of tokens) {
      const value = values[token];
      if (value) own[token] = value;
    }
    if (Object.keys(own).length === 0) continue;
    try {
      const results = await tabs.executeScript({
        target: { tabId, documentIds: [frame.documentId] },
        func: itemFields,
        args: ['fill', frame.result.origin, own],
      });
      filled += results[0]?.result?.filled ?? 0;
    } catch {
      // That frame went away; the others still count.
    }
  }
  if (filled === 0) throw new ExtensionError('no_fields');
  return { filled };
}
