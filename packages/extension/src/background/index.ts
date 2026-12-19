/**
 * MV3 service worker (PLAN.md §4.8): routes messages between the popup /
 * options pages and the offscreen vault engine, signs in to Home Assistant,
 * fills the current tab, keeps the toolbar icon current and locks the vault
 * when its user has been away from the computer for a while and when the
 * computer locks (idle, alarms). It holds no vault state; Chrome may stop it
 * whenever it is idle.
 *
 * M4: page integration (content script, login menu, save banner) when tier 2
 * host access is granted, context menu and shortcuts, HTTP authentication.
 */
import { ACCOUNT_LOOK_KEY, COLOR_SCHEME_KEY, type ColorScheme } from '../shared/appearance';
import {
  AWAKE_CHECK_MINUTES,
  autoLockStep,
  IDLE_PROBE_SECONDS,
  type AutoLockEvent,
} from '../shared/auto-lock';
import type { AccountLook } from '@haskp/core/theme/custom';
import { applyLanguage } from '../shared/i18n';
import {
  errorCode,
  ExtensionError,
  parseEngineEvent,
  parseUiRequest,
  type EngineEvent,
  type EngineStatus,
  type GroupChoice,
  type IntegrationInfo,
  type ItemValues,
  type LoginDetail,
  type LoginSummary,
  type QuickPasskey,
  type QuickState,
  type SealedPin,
  type UiRequest,
  type UiState,
  type UiStatus,
  type VaultSummary,
} from '../shared/messages';
import { parseContentRequest, parsePageRequest, type PageRequest } from '../shared/page-messages';
import { sanitizeSettings, type ExtensionSettings } from '../shared/settings';
import { freshGrant, login, logout, pasteToken, registerDevice } from './auth';
import { renderBadge, renderTabCount } from './badge';
import { createContextMenus, onCommand, onContextMenu } from './commands';
import { engineStatusIfRunning, toEngine } from './engine-link';
import { clearAuth, loadAuth, loadSettings, saveSettings } from './store';
import { HTTP_AUTH_PERMISSIONS, handleAuth, onWindowRemoved, registerHttpAuth } from './http-auth';
import {
  broadcastRefresh,
  commandTab,
  dropPending,
  extensionPageOf,
  frameOf,
  handleBanner,
  handleContent,
  handleMenu,
  pagesEnabled,
  syncContentScripts,
} from './page-integration';
import { PASSKEY_PAGE, registerPasskeys } from './passkeys';
import { clearPin, failedPinAttempt, loadPin, pinState, savePin } from './pin';
import {
  chromeTabs,
  fillTab,
  fillTabItem,
  fillTabTotp,
  readTab,
  tabLogins,
  type EngineApi,
} from './tabs';

// Content scripts exist now (M4): keep stored tokens and settings, and the
// session's pending saves, to extension pages and this worker. Firefox has no
// access levels (its build runs no content scripts, build/firefox.mjs).
void chrome.storage.local
  .setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })
  ?.catch(() => undefined);
void chrome.storage.session
  .setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })
  ?.catch(() => undefined);

/** The lock deadline while the user is away from the computer. */
const AUTOLOCK_ALARM = 'haskp-autolock';
/** The periodic sleep check while the vault is open. */
const AWAKE_ALARM = 'haskp-awake';
const POPUP_URL = chrome.runtime.getURL('popup.html');
const OPTIONS_URL = chrome.runtime.getURL('options.html');
/** M5: WebAuthn quick unlock window (the toolbar popup closes when the OS dialog opens). */
const QUICK_URL = chrome.runtime.getURL('quick-unlock.html');
/** M8: the passkey consent window, which can unlock the vault too. */
const PASSKEY_URL = chrome.runtime.getURL(PASSKEY_PAGE);
const OFFSCREEN_URL = chrome.runtime.getURL('offscreen.html');

const engine: EngineApi = {
  logins: (url) => toEngine<LoginSummary[]>({ op: 'logins', url }),
  fillValues: (entryId, url) =>
    toEngine<{ userName: string; password: string }>({ op: 'fill_values', entryId, url }),
  totp: (entryId, url) => toEngine<{ code: string }>({ op: 'totp', entryId, url }),
  itemValues: (entryId, tokens) => toEngine<ItemValues>({ op: 'item_values', entryId, tokens }),
};

/** The vault a request names, if it names one (M9: one of several open vaults). */
function vaultOf(request: { vaultId?: string }): { vaultId?: string } {
  return request.vaultId === undefined ? {} : { vaultId: request.vaultId };
}

