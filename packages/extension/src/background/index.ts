/**
 * MV3 service worker (PLAN.md §4.8): routes messages between the popup /
 * options pages and the offscreen vault engine, signs in to Home Assistant,
 * fills the current tab, keeps the toolbar icon current and locks the vault
 * on a timer (alarms) and when the computer locks (idle). It holds no vault
 * state; Chrome may stop it whenever it is idle.
 */
import { applyLanguage } from '../shared/i18n';
import {
  errorCode,
  ExtensionError,
  parseEngineEvent,
  parseUiRequest,
  type EngineEvent,
  type EngineStatus,
  type LoginDetail,
  type LoginSummary,
  type UiRequest,
  type UiState,
  type UiStatus,
  type VaultSummary,
} from '../shared/messages';
import { sanitizeSettings, type ExtensionSettings } from '../shared/settings';
import { freshGrant, login, logout, pasteToken, registerDevice } from './auth';
import { renderBadge } from './badge';
import { engineStatusIfRunning, toEngine } from './engine-link';
import { clearAuth, loadAuth, loadSettings, saveSettings } from './store';
import { chromeTabs, fillTab, readTab, tabLogins, type EngineApi } from './tabs';

const AUTOLOCK_ALARM = 'haskp-autolock';
const POPUP_URL = chrome.runtime.getURL('popup.html');
const OPTIONS_URL = chrome.runtime.getURL('options.html');
const OFFSCREEN_URL = chrome.runtime.getURL('offscreen.html');

const engine: EngineApi = {
  logins: (url) => toEngine<LoginSummary[]>({ op: 'logins', url }),
  fillValues: (entryId, url) =>
    toEngine<{ userName: string; password: string }>({ op: 'fill_values', entryId, url }),
};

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
  const vaults =
    status === 'locked' || status === 'ready'
      ? await toEngine<VaultSummary[]>({ op: 'vaults', refresh: false }).catch(() => [])
      : [];
  return { status, settings, user: auth?.userName ?? null, vaults, engine: engineStatus };
}

async function refreshBadge(engineStatus?: EngineStatus | null): Promise<void> {
  const [settings, auth] = await Promise.all([loadSettings(), loadAuth()]);
  applyLanguage(settings.language);
  const status =
    engineStatus === undefined
      ? statusOf(settings, auth !== null, await engineStatusIfRunning().catch(() => null))
      : statusOf(settings, auth !== null, engineStatus);
  await renderBadge(status);
}

// ------------------------------------------------------------- auto-lock

/** Restarts the "lock after N minutes without using the extension" timer. */
async function touch(): Promise<void> {
  const { autoLockMinutes } = await loadSettings();
  await chrome.alarms.create(AUTOLOCK_ALARM, { delayInMinutes: autoLockMinutes });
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
  await chrome.alarms.clear(AUTOLOCK_ALARM);
  await toEngine({ op: 'forget' }).catch(() => undefined);
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === AUTOLOCK_ALARM) void lockEngine('idle');
});

chrome.idle.onStateChanged.addListener((state) => {
  if (state !== 'locked') return;
  void loadSettings().then((settings) => {
    if (settings.lockOnScreenLock) void lockEngine('screen');
  });
});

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
  if (next.matchScheme !== current.matchScheme) {
    await toEngine({ op: 'configure', matchScheme: next.matchScheme }).catch(() => undefined);
  }
  if (
    next.autoLockMinutes !== current.autoLockMinutes &&
    (await chrome.alarms.get(AUTOLOCK_ALARM))
  ) {
    await touch();
  }
  await refreshBadge();
  return next;
}

async function handleUi(request: UiRequest): Promise<unknown> {
  switch (request.kind) {
    case 'state':
      return currentState();
    case 'tab.logins':
      await touch();
      return tabLogins(chromeTabs, engine, request.tabId);
    case 'tab.fill':
      await touch();
      return fillTab(chromeTabs, engine, request.tabId, request.entryId);
    case 'tab.read':
      await touch();
      return readTab(chromeTabs, request.tabId);
    case 'vault.list':
      await requireSignedIn();
      return toEngine<VaultSummary[]>({ op: 'vaults', refresh: true });
    case 'vault.unlock': {
      await requireSignedIn();
      const settings = await loadSettings();
      await toEngine({ op: 'configure', matchScheme: settings.matchScheme });
      const status = await toEngine<EngineStatus>({
        op: 'unlock',
        vaultId: request.vaultId,
        password: request.password,
        ...(request.keyFile === undefined
          ? {}
          : { keyFile: request.keyFile, rememberKeyFile: request.rememberKeyFile === true }),
      });
      if (settings.vaultId !== request.vaultId)
        await saveSettings({ ...settings, vaultId: request.vaultId });
      await touch();
      await refreshBadge(status);
      return status;
    }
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
      await chrome.alarms.clear(AUTOLOCK_ALARM);
      await refreshBadge(status);
      return status;
    }
    case 'vault.sync':
      return toEngine({ op: 'sync' });
    case 'vault.rollback':
      return toEngine({ op: 'rollback', choice: request.choice });
    case 'vault.export_pending':
      return toEngine({ op: 'export_pending' });
    case 'vault.discard_pending':
      return toEngine({ op: 'discard_pending' });
    case 'entry.search':
      await touch();
      return toEngine<LoginSummary[]>({ op: 'search', query: request.query });
    case 'entry.detail':
      await touch();
      return toEngine<LoginDetail>({ op: 'detail', entryId: request.entryId });
    case 'entry.reveal':
      await touch();
      return toEngine({ op: 'reveal', entryId: request.entryId });
    case 'entry.copy': {
      await touch();
      const { clipboardClearSeconds } = await loadSettings();
      return toEngine({
        op: 'copy',
        entryId: request.entryId,
        field: request.field,
        clearAfterSeconds: clipboardClearSeconds,
      });
    }
    case 'entry.add':
      await touch();
      return toEngine({ op: 'add', fields: request.fields });
    case 'entry.update':
      await touch();
      return toEngine({ op: 'update', entryId: request.entryId, fields: request.fields });
    case 'entry.same':
      return toEngine({ op: 'same', url: request.url, userName: request.userName });
    case 'notice.dismiss':
      return toEngine({ op: 'dismiss', key: request.key });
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
  }
}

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
    case 'engine.changed':
      if (!event.status.unlocked) await chrome.alarms.clear(AUTOLOCK_ALARM);
      await refreshBadge(event.status);
      return { ok: true };
  }
}

/** Which extension page sent the message (never a web page: no content scripts). */
function senderPage(sender: chrome.runtime.MessageSender): 'ui' | 'engine' | null {
  if (sender.id !== chrome.runtime.id || !sender.url) return null;
  if (sender.url === OFFSCREEN_URL) return 'engine';
  if (sender.url.startsWith(POPUP_URL) || sender.url.startsWith(OPTIONS_URL)) return 'ui';
  return null;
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
    }
    if (!work) return false;
    work.then(
      (reply) => sendResponse(reply ?? null),
      (error: unknown) => sendResponse({ error: errorCode(error) }),
    );
    return true;
  },
);

chrome.runtime.onInstalled.addListener(() => void refreshBadge());
chrome.runtime.onStartup.addListener(() => void refreshBadge());
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  // Whatever ended the sign-in (logout, revoked in the panel, Home Assistant
  // refusing the token), an open vault must not outlive it.
  const auth = changes.auth;
  if (auth && auth.oldValue !== undefined && auth.newValue === undefined) {
    void forgetVault().then(() => refreshBadge());
    return;
  }
  if ('auth' in changes || 'settings' in changes) void refreshBadge();
});
