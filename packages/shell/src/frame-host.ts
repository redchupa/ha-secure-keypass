/**
 * Hosts the sandboxed vault frame for the sidebar panel and the Lovelace
 * card (PLAN.md §4.7).
 *
 * The host runs in the Home Assistant origin next to third-party cards, so it
 * never sees plaintext. It moves ciphertext between the frame and the HTTP
 * API, relays allowlisted WebSocket calls and events, forwards theme and
 * language, and fetches HIBP ranges by prefix (M6).
 *
 * M5: it remembers the highest vault revision this browser saw (rollback
 * warning) and runs WebAuthn for quick unlock, which the sandboxed frame
 * cannot (no origin). The PRF output then passes through here: the
 * documented, opt-in exception to "the shell never sees key material"
 * (PLAN.md §4.10, SECURITY.md).
 *
 * M6: in card mode the frame is a read-only view of one vault; the host
 * refuses everything else (card-policy.ts) and never touches the stashes of
 * unsaved panel changes.
 *
 * M9: a shared vault's new key travels as envelopes the frame sealed to each
 * member's public key; the host only puts them in a header.
 */
import type { CardLook } from '@haskp/core/theme';
import {
  isHttpUrlString,
  isPrefs,
  isReadyMessage,
  isSafeColor,
  isUserId,
  isDeviceId,
  isOriginString,
  isVaultId,
  parseFrameMessage,
  PROTOCOL_VERSION,
  THEME_VARS,
  toVaultMeta,
  type FrameMode,
  type FrameToShell,
  type InitMessage,
  type ServerEvent,
  type ShellToFrame,
  type ThemeInfo,
  type VaultMeta,
} from '@haskp/core/frame-protocol';
import { evaluatePrf, registerPrfPasskey, WebAuthnError } from '@haskp/core/quickunlock/webauthn';
import { encodeEnvelopes, type Envelope } from '@haskp/core/sharing/envelope';
import { allowedInMode, refusal } from './card-policy';
import { hassLanguage, type Hass } from './hass';
import { fetchHibpRange } from './hibp-proxy';
import { translator } from './i18n';
import { LockCount, lockSeqOf } from './lock-count';
import { deleteStash, loadStashes, saveStash } from './pending-store';
import { acceptRevision, forgetSeen, highestSeen, noteSeen } from './seen-store';

const API = '/api/ha_secure_keypass';
/** Relying party name shown by the passkey dialog (same as the extension). */
const RP_NAME = 'HA Secure KeyPass';
export const DEFAULT_FRAME_URL = '/ha_secure_keypass/frame.html';
const READY_TIMEOUT_MS = 15_000;
/** The card never downloads, prints or asks with dialogs (least privilege). */
const SANDBOX: Record<FrameMode, string> = {
  panel: 'allow-scripts allow-downloads allow-modals',
  card: 'allow-scripts',
};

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

/** A response body as JSON, or null when it is not JSON. Never throws. */
export async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** `X-HASKP-Envelopes`: the frame checked the envelopes, the server checks them again. */
function envelopeHeader(envelopes: Record<string, Envelope>): string {
  return encodeEnvelopes(envelopes);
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
        ? {
            event: 'vault_updated',
            vault_id: vaultId,
            revision: event.revision as number,
            ...(event.meta_only === true ? { meta_only: true } : {}),
          }
        : null;
    case 'vault_deleted':
      return { event: 'vault_deleted', vault_id: vaultId };
    case 'vault_added':
      return { event: 'vault_added', vault_id: vaultId };
    case 'lock_requested':
      return { event: 'lock_requested' };
    case 'prefs_updated':
      return isPrefs(event.prefs) ? { event: 'prefs_updated', prefs: event.prefs } : null;
    case 'device_added':
      return isDeviceId(event.device_id)
        ? { event: 'device_added', device_id: event.device_id }
        : null;
    default:
      return null;
  }
}

export interface FrameHostOptions {
  mode: FrameMode;
  /** Card mode: the vault the card shows (checked; anything else is left out). */
  vaultId?: string | undefined;
  /** Card mode: the card's own theme and density (M11 step 4). */
  look?: CardLook | undefined;
  /** From the panel registration; must be a path on this origin. */
  frameUrl?: string | undefined;
  /** Element whose computed style supplies the theme colours. */
  themeSource: HTMLElement;
  /** The frame did not answer in time (frame.html is missing). */
  onMissing: () => void;
}

export class FrameHost {
  readonly frame: HTMLIFrameElement;
  readonly #options: FrameHostOptions;
  #hass: Hass | undefined;
  #port: MessagePort | undefined;
  #unsubscribe: (() => Promise<void>) | undefined;
  readonly #lockCount = new LockCount();
  #readyTimer: ReturnType<typeof setTimeout> | undefined;
  #language = '';
  #themeKey = '';
  #attached = false;
  /** Last `window_active` sent to the frame (M7 `hide_when_inactive`). */
  #windowActive: boolean | null = null;
  readonly #onWindowMessage = (event: MessageEvent): void => void this.#handshake(event);
  /** Focus settles after the event (it may move into the frame): look a tick later. */
  readonly #onWindowFocus = (): void => {
    setTimeout(() => this.#sendWindowActive(false), 0);
  };

  constructor(options: FrameHostOptions) {
    this.#options = options;
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', SANDBOX[options.mode]);
    frame.setAttribute('allow', 'clipboard-write');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.title = translator.t('common.app_name');
    const base = options.frameUrl ?? DEFAULT_FRAME_URL;
    frame.src = `${base.startsWith('/') && !base.startsWith('//') ? base : DEFAULT_FRAME_URL}?v=${PROTOCOL_VERSION}`;
    this.frame = frame;
  }

