/**
 * One reload at a time, for the popup and the options page.
 *
 * Both pages reload their state from the service worker whenever something
 * changes: a storage change, an engine broadcast, an action of their own.
 * Those reloads used to overlap and could finish out of order. One that had
 * waited for the offscreen engine to start finished last and brought back
 * what had changed since: the options page lost the user's name right after
 * signing in, and the popup could show a vault it had just unlocked as locked.
 */

/**
 * Wraps `load` so that it runs one call at a time. Calls made while it runs
 * make it run once more afterwards (any number of them: once), so the last
 * load starts after the last call, and every call resolves after a load that
 * started after it.
 *
 * `load` should handle its own errors. One that fails ends the round: its
 * callers get the error, and the next call starts afresh.
 */
export function oneAtATime(load: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;
  const round = async (): Promise<void> => {
    try {
      do {
        again = false;
        await load();
      } while (again);
    } finally {
      running = null;
    }
  };
  return () => {
    if (running) {
      again = true;
      return running;
    }
    // Started from a microtask so that `running` is set before the round can
    // end, even when `load` throws at once.
    running = Promise.resolve().then(round);
    return running;
  };
}
