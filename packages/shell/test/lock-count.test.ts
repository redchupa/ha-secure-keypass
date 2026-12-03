/**
 * Panel shell: the "lock all" count that starts every subscription (M5). The
 * Home Assistant frontend subscribes again after a reconnect; a count that
 * moved meanwhile means a request was missed and the frame must lock.
 */
import { describe, expect, it } from 'vitest';
import { LockCount, lockSeqOf } from '../src/lock-count';

describe('"lock all" count in the panel shell', () => {
  it('locks for a request missed while the connection was down', () => {
    const count = new LockCount();
    expect(count.state(2)).toBe(false); // the panel's first subscription
    expect(count.state(2)).toBe(false); // reconnected, nothing happened
    expect(count.state(3)).toBe(true); // reconnected after a "lock all"
    expect(count.state(3)).toBe(false);
  });

  it('takes the count of a live request, so the next reconnect does not lock again', () => {
    const count = new LockCount();
    count.state(0);
    count.requested(1);
    expect(count.state(1)).toBe(false);
    // An older integration sends no count: nothing to go by.
    count.requested(null);
    expect(count.state(1)).toBe(false);
  });

  it('starts over for a new frame (which starts locked)', () => {
    const count = new LockCount();
    count.state(5);
    count.reset();
    expect(count.state(7)).toBe(false);
  });

  it('reads the count only from the event it belongs to', () => {
    expect(lockSeqOf({ event: 'lock_state', lock_seq: 4 }, 'lock_state')).toBe(4);
    expect(lockSeqOf({ event: 'lock_requested', lock_seq: 4 }, 'lock_state')).toBeNull();
    expect(lockSeqOf({ event: 'lock_requested', lock_seq: 4 }, 'lock_requested')).toBe(4);
    for (const bad of [undefined, null, -1, 1.5, '4', 2 ** 53]) {
      expect(lockSeqOf({ event: 'lock_state', lock_seq: bad }, 'lock_state')).toBeNull();
    }
    expect(lockSeqOf(null, 'lock_state')).toBeNull();
    expect(lockSeqOf('lock_state', 'lock_state')).toBeNull();
  });
});
