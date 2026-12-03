/**
 * "Lock all" requests Home Assistant counted for this user (M5). Every
 * subscription starts with the count (`lock_state`), and the frontend
 * subscribes again by itself after a reconnect. A count that moved since the
 * last one seen means a request went by while the connection was down: the
 * frame has to lock as for a live `lock_requested`.
 */

/** The count of a `lock_state` or `lock_requested` event; null if missing or malformed. */
export function lockSeqOf(raw: unknown, event: 'lock_state' | 'lock_requested'): number | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const record = raw as Record<string, unknown>;
  if (record.event !== event) return null;
  const value = record.lock_seq;
  return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : null;
}

export class LockCount {
  #seen: number | null = null;

  /** A subscription's first event. True when a request was missed since the last count. */
  state(lockSeq: number): boolean {
    const missed = this.#seen !== null && this.#seen !== lockSeq;
    this.#seen = lockSeq;
    return missed;
  }

  /** A live request: its count (an older integration sends none) is the new reference. */
  requested(lockSeq: number | null): void {
    if (lockSeq !== null) this.#seen = lockSeq;
  }

  /** A new frame starts locked: nothing to compare with yet. */
  reset(): void {
    this.#seen = null;
  }
}
