/**
 * "Lock when away" (PLAN.md §4.8): the vault locks once the computer has
 * had no keyboard or mouse input for the chosen minutes, and at once when
 * the computer locks if the user chose that. Using the extension does not
 * count: a vault stays open while its user works in any tab or program.
 *
 * Chrome reports "idle" IDLE_PROBE_SECONDS after the last input, "locked"
 * when the screen locks and "active" when input comes back. While the user
 * is away, the lock deadline is an alarm (chrome.idle's own threshold stops
 * at four hours, short of the eight-hour choice).
 *
 * Time asleep counts as time away. Alarms missed while the computer slept
 * fire when it wakes, so a periodic check that fires late tells how long it
 * slept, even when no idle event came first (a lid closed right after
 * typing) or the screen was locked when it woke.
 */

export const IDLE_PROBE_SECONDS = 60;
/** How often the sleep check runs while the vault is open. */
export const AWAKE_CHECK_MINUTES = 5;
/** A check this late slept through its time (alarms are otherwise on time). */
const LATE_MS = 60_000;

export type AutoLockEvent =
  | { kind: 'idle' }
  | { kind: 'locked' }
  | { kind: 'active' }
  /** The periodic check fired; `userActive`: input in the last minute. */
  | { kind: 'awake_check'; scheduledTime: number; userActive: boolean };

export type AutoLockStep =
  | { kind: 'lock'; reason: 'idle' | 'screen' }
  /** Away: lock at `when` unless input comes back first. */
  | { kind: 'arm'; when: number }
  /** Back at the computer in time. */
  | { kind: 'clear' }
  | { kind: 'keep' };

/**
 * What to do about an event. `deadline` is the armed lock time while the
 * user is away (the alarm's time), undefined while they are at the computer.
 */
export function autoLockStep(
  event: AutoLockEvent,
  settings: { autoLockMinutes: number; lockOnScreenLock: boolean },
  deadline: number | undefined,
  now: number,
): AutoLockStep {
  const limit = settings.autoLockMinutes * 60_000;
  // Away since `since`, or since earlier when already away.
  const awayFrom = (since: number): AutoLockStep => {
    const when = Math.min(deadline ?? Number.POSITIVE_INFINITY, since + limit);
    return when <= now ? { kind: 'lock', reason: 'idle' } : { kind: 'arm', when };
  };
  switch (event.kind) {
    case 'active':
      // Back after the deadline means the computer slept through the alarm.
      return deadline !== undefined && deadline <= now
        ? { kind: 'lock', reason: 'idle' }
        : { kind: 'clear' };
    case 'idle':
      return awayFrom(now - IDLE_PROBE_SECONDS * 1000);
    case 'locked':
      return settings.lockOnScreenLock ? { kind: 'lock', reason: 'screen' } : awayFrom(now);
    case 'awake_check': {
      if (now - event.scheduledTime < LATE_MS) return { kind: 'keep' };
      // Asleep from the check's time at the latest until now.
      const step = awayFrom(event.scheduledTime);
      return step.kind === 'arm' && event.userActive ? { kind: 'clear' } : step;
    }
  }
}
