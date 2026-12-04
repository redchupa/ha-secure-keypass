/** Page reloads run one at a time, and the last one starts after the last change. */
import { describe, expect, it } from 'vitest';
import { oneAtATime } from '../src/shared/one-at-a-time';

/** A load whose calls end when the test says so. */
function controlledLoad() {
  const calls: { finish: () => void; fail: (error: Error) => void }[] = [];
  let active = 0;
  let mostActive = 0;
  const load = () =>
    new Promise<void>((resolve, reject) => {
      active += 1;
      mostActive = Math.max(mostActive, active);
      calls.push({
        finish: () => {
          active -= 1;
          resolve();
        },
        fail: (error) => {
          active -= 1;
          reject(error);
        },
      });
    });
  return { load, calls, mostActive: () => mostActive };
}

/** Lets pending promise reactions run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('oneAtATime', () => {
  it('runs one load at a time, and once more for any calls made meanwhile', async () => {
    const { load, calls, mostActive } = controlledLoad();
    const refresh = oneAtATime(load);
    const first = refresh();
    await settle();
    expect(calls).toHaveLength(1);

    const second = refresh();
    const third = refresh();
    await settle();
    expect(calls).toHaveLength(1);

    calls[0]!.finish();
    await settle();
    expect(calls).toHaveLength(2);
    calls[1]!.finish();
    await Promise.all([first, second, third]);
    expect(calls).toHaveLength(2);
    expect(mostActive()).toBe(1);
  });

  it('resolves a call only after a load that started after it', async () => {
    const { load, calls } = controlledLoad();
    const refresh = oneAtATime(load);
    void refresh();
    await settle();

    let done = false;
    const late = refresh().then(() => {
      done = true;
    });
    calls[0]!.finish();
    await settle();
    // The first load started before the call: its result may be out of date.
    expect(done).toBe(false);
    expect(calls).toHaveLength(2);

    calls[1]!.finish();
    await late;
    expect(done).toBe(true);
  });

  it('starts afresh once a round has ended', async () => {
    const { load, calls } = controlledLoad();
    const refresh = oneAtATime(load);
    const first = refresh();
    await settle();
    calls[0]!.finish();
    await first;

    const second = refresh();
    await settle();
    expect(calls).toHaveLength(2);
    calls[1]!.finish();
    await second;
    expect(calls).toHaveLength(2);
  });

  it('keeps working after a load fails', async () => {
    const { load, calls } = controlledLoad();
    const refresh = oneAtATime(load);
    const failing = refresh();
    await settle();
    calls[0]!.fail(new Error('offline'));
    await expect(failing).rejects.toThrow('offline');

    const next = refresh();
    await settle();
    expect(calls).toHaveLength(2);
    calls[1]!.finish();
    await expect(next).resolves.toBeUndefined();
  });

  it('keeps working after a load throws at once', async () => {
    let count = 0;
    const refresh = oneAtATime(() => {
      count += 1;
      if (count === 1) throw new Error('at once');
      return Promise.resolve();
    });
    await expect(refresh()).rejects.toThrow('at once');
    await expect(refresh()).resolves.toBeUndefined();
    expect(count).toBe(2);
  });
});
