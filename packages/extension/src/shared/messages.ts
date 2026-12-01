/** Messages between extension contexts (popup/options → service worker → offscreen). */

export type EngineRequest =
  | { op: 'status' }
  | { op: 'create'; password: string; fast?: boolean }
  | { op: 'unlock'; password: string }
  | { op: 'lock' }
  | { op: 'add'; title: string; userName: string; password: string; url: string };

export interface EngineStatus {
  instanceId: string;
  startedAt: number;
  unlocked: boolean;
  entries: number;
  unlockedAt?: number;
}

export type BackgroundRequest =
  | { to: 'background'; kind: 'engine'; request: EngineRequest }
  | { to: 'background'; kind: 'sw.info' }
  | { to: 'background'; kind: 'ha.login'; server: string }
  | { to: 'background'; kind: 'ha.refresh' }
  | { to: 'background'; kind: 'ha.probe' }
  | { to: 'background'; kind: 'ha.logout' }
  | { to: 'background'; kind: 'net.fetch'; url: string }
  | { to: 'background'; kind: 'net.ws'; url: string }
  | { to: 'background'; kind: 'perm.contains'; origin: string };

export interface OffscreenRequest {
  to: 'offscreen';
  request: EngineRequest;
}

export interface ErrorReply {
  error: string;
}

export function isErrorReply(value: unknown): value is ErrorReply {
  return typeof value === 'object' && value !== null && 'error' in value;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

type WithoutTo<T> = T extends unknown ? Omit<T, 'to'> : never;

/** Sends a request to the service worker from an extension page. */
export async function askBackground<T>(message: WithoutTo<BackgroundRequest>): Promise<T> {
  const reply: unknown = await chrome.runtime.sendMessage({ to: 'background', ...message });
  if (isErrorReply(reply)) throw new Error(reply.error);
  return reply as T;
}
