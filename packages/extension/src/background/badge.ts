/**
 * Toolbar icon state (PARITY G-2): not connected / sign-in needed / locked /
 * ready. Colour icon only when the vault is open; "!" marks states that need
 * the user in the settings page. The tooltip says which state it is.
 */
import type { UiStatus } from '../shared/messages';
import { t } from '../shared/i18n';

const COLOR = { 16: 'icons/icon-16.png', 32: 'icons/icon-32.png' };
const GRAY = { 16: 'icons/gray-16.png', 32: 'icons/gray-32.png' };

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

export async function renderBadge(status: UiStatus): Promise<void> {
  const look = badgeLook(status);
  await Promise.all([
    chrome.action.setIcon({ path: look.icon === 'color' ? COLOR : GRAY }),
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
