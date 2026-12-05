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

/**
 * Chrome drops clicks in a frame that tracks its visibility (as these pages
 * do) for 500 ms after the frame changes size or moves, so that a frame moved
 * under the pointer cannot be clicked. A guard told about size changes
 * (`resizes`) stays unarmed a little longer than that after each one: it is
 * armed only when a click would really reach the page.
 */
export const RESIZE_SETTLE_MS = 600;

export class VisibilityGuard {
  readonly supported: boolean;
  #since: number | null = null;
  /** Not armed before this time (performance.now()): the frame changed size. */
  #settled = 0;
  /** Size changes on their way (hold()). */
  #holds = 0;
  #observer: IntersectionObserver | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #onChange: (armed: boolean) => void;
  readonly #onResize = (): void => {
    this.#settled = performance.now() + RESIZE_SETTLE_MS;
    this.#update();
  };

  constructor(
    target: Element,
    onChange: (armed: boolean) => void,
    options: { resizes?: boolean } = {},
  ) {
    this.#onChange = onChange;
    this.supported =
      typeof IntersectionObserverEntry !== 'undefined' &&
      'isVisible' in IntersectionObserverEntry.prototype;
    if (!this.supported) return;
    // Registered before any other resize listener of the page: the settle
    // time is set before anything waiting for the new size runs.
    if (options.resizes) addEventListener('resize', this.#onResize);
    const init = {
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
      if (visible) this.#since ??= performance.now();
      else this.#since = null;
      this.#update();
    }, init);
    this.#observer.observe(target);
  }

  /** Fully visible, long enough, size settled: a click now is the user's. */
  get armed(): boolean {
    const now = performance.now();
    return (
      this.supported &&
      this.#since !== null &&
      this.#holds === 0 &&
      now - this.#since >= ARM_DELAY_MS &&
      now >= this.#settled
    );
  }

  /**
   * Not armed for now because the frame is taking a new size (hold() or a
   * resize event), which is nothing the page did: Chrome drops clicks then
   * too. A click now is refused without warning the user.
   */
  get settling(): boolean {
    return this.#holds > 0 || performance.now() < this.#settled;
  }

  /**
   * The page is about to ask for another frame size: not armed until the
   * returned function is called (once the frame has its new size).
   */
  hold(): () => void {
    let held = true;
    this.#holds += 1;
    this.#update();
    return () => {
      if (!held) return;
      held = false;
      this.#holds -= 1;
      this.#update();
    };
  }

  disconnect(): void {
    this.#observer?.disconnect();
    clearTimeout(this.#timer);
    removeEventListener('resize', this.#onResize);
  }

  /** Reports the state now and, while it may still arm, again when it can. */
  #update(): void {
    clearTimeout(this.#timer);
    const armed = this.armed;
    this.#onChange(armed);
    if (armed || this.#since === null || this.#holds > 0) return;
    const at = Math.max(this.#since + ARM_DELAY_MS, this.#settled);
    this.#timer = setTimeout(() => this.#update(), Math.max(0, at - performance.now()) + 20);
  }
}
