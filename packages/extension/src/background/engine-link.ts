/**
 * The service worker's side of the offscreen vault engine: creates the
 * document on demand and forwards requests to it (PLAN.md D4, spike S3).
 *
 * Firefox (M10): the engine is a frame of the persistent background page
 * (build/firefox.mjs), there from the start; requests go to it the same way.
 */
import {
  ExtensionError,
  isErrorReply,
  type EngineRequest,
  type EngineStatus,
} from '../shared/messages';

const OFFSCREEN_PATH = 'offscreen.html';
let creating: Promise<void> | undefined;

export async function offscreenExists(): Promise<boolean> {
  if (__HASKP_FIREFOX__) return true;
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PATH)],
  });
  return contexts.length > 0;
}

export async function ensureOffscreen(): Promise<void> {
  if (__HASKP_FIREFOX__ || (await offscreenExists())) return;
  creating ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: [chrome.offscreen.Reason.DOM_PARSER, chrome.offscreen.Reason.CLIPBOARD],
      justification:
        'Open and save KDBX vaults (XML) and keep the unlocked vault in memory; clear copied passwords.',
    })
    .finally(() => {
      creating = undefined;
    });
  await creating;
}

const START_RETRIES = 40;
const START_DELAY_MS = 50;

export async function toEngine<T>(request: EngineRequest): Promise<T> {
  await ensureOffscreen();
  // A document that was just created may not have registered its listener
  // yet; the engine always answers (null at least), so undefined means "not
  // listening yet".
  for (let attempt = 0; attempt < START_RETRIES; attempt++) {
    const reply: unknown = await chrome.runtime
      .sendMessage({ to: 'offscreen', request })
      .catch(() => undefined);
    if (reply !== undefined) {
      if (isErrorReply(reply)) throw new ExtensionError(reply.error);
      return reply as T;
    }
    await new Promise((resolve) => setTimeout(resolve, START_DELAY_MS));
  }
  throw new ExtensionError('engine_unavailable');
}

/** Engine status without starting the engine (null = not running = locked). */
export async function engineStatusIfRunning(): Promise<EngineStatus | null> {
  if (!(await offscreenExists())) return null;
  return toEngine<EngineStatus>({ op: 'status' });
}
