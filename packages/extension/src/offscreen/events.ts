/**
 * Live server events for the user's vaults (`ha_secure_keypass/subscribe`):
 * another device saved (pull), "lock everywhere", vault deleted (or this
 * user taken out of a shared vault), a vault shared with this user (M9),
 * this browser revoked. One WebSocket while vaults are unlocked; reconnects
 * with backoff and pings so a dead connection is noticed.
 *
 * Every subscription starts with `lock_state`: how many "lock all" requests
 * reached this user so far. A count that moved since the vault was opened
 * means one was missed while not subscribed (offline, reconnecting, just
 * unlocked), and the engine locks then.
 */
import type { AuthSource } from './ha-api';

export type ServerEvent =
  | { event: 'vault_updated'; vault_id: string; revision: number }
  | { event: 'vault_deleted'; vault_id: string }
  /** Someone shared a vault with this user (M9). */
  | { event: 'vault_added'; vault_id: string }
  /** `lock_seq` is missing from an older Home Assistant integration. */
  | { event: 'lock_requested'; lock_seq?: number }
  | { event: 'lock_state'; lock_seq: number }
  | { event: 'device_revoked'; device_id: string };

const RECONNECT_DELAYS_MS = [1_000, 3_000, 10_000, 30_000, 60_000];
const PING_EVERY_MS = 30_000;
const PONG_TIMEOUT_MS = 10_000;
const CONNECT_TIMEOUT_MS = 15_000;
const ID = /^[0-9a-f]{32}$/;

/** Keeps only known events with valid fields. */
export function parseServerEvent(raw: unknown): ServerEvent | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const event = raw as Record<string, unknown>;
  const id = (key: string) =>
    typeof event[key] === 'string' && ID.test(event[key] as string) ? (event[key] as string) : null;
  const count = (key: string) =>
    Number.isSafeInteger(event[key]) && (event[key] as number) >= 0 ? (event[key] as number) : null;
  switch (event.event) {
    case 'vault_updated': {
      const vaultId = id('vault_id');
      return vaultId && Number.isSafeInteger(event.revision)
        ? { event: 'vault_updated', vault_id: vaultId, revision: event.revision as number }
        : null;
    }
    case 'vault_deleted': {
      const vaultId = id('vault_id');
      return vaultId ? { event: 'vault_deleted', vault_id: vaultId } : null;
    }
    case 'vault_added': {
      const vaultId = id('vault_id');
      return vaultId ? { event: 'vault_added', vault_id: vaultId } : null;
    }
    case 'lock_requested': {
      // A bad count is dropped, never the request: locking is the safe side.
      const lockSeq = count('lock_seq');
      return lockSeq === null
        ? { event: 'lock_requested' }
        : { event: 'lock_requested', lock_seq: lockSeq };
    }
    case 'lock_state': {
      const lockSeq = count('lock_seq');
      return lockSeq === null ? null : { event: 'lock_state', lock_seq: lockSeq };
    }
    case 'device_revoked': {
      const deviceId = id('device_id');
      return deviceId ? { event: 'device_revoked', device_id: deviceId } : null;
    }
    default:
      return null;
  }
}

export interface EventHandlers {
  onEvent(event: ServerEvent): void;
  /** Subscribed (again): the caller should catch up on missed changes. */
  onConnected(): void;
}

export class EventStream {
  readonly #auth: AuthSource;
  readonly #handlers: EventHandlers;
  #socket: WebSocket | undefined;
  #running = false;
  #attempt = 0;
  #forceGrant = false;
  #reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  #pingTimer: ReturnType<typeof setInterval> | undefined;
  #pongTimer: ReturnType<typeof setTimeout> | undefined;
  #nextId = 1;

  constructor(auth: AuthSource, handlers: EventHandlers) {
    this.#auth = auth;
    this.#handlers = handlers;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#attempt = 0;
    this.#forceGrant = false;
    void this.#connect();
  }

  stop(): void {
    this.#running = false;
    clearTimeout(this.#reconnectTimer);
    this.#teardownSocket();
  }

  #teardownSocket(): void {
    clearInterval(this.#pingTimer);
    clearTimeout(this.#pongTimer);
    const socket = this.#socket;
    this.#socket = undefined;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    }
  }

  #scheduleReconnect(): void {
    if (!this.#running) return;
    this.#teardownSocket();
    const delay =
      RECONNECT_DELAYS_MS[Math.min(this.#attempt, RECONNECT_DELAYS_MS.length - 1)] ?? 60_000;
    this.#attempt++;
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = setTimeout(() => void this.#connect(), delay);
  }

  async #connect(): Promise<void> {
    if (!this.#running) return;
    // A fresh token after a refused one, and every third attempt.
    const force = this.#forceGrant || (this.#attempt > 0 && this.#attempt % 3 === 0);
    this.#forceGrant = false;
    let grant;
    try {
      grant = await this.#auth.grant(force);
    } catch {
      this.#scheduleReconnect();
      return;
    }
    const server = grant.servers[this.#attempt % Math.max(grant.servers.length, 1)];
    if (!server || !this.#running) {
      this.#scheduleReconnect();
      return;
    }
    const url = new URL('/api/websocket', server);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      this.#scheduleReconnect();
      return;
    }
    this.#socket = socket;
    const subscribeId = this.#nextId++;
    let subscribed = false;
    // Only ever acts on this socket: a newer connection must not be torn down.
    const connectTimer = setTimeout(() => {
      if (this.#socket === socket && !subscribed) this.#scheduleReconnect();
    }, CONNECT_TIMEOUT_MS);
    socket.onerror = () => undefined;
    socket.onclose = () => {
      clearTimeout(connectTimer);
      this.#scheduleReconnect();
    };
    socket.onmessage = (message) => {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(String(message.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      switch (data.type) {
        case 'auth_required':
          socket.send(JSON.stringify({ type: 'auth', access_token: grant.accessToken }));
          return;
        case 'auth_ok':
          socket.send(JSON.stringify({ id: subscribeId, type: 'ha_secure_keypass/subscribe' }));
          return;
        case 'auth_invalid':
          // Refresh before the next try. If Home Assistant refuses the
          // refresh too (revoked), the service worker signs out and the
          // vault locks, so a dead token is not tried again and again
          // (each try counts as a failed login in Home Assistant).
          this.#forceGrant = true;
          this.#scheduleReconnect();
          return;
        case 'result':
          if (data.id === subscribeId) {
            clearTimeout(connectTimer);
            if (data.success !== true) {
              this.#scheduleReconnect();
              return;
            }
            subscribed = true;
            this.#attempt = 0;
            this.#startPings(socket);
            this.#handlers.onConnected();
          }
          return;
        case 'pong':
          clearTimeout(this.#pongTimer);
          return;
        case 'event': {
          if (data.id !== subscribeId) return;
          const event = parseServerEvent(data.event);
          if (event) this.#handlers.onEvent(event);
          return;
        }
        default:
      }
    };
  }

  #startPings(socket: WebSocket): void {
    clearInterval(this.#pingTimer);
    this.#pingTimer = setInterval(() => {
      if (socket !== this.#socket) return;
      try {
        socket.send(JSON.stringify({ id: this.#nextId++, type: 'ping' }));
      } catch {
        this.#scheduleReconnect();
        return;
      }
      clearTimeout(this.#pongTimer);
      this.#pongTimer = setTimeout(() => this.#scheduleReconnect(), PONG_TIMEOUT_MS);
    }, PING_EVERY_MS);
  }
}
