/**
 * The frame's side of the shell protocol (packages/core/src/frame-protocol.ts).
 *
 * Outgoing messages are checked with the same validator the shell uses, so a
 * bug that would put plaintext into a message fails loudly here (I2).
 * Incoming messages are validated before anything acts on them.
 */
import {
  isInitMessage,
  type Envelope,
  parseFrameMessage,
  parseShellMessage,
  PROTOCOL_VERSION,
  type FrameToShell,
  type FrameWsCommand,
  type InitMessage,
  type ServerEvent,
  type ShellToFrame,
  type ThemeInfo,
  type VaultMeta,
} from '@haskp/core/frame-protocol';

/** Minimal MessagePort surface, so tests can use Node's MessageChannel. */
export interface PortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
  close?(): void;
}

export class ShellError extends Error {
  readonly code: string;
  readonly status: number;
  readonly currentRevision: number | undefined;
  readonly stashed: boolean;

  constructor(code: string, status = 0, currentRevision?: number, stashed = false) {
    super(code);
    this.name = 'ShellError';
    this.code = code;
    this.status = status;
    this.currentRevision = currentRevision;
    this.stashed = stashed;
  }
}

type Pending = {
  resolve: (message: ShellToFrame) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type Distribute<T> = T extends unknown ? Omit<T, 'req'> : never;
type Request = Distribute<Extract<FrameToShell, { req: number }>>;

export interface ShellListeners {
  event?: (event: ServerEvent) => void;
  theme?: (theme: ThemeInfo) => void;
  language?: (language: string) => void;
  /** Whether the browser window is the active one (M7 `hide_when_inactive`). */
  windowActive?: (active: boolean) => void;
}

export const REQUEST_TIMEOUT_MS = 60_000;
/** WebAuthn waits for the user (and registration may need two ceremonies). */
export const WEBAUTHN_TIMEOUT_MS = 300_000;
/** One HIBP range; the shell gives up on the network sooner (M6). */
export const HIBP_TIMEOUT_MS = 30_000;

/** A passkey's PRF output, handed over by the shell (M5 panel quick unlock). */
export interface WebAuthnReply {
  credential_id: string;
  prf_salt: string;
  /** Base64 of 32 secret bytes: decode, use and wipe at once. */
  prf_output: string;
}

export class ShellLink {
  readonly #port: PortLike;
  readonly #pending = new Map<number, Pending>();
  readonly #listeners: ShellListeners = {};
  #nextReq = 1;
  /** Messages dropped by validation (for tests and diagnostics). */
  dropped = 0;

  constructor(port: PortLike) {
    this.#port = port;
    port.onmessage = (event) => this.#receive(event.data);
  }

  listen(listeners: ShellListeners): void {
    Object.assign(this.#listeners, listeners);
  }

  /** Sends a message after validating it against the protocol. */
  send(message: FrameToShell, transfer: Transferable[] = []): void {
    if (parseFrameMessage(message) === null) {
      throw new Error(`refusing to send invalid frame message: ${message.type}`);
    }
    this.#port.postMessage(message, transfer);
  }

  #request(
    message: Request,
    transfer: Transferable[] = [],
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<ShellToFrame> {
    const req = this.#nextReq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(req);
        reject(new ShellError('timeout'));
      }, timeoutMs);
      this.#pending.set(req, { resolve, reject, timer });
      try {
        this.send({ ...message, req } as FrameToShell, transfer);
      } catch (error) {
        clearTimeout(timer);
        this.#pending.delete(req);
        reject(error as Error);
      }
    });
  }

  /**
   * The vault's current ciphertext. `seen` is set when this browser saw a
   * newer revision before (the server went back in time, M5).
   */
  async requestBlob(
    vaultId: string,
  ): Promise<{ revision: number; data: ArrayBuffer; seen?: number }> {
    const reply = await this.#request({ type: 'request_blob', vault_id: vaultId });
    if (reply.type !== 'blob') throw new ShellError('bad_reply');
    if (!reply.ok) throw new ShellError(reply.code, reply.status);
    const result: { revision: number; data: ArrayBuffer; seen?: number } = {
      revision: reply.revision,
      data: reply.data,
    };
    if (reply.seen !== undefined) result.seen = reply.seen;
    return result;
  }

  /** A backup's ciphertext (`revision` is the backup's revision). */
  async requestBackup(
    vaultId: string,
    revision: number,
  ): Promise<{ revision: number; data: ArrayBuffer }> {
    const reply = await this.#request({ type: 'request_backup', vault_id: vaultId, revision });
    if (reply.type !== 'blob') throw new ShellError('bad_reply');
    if (!reply.ok) throw new ShellError(reply.code, reply.status);
    return { revision: reply.revision, data: reply.data };
  }

  /** Uploads ciphertext. The buffer is transferred: callers must not reuse it. */
  async upload(
    vaultId: string,
    ifMatch: number,
    data: ArrayBuffer,
    lastSyncedAt: number,
    credentialsChanged = false,
    envelopes?: Record<string, Envelope>,
  ): Promise<VaultMeta> {
    const message = {
      type: 'upload' as const,
      vault_id: vaultId,
      if_match: ifMatch,
      last_synced_at: lastSyncedAt,
      data,
      ...(credentialsChanged ? { credentials_changed: true } : {}),
      ...(credentialsChanged && envelopes ? { envelopes } : {}),
    };
    const reply = await this.#request(message, [data]);
    if (reply.type !== 'upload_result') throw new ShellError('bad_reply');
    if (!reply.ok) {
      throw new ShellError(
        reply.code,
        reply.status,
        reply.current_revision,
        reply.stashed ?? false,
      );
    }
    return reply.vault;
  }

  /** Creates a vault; a shared one (M9) comes with the id its envelopes name. */
  async createVault(
    label: string,
    data: ArrayBuffer,
    shared?: { vaultId: string; envelopes: Record<string, Envelope> },
  ): Promise<VaultMeta> {
    const message = {
      type: 'create_vault' as const,
      label,
      data,
      ...(shared ? { vault_id: shared.vaultId, envelopes: shared.envelopes } : {}),
    };
    const reply = await this.#request(message, [data]);
    if (reply.type !== 'upload_result') throw new ShellError('bad_reply');
    if (!reply.ok) throw new ShellError(reply.code, reply.status);
    return reply.vault;
  }

  async ws(command: FrameWsCommand, payload: Record<string, unknown> = {}): Promise<unknown> {
    const reply = await this.#request({ type: 'ws_call', command, payload });
    if (reply.type !== 'ws_result') throw new ShellError('bad_reply');
    if (!reply.ok) throw new ShellError(reply.code);
    return reply.result;
  }

  /** Registers a passkey with the PRF extension in the shell (M5). */
  async webauthnCreate(name: string, label: string): Promise<WebAuthnReply> {
    const reply = await this.#request(
      { type: 'webauthn_create', name, label },
      [],
      WEBAUTHN_TIMEOUT_MS,
    );
    return this.#webauthnReply(reply);
  }

  /** Asks one of the given passkeys for its PRF output (M5). */
  async webauthnGet(
    passkeys: { credential_id: string; prf_salt: string }[],
  ): Promise<WebAuthnReply> {
    const reply = await this.#request({ type: 'webauthn_get', passkeys }, [], WEBAUTHN_TIMEOUT_MS);
    return this.#webauthnReply(reply);
  }

  #webauthnReply(reply: ShellToFrame): WebAuthnReply {
    if (reply.type !== 'webauthn_result') throw new ShellError('bad_reply');
    if (!reply.ok) throw new ShellError(reply.code);
    return {
      credential_id: reply.credential_id,
      prf_salt: reply.prf_salt,
      prf_output: reply.prf_output,
    };
  }

  /**
   * The public HIBP suffix list for one five-digit SHA-1 prefix (M6). Only
   * the prefix goes out; the frame matches the rest of the hash itself.
   */
  async hibpRange(prefix: string): Promise<string> {
    const reply = await this.#request({ type: 'hibp_range', prefix }, [], HIBP_TIMEOUT_MS);
    if (reply.type !== 'hibp_range_result') throw new ShellError('bad_reply');
    if (!reply.ok) throw new ShellError(reply.code);
    return reply.body;
  }

  /** The user accepted an older server copy of a vault (M5 rollback warning). */
  acceptRevision(vaultId: string, revision: number): void {
    this.send({ type: 'accept_revision', vault_id: vaultId, revision });
  }

  /** Only on a user click: the one message that carries vault data (I2). */
  openUrl(url: string): void {
    this.send({ type: 'open_url', url });
  }

  clearStash(vaultId: string): void {
    this.send({ type: 'stash_clear', vault_id: vaultId });
  }

  /** The frame lost focus: the shell answers with `window_active` (M7). */
  checkFocus(): void {
    this.send({ type: 'focus_check' });
  }

  close(): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new ShellError('closed'));
    }
    this.#pending.clear();
    this.#port.onmessage = null;
    this.#port.close?.();
  }

  #receive(data: unknown): void {
    const message = parseShellMessage(data);
    if (message === null) {
      this.dropped++;
      return;
    }
    switch (message.type) {
      case 'blob':
      case 'upload_result':
      case 'ws_result':
      case 'webauthn_result':
      case 'hibp_range_result': {
        const pending = this.#pending.get(message.req);
        if (!pending) return;
        this.#pending.delete(message.req);
        clearTimeout(pending.timer);
        pending.resolve(message);
        return;
      }
      case 'event':
        this.#listeners.event?.(message.data);
        return;
      case 'theme_changed':
        this.#listeners.theme?.(message.theme);
        return;
      case 'language_changed':
        this.#listeners.language?.(message.language);
        return;
      case 'window_active':
        this.#listeners.windowActive?.(message.active);
        return;
      case 'ping':
        this.send({ type: 'pong' });
        return;
    }
  }
}

/**
 * Announces the frame to its parent and resolves with the init message and
 * port. Window messages after the first valid init are ignored for good.
 */
export function connectToShell(
  win: Window = window,
): Promise<{ init: InitMessage; link: ShellLink }> {
  return new Promise((resolve) => {
    let connected = false;
    const onMessage = (event: MessageEvent): void => {
      if (connected || event.source !== win.parent) return;
      const port = event.ports[0];
      if (!port || !isInitMessage(event.data)) return;
      connected = true;
      win.removeEventListener('message', onMessage);
      resolve({ init: event.data, link: new ShellLink(port) });
    };
    win.addEventListener('message', onMessage);
    win.parent.postMessage({ type: 'haskp:ready', v: PROTOCOL_VERSION }, '*');
  });
}
