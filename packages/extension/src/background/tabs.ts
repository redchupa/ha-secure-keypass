/**
 * The current tab: its logins, filling one, reading a typed login
 * (PLAN.md §4.8, "입력 흐름", tier-1 permissions activeTab + scripting).
 *
 * Invariant I4: the page URL always comes from chrome.tabs, never from a
 * message or from page script. Invariant I3: secret values are requested
 * from the engine only after a frame of the page's origin with login fields
 * was found, and are injected into that one document only.
 */
import { originOf } from '@haskp/core/urlmatch/origin';
import {
  ExtensionError,
  type LoginSummary,
  type PageForm,
  type TabLogins,
} from '../shared/messages';
import {
  fillLoginFields,
  fillTotpField,
  probeLoginFields,
  readLoginFields,
  type FillResult,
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
