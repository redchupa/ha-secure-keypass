/**
 * Helpers for the extension pages shown inside web pages (login menu, save
 * banner) and the HTTP authentication window.
 *
 * Clickjacking (PLAN.md §4.8): a page can cover our iframe with its own
 * content, make it transparent or move it under the pointer just before a
 * click. These pages act only after they have been fully visible for a
 * moment, per IntersectionObserver v2 (`trackVisibility`: not covered, no
 * opacity below 1, no transform or filter, in the whole frame tree). Where
 * the browser cannot tell, they refuse and point to the toolbar button.
 */
import { applyAppearance } from './appearance';
import { applyLanguage } from './i18n';
import { isErrorReply, ExtensionError } from './messages';
import type { PageRequest } from './page-messages';
import { sanitizeSettings, type ExtensionSettings } from './settings';

type WithoutTo<T> = T extends unknown ? Omit<T, 'to'> : never;

export async function askWorker<T>(message: WithoutTo<PageRequest>): Promise<T> {
  const reply: unknown = await chrome.runtime.sendMessage({ to: 'background', ...message });
  if (isErrorReply(reply)) throw new ExtensionError(reply.error);
  return reply as T;
}

/** Settings straight from storage (these pages are trusted extension contexts). */
export async function pageSettings(): Promise<ExtensionSettings> {
  const { settings } = await chrome.storage.local.get('settings');
  const value = sanitizeSettings(settings);
  applyLanguage(value.language);
  applyAppearance(value);
  return value;
}

interface VisibilityEntry extends IntersectionObserverEntry {
  readonly isVisible?: boolean;
}

/** Time the page must have been fully visible before a click counts. */
export const ARM_DELAY_MS = 400;

export class VisibilityGuard {
  readonly supported: boolean;
  #since: number | null = null;
  #observer: IntersectionObserver | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #onChange: (armed: boolean) => void;

  constructor(target: Element, onChange: (armed: boolean) => void) {
    this.#onChange = onChange;
    this.supported =
      typeof IntersectionObserverEntry !== 'undefined' &&
      'isVisible' in IntersectionObserverEntry.prototype;
    if (!this.supported) return;
    const options = {
      threshold: [0, 0.99, 1],
      trackVisibility: true,
      delay: 100,
    } as IntersectionObserverInit;
    this.#observer = new IntersectionObserver((entries) => {
      const entry = entries.at(-1) as VisibilityEntry | undefined;
      const visible = Boolean(
        entry &&
        entry.isIntersecting &&
        entry.isVisible === true &&
        entry.intersectionRatio >= 0.99,
      );
      clearTimeout(this.#timer);
      if (!visible) {
        this.#since = null;
        this.#onChange(false);
        return;
      }
      this.#since ??= performance.now();
      this.#timer = setTimeout(() => this.#onChange(this.armed), ARM_DELAY_MS + 20);
    }, options);
    this.#observer.observe(target);
  }

  /** Fully visible, long enough: a click now is the user's. */
  get armed(): boolean {
    return (
      this.supported && this.#since !== null && performance.now() - this.#since >= ARM_DELAY_MS
    );
  }

  disconnect(): void {
    this.#observer?.disconnect();
    clearTimeout(this.#timer);
  }
}
