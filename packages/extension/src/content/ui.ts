/**
 * What the content script draws in a page (PLAN.md §4.8 "인라인 UI"):
 *
 * - icons in login fields: buttons in a closed shadow root;
 * - the login menu and the save banner: extension pages (`menu.html`,
 *   `banner.html`) in iframes. Their origin is the extension's, with a URL
 *   that changes every session (`use_dynamic_url`), so the page can neither
 *   read the logins listed there nor script the buttons.
 *
 * The page can still restyle or cover our host elements; the menu and the
 * banner check their own visibility before acting (clickjacking, see
 * menu/app.ts).
 */
import { MENU_MAX_HEIGHT, MENU_MIN_HEIGHT } from '../shared/menu-frame';
import type { IntegrationState, MenuMode } from '../shared/page-messages';
import type { BannerPosition } from '../shared/settings';
import { isVisible, OWN_ATTRIBUTE } from './fields';

const Z = '2147483647';
const MENU_WIDTH = 340;
const BANNER_HEIGHT = 76;

/** A host element with a closed shadow root that page CSS cannot reach into. */
function makeHost(style: string): { host: HTMLElement; root: ShadowRoot } {
  const host = document.createElement('haskp-ui');
  host.setAttribute(OWN_ATTRIBUTE, '');
  host.setAttribute(
    'style',
    `all: initial !important; position: fixed !important; z-index: ${Z} !important; ${style}`,
  );
  const root = host.attachShadow({ mode: 'closed' });
  return { host, root };
}

function mount(host: HTMLElement): void {
  // Last child of <html>: above page content with the same z-index.
  document.documentElement.append(host);
}

const KEY_PATH =
  'M7 14C5.9 14 5 13.1 5 12S5.9 10 7 10 9 10.9 9 12 8.1 14 7 14M12.65 10C11.83 7.67 9.61 6 7 6C3.69 6 1 8.69 1 12S3.69 18 7 18C9.61 18 11.83 16.33 12.65 14H17V18H21V14H23V10H12.65Z';
const CLOCK_PATH =
  'M12 20A8 8 0 0 0 20 12A8 8 0 0 0 12 4A8 8 0 0 0 4 12A8 8 0 0 0 12 20M12 2A10 10 0 0 1 22 12A10 10 0 0 1 12 22C6.47 22 2 17.5 2 12A10 10 0 0 1 12 2M12.5 7V12.25L17 14.92L16.25 16.15L11 13V7H12.5Z';
const DICE_PATH =
  'M5 3H19A2 2 0 0 1 21 5V19A2 2 0 0 1 19 21H5A2 2 0 0 1 3 19V5A2 2 0 0 1 5 3M7.5 6A1.5 1.5 0 0 0 6 7.5A1.5 1.5 0 0 0 7.5 9A1.5 1.5 0 0 0 9 7.5A1.5 1.5 0 0 0 7.5 6M16.5 15A1.5 1.5 0 0 0 15 16.5A1.5 1.5 0 0 0 16.5 18A1.5 1.5 0 0 0 18 16.5A1.5 1.5 0 0 0 16.5 15M12 10.5A1.5 1.5 0 0 0 10.5 12A1.5 1.5 0 0 0 12 13.5A1.5 1.5 0 0 0 13.5 12A1.5 1.5 0 0 0 12 10.5Z';

const PATHS: Record<MenuMode, string> = {
  login: KEY_PATH,
  totp: CLOCK_PATH,
  generator: DICE_PATH,
};

interface Icon {
  field: HTMLInputElement;
  mode: MenuMode;
  button: HTMLButtonElement;
}

/** Icons in login fields, kept on top of their fields as the page scrolls. */
export class IconLayer {
  readonly #host: HTMLElement;
  readonly #root: ShadowRoot;
  #icons: Icon[] = [];
  #state: IntegrationState = 'locked';
  #frame = 0;
  readonly #onActivate: (field: HTMLInputElement, mode: MenuMode) => void;
  #hidden = false;

