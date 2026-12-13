/** M11 clipboard countdown: when a copied secret leaves the clipboard. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClipboardService } from '../src/clipboard';

afterEach(() => {
  vi.useRealTimers();
});

describe('clipboard countdown (M11)', () => {
  it('knows when the secret is cleared, and forgets it only once the clipboard is empty', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const written: string[] = [];
    let release: () => void = () => {};
    const service = new ClipboardService({
      writeText: (text) => {
        written.push(text);
        // The clearing write waits until the test lets it finish.
        return text === ''
          ? new Promise<void>((resolve) => (release = resolve))
          : Promise.resolve();
      },
    });
    const changes: (number | null)[] = [];
    service.onChange(() => changes.push(service.clearAt));

    await service.copy('secret', 10);
    expect(service.clearAt).toBe(1_010_000);

    const clearing = service.clear();
    expect(service.clearAt).toBe(1_010_000);
    release();
    await clearing;
    expect(service.clearAt).toBeNull();
    expect(written).toEqual(['secret', '']);
    expect(changes).toEqual([1_010_000, null]);

    // Not a secret: nothing to count down.
    await service.copy('user@example.com', 0);
    expect(service.clearAt).toBeNull();
  });
});
