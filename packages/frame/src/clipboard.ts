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
  }

  /** Call on focus/visibility changes. */
  async retryPendingClear(): Promise<void> {
    if (this.#pendingClear) await this.clear();
  }
}
