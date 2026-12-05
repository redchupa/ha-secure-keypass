/**
 * Live event stream of the offscreen engine: a token Home Assistant refuses
 * on the WebSocket is refreshed before the next try, so a revoked browser
 * ends its sign-in (and locks) instead of retrying with a dead token. Every
 * subscription, the first and each one after a reconnect, passes on the
 * "lock all" count, so the engine can lock for a request it missed (M5).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventStream, parseServerEvent, type ServerEvent } from '../src/offscreen/events';
import type { AuthSource } from '../src/offscreen/ha-api';
import type { AuthGrant } from '../src/shared/messages';

class FakeSocket {
  static all: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: Record<string, unknown>[] = [];
  closed = false;

  constructor(readonly url: URL) {
    FakeSocket.all.push(this);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    this.closed = true;
  }

  /** A message from Home Assistant. */
  receive(message: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

function authSource(): AuthSource & { forced: boolean[] } {
  let issued = 0;
  const source = {
    forced: [] as boolean[],
    async grant(force: boolean): Promise<AuthGrant> {
      source.forced.push(force);
      issued++;
      return { servers: ['http://ha.test:8123'], accessToken: `at-${issued}`, deviceId: null };
    },
    unauthorized: () => undefined,
  };
  return source;
}

let streams: EventStream[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeSocket);
  FakeSocket.all = [];
  streams = [];
});
afterEach(() => {
  for (const stream of streams) stream.stop();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function start(auth: AuthSource, onConnected = () => undefined): EventStream {
  const stream = new EventStream(auth, { onEvent: () => undefined, onConnected });
  streams.push(stream);
  stream.start();
  return stream;
}

describe('event stream', () => {
  it('asks for a fresh token after Home Assistant refuses one', async () => {
    const auth = authSource();
    start(auth);
    await vi.advanceTimersByTimeAsync(0);
    const first = FakeSocket.all[0]!;
    first.receive({ type: 'auth_required' });
    expect(first.sent).toEqual([{ type: 'auth', access_token: 'at-1' }]);
    first.receive({ type: 'auth_invalid', message: 'Invalid access token or password' });
    expect(first.closed).toBe(true);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(auth.forced).toEqual([false, true]);
    const second = FakeSocket.all[1]!;
    second.receive({ type: 'auth_required' });
    expect(second.sent).toEqual([{ type: 'auth', access_token: 'at-2' }]);
  });

  it('reuses the token when only the connection dropped', async () => {
    const auth = authSource();
    const connected = vi.fn();
    start(auth, connected);
    await vi.advanceTimersByTimeAsync(0);
    const first = FakeSocket.all[0]!;
    first.receive({ type: 'auth_required' });
    first.receive({ type: 'auth_ok', ha_version: '2026.11.3' });
    const subscribe = first.sent.at(-1)!;
    expect(subscribe.type).toBe('ha_secure_keypass/subscribe');
    first.receive({ id: subscribe.id, type: 'result', success: true, result: null });
    expect(connected).toHaveBeenCalledTimes(1);

    first.onclose?.();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(auth.forced).toEqual([false, false]);
    expect(FakeSocket.all).toHaveLength(2);
  });
});

describe('"lock all" count (M5)', () => {
  it('passes on the count that follows every subscription, also after a reconnect', async () => {
    const auth = authSource();
    const events: ServerEvent[] = [];
    const stream = new EventStream(auth, {
      onEvent: (event) => events.push(event),
      onConnected: () => undefined,
    });
    streams.push(stream);
    stream.start();
    for (const [index, count] of [
      [0, 2],
      [1, 3],
    ] as const) {
      await vi.advanceTimersByTimeAsync(index === 0 ? 0 : 1_000);
      const socket = FakeSocket.all[index]!;
      socket.receive({ type: 'auth_required' });
      socket.receive({ type: 'auth_ok', ha_version: '2026.11.3' });
      const subscribe = socket.sent.at(-1)!;
      socket.receive({ id: subscribe.id, type: 'result', success: true, result: null });
      socket.receive({
        id: subscribe.id,
        type: 'event',
        event: { event: 'lock_state', lock_seq: count },
      });
      // Home Assistant restarts: the connection drops.
      socket.onclose?.();
    }
    expect(events).toEqual([
      { event: 'lock_state', lock_seq: 2 },
      { event: 'lock_state', lock_seq: 3 },
    ]);
  });

  it('reads a vault shared with the user (vault_added, M9) and drops a bad id', () => {
    const id = 'c'.repeat(32);
    expect(parseServerEvent({ event: 'vault_added', vault_id: id })).toEqual({
      event: 'vault_added',
      vault_id: id,
    });
    for (const bad of [undefined, 'C'.repeat(32), 'c'.repeat(31), '../vault', 42]) {
      expect(parseServerEvent({ event: 'vault_added', vault_id: bad })).toBeNull();
    }
  });

  it('keeps a lock request with a missing or bad count, and drops a bad lock_state', () => {
    expect(parseServerEvent({ event: 'lock_requested', lock_seq: 4 })).toEqual({
      event: 'lock_requested',
      lock_seq: 4,
    });
    for (const bad of [undefined, -1, 1.5, '4', null, 2 ** 53]) {
      expect(parseServerEvent({ event: 'lock_requested', lock_seq: bad })).toEqual({
        event: 'lock_requested',
      });
      expect(parseServerEvent({ event: 'lock_state', lock_seq: bad })).toBeNull();
    }
  });
});
