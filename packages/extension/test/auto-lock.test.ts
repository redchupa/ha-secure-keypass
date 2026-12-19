/**
 * "Lock when away": the time without input on the computer counts, asleep
 * or not, never the time since the extension was last used.
 */
import { describe, expect, it } from 'vitest';
import {
  AWAKE_CHECK_MINUTES,
  autoLockStep,
  IDLE_PROBE_SECONDS,
  type AutoLockEvent,
} from '../src/shared/auto-lock';

const MINUTE = 60_000;
const NOW = Date.UTC(2026, 11, 19, 9, 0, 0);
const step = (
  event: AutoLockEvent,
  autoLockMinutes: number,
  deadline?: number,
  lockOnScreenLock = true,
) => autoLockStep(event, { autoLockMinutes, lockOnScreenLock }, deadline, NOW);

describe('lock when away from the computer', () => {
  it('counts from the last input once the computer goes idle', () => {
    expect(IDLE_PROBE_SECONDS).toBe(60);
    expect(step({ kind: 'idle' }, 15)).toEqual({ kind: 'arm', when: NOW + 14 * MINUTE });
    // Eight hours, past chrome.idle's own four-hour threshold.
    expect(step({ kind: 'idle' }, 480)).toEqual({ kind: 'arm', when: NOW + 479 * MINUTE });
  });

  it('locks at once when the chosen time is the minute Chrome waits for idle', () => {
    expect(step({ kind: 'idle' }, 1)).toEqual({ kind: 'lock', reason: 'idle' });
  });

  it('stops counting when input comes back in time', () => {
    expect(step({ kind: 'active' }, 15, NOW + MINUTE)).toEqual({ kind: 'clear' });
    expect(step({ kind: 'active' }, 15)).toEqual({ kind: 'clear' });
  });

  it('locks when input comes back after the deadline (slept through the alarm)', () => {
    expect(step({ kind: 'active' }, 15, NOW - 1)).toEqual({ kind: 'lock', reason: 'idle' });
  });

  it('locks with the screen when chosen', () => {
    expect(step({ kind: 'locked' }, 15)).toEqual({ kind: 'lock', reason: 'screen' });
  });

  it('otherwise counts a locked screen as time away, keeping an earlier start', () => {
    expect(step({ kind: 'locked' }, 15, undefined, false)).toEqual({
      kind: 'arm',
      when: NOW + 15 * MINUTE,
    });
    // Idle first, then the screen locked: the count already runs.
    expect(step({ kind: 'locked' }, 15, NOW + 3 * MINUTE, false)).toEqual({
      kind: 'arm',
      when: NOW + 3 * MINUTE,
    });
  });

  it('never moves a running count later', () => {
    expect(step({ kind: 'idle' }, 15, NOW + 2 * MINUTE)).toEqual({
      kind: 'arm',
      when: NOW + 2 * MINUTE,
    });
  });

  describe('time asleep', () => {
    const check = (lateMinutes: number, userActive: boolean): AutoLockEvent => ({
      kind: 'awake_check',
      scheduledTime: NOW - lateMinutes * MINUTE,
      userActive,
    });

    it('checks every few minutes and ignores a check that came on time', () => {
      expect(AWAKE_CHECK_MINUTES).toBe(5);
      expect(step(check(0, true), 15)).toEqual({ kind: 'keep' });
      expect(step(check(0.5, false), 15)).toEqual({ kind: 'keep' });
    });

    it('locks after sleeping longer than the chosen time, even if input came first', () => {
      // A lid closed right after typing: no idle event before the sleep.
      expect(step(check(600, true), 15)).toEqual({ kind: 'lock', reason: 'idle' });
      expect(step(check(600, false), 480)).toEqual({ kind: 'lock', reason: 'idle' });
    });

    it('keeps the vault open after a shorter sleep when the user is back', () => {
      expect(step(check(10, true), 15)).toEqual({ kind: 'clear' });
    });

    it('counts a shorter sleep as time away while the user is not back', () => {
      // The screen was locked on waking and "lock with the screen" is off.
      expect(step(check(10, false), 15, undefined, false)).toEqual({
        kind: 'arm',
        when: NOW + 5 * MINUTE,
      });
    });

    it('keeps an earlier deadline from before the sleep', () => {
      expect(step(check(3, false), 15, NOW + MINUTE)).toEqual({ kind: 'arm', when: NOW + MINUTE });
      expect(step(check(3, true), 15, NOW - MINUTE)).toEqual({ kind: 'lock', reason: 'idle' });
    });
  });
});
