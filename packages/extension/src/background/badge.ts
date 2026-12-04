/**
 * Toolbar icon state (PARITY G-2): not connected / sign-in needed / locked /
 * ready. Colour icon only when the vault is open; "!" marks states that need
 * the user in the settings page. The tooltip says which state it is.
 *
 * M7: the monochrome icon (KeePassXC-Browser `useMonochromeToolbarIcon`) is a
 * black glyph on a light toolbar and a white one on a dark toolbar, faded
 * when the vault is not open. It follows the browser's mode, which is what
 * the toolbar shows, not the extension's own theme setting.
 */
import type { ColorScheme } from '../shared/appearance';
import type { UiStatus } from '../shared/messages';
import { t } from '../shared/i18n';

type IconPaths = Readonly<Record<16 | 32, string>>;

const paths = (name: string): IconPaths => ({
  16: `icons/${name}-16.png`,
  32: `icons/${name}-32.png`,
});
const COLOR = paths('icon');
const GRAY = paths('gray');

export interface BadgeLook {
  icon: 'color' | 'gray';
  text: string;
  color: string;
  titleKey: string;
}

export function badgeLook(status: UiStatus): BadgeLook {
  switch (status) {
    case 'ready':
      return { icon: 'color', text: '', color: '#1e6fd9', titleKey: 'ext.badge.ready' };
    case 'locked':
      return { icon: 'gray', text: '', color: '#616161', titleKey: 'ext.badge.locked' };
    case 'login_needed':
      return { icon: 'gray', text: '!', color: '#e65100', titleKey: 'ext.badge.login_needed' };
    case 'not_configured':
      return { icon: 'gray', text: '!', color: '#616161', titleKey: 'ext.badge.not_configured' };
  }
}

export interface IconStyle {
  monochrome: boolean;
  /** The browser's mode as last reported by an extension page. */
  scheme: ColorScheme;
}

export function iconPaths(look: BadgeLook, style: IconStyle): IconPaths {
  if (!style.monochrome) return look.icon === 'color' ? COLOR : GRAY;
  const glyph = style.scheme === 'dark' ? 'mono-white' : 'mono-black';
  return paths(look.icon === 'color' ? glyph : `${glyph}-off`);
}

export async function renderBadge(status: UiStatus, style: IconStyle): Promise<void> {
  const look = badgeLook(status);
  await Promise.all([
    chrome.action.setIcon({ path: { ...iconPaths(look, style) } }),
    chrome.action.setBadgeText({ text: look.text }),
    chrome.action.setBadgeBackgroundColor({ color: look.color }),
    chrome.action.setTitle({ title: `${t('common.app_name')} — ${t(look.titleKey)}` }),
  ]);
}

/** Badge count limit; more shows as "9+". */
const MAX_COUNT = 9;

export function countText(count: number): string {
  if (count <= 0) return '';
  return count > MAX_COUNT ? `${MAX_COUNT}+` : String(count);
}

/**
 * M4 (tier 2): the number of logins for a tab's page on its badge
 * (KeePassXC-Browser browserAction). Per tab, over the global state text.
 */
export async function renderTabCount(tabId: number, count: number): Promise<void> {
  await chrome.action.setBadgeText({ tabId, text: countText(count) }).catch(() => undefined);
}
