/**
 * Shell ↔ frame protocol (PLAN.md §4.7). The frame announces itself with a
 * window message, the shell answers once with a MessagePort, and everything
 * after that travels over the port. Message types are allowlisted in both
 * directions (invariant I2): the frame never sends plaintext secrets and the
 * shell cannot make the frame reveal or export them.
 */
export const PROTOCOL_VERSION = 1;

export interface ReadyMessage {
  type: 'haskp:ready';
  v: typeof PROTOCOL_VERSION;
}

export interface InitMessage {
  type: 'haskp:init';
  v: typeof PROTOCOL_VERSION;
  language: string;
  theme: 'light' | 'dark';
}

/** Port messages allowed from the shell to the frame. */
export const SHELL_TO_FRAME = [
  'blob',
  'upload_result',
  'event',
  'theme_changed',
  'language_changed',
  'hibp_range_result',
  'ws_result',
  'ping',
] as const;

/** Port messages allowed from the frame to the shell. */
export const FRAME_TO_SHELL = [
  'request_blob',
  'upload',
  'create_vault',
  'ws_call',
  'hibp_range',
  'open_url',
  'toast',
  'title',
  'pong',
  'spike_result',
] as const;

export type ShellToFrameType = (typeof SHELL_TO_FRAME)[number];
export type FrameToShellType = (typeof FRAME_TO_SHELL)[number];

export interface PortMessage<T extends string> {
  type: T;
  [key: string]: unknown;
}

export function isAllowed<T extends string>(
  allowlist: readonly T[],
  data: unknown,
): data is PortMessage<T> {
  return (
    typeof data === 'object' &&
    data !== null &&
    typeof (data as { type?: unknown }).type === 'string' &&
    (allowlist as readonly string[]).includes((data as { type: string }).type)
  );
}

export function isReadyMessage(data: unknown): data is ReadyMessage {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as ReadyMessage).type === 'haskp:ready' &&
    (data as ReadyMessage).v === PROTOCOL_VERSION
  );
}

export function isInitMessage(data: unknown): data is InitMessage {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as InitMessage).type === 'haskp:init' &&
    (data as InitMessage).v === PROTOCOL_VERSION
  );
}
