/**
 * Home Assistant sidebar panel `ha-secure-keypass-panel` (PLAN.md §4.7).
 *
 * The shell runs in the Home Assistant origin next to third-party cards, so it
 * never sees plaintext. It hosts the sandboxed frame, moves ciphertext between
 * the frame and the HTTP API, relays allowlisted WebSocket calls and events,
 * and forwards theme and language. Over plain HTTP it refuses to start the
 * frame (D7).
 *
 * M5: it remembers the highest vault revision this browser saw (rollback
 * warning) and runs WebAuthn for panel quick unlock, which the sandboxed
 * frame cannot (no origin). The PRF output then passes through this shell:
 * the documented, opt-in exception to "the shell never sees key material"
 * (PLAN.md §4.10, SECURITY.md).
 */
import {
  isHttpUrlString,
  isPrefs,
  isReadyMessage,
  isSafeColor,
  parseFrameMessage,
  PROTOCOL_VERSION,
  THEME_VARS,
  toVaultMeta,
  type FrameToShell,
  type InitMessage,
  type ServerEvent,
  type ShellToFrame,
  type ThemeInfo,
  type VaultMeta,
} from '@haskp/core/frame-protocol';
import { Translator, type Catalog } from '@haskp/core/i18n';
import { evaluatePrf, registerPrfPasskey, WebAuthnError } from '@haskp/core/quickunlock/webauthn';
import en from '../../../locales/en.json';
import ko from '../../../locales/ko.json';
import { LockCount, lockSeqOf } from './lock-count';
import { deleteStash, loadStashes, saveStash } from './pending-store';
import { acceptRevision, forgetSeen, highestSeen, noteSeen } from './seen-store';

interface HassConnection {
  subscribeMessage<T>(
    callback: (message: T) => void,
    message: Record<string, unknown>,
  ): Promise<() => Promise<void>>;
}

export interface Hass {
  language?: string;
  locale?: { language?: string };
  themes?: { darkMode?: boolean };
  connection: HassConnection;
  callWS<T>(message: Record<string, unknown>): Promise<T>;
  fetchWithAuth(path: string, init?: RequestInit): Promise<Response>;
}

interface PanelInfo {
  config?: { frame_url?: string };
}

const API = '/api/ha_secure_keypass';
/** Relying party name shown by the passkey dialog (same as the extension). */
const RP_NAME = 'HA Secure KeyPass';
const DEFAULT_FRAME_URL = '/ha_secure_keypass/frame.html';
const READY_TIMEOUT_MS = 15_000;

const translator = new Translator({ en: en as Catalog, ko: ko as Catalog }, 'en');

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function errorCode(response: Response): Promise<{ code: string; current_revision?: number }> {
  try {
    const body = (await response.json()) as { code?: unknown; current_revision?: unknown };
    const result: { code: string; current_revision?: number } = {
      code: typeof body.code === 'string' ? body.code.slice(0, 40) : `http_${response.status}`,
    };
    if (Number.isSafeInteger(body.current_revision)) {
      result.current_revision = body.current_revision as number;
    }
    return result;
  } catch {
    return { code: `http_${response.status}` };
  }
}

function webauthnCode(error: unknown): string {
  return error instanceof WebAuthnError ? error.code : 'failed';
}

/** Keeps only the fields of a known event; anything else is dropped. */
export function cleanEvent(raw: unknown): ServerEvent | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const event = raw as Record<string, unknown>;
  const vaultId = typeof event.vault_id === 'string' ? event.vault_id : '';
  switch (event.event) {
    case 'vault_updated':
      return Number.isSafeInteger(event.revision)
        ? { event: 'vault_updated', vault_id: vaultId, revision: event.revision as number }
        : null;
    case 'vault_deleted':
      return { event: 'vault_deleted', vault_id: vaultId };
    case 'lock_requested':
      return { event: 'lock_requested' };
    case 'prefs_updated':
      return isPrefs(event.prefs) ? { event: 'prefs_updated', prefs: event.prefs } : null;
    default:
      return null;
  }
}