/** Matching settings the engine applies (KeePassXC Browser_* options). */
function configureEngine(settings: ExtensionSettings): Promise<unknown> {
  return toEngine({
    op: 'configure',
    matchScheme: settings.matchScheme,
    bestMatchOnly: settings.bestMatchOnly,
    allowExpired: settings.allowExpired,
    searchAll: settings.searchAllVaults,
  });
}

// ------------------------------------------------------------------ state

function statusOf(
  settings: ExtensionSettings,
  signedIn: boolean,
  engineStatus: EngineStatus | null,
): UiStatus {
  if (settings.servers.length === 0) return 'not_configured';
  if (!signedIn) return 'login_needed';
  return engineStatus?.unlocked ? 'ready' : 'locked';
}

async function currentState(): Promise<UiState> {
  const [settings, auth, engineStatus] = await Promise.all([
    loadSettings(),
    loadAuth(),
    engineStatusIfRunning().catch(() => null),
  ]);
  applyLanguage(settings.language);
  const status = statusOf(settings, auth !== null, engineStatus);
  const signedIn = status === 'locked' || status === 'ready';
  const vaults = signedIn
    ? await toEngine<VaultSummary[]>({ op: 'vaults', refresh: false }).catch(() => [])
    : [];
  const quick: QuickState = { pin: null, passkeyVaults: [] };
  if (signedIn) {
    quick.pin = await pinState(vaults);
    const passkeys = await toEngine<QuickPasskey[]>({ op: 'quick_list' }).catch(() => []);
    quick.passkeyVaults = [...new Set(passkeys.map((passkey) => passkey.vaultId))];
  }
  return { status, settings, user: auth?.userName ?? null, vaults, engine: engineStatus, quick };
}

async function refreshBadge(engineStatus?: EngineStatus | null): Promise<void> {
  const [settings, auth, stored] = await Promise.all([
    loadSettings(),
    loadAuth(),
    chrome.storage.local.get(COLOR_SCHEME_KEY),
  ]);
  applyLanguage(settings.language);
  const status =
    engineStatus === undefined
      ? statusOf(settings, auth !== null, await engineStatusIfRunning().catch(() => null))
      : statusOf(settings, auth !== null, engineStatus);
  await renderBadge(status, {
    monochrome: settings.monochromeIcon,
    scheme: stored[COLOR_SCHEME_KEY] === 'dark' ? 'dark' : 'light',
  });
}

/** Keeps the browser's mode that a page or the engine reported (not a secret). */
async function saveColorScheme(scheme: ColorScheme): Promise<void> {
  const stored = await chrome.storage.local.get(COLOR_SCHEME_KEY);
  if (stored[COLOR_SCHEME_KEY] !== scheme) {
    await chrome.storage.local.set({ [COLOR_SCHEME_KEY]: scheme });
  }
}

// ------------------------------------------------------------- auto-lock

// "Lock when away" (shared/auto-lock.ts): time without input on the
// computer counts, asleep or not, not the time since the extension was last
// used.
chrome.idle.setDetectionInterval(IDLE_PROBE_SECONDS);

/** Unlocked: nothing is due until the computer goes idle or sleeps. */
async function startAutoLock(): Promise<void> {
  await chrome.alarms.clear(AUTOLOCK_ALARM);
  await chrome.alarms.create(AWAKE_ALARM, { periodInMinutes: AWAKE_CHECK_MINUTES });
}

async function stopAutoLock(): Promise<void> {
  await chrome.alarms.clear(AUTOLOCK_ALARM);
  await chrome.alarms.clear(AWAKE_ALARM);
}

async function onAutoLockEvent(event: AutoLockEvent): Promise<void> {
  const status = await engineStatusIfRunning().catch(() => undefined);
  if (status === undefined) return; // unknown for now: the next event asks again
  if (!status?.unlocked) {
    await stopAutoLock();
    return;
  }
  const armed = await chrome.alarms.get(AUTOLOCK_ALARM);
  const step = autoLockStep(event, await loadSettings(), armed?.scheduledTime, Date.now());
  if (step.kind === 'lock') await lockEngine(step.reason);
  else if (step.kind === 'arm') await chrome.alarms.create(AUTOLOCK_ALARM, { when: step.when });
  else if (step.kind === 'clear') await chrome.alarms.clear(AUTOLOCK_ALARM);
}