  constructor(
    onActivate: (field: HTMLInputElement, mode: MenuMode) => void,
    labels: Record<MenuMode, string>,
  ) {
    this.#onActivate = onActivate;
    const { host, root } = makeHost('inset: 0 !important; pointer-events: none !important;');
    this.#host = host;
    this.#root = root;
    const style = document.createElement('style');
    style.textContent = `
      button { all: initial; position: absolute; box-sizing: border-box; display: flex;
        align-items: center; justify-content: center; border-radius: 4px; cursor: pointer;
        pointer-events: auto; background: transparent; }
      button:hover, button:focus-visible { background: rgba(3, 169, 244, 0.15); outline: none; }
      svg { width: 100%; height: 100%; fill: #9e9e9e; }
      :host([data-state="ready"]) svg { fill: #03a9f4; }
    `;
    root.append(style);
    this.#labels = labels;
    addEventListener('scroll', () => this.#schedule(), { capture: true, passive: true });
    addEventListener('resize', () => this.#schedule(), { passive: true });
  }

  readonly #labels: Record<MenuMode, string>;

  setState(state: IntegrationState): void {
    this.#state = state;
    this.#host.dataset.state = state;
  }

  /** Shows exactly these icons (one per field). */
  sync(wanted: readonly { field: HTMLInputElement; mode: MenuMode }[]): void {
    const keep: Icon[] = [];
    for (const icon of this.#icons) {
      if (wanted.some((w) => w.field === icon.field && w.mode === icon.mode)) keep.push(icon);
      else icon.button.remove();
    }
    for (const want of wanted) {
      if (keep.some((icon) => icon.field === want.field)) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.tabIndex = -1;
      button.setAttribute('aria-label', this.#labels[want.mode]);
      button.title = this.#labels[want.mode];
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', PATHS[want.mode]);
      svg.append(path);
      button.append(svg);
      button.addEventListener('click', (event) => {
        if (!event.isTrusted) return;
        event.preventDefault();
        event.stopPropagation();
        // The page may have hidden or replaced the field since the icon was
        // drawn (another field can be in its place): only a visible field counts.
        if (!want.field.isConnected || !isVisible(want.field)) {
          button.style.display = 'none';
          return;
        }
        this.#onActivate(want.field, want.mode);
      });
      // Keep focus in the field: clicking the icon must not blur it first.
      button.addEventListener('mousedown', (event) => event.preventDefault());
      this.#root.append(button);
      keep.push({ field: want.field, mode: want.mode, button });
    }
    this.#icons = keep;
    if (this.#icons.length > 0 && !this.#host.isConnected) mount(this.#host);
    if (this.#icons.length === 0) this.#host.remove();
    this.#schedule();
  }

  /** Moves the icons to their fields again (the page changed). */
  reposition(): void {
    this.#schedule();
  }

  /** Hides every icon while a menu is open, so none is drawn above the menu. */
  setHidden(hidden: boolean): void {
    this.#hidden = hidden;
    this.#schedule();
  }

  #schedule(): void {
    if (this.#frame) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      this.#place();
    });
  }

  #place(): void {
    for (const icon of this.#icons) {
      const rect = icon.field.getBoundingClientRect();
      const visible =
        icon.field.isConnected &&
        !this.#hidden &&
        rect.width > 30 &&
        rect.height > 10 &&
        rect.bottom > 0 &&
        rect.top < innerHeight;
      if (!visible) {
        icon.button.style.display = 'none';
        continue;
      }
      const size = Math.max(14, Math.min(22, rect.height - 8));
      icon.button.style.display = 'flex';
      icon.button.style.width = `${size + 4}px`;
      icon.button.style.height = `${size + 4}px`;
      icon.button.style.padding = '2px';
      icon.button.style.left = `${rect.right - size - 10}px`;
      icon.button.style.top = `${rect.top + (rect.height - size - 4) / 2}px`;
    }
  }

  destroy(): void {
    this.#icons = [];
    this.#host.remove();
  }

  get state(): IntegrationState {
    return this.#state;
  }
}

/**
 * The login menu: an extension page in an iframe under the field (above it
 * when there is no room below). Its height is the menu's own: it opens at an
 * estimate and the menu page asks for its measured height (`resize`).
 */
export class MenuFrame {
  #host: HTMLElement | null = null;
  #field: HTMLInputElement | null = null;
  #token = '';
  /** The height the menu wants (before the viewport limit). */
  #height = MENU_MAX_HEIGHT;
  /** The height the frame has. */
  #applied = 0;
  /** The side of the field the menu opened on, kept while it fits there. */
  #above = false;
  #frame = 0;
  readonly #onClose: () => void;
  readonly #reposition = () => this.#schedule();

  constructor(onClose: () => void) {
    this.#onClose = onClose;
  }

  get field(): HTMLInputElement | null {
    return this.#field;
  }

  get isOpen(): boolean {
    return this.#host !== null;
  }

  /** The host element (to tell clicks on the menu from clicks on the page). */
  get host(): HTMLElement | null {
    return this.#host;
  }

  /** Opens the menu `height` tall (menuHeightEstimate, menu-frame.ts). */
  open(field: HTMLInputElement, token: string, label: string, height: number): void {
    this.close(false);
    this.#token = token;
    this.#height = height;
    this.#above = false;
    // Small frames get a smaller menu (#place): it must fit entirely, or it
    // never counts as visible (clickjacking guard in the menu page).
    const { host, root } = makeHost('opacity: 1 !important; display: block !important;');
    const frame = document.createElement('iframe');
    frame.src = `${chrome.runtime.getURL('menu.html')}#${token}`;
    frame.title = label;
    frame.setAttribute(
      'style',
      'all: initial; display: block; width: 100%; height: 100%; border: 0; border-radius: 8px; ' +
        'box-shadow: 0 4px 16px rgba(0,0,0,0.25); background: transparent; color-scheme: normal;',
    );
    root.append(frame);
    this.#host = host;
    this.#field = field;
    mount(host);
    this.#place();
    addEventListener('scroll', this.#reposition, { capture: true, passive: true });
    addEventListener('resize', this.#reposition, { passive: true });
  }

  close(notify = true): void {
    if (!this.#host) return;
    this.#host.remove();
    this.#host = null;
    this.#field = null;
    this.#token = '';
    removeEventListener('scroll', this.#reposition, { capture: true });
    removeEventListener('resize', this.#reposition);
    if (notify) this.#onClose();
  }

  /**
   * The open menu (`token`) measured its content (`menu_resize`, already
   * checked): the frame takes that height now. Returns the height applied
   * (less when the viewport is smaller), or null for another menu.
   */
  resize(token: string, height: number): number | null {
    if (!this.#host || !this.#token || token !== this.#token) return null;
    this.#height = height;
    this.#place();
    return this.#host ? this.#applied : null;
  }

  #schedule(): void {
    if (this.#frame) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      this.#place();
    });
  }

  #place(): void {
    if (!this.#host || !this.#field) return;
    if (!this.#field.isConnected) {
      this.close();
      return;
    }
    const rect = this.#field.getBoundingClientRect();
    const width = Math.max(160, Math.min(MENU_WIDTH, innerWidth - 8));
    const height = Math.max(
      MENU_MIN_HEIGHT,
      Math.min(this.#height, MENU_MAX_HEIGHT, innerHeight - 8),
    );
    const fitsBelow = innerHeight - rect.bottom - 8 >= height;
    const fitsAbove = rect.top - 8 >= height;
    // A menu that grows or shrinks stays on its side while it fits there: it
    // keeps its edge at the field instead of jumping across it.
    this.#above = fitsAbove && (this.#above || !fitsBelow);
    let top: number;
    if (this.#above) top = rect.top - height - 4;
    else if (fitsBelow) top = rect.bottom + 4;
    else top = innerHeight - height - 4; // no room either side: stay inside the view
    const left = Math.max(4, Math.min(rect.left, innerWidth - width - 4));
    this.#applied = height;
    this.#host.style.setProperty('width', `${width}px`, 'important');
    this.#host.style.setProperty('height', `${height}px`, 'important');
    this.#host.style.setProperty('top', `${Math.max(4, top)}px`, 'important');
    this.#host.style.setProperty('left', `${left}px`, 'important');
  }
}

/** The save banner: an extension page in an iframe across the top or bottom. */
export class BannerFrame {
  #host: HTMLElement | null = null;

  get isOpen(): boolean {
    return this.#host !== null;
  }

  show(position: BannerPosition, label: string): void {
    this.close();
    const edge = position === 'bottom' ? 'bottom: 0 !important;' : 'top: 0 !important;';
    const { host, root } = makeHost(
      `${edge} left: 0 !important; width: 100% !important; height: ${BANNER_HEIGHT}px !important; opacity: 1 !important; display: block !important;`,
    );
    const frame = document.createElement('iframe');
    frame.src = chrome.runtime.getURL('banner.html');
    frame.title = label;
    frame.setAttribute(
      'style',
      'all: initial; display: block; width: 100%; height: 100%; border: 0; background: transparent; color-scheme: normal;',
    );
    root.append(frame);
    this.#host = host;
    mount(host);
  }

  close(): void {
    this.#host?.remove();
    this.#host = null;
  }
}
