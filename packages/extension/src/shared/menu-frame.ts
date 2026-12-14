/**
 * The login menu's frame, as the page script (content.js) and the menu page
 * share it: the menu session token, the frame's size and the `menu_resize`
 * command. Nothing is imported at run time: the page script runs in every
 * frame, and page-messages.ts would bring the shared shape helpers and the
 * settings defaults with it.
 *
 * The frame fits the menu's content. The menu page measures itself and asks
 * for a height (`menu.resize`); the service worker passes it to the document
 * that opened the menu (`menu_resize`), whose page script sizes the frame:
 * never above MENU_MAX_HEIGHT (the list scrolls) nor taller than the page's
 * viewport. The menu document itself is never taller than its frame, so the
 * frame never hides part of it (clickjacking guard, page-ui.ts).
 *
 * The frame opens at menuHeightEstimate(), the menu's exact height for a
 * list of logins, a one-line message or the locked menu with its "Unlock"
 * button (MENU_LAYOUT is the menu's own CSS),
 * so that most menus are never resized: a menu that is resized takes no
 * click until its new size has settled (VisibilityGuard, page-ui.ts).
 *
 * The page can measure the frame. Its height tells how many logins are
 * listed (up to five fit) and which view is shown, never any vault text:
 * titles and user names stay on one line, and the access question always
 * takes the full height.
 */
import type { IntegrationState, MenuMode, MenuResize } from './page-messages';

export const MENU_MAX_HEIGHT = 300;
export const MENU_MIN_HEIGHT = 64;

/** The menu's fixed sizes in CSS pixels (menu/app.ts styles are built from these). */
export const MENU_LAYOUT = {
  border: 1,
  /** Header, its bottom border included. */
  header: 45,
  /** Around the content, inside the frame's border. */
  padding: 4,
  /** One login: two lines of 20 and 16 px, 4 px padding, 1 px border. */
  row: 46,
  /** A one-line message: 20 px with 12 px padding. */
  message: 44,
  /** Below the locked message: the "Unlock" button (32 px whatever the density) and 12 px. */
  unlock: 44,
  /** The generator (rough: its hint wraps differently per language). */
  generator: 130,
} as const;

/** The menu's height before it has measured itself, from what the page script knows. */
export function menuHeightEstimate(
  mode: MenuMode,
  state: IntegrationState,
  logins: number,
): number {
  const { border, header, padding, row, message, unlock, generator } = MENU_LAYOUT;
  const body =
    state === 'locked'
      ? message + unlock
      : state !== 'ready'
        ? message
        : mode === 'generator'
          ? generator
          : logins > 0
            ? logins * row
            : message;
  const height = 2 * border + header + 2 * padding + body;
  return Math.max(MENU_MIN_HEIGHT, Math.min(MENU_MAX_HEIGHT, height));
}

/** A menu session token (crypto.randomUUID() in the service worker). */
export function isMenuToken(value: unknown): boolean {
  return typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value);
}

export function isMenuHeight(value: unknown): boolean {
  return (
    Number.isSafeInteger(value) &&
    (value as number) >= MENU_MIN_HEIGHT &&
    (value as number) <= MENU_MAX_HEIGHT
  );
}

/**
 * Page script side: a well-formed `menu_resize`, else null. Only the service
 * worker can send it; the page script checks it anyway (exact keys, a token,
 * a height in range) before touching the frame.
 */
export function parseMenuResize(message: unknown): MenuResize | null {
  if (typeof message !== 'object' || message === null || Array.isArray(message)) return null;
  const value = message as Record<string, unknown>;
  const fields = ['kind', 'token', 'height'];
  if (
    Object.keys(value).length !== fields.length ||
    !fields.every((key) => Object.hasOwn(value, key))
  ) {
    return null;
  }
  return value.kind === 'menu_resize' && isMenuToken(value.token) && isMenuHeight(value.height)
    ? (value as unknown as MenuResize)
    : null;
}