  set hass(hass: Hass) {
    this.#hass = hass;
    this.#syncLanguageAndTheme();
  }

  /** Starts listening for the frame; call once the iframe is in the document. */
  attach(): void {
    if (this.#attached) return;
    this.#attached = true;
    this.#language = hassLanguage(this.#hass);
    translator.setLanguage(this.#language);
    window.addEventListener('message', this.#onWindowMessage);
    window.addEventListener('focus', this.#onWindowFocus);
    window.addEventListener('blur', this.#onWindowFocus);
    document.addEventListener('visibilitychange', this.#onWindowFocus);
    this.#readyTimer = setTimeout(() => {
      if (!this.#port) this.#options.onMissing();
    }, READY_TIMEOUT_MS);
  }

  /** Stops everything; the frame (and any unlocked vault in it) goes away with the element. */
  detach(): void {
    window.removeEventListener('message', this.#onWindowMessage);
    window.removeEventListener('focus', this.#onWindowFocus);
    window.removeEventListener('blur', this.#onWindowFocus);
    document.removeEventListener('visibilitychange', this.#onWindowFocus);
    this.#windowActive = null;
    clearTimeout(this.#readyTimer);
    void this.#unsubscribe?.();
    this.#unsubscribe = undefined;
    this.#lockCount.reset();
    this.#port?.close();
    this.#port = undefined;
    this.#attached = false;
  }

  // ------------------------------------------------------- theme, language

  #theme(): ThemeInfo {
    const style = getComputedStyle(this.#options.themeSource);
    const vars: Record<string, string> = {};
    for (const name of THEME_VARS) {
      const value = style.getPropertyValue(name).trim();
      if (value && isSafeColor(value)) vars[name] = value;
    }
    return { dark: Boolean(this.#hass?.themes?.darkMode), vars };
  }

  #syncLanguageAndTheme(): void {
    if (!this.#port) return;
    const language = hassLanguage(this.#hass);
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

  /**
   * Tells the frame whether the browser window is the active one. The top
   * document has focus while any of its frames has it, so this also holds
   * while the user types in the frame; the frame asks again when it loses
   * focus, because then this document may get no event of its own.
   */
  #sendWindowActive(always: boolean): void {
    const active = document.visibilityState === 'visible' && document.hasFocus();
    if (!always && active === this.#windowActive) return;
    this.#windowActive = active;
    this.#post({ type: 'window_active', active });
  }

  // ---------------------------------------------------------- handshake

  async #handshake(event: MessageEvent): Promise<void> {
    const frame = this.frame;
    if (event.source !== frame.contentWindow) return;
    // The sandboxed frame has an opaque origin; anything else is not our frame.
    if (event.origin !== 'null' || !isReadyMessage(event.data) || this.#port) return;
    const hass = this.#hass;
    if (!hass) return;
    clearTimeout(this.#readyTimer);

    const channel = new MessageChannel();
    this.#port = channel.port1;
    channel.port1.onmessage = (portEvent) => void this.#onFrameMessage(portEvent.data);

    const card = this.#options.mode === 'card';
    const vaults = await this.#listVaults();
    // Unsaved panel changes are the panel's to merge; the card never sees them.
    const pending = card ? [] : await loadStashes();
    const theme = this.#theme();
    this.#themeKey = JSON.stringify(theme);
    const vaultId = this.#options.vaultId;
    const init: InitMessage = {
      type: 'haskp:init',
      v: PROTOCOL_VERSION,
      language: this.#language,
      theme,
      vaults,
      pending,
      mode: this.#options.mode,
      ...(card && isVaultId(vaultId) ? { vault_id: vaultId as string } : {}),
      ...(card && this.#options.look ? { look: this.#options.look } : {}),
      ...(isUserId(hass.user?.id) ? { user_id: hass.user!.id as string } : {}),
      ...(!card && isOriginString(location.origin) ? { ha_url: location.origin } : {}),
    };
    frame.contentWindow?.postMessage(init, '*', [
      channel.port2,
      ...pending.map((stash) => stash.data),
    ]);
    this.#sendWindowActive(true);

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
    if (!allowedInMode(this.#options.mode, message)) {
      const reply = refusal(message);
      if (reply) this.#port?.postMessage(reply);
      return;
    }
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
      case 'hibp_range': {
        const result = await fetchHibpRange(message.prefix);
        this.#post({ type: 'hibp_range_result', req: message.req, ...result });
        return;
      }
      case 'focus_check':
        setTimeout(() => this.#sendWindowActive(true), 0);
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
    if (message.envelopes) headers['X-HASKP-Envelopes'] = envelopeHeader(message.envelopes);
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
      // The server stored the file, so the stash goes even when the answer is
      // unreadable; the frame hears "bad_response" instead of waiting.
      const meta = toVaultMeta(await readJson(response));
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
      const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
        'X-HASKP-Label': encodeURIComponent(label),
        'X-HASKP-SHA256': await sha256Hex(data),
        'X-HASKP-Client': 'panel',
      };
      if (message.envelopes && message.vault_id) {
        headers['X-HASKP-Envelopes'] = envelopeHeader(message.envelopes);
        headers['X-HASKP-Vault-Id'] = message.vault_id;
      }
      const response = await this.#hass!.fetchWithAuth(`${API}/vaults`, {
        method: 'POST',
        body: data,
        headers,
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
      const meta = toVaultMeta(await readJson(response));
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