async function lockEngine(reason: 'idle' | 'screen' | 'manual'): Promise<void> {
  if (!(await engineStatusIfRunning().catch(() => null))?.unlocked) return;
  await toEngine({ op: 'lock', reason });
}

/**
 * Locks the vault and drops cached copies that hold no unsynced changes, as
 * at logout. Unsynced changes stay in the encrypted pending copy.
 */
async function forgetVault(): Promise<void> {
  await stopAutoLock();
  await clearPin().catch(() => undefined);
  await toEngine({ op: 'forget' }).catch(() => undefined);
  // The account's look belongs to the sign-in (M11 step 4).
  await chrome.storage.local.remove(ACCOUNT_LOOK_KEY).catch(() => undefined);
}

/** Keeps the account's look the vault list brought, when it changed (not a secret). */
async function saveAccountLook(look: AccountLook): Promise<void> {
  if (!(await chrome.storage.local.get('auth')).auth) return;
  const stored = await chrome.storage.local.get(ACCOUNT_LOOK_KEY);
  if (JSON.stringify(stored[ACCOUNT_LOOK_KEY]) !== JSON.stringify(look)) {
    await chrome.storage.local.set({ [ACCOUNT_LOOK_KEY]: look });
  }
}

/** After any successful unlock: matching settings, last vault, timer, badge. */
async function afterUnlock(vaultId: string, status: EngineStatus): Promise<EngineStatus> {
  const settings = await loadSettings();
  if (settings.vaultId !== vaultId) await saveSettings({ ...settings, vaultId });
  await startAutoLock();
  await refreshBadge(status);
  return status;
}

async function unlockWithPin(vaultId: string, pin: string): Promise<EngineStatus> {
  const stored = await loadPin();
  if (!stored || stored.bundle.vault_id !== vaultId) throw new ExtensionError('pin_unavailable');
  await configureEngine(await loadSettings());
  try {
    const status = await toEngine<EngineStatus>({
      op: 'pin_unlock',
      vaultId,
      pin,
      bundle: stored.bundle,
      lockSeq: stored.lockSeq,
    });
    await savePin({ ...stored, attempts: 0 });
    return await afterUnlock(vaultId, status);
  } catch (error) {
    const code = errorCode(error);
    if (code === 'pin_wrong') {
      throw new ExtensionError((await failedPinAttempt(stored)) ? 'pin_locked_out' : 'pin_wrong');
    }
    if (
      code === 'quick_stale' ||
      code === 'pin_unavailable' ||
      code === 'pin_lock_all' ||
      code === 'not_found'
    ) {
      await clearPin();
    }
    throw error;
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  // The deadline exists only while the user is away; coming back clears it.
  if (alarm.name === AUTOLOCK_ALARM) void lockEngine('idle');
  if (alarm.name === AWAKE_ALARM) {
    void chrome.idle.queryState(IDLE_PROBE_SECONDS).then((state) =>
      onAutoLockEvent({
        kind: 'awake_check',
        scheduledTime: alarm.scheduledTime,
        userActive: state === 'active',
      }),
    );
  }
});

chrome.idle.onStateChanged.addListener((state) => void onAutoLockEvent({ kind: state }));

// ---------------------------------------------------------------- routing

async function requireSignedIn(): Promise<void> {
  if (!(await loadAuth())) throw new ExtensionError('not_logged_in');
}

async function saveSettingsPatch(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  const current = await loadSettings();
  const next = sanitizeSettings({ ...current, ...patch });
  await saveSettings(next);
  applyLanguage(next.language);
  const auth = await loadAuth();
  if (auth && next.deviceName !== current.deviceName) {
    await registerDevice(auth, next.deviceName).catch(() => undefined);
  }
  if (
    next.matchScheme !== current.matchScheme ||
    next.bestMatchOnly !== current.bestMatchOnly ||
    next.allowExpired !== current.allowExpired ||
    next.searchAllVaults !== current.searchAllVaults
  ) {
    if (await engineStatusIfRunning().catch(() => null)) {
      await configureEngine(next).catch(() => undefined);
    }
  }
  if (next.language !== current.language) await createContextMenus().catch(() => undefined);
  await refreshBadge();
  return next;
}