export class SecureKeyPassPanel extends HTMLElement {
  #hass: Hass | undefined;
  #panel: PanelInfo | undefined;
  #narrow = false;
  #frame: HTMLIFrameElement | undefined;
  #port: MessagePort | undefined;
  #unsubscribe: (() => Promise<void>) | undefined;
  readonly #lockCount = new LockCount();
  #menuButton: HTMLElement | undefined;
  #readyTimer: ReturnType<typeof setTimeout> | undefined;
  #language = '';
  #themeKey = '';
  #started = false;
  readonly #onWindowMessage = (event: MessageEvent): void => void this.#handshake(event);

  set hass(hass: Hass) {
    const first = this.#hass === undefined;
    this.#hass = hass;
    if (this.#menuButton) Object.assign(this.#menuButton, { hass });
    if (first && this.isConnected) this.#start();
    this.#syncLanguageAndTheme();
  }

  set narrow(narrow: boolean) {
    this.#narrow = narrow;
    if (this.#menuButton) Object.assign(this.#menuButton, { narrow });
  }

  set panel(panel: PanelInfo) {
    this.#panel = panel;
  }

  set route(_route: unknown) {
    // Not used: the panel has a single view.
  }

  connectedCallback(): void {
    if (this.#hass) this.#start();
  }

  disconnectedCallback(): void {
    window.removeEventListener('message', this.#onWindowMessage);
    clearTimeout(this.#readyTimer);
    void this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#lockCount.reset();
    this.#port?.close();
    this.#port = undefined;
    this.#frame = undefined;
    this.#started = false;
    this.replaceChildren();
  }

  // --------------------------------------------------------------- layout

  #start(): void {
    if (this.#started) return;
    this.#started = true;
    this.#language = this.#hassLanguage();
    translator.setLanguage(this.#language);
    this.style.display = 'flex';
    this.style.flexDirection = 'column';
    this.style.height = '100%';
    this.style.background = 'var(--primary-background-color)';

    const toolbar = document.createElement('div');
    toolbar.style.cssText =
      'display:flex;align-items:center;height:var(--header-height,56px);padding:0 12px;' +
      'box-sizing:border-box;border-bottom:1px solid var(--divider-color);' +
      'color:var(--app-header-text-color,var(--primary-text-color));' +
      'background:var(--app-header-background-color,var(--primary-background-color));';
    const menu = document.createElement('ha-menu-button');
    Object.assign(menu, { hass: this.#hass, narrow: this.#narrow });
    this.#menuButton = menu;
    const title = document.createElement('div');
    title.textContent = translator.t('common.app_name');
    title.style.cssText = 'margin-inline-start:12px;font-size:20px;font-weight:400;';
    toolbar.append(menu, title);
    this.replaceChildren(toolbar);

    if (!window.isSecureContext) {
      // D7: the frame (and so the unlock screen) never starts over plain HTTP.
      this.append(this.#notice('shell.https_title', 'shell.https_body'));
      return;
    }

    window.addEventListener('message', this.#onWindowMessage);
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-downloads allow-modals');
    frame.setAttribute('allow', 'clipboard-write');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.title = translator.t('common.app_name');
    const base = this.#panel?.config?.frame_url ?? DEFAULT_FRAME_URL;
    frame.src = `${base.startsWith('/') ? base : DEFAULT_FRAME_URL}?v=${PROTOCOL_VERSION}`;
    frame.style.cssText = 'flex:1;width:100%;border:0;display:block;';
    this.append(frame);
    this.#frame = frame;
    this.#readyTimer = setTimeout(() => {
      if (!this.#port) this.append(this.#notice('shell.frame_missing'));
    }, READY_TIMEOUT_MS);
  }

  #notice(titleKey: string, bodyKey?: string): HTMLElement {
    const box = document.createElement('div');
    box.setAttribute('role', 'alert');
    box.style.cssText =
      'max-width:560px;margin:32px auto;padding:16px 20px;border-radius:12px;' +
      'background:var(--card-background-color);color:var(--primary-text-color);' +
      'box-shadow:var(--ha-card-box-shadow,0 1px 3px rgba(0,0,0,.2));';
    const title = document.createElement('h2');
    title.textContent = translator.t(titleKey);
    title.style.cssText = 'margin:0 0 8px;font-size:18px;font-weight:500;';
    box.append(title);
    if (bodyKey) {
      const body = document.createElement('p');
      body.textContent = translator.t(bodyKey);
      body.style.margin = '0';
      box.append(body);
    }
    return box;
  }

  // ------------------------------------------------------- theme, language

  #hassLanguage(): string {
    return this.#hass?.locale?.language ?? this.#hass?.language ?? navigator.language ?? 'en';
  }

  #theme(): ThemeInfo {
    const style = getComputedStyle(this);
    const vars: Record<string, string> = {};
    for (const name of THEME_VARS) {
      const value = style.getPropertyValue(name).trim();
      if (value && isSafeColor(value)) vars[name] = value;
    }
    return { dark: Boolean(this.#hass?.themes?.darkMode), vars };
  }

  #syncLanguageAndTheme(): void {
    if (!this.#port) return;
    const language = this.#hassLanguage();
    if (language !== this.#language) {
      this.#language = language;
      translator.setLanguage(language);
      this.#post({ type: 'language_changed', language });
    }
    const theme = this.#theme();
    const key = JSON.stringify(theme);
    if (key !== this.#themeKey) {
      this.#themeKey = key;
      this.#post({ type: 'theme_changed', theme });
    }
  }

  // ---------------------------------------------------------- handshake

  async #handshake(event: MessageEvent): Promise<void> {
    const frame = this.#frame;
    if (!frame || event.source !== frame.contentWindow) return;
    // The sandboxed frame has an opaque origin; anything else is not our frame.
    if (event.origin !== 'null' || !isReadyMessage(event.data) || this.#port) return;
    const hass = this.#hass;
    if (!hass) return;
    clearTimeout(this.#readyTimer);

    const channel = new MessageChannel();
    this.#port = channel.port1;
    channel.port1.onmessage = (portEvent) => void this.#onFrameMessage(portEvent.data);

    const vaults = await this.#listVaults();
    const pending = await loadStashes();
    const theme = this.#theme();
    this.#themeKey = JSON.stringify(theme);
    const init: InitMessage = {
      type: 'haskp:init',
      v: PROTOCOL_VERSION,
      language: this.#language,
      theme,
      vaults,
      pending,
    };
    frame.contentWindow?.postMessage(init, '*', [
      channel.port2,
      ...pending.map((stash) => stash.data),
    ]);

    try {
      this.#unsubscribe = await hass.connection.subscribeMessage<unknown>(
        (raw) => {
          // First event of every subscription, also after a reconnect: a
          // "lock all" missed while the connection was down locks too.
          const state = lockSeqOf(raw, 'lock_state');
          if (state !== null) {
            if (this.#lockCount.state(state)) {
              this.#post({ type: 'event', data: { event: 'lock_requested' } });
            }
            return;
          }
          const data = cleanEvent(raw);
          if (data?.event === 'lock_requested') {
            this.#lockCount.requested(lockSeqOf(raw, 'lock_requested'));
          }
          if (data?.event === 'vault_deleted') forgetSeen(data.vault_id);
          if (data) this.#post({ type: 'event', data });
        },
        { type: 'ha_secure_keypass/subscribe' },
      );
    } catch {
      // Live updates are optional; the frame still syncs on its own actions.
    }
  }

  async #listVaults(): Promise<VaultMeta[]> {
    try {
      const result = await this.#hass!.callWS<{ vaults: unknown[] }>({
        type: 'ha_secure_keypass/vaults/list',
      });
      return result.vaults.map(toVaultMeta).filter((meta): meta is VaultMeta => meta !== null);
    } catch {
      return [];
    }
  }

  #post(message: ShellToFrame, transfer: Transferable[] = []): void {
    this.#port?.postMessage(message, transfer);
  }

  // ------------------------------------------------------- frame requests

  async #onFrameMessage(data: unknown): Promise<void> {
    const message = parseFrameMessage(data);
    if (!message || !this.#hass) return; // Not in the allowlist or malformed (I2).
    switch (message.type) {
      case 'request_blob':
        return this.#download(message);
      case 'request_backup':
        return this.#downloadBackup(message);
      case 'upload':
        return this.#upload(message);
      case 'create_vault':
        return this.#create(message);
      case 'ws_call':
        return this.#wsCall(message);
      case 'open_url':
        if (isHttpUrlString(message.url)) window.open(message.url, '_blank', 'noopener,noreferrer');
        return;
      case 'stash_clear':
        return deleteStash(message.vault_id);
      case 'webauthn_create':
        return this.#webauthnCreate(message);
      case 'webauthn_get':
        return this.#webauthnGet(message);
      case 'accept_revision':
        acceptRevision(message.vault_id, message.revision);
        return;
      case 'pong':
        return;
    }
  }

  async #download(message: Extract<FrameToShell, { type: 'request_blob' }>): Promise<void> {
    const { req, vault_id } = message;
    try {
      const response = await this.#hass!.fetchWithAuth(`${API}/vaults/${vault_id}/blob`, {
        cache: 'no-store',
      });
      if (!response.ok) {
        const { code } = await errorCode(response);
        this.#post({ type: 'blob', req, ok: false, status: response.status, code });
        return;
      }
      const revision = Number(response.headers.get('X-HASKP-Revision'));
      const body = await response.arrayBuffer();
      // An older copy than this browser saw before: say so, and keep the
      // higher number until the user accepts the older copy (M5).
      const seen = highestSeen(vault_id);
      if (seen > revision) {
        this.#post({ type: 'blob', req, ok: true, revision, data: body, seen }, [body]);
        return;
      }
      noteSeen(vault_id, revision);
      this.#post({ type: 'blob', req, ok: true, revision, data: body }, [body]);
    } catch {
      this.#post({ type: 'blob', req, ok: false, status: 0, code: 'offline' });
    }
  }

  /** One file of the backup ring, as ciphertext (the frame decides what to do with it). */
  async #downloadBackup(message: Extract<FrameToShell, { type: 'request_backup' }>): Promise<void> {
    const { req, vault_id, revision } = message;
    try {
      const response = await this.#hass!.fetchWithAuth(
        `${API}/vaults/${vault_id}/backups/${revision}/blob`,
        { cache: 'no-store' },
      );
      if (!response.ok) {
        const { code } = await errorCode(response);
        this.#post({ type: 'blob', req, ok: false, status: response.status, code });
        return;
      }
      const body = await response.arrayBuffer();
      this.#post({ type: 'blob', req, ok: true, revision, data: body }, [body]);
    } catch {
      this.#post({ type: 'blob', req, ok: false, status: 0, code: 'offline' });
    }
  }

  async #upload(message: Extract<FrameToShell, { type: 'upload' }>): Promise<void> {
    const { req, vault_id, if_match, last_synced_at, data } = message;
    const checksum = await sha256Hex(data);
    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
      'If-Match': `"${if_match}"`,
      'X-HASKP-SHA256': checksum,
      'X-HASKP-Client': 'panel',
    };
    if (message.credentials_changed) headers['X-HASKP-Credentials-Changed'] = '1';
    let response: Response;
    try {
      response = await this.#hass!.fetchWithAuth(`${API}/vaults/${vault_id}/blob`, {
        method: 'PUT',
        body: data,
        headers,
      });
    } catch {
      await this.#stashAndReport(req, { vault_id, base_revision: if_match, last_synced_at, data });
      return;
    }
    if (response.ok) {
      const meta = toVaultMeta(await response.json());
      await deleteStash(vault_id);
      if (meta) noteSeen(vault_id, meta.revision);
      if (meta) this.#post({ type: 'upload_result', req, ok: true, vault: meta });
      else this.#post({ type: 'upload_result', req, ok: false, status: 500, code: 'bad_response' });
      return;
    }
    if (response.status >= 500) {
      await this.#stashAndReport(req, { vault_id, base_revision: if_match, last_synced_at, data });
      return;
    }
    const error = await errorCode(response);
    this.#post({ type: 'upload_result', req, ok: false, status: response.status, ...error });
  }

  async #stashAndReport(
    req: number,
    stash: { vault_id: string; base_revision: number; last_synced_at: number; data: ArrayBuffer },
  ): Promise<void> {
    const stashed = await saveStash({ ...stash, stashed_at: Date.now() });
    this.#post({ type: 'upload_result', req, ok: false, status: 0, code: 'offline', stashed });
  }

  async #create(message: Extract<FrameToShell, { type: 'create_vault' }>): Promise<void> {
    const { req, label, data } = message;
    try {
      const response = await this.#hass!.fetchWithAuth(`${API}/vaults`, {
        method: 'POST',
        body: data,
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-HASKP-Label': encodeURIComponent(label),
          'X-HASKP-SHA256': await sha256Hex(data),
          'X-HASKP-Client': 'panel',
        },
      });
      if (!response.ok) {
        const error = await errorCode(response);
        this.#post({
          type: 'upload_result',
          req,
          ok: false,
          status: response.status,
          code: error.code,
        });
        return;
      }
      const meta = toVaultMeta(await response.json());
      if (meta) noteSeen(meta.vault_id, meta.revision);
      if (meta) this.#post({ type: 'upload_result', req, ok: true, vault: meta });
      else this.#post({ type: 'upload_result', req, ok: false, status: 500, code: 'bad_response' });
    } catch {
      this.#post({ type: 'upload_result', req, ok: false, status: 0, code: 'offline' });
    }
  }

  // ------------------------------------------------------ quick unlock (M5)

  /**
   * Registers a passkey with the PRF extension in the Home Assistant origin
   * and hands its PRF output to the frame, which seals the vault key with it.
   * Nothing is kept here.
   */
  async #webauthnCreate(
    message: Extract<FrameToShell, { type: 'webauthn_create' }>,
  ): Promise<void> {
    const { req, name, label } = message;
    try {
      const result = await registerPrfPasskey({ rpName: RP_NAME, name, displayName: label });
      this.#post({
        type: 'webauthn_result',
        req,
        ok: true,
        credential_id: result.credentialId,
        prf_salt: result.prfSalt,
        prf_output: result.prfOutput,
      });
    } catch (error) {
      this.#post({ type: 'webauthn_result', req, ok: false, code: webauthnCode(error) });
    }
  }

  /** Asks one of the vault's registered passkeys for its PRF output. */
  async #webauthnGet(message: Extract<FrameToShell, { type: 'webauthn_get' }>): Promise<void> {
    const { req, passkeys } = message;
    try {
      const result = await evaluatePrf(
        passkeys.map((passkey) => ({
          credentialId: passkey.credential_id,
          prfSalt: passkey.prf_salt,
        })),
      );
      this.#post({
        type: 'webauthn_result',
        req,
        ok: true,
        credential_id: result.credentialId,
        prf_salt: result.prfSalt,
        prf_output: result.prfOutput,
      });
    } catch (error) {
      this.#post({ type: 'webauthn_result', req, ok: false, code: webauthnCode(error) });
    }
  }

  async #wsCall(message: Extract<FrameToShell, { type: 'ws_call' }>): Promise<void> {
    const { req, command, payload } = message;
    try {
      const result = await this.#hass!.callWS<unknown>({
        ...payload,
        type: `ha_secure_keypass/${command}`,
      });
      this.#post({ type: 'ws_result', req, ok: true, result });
    } catch (error) {
      const code =
        typeof (error as { code?: unknown })?.code === 'string'
          ? String((error as { code: string }).code).slice(0, 60)
          : 'offline';
      this.#post({ type: 'ws_result', req, ok: false, code });
    }
  }
}

if (!customElements.get('ha-secure-keypass-panel')) {
  customElements.define('ha-secure-keypass-panel', SecureKeyPassPanel);
}
