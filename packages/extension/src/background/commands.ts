/**
 * Context menu and keyboard shortcuts (M4, KeePassXC-Browser background/init.js,
 * manifest `commands`). Both work with tier 1 permissions: a context menu
 * click or a shortcut grants activeTab for the tab.
 *
 * Filling: with exactly one login for the address it is filled directly
 * (the frame and URL come from Chrome: `info.frameId`, `info.frameUrl`, I4),
 * otherwise the toolbar popup opens so the user picks.
 */
import { originOf } from '@haskp/core/urlmatch/origin';
import { t } from '../shared/i18n';
import type { LoginSummary } from '../shared/messages';
import type { MenuMode } from '../shared/page-messages';
import { fillLoginFields, fillTotpField, type FillResult } from '../shared/page-functions';
import { engineStatusIfRunning, toEngine } from './engine-link';
import { commandTab, pagesEnabled } from './page-integration';
import { chromeTabs, fillTab } from './tabs';

export const MENU_ITEMS = [
  'fill-username-password',
  'fill-password',
  'fill-username',
  'fill-totp',
  'show-password-generator',
  'save-credentials',
  'choose-credential-fields',
] as const;
type MenuItem = (typeof MENU_ITEMS)[number];
/** Firefox (M10): choosing fields needs the page script, which it does not have. */
const PAGE_ONLY: readonly MenuItem[] = ['choose-credential-fields'];
const ROOT = 'haskp-root';

/** (Re)creates the context menu in the current language. */
export async function createContextMenus(): Promise<void> {
  if (!chrome.contextMenus) return;
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({ id: ROOT, title: t('ext.manifest.name'), contexts: ['editable'] });
  for (const item of MENU_ITEMS) {
    if (__HASKP_FIREFOX__ && PAGE_ONLY.includes(item)) continue;
    chrome.contextMenus.create({
      id: item,
      parentId: ROOT,
      title: t(`ext.commands.${item}`),
      contexts: ['editable'],
    });
  }
}

async function unlocked(): Promise<boolean> {
  return (await engineStatusIfRunning().catch(() => null))?.unlocked ?? false;
}

/** Opens the toolbar popup (the user unlocks or picks a login there). */
async function openPopup(): Promise<void> {
  await chrome.action.openPopup().catch(() => undefined);
}

async function fillFrame(
  tabId: number,
  frameId: number,
  frameUrl: string,
  mode: 'both' | 'password' | 'username' | 'totp',
): Promise<void> {
  const origin = originOf(frameUrl);
  if (!origin || !(await unlocked())) return openPopup();
  const all = await toEngine<LoginSummary[]>({ op: 'logins', url: frameUrl });
  const logins = mode === 'totp' ? all.filter((login) => login.hasTotp) : all;
  if (logins.length !== 1) return openPopup();
  const [login] = logins as [LoginSummary];
  let results: { result?: FillResult }[];
  if (mode === 'totp') {
    const { code } = await toEngine<{ code: string }>({
      op: 'totp',
      entryId: login.id,
      url: frameUrl,
    });
    results = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      func: fillTotpField,
      args: [origin, code],
    });
  } else {
    const values = await toEngine<{ userName: string; password: string }>({
      op: 'fill_values',
      entryId: login.id,
      url: frameUrl,
    });
    results = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      func: fillLoginFields,
      args: [origin, values.userName, values.password, mode],
    });
  }
  if (!results[0]?.result?.filled) await openPopup();
}

async function openPageMenu(tabId: number, mode: MenuMode): Promise<void> {
  if (await pagesEnabled()) {
    const reply = (await commandTab(tabId, { kind: 'open_menu', mode }).catch(() => null)) as {
      ok?: boolean;
    } | null;
    if (reply?.ok) return;
  }
  await openPopup();
}

export async function onContextMenu(
  info: chrome.contextMenus.OnClickData,
  tab: chrome.tabs.Tab | undefined,
): Promise<void> {
  const tabId = tab?.id;
  if (tabId === undefined) return;
  const item = info.menuItemId as MenuItem;
  const frameId = info.frameId ?? 0;
  const frameUrl = info.frameUrl ?? info.pageUrl ?? tab?.url ?? '';
  switch (item) {
    case 'fill-username-password':
      return fillFrame(tabId, frameId, frameUrl, 'both');
    case 'fill-password':
      return fillFrame(tabId, frameId, frameUrl, 'password');
    case 'fill-username':
      return fillFrame(tabId, frameId, frameUrl, 'username');
    case 'fill-totp':
      return fillFrame(tabId, frameId, frameUrl, 'totp');
    case 'show-password-generator':
      return openPageMenu(tabId, 'generator');
    case 'save-credentials':
      return openPopup();
    case 'choose-credential-fields':
      await commandTab(tabId, { kind: 'choose_fields' }).catch(() => openPopup());
      return;
  }
}

export async function onCommand(
  command: string,
  tab: chrome.tabs.Tab | undefined,
  lock: () => Promise<void>,
): Promise<void> {
  const tabId = tab?.id;
  if (command === 'lock-database') return lock();
  if (tabId === undefined) return;
  switch (command) {
    case 'fill-username-password':
    case 'fill-password': {
      if (!(await unlocked())) return openPopup();
      const logins = await toEngine<LoginSummary[]>({ op: 'logins', url: tab?.url ?? '' }).catch(
        () => [],
      );
      if (logins.length !== 1) return openPopup();
      await fillTab(
        chromeTabs,
        {
          logins: async () => logins,
          fillValues: (entryId, url) =>
            toEngine<{ userName: string; password: string }>({ op: 'fill_values', entryId, url }),
        },
        tabId,
        logins[0]!.id,
        command === 'fill-password' ? 'password' : 'both',
      ).catch(() => openPopup());
      return;
    }
    case 'fill-totp':
      return fillFrame(tabId, 0, tab?.url ?? '', 'totp');
    case 'show-password-generator':
      return openPageMenu(tabId, 'generator');
    case 'save-credentials':
      return openPopup();
    case 'redetect-fields':
      await commandTab(tabId, { kind: 'redetect' }).catch(() => undefined);
      return;
    case 'choose-credential-fields':
      await commandTab(tabId, { kind: 'choose_fields' }).catch(() => openPopup());
      return;
  }
}