async function handleUi(request: UiRequest): Promise<unknown> {
  switch (request.kind) {
    case 'state':
      return currentState();
    case 'tab.logins':
      return tabLogins(chromeTabs, engine, request.tabId);
    case 'tab.fill':
      return fillTab(chromeTabs, engine, request.tabId, request.entryId, request.mode);
    case 'tab.fill_totp':
      return fillTabTotp(chromeTabs, engine, request.tabId, request.entryId);
    case 'tab.fill_item':
      return fillTabItem(chromeTabs, engine, request.tabId, request.entryId, request.allow);
    case 'tab.choose_fields':
      return commandTab(request.tabId, { kind: 'choose_fields' });
    case 'tab.redetect':
      return commandTab(request.tabId, { kind: 'redetect' });
    case 'vault.groups':
      return toEngine<GroupChoice[]>({ op: 'groups' });
    case 'tab.read':
      return readTab(chromeTabs, request.tabId);
    case 'vault.list':
      await requireSignedIn();
      return toEngine<VaultSummary[]>({ op: 'vaults', refresh: true });
    case 'vault.unlock': {
      await requireSignedIn();
      await configureEngine(await loadSettings());
      const status = await toEngine<EngineStatus>({
        op: 'unlock',
        vaultId: request.vaultId,
        password: request.password,
        ...(request.keyFile === undefined
          ? {}
          : { keyFile: request.keyFile, rememberKeyFile: request.rememberKeyFile === true }),
      });
      return afterUnlock(request.vaultId, status);
    }
    case 'quick.list':
      return toEngine<QuickPasskey[]>({ op: 'quick_list' });
    case 'quick.register':
      await requireSignedIn();
      return toEngine<QuickPasskey[]>({
        op: 'quick_register',
        vaultId: request.vaultId,
        credentialId: request.credentialId,
        prfSalt: request.prfSalt,
        prfOutput: request.prfOutput,
        label: request.label,
      });
    case 'quick.unlock': {
      await requireSignedIn();
      await configureEngine(await loadSettings());
      const status = await toEngine<EngineStatus>({
        op: 'quick_unlock',
        vaultId: request.vaultId,
        credentialId: request.credentialId,
        prfOutput: request.prfOutput,
      });
      return afterUnlock(request.vaultId, status);
    }
    case 'quick.remove':
      return toEngine<QuickPasskey[]>({
        op: 'quick_remove',
        vaultId: request.vaultId,
        credentialId: request.credentialId,
      });
    case 'pin.set': {
      await requireSignedIn();
      const { bundle, lockSeq } = await toEngine<SealedPin>({ op: 'pin_seal', pin: request.pin });
      await savePin({ bundle, lockSeq, attempts: 0 });
      return pinState();
    }
    case 'pin.unlock':
      await requireSignedIn();
      return unlockWithPin(request.vaultId, request.pin);
    case 'pin.clear':
      await clearPin();
      return pinState();
    case 'vault.key_files':
      return toEngine<string[]>({ op: 'key_files' });
    case 'vault.key_file_set':
      return toEngine<string[]>({
        op: 'key_file_set',
        vaultId: request.vaultId,
        keyFile: request.keyFile,
      });
    case 'vault.key_file_forget':
      return toEngine<string[]>({ op: 'key_file_forget', vaultId: request.vaultId });
    case 'vault.lock': {
      const status = await toEngine<EngineStatus>({ op: 'lock', reason: 'manual' });
      await stopAutoLock();
      await refreshBadge(status);
      return status;
    }
    case 'vault.sync':
      return toEngine({ op: 'sync' });
    case 'vault.rollback':
      return toEngine({ op: 'rollback', choice: request.choice, ...vaultOf(request) });
    case 'vault.export_pending':
      return toEngine({ op: 'export_pending', ...vaultOf(request) });
    case 'vault.discard_pending':
      return toEngine({ op: 'discard_pending', ...vaultOf(request) });
    case 'entry.search':
      return toEngine<LoginSummary[]>({
        op: 'search',
        query: request.query,
        ...(request.type === undefined ? {} : { type: request.type }),
      });
    case 'entry.detail':
      return toEngine<LoginDetail>({ op: 'detail', entryId: request.entryId });
    case 'entry.reveal':
      return toEngine({ op: 'reveal', entryId: request.entryId });
    case 'entry.copy': {
      const { clipboardClearSeconds } = await loadSettings();
      return toEngine({
        op: 'copy',
        entryId: request.entryId,
        field: request.field,
        clearAfterSeconds: clipboardClearSeconds,
      });
    }
    case 'entry.reveal_field':
      return toEngine({ op: 'reveal_field', entryId: request.entryId, field: request.field });
    case 'entry.copy_field': {
      const { clipboardClearSeconds } = await loadSettings();
      return toEngine({
        op: 'copy_field',
        entryId: request.entryId,
        field: request.field,
        clearAfterSeconds: clipboardClearSeconds,
      });
    }
    case 'entry.totp':
      return toEngine({ op: 'totp', entryId: request.entryId });
    case 'entry.copy_totp': {
      const { clipboardClearSeconds } = await loadSettings();
      return toEngine({
        op: 'copy_totp',
        entryId: request.entryId,
        clearAfterSeconds: clipboardClearSeconds,
      });
    }
    case 'entry.delete':
      return toEngine({ op: 'delete', entryId: request.entryId });
    case 'entry.add': {
      const { defaultGroup } = await loadSettings();
      return toEngine({
        op: 'add',
        fields: request.fields,
        groupId: request.groupId === undefined ? defaultGroup : request.groupId,
      });
    }
    case 'entry.update':
      return toEngine({ op: 'update', entryId: request.entryId, fields: request.fields });
    case 'entry.same':
      return toEngine({ op: 'same', url: request.url, userName: request.userName });
    case 'notice.dismiss':
      return toEngine({ op: 'dismiss', key: request.key, ...vaultOf(request) });
    case 'auth.login': {
      const auth = await login(request.server);
      await refreshBadge();
      return { user: auth.userName, deviceId: auth.deviceId };
    }
    case 'auth.paste': {
      const auth = await pasteToken(request.server, request.token);
      await refreshBadge();
      return { user: auth.userName, deviceId: auth.deviceId };
    }
    case 'auth.logout':
      await logout();
      await forgetVault();
      await refreshBadge();
      return { ok: true };
    case 'auth.info': {
      const auth = await loadAuth();
      return auth
        ? { server: auth.server, user: auth.userName, deviceId: auth.deviceId, kind: auth.kind }
        : null;
    }
    case 'settings.save':
      return saveSettingsPatch(request.patch);
    case 'integration.info':
      return {
        pages: await pagesEnabled(),
        httpAuth: await chrome.permissions
          .contains({ permissions: HTTP_AUTH_PERMISSIONS })
          .catch(() => false),
      } satisfies IntegrationInfo;
    case 'integration.forget_access':
      return toEngine({ op: 'forget_access' });
  }
}

