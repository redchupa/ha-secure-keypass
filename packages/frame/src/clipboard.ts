/**
 * Copies inside the frame (allowed by `allow="clipboard-write"`, spike S2) and
 * clears the clipboard after the configured delay. Plaintext never goes to
 * the shell.
 */
export interface ClipboardAdapter {
  writeText(text: string): Promise<void>;
}

/** Clipboard API first, then the execCommand fallback verified in S2. */
export function browserClipboard(doc: Document = document): ClipboardAdapter {
  return {
    async writeText(text: string): Promise<void> {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch {
        // Falls through to execCommand, e.g. when the document lost focus.
      }
      const area = doc.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.setAttribute('aria-hidden', 'true');
      area.className = 'clipboard-helper';
      doc.body.append(area);
      area.select();
      const ok = doc.execCommand('copy');
      area.remove();
      if (!ok) throw new Error('copy failed');
    },
  };
}

export class ClipboardService {
  readonly #adapter: ClipboardAdapter;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #pendingClear = false;
  /** When the clipboard will be cleared (ms since the epoch), or null (M11 countdown). */
  clearAt: number | null = null;
  readonly #listeners = new Set<() => void>();

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #setClearAt(value: number | null): void {
    if (value === this.clearAt) return;
    this.clearAt = value;
    for (const listener of this.#listeners) listener();
  }

  constructor(adapter: ClipboardAdapter) {
    this.#adapter = adapter;
  }

  /** Copies `text`; clears after `clearAfterSeconds` (0 = never). */
  async copy(text: string, clearAfterSeconds: number): Promise<boolean> {
    try {
      await this.#adapter.writeText(text);
    } catch {
      return false;
    }
    clearTimeout(this.#timer);
    this.#pendingClear = false;
    if (clearAfterSeconds > 0) {
      this.#timer = setTimeout(() => void this.clear(), clearAfterSeconds * 1000);
      this.#setClearAt(Date.now() + clearAfterSeconds * 1000);
    } else {
      this.#setClearAt(null);
    }
    return true;
  }

  /** Overwrites the clipboard; retried on the next focus if the page was hidden. */
  async clear(): Promise<void> {
    clearTimeout(this.#timer);
    try {
      await this.#adapter.writeText('');
      this.#pendingClear = false;
    } catch {
      this.#pendingClear = true;
    }
    // The countdown goes once the clipboard really is empty (or will be on focus).
    this.#setClearAt(null);
  }

  /** Call on focus/visibility changes. */
  async retryPendingClear(): Promise<void> {
    if (this.#pendingClear) await this.clear();
  }
}
