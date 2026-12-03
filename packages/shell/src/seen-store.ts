/**
 * Highest vault revision this browser has downloaded or uploaded, per vault
 * (M5 rollback detection, PLAN.md §4.3, §4.10).
 *
 * The frame forgets everything when it locks, so the shell remembers the
 * revision numbers (public metadata, never content) between sessions. When
 * the server later serves an older revision — Home Assistant restored from a
 * backup, or someone replaced the file — the shell tells the frame, which
 * warns the user until they accept the older copy.
 *
 * The numbers live in the Home Assistant origin's localStorage. Code in that
 * origin could change them, which can only cause or hide a warning; it never
 * exposes vault content.
 */

const PREFIX = 'haskp:seen:';

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null; // Storage disabled: rollback detection is best effort.
  }
}

function isRevision(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

export function highestSeen(vaultId: string): number {
  const value = Number(storage()?.getItem(PREFIX + vaultId) ?? 0);
  return isRevision(value) ? value : 0;
}

/** Records a revision this browser saw; the stored value only grows. */
export function noteSeen(vaultId: string, revision: number): void {
  if (!isRevision(revision) || revision <= highestSeen(vaultId)) return;
  try {
    storage()?.setItem(PREFIX + vaultId, String(revision));
  } catch {
    // Quota or private mode: nothing to do.
  }
}

/** The user accepted an older server copy: remember it as the newest seen. */
export function acceptRevision(vaultId: string, revision: number): void {
  if (!isRevision(revision)) return;
  try {
    storage()?.setItem(PREFIX + vaultId, String(revision));
  } catch {
    // As above.
  }
}

export function forgetSeen(vaultId: string): void {
  try {
    storage()?.removeItem(PREFIX + vaultId);
  } catch {
    // As above.
  }
}