async function handlePage(
  request: PageRequest,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  if (request.kind.startsWith('menu.')) {
    return handleMenu(request as Extract<PageRequest, { kind: `menu.${string}` }>, sender);
  }
  if (request.kind.startsWith('banner.')) {
    return handleBanner(request as Extract<PageRequest, { kind: `banner.${string}` }>, sender);
  }
  return handleAuth(request as Extract<PageRequest, { kind: `auth.${string}` }>);
}

// ------------------------------------------------------------ tab badges

/** Login count on a tab's badge (tier 2 reads tab addresses). */
async function updateTabBadge(tabId: number, url: string | undefined): Promise<void> {
  if (tabId < 0 || !url || !/^https?:/.test(url) || !(await pagesEnabled())) return;
  const status = await engineStatusIfRunning().catch(() => null);
  if (!status?.unlocked) {
    await renderTabCount(tabId, 0);
    return;
  }
  const logins = await toEngine<LoginSummary[]>({ op: 'logins', url }).catch(() => []);
  await renderTabCount(tabId, logins.length);
}

async function updateActiveBadges(): Promise<void> {
  const tabs = await chrome.tabs.query({ active: true }).catch(() => []);
  await Promise.all(tabs.map((tab) => updateTabBadge(tab.id ?? -1, tab.url)));
}

let lastUnlocked: boolean | null = null;

async function handleEngineEvent(event: EngineEvent): Promise<unknown> {
  switch (event.kind) {
    case 'engine.token':
      return freshGrant(event.force);
    case 'engine.unauthorized':
    case 'engine.revoked':
      // Revoked in the panel, or the token is no longer accepted: sign out.
      // The storage listener below locks the vault with it.
      await clearAuth();
      await refreshBadge();
      return { ok: true };
    case 'engine.pin_void':
      await clearPin(event.vaultId);
      return { ok: true };
    case 'engine.scheme':
      // The storage listener redraws the icon.
      await saveColorScheme(event.dark ? 'dark' : 'light');
      return { ok: true };
    case 'engine.look':
      await saveAccountLook(event.look);
      return { ok: true };
    case 'engine.changed': {
      if (!event.status.unlocked) await stopAutoLock();
      await refreshBadge(event.status);
      // Locking and unlocking change what page icons and menus show.
      const unlocked = event.status.unlocked;
      if (unlocked !== lastUnlocked) {
        lastUnlocked = unlocked;
        void broadcastRefresh();
        void updateActiveBadges();
      }
      return { ok: true };
    }
  }
}

/**
 * Who sent the message: the popup or options page, the offscreen engine, one
 * of the pages shown in web pages (menu, banner), the HTTP authentication
 * window, or a content script in a web page frame (M4). Else it is dropped.
 */
function senderPage(
  sender: chrome.runtime.MessageSender,
): 'ui' | 'engine' | 'menu' | 'banner' | 'auth' | 'content' | null {
  if (sender.id !== chrome.runtime.id || !sender.url) return null;
  if (sender.url === OFFSCREEN_URL) return 'engine';
  if (
    sender.url.startsWith(POPUP_URL) ||
    sender.url.startsWith(OPTIONS_URL) ||
    sender.url.startsWith(QUICK_URL) ||
    sender.url.startsWith(PASSKEY_URL)
  )
    return 'ui';
  const page = extensionPageOf(sender);
  if (page) return page;
  return frameOf(sender) ? 'content' : null;
}

chrome.runtime.onMessage.addListener(
  (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (reply: unknown) => void,
  ) => {
    const page = senderPage(sender);
    let work: Promise<unknown> | null = null;
    if (page === 'engine') {
      const event = parseEngineEvent(message);
      if (event) work = handleEngineEvent(event);
    } else if (page === 'ui') {
      const request = parseUiRequest(message);
      if (request) work = handleUi(request);
    } else if (page === 'content') {
      const request = parseContentRequest(message);
      const frame = frameOf(sender);
      if (request && frame) work = handleContent(request, frame);
    } else if (page) {
      const request = parsePageRequest(message, page);
      if (request) work = handlePage(request, sender);
    }
    if (!work) return false;
    work.then(
      (reply) => sendResponse(reply ?? null),
      (error: unknown) => sendResponse({ error: errorCode(error) }),
    );
    return true;
  },
);

chrome.runtime.onInstalled.addListener((details) => {
  void refreshBadge();
  void createContextMenus().catch(() => undefined);
  void syncContentScripts().catch(() => undefined);
  // M7: a new install opens the settings page with its getting-started steps
  // (test builds are driven by their own pages).
  if (details.reason === 'install' && !__HASKP_TEST_BUILD__) {
    void chrome.runtime.openOptionsPage().catch(() => undefined);
  }
});
chrome.runtime.onStartup.addListener(() => {
  void refreshBadge();
  void syncContentScripts().catch(() => undefined);
});

// M8: passkey requests from pages (own listeners; scripts follow tier 2 and the setting).
registerPasskeys();

// M4: tier 2 and HTTP authentication follow the permissions the user grants.
registerHttpAuth();
chrome.permissions.onAdded.addListener(() => {
  registerHttpAuth();
  void syncContentScripts()
    .then(() => broadcastRefresh())
    .catch(() => undefined);
});
chrome.permissions.onRemoved.addListener(() => {
  void syncContentScripts().catch(() => undefined);
});
chrome.contextMenus.onClicked.addListener((info, tab) => void onContextMenu(info, tab));
chrome.commands.onCommand.addListener(
  (command, tab) => void onCommand(command, tab, () => lockEngine('manual')),
);
chrome.tabs.onRemoved.addListener((tabId) => void dropPending(tabId).catch(() => undefined));
chrome.windows.onRemoved.addListener((windowId) => onWindowRemoved(windowId));
chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs
    .get(tabId)
    .then((tab) => updateTabBadge(tabId, tab.url))
    .catch(() => undefined);
});
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.status === 'complete' || change.url) void updateTabBadge(tabId, tab.url);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  // Whatever ended the sign-in (logout, revoked in the panel, Home Assistant
  // refusing the token), an open vault must not outlive it.
  const auth = changes.auth;
  if (auth && auth.oldValue !== undefined && auth.newValue === undefined) {
    void forgetVault().then(() => refreshBadge());
    return;
  }
  if (COLOR_SCHEME_KEY in changes && !('auth' in changes || 'settings' in changes)) {
    void refreshBadge();
    return;
  }
  if ('auth' in changes || 'settings' in changes) {
    void refreshBadge();
    // Settings and sign-in decide what page scripts show.
    void broadcastRefresh();
  }
});
