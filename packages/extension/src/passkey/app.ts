/**
 * Passkey consent window (M8, KeePassXC-Browser's passkey dialogs): a page
 * asked to make or use a passkey. A separate extension window, so the page
 * can neither cover nor click it. The asking site is the one the service
 * worker saw (I4); the names the page gave (site, account) are shown as text
 * only (I9). The vault can be unlocked here, as in the toolbar popup.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import {
  mdiAccountKeyOutline,
  mdiClose,
  mdiFileKeyOutline,
  mdiFingerprint,
  mdiLockOutline,
  mdiWeb,
} from '@mdi/js';
import { applyAppearance } from '../shared/appearance';
import { applyLanguage, t, translator } from '../shared/i18n';
import {
  askBackground,
  bytesToBase64,
  errorCode,
  ExtensionError,
  isErrorReply,
  KEY_FILE_MAX_BYTES,
  type EngineStatus,
  type UiState,
} from '../shared/messages';
import type {
  PasskeyChoice,
  PasskeyPrompt,
  PasskeyWindowRequest,
} from '../shared/passkey-messages';
import { baseStyles, hostOf, icon, onEnter } from '../shared/ui';

/** Tells the service worker the window is still open (and keeps it running). */
const PING_MS = 20_000;
/** "Save as a new entry" in the create choice. */
const NEW_ENTRY = '';

async function askPasskey<T>(message: PasskeyWindowRequest): Promise<T> {
  const reply: unknown = await chrome.runtime.sendMessage({ to: 'background', ...message });
  if (isErrorReply(reply)) throw new ExtensionError(reply.error);
  return reply as T;
}

function errorKey(code: string): string {
  const direct: Record<string, string> = {
    wrong_password: 'unlock.wrong_password',
    corrupt: 'unlock.corrupt',
    generic: 'errors.generic',
  };
  if (direct[code]) return direct[code];
  return translator.has(`ext.errors.${code}`) ? `ext.errors.${code}` : 'errors.generic';
}

export class PasskeyApp extends LitElement {
  static override properties = {
    prompt: { state: true },
    ui: { state: true },
    error: { state: true },
    busy: { state: true },
    choice: { state: true },
    groupId: { state: true },
    selectedVault: { state: true },
    keyFiles: { state: true },
    keyFile: { state: true },
    rememberKeyFile: { state: true },
    usePassword: { state: true },
    secondsLeft: { state: true },
  };

  declare prompt: PasskeyPrompt | null;
  declare ui: UiState | null;
  declare error: string | null;
  declare busy: boolean;
  /** create: the entry to put the passkey in, or NEW_ENTRY. */
  declare choice: string;
  /** create: the group for a new entry ('' = the extension's default). */
  declare groupId: string;
  declare selectedVault: string | null;
  declare keyFiles: string[];
  declare keyFile: { name: string; data: string } | null;
  declare rememberKeyFile: boolean;
  declare usePassword: boolean;
  declare secondsLeft: number | null;

  readonly #id = location.hash.slice(1);
  #deadline = 0;
  #ping: ReturnType<typeof setInterval> | undefined;
  #tick: ReturnType<typeof setInterval> | undefined;
  #loading: Promise<void> | null = null;
  #again = false;

  constructor() {
    super();
    this.prompt = null;
    this.ui = null;
    this.error = null;
    this.busy = false;
    this.choice = NEW_ENTRY;
    this.groupId = '';
    this.selectedVault = null;
    this.keyFiles = [];
    this.keyFile = null;
    this.rememberKeyFile = false;
    this.usePassword = false;
    this.secondsLeft = null;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        padding: 16px;
        display: grid;
        gap: 12px;
      }
      header {
        display: grid;
        gap: 6px;
      }
      .site {
        font-weight: 600;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: 4px;
      }
      li button {
        width: 100%;
        justify-content: flex-start;
        text-align: start;
        color: var(--text);
        display: grid;
        gap: 0;
        min-height: 44px;
        padding: 4px 8px;
        background: var(--surface);
      }
      fieldset {
        border: 1px solid var(--divider);
        border-radius: var(--radius);
        margin: 0;
        padding: 8px 10px;
        display: grid;
        gap: 6px;
      }
      legend {
        padding: 0 4px;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
      }
    `,
  ];

  readonly #onMessage = (message: unknown): boolean => {
    // The vault was unlocked or locked (here, in the popup or elsewhere).
    if ((message as { kind?: unknown } | null)?.kind === 'engine.changed') void this.#load();
    return false;
  };

  readonly #onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && ('auth' in changes || 'settings' in changes)) void this.#load();
  };

  readonly #onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && !this.busy) this.#cancel();
  };

  override connectedCallback(): void {
    super.connectedCallback();
    translator.onChange(() => this.requestUpdate());
    chrome.runtime.onMessage.addListener(this.#onMessage);
    chrome.storage.onChanged.addListener(this.#onStorage);
    window.addEventListener('keydown', this.#onKey);
    this.#ping = setInterval(() => void this.#keepAlive(), PING_MS);
    this.#tick = setInterval(() => this.#countDown(), 1000);
    void this.#load();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    chrome.runtime.onMessage.removeListener(this.#onMessage);
    chrome.storage.onChanged.removeListener(this.#onStorage);
    window.removeEventListener('keydown', this.#onKey);
    clearInterval(this.#ping);
    clearInterval(this.#tick);
  }

  // ------------------------------------------------------------ loading

  /** One load at a time; a request during one runs once more after it. */
  #load(): Promise<void> {
    if (this.#loading) {
      this.#again = true;
      return this.#loading;
    }
    this.#loading = (async () => {
      do {
        this.#again = false;
        await this.#loadOnce();
      } while (this.#again);
    })().finally(() => (this.#loading = null));
    return this.#loading;
  }

  async #loadOnce(): Promise<void> {
    try {
      const ui = await askBackground<UiState>({ kind: 'state' });
      applyLanguage(ui.settings.language);
      applyAppearance(ui.settings);
      const prompt = await askPasskey<PasskeyPrompt>({ kind: 'passkey.data', id: this.#id });
      this.ui = ui;
      const first = this.prompt === null;
      this.prompt = prompt;
      this.#deadline = Date.now() + prompt.expiresIn;
      this.#countDown();
      document.title = t(
        prompt.kind === 'get' ? 'ext.passkey.title_get' : 'ext.passkey.title_create',
      );
      if (first && prompt.kind === 'create') {
        this.choice = NEW_ENTRY;
        this.groupId = prompt.groupId ?? '';
      }
      if (prompt.state === 'locked') {
        this.selectedVault ??= ui.settings.vaultId ?? ui.vaults[0]?.vault_id ?? null;
        this.keyFiles = await askBackground<string[]>({ kind: 'vault.key_files' }).catch(() => []);
      }
    } catch (error) {
      this.#fail(error);
    }
  }

  #fail(error: unknown): void {
    const code = errorCode(error);
    // The request ended (answered, timed out, the page went away).
    if (code === 'menu_expired') {
      window.close();
      return;
    }
    this.error = errorKey(code);
  }

  async #keepAlive(): Promise<void> {
    try {
      const { expiresIn } = await askPasskey<{ expiresIn: number }>({
        kind: 'passkey.ping',
        id: this.#id,
      });
      this.#deadline = Date.now() + expiresIn;
    } catch (error) {
      this.#fail(error);
    }
  }

  #countDown(): void {
    if (!this.#deadline) return;
    this.secondsLeft = Math.max(0, Math.round((this.#deadline - Date.now()) / 1000));
  }

  async #run(task: () => Promise<unknown>): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    this.error = null;
    try {
      await task();
      return true;
    } catch (error) {
      this.#fail(error);
      return false;
    } finally {
      this.busy = false;
    }
  }

  // ------------------------------------------------------------ answers

  #sign(choice: PasskeyChoice): void {
    void this.#run(() =>
      askPasskey({ kind: 'passkey.sign', id: this.#id, entryId: choice.entryId }),
    ).then((done) => {
      if (done) window.close();
    });
  }

  #save(): void {
    const entryId = this.choice === NEW_ENTRY ? null : this.choice;
    void this.#run(() =>
      askPasskey({
        kind: 'passkey.save',
        id: this.#id,
        entryId,
        groupId: entryId === null && this.groupId ? this.groupId : null,
      }),
    ).then((done) => {
      if (done) window.close();
    });
  }

  #end(kind: 'passkey.fallback' | 'passkey.excluded' | 'passkey.cancel'): void {
    void this.#run(() => askPasskey({ kind, id: this.#id })).then(() => window.close());
  }

  #cancel(): void {
    this.#end('passkey.cancel');
  }

  // ------------------------------------------------------------- unlock

  async #unlock(): Promise<void> {
    const input = this.renderRoot.querySelector<HTMLInputElement>('#master');
    const password = input?.value ?? '';
    const vaultId = this.selectedVault;
    if (!vaultId || !password) return;
    const keyFile = this.keyFile;
    const remember = keyFile !== null && this.rememberKeyFile;
    const done = await this.#run(() =>
      askBackground<EngineStatus>(
        keyFile
          ? {
              kind: 'vault.unlock',
              vaultId,
              password,
              keyFile: keyFile.data,
              rememberKeyFile: remember,
            }
          : { kind: 'vault.unlock', vaultId, password },
      ),
    );
    if (input) input.value = '';
    if (done) {
      this.keyFile = null;
      await this.#load();
    } else if (
      this.error === 'unlock.wrong_password' &&
      (keyFile !== null || this.keyFiles.includes(vaultId))
    ) {
      this.error = 'ext.popup.wrong_password_key_file';
    }
  }

  async #pinUnlock(): Promise<void> {
    const input = this.renderRoot.querySelector<HTMLInputElement>('#pin');
    const pin = input?.value ?? '';
    const vaultId = this.selectedVault;
    if (!vaultId || !pin) return;
    await this.#run(() => askBackground<EngineStatus>({ kind: 'pin.unlock', vaultId, pin }));
    if (input) input.value = '';
    const error = this.error;
    await this.#load();
    this.error = error;
  }

  /** Quick unlock with a passkey has its own window (the OS dialog needs a focused page). */
  #passkeyUnlock(): void {
    const vaultId = this.selectedVault;
    if (!vaultId) return;
    const url = chrome.runtime.getURL(`quick-unlock.html?vault=${vaultId}`);
    void this.#run(() =>
      chrome.windows.create({ url, type: 'popup', width: 420, height: 440, focused: true }),
    );
  }

  async #pickKeyFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > KEY_FILE_MAX_BYTES) {
      this.error = 'ext.errors.key_file_too_large';
      return;
    }
    this.error = null;
    this.keyFile = { name: file.name, data: bytesToBase64(await file.arrayBuffer()) };
  }

  // ------------------------------------------------------------- render

  override render(): TemplateResult {
    const prompt = this.prompt;
    return html`
      ${prompt ? this.#header(prompt) : html`<h1>${t('ext.passkey.title_get')}</h1>`}
      ${
        this.error
          ? html`<p class="notice error" role="alert" id="passkey-error">${t(this.error)}</p>`
          : nothing
      }
      ${prompt ? this.#body(prompt) : nothing}
      <div class="actions">
        ${
          prompt?.fallback
            ? html`<button
                id="passkey-fallback"
                ?disabled=${this.busy}
                @click=${() => this.#end('passkey.fallback')}
              >
                ${t('ext.passkey.other_device')}
              </button>`
            : nothing
        }
        <button id="passkey-cancel" ?disabled=${this.busy} @click=${() => this.#cancel()}>
          ${t('ext.passkey.cancel')}
        </button>
      </div>
      ${
        this.secondsLeft !== null
          ? html`<p class="small muted" id="passkey-time">
              ${t('ext.passkey.time_left', { seconds: this.secondsLeft })}
            </p>`
          : nothing
      }
    `;
  }

  #header(prompt: PasskeyPrompt): TemplateResult {
    const site = hostOf(prompt.origin);
    return html`<header>
      <h1>${t(prompt.kind === 'get' ? 'ext.passkey.title_get' : 'ext.passkey.title_create')}</h1>
      <p class="row">
        ${icon(mdiWeb)}
        <span class="grow ellipsis site" id="passkey-site" title=${prompt.origin}>${site}</span>
      </p>
      ${
        prompt.rpId !== new URL(prompt.origin).hostname
          ? html`<p class="small muted" id="passkey-rp">
              ${t('ext.passkey.for_site', { site: prompt.rpId })}
            </p>`
          : nothing
      }
      ${
        prompt.kind === 'create'
          ? html`<p class="row">
                ${icon(mdiAccountKeyOutline)}
                <span class="grow stack">
                  <span class="ellipsis" id="passkey-user">${prompt.userName}</span>
                  ${
                    prompt.userDisplayName && prompt.userDisplayName !== prompt.userName
                      ? html`<span class="small muted ellipsis">${prompt.userDisplayName}</span>`
                      : nothing
                  }
                </span>
              </p>
              ${
                prompt.rpName
                  ? html`<p class="small muted ellipsis">
                      ${t('ext.passkey.site_name', { name: prompt.rpName })}
                    </p>`
                  : nothing
              }`
          : nothing
      }
    </header>`;
  }

  #body(prompt: PasskeyPrompt): TemplateResult {
    switch (prompt.state) {
      case 'signed_out':
        return html`<p class="notice warning" id="passkey-signed-out">
            ${t('ext.passkey.signed_out')}
          </p>
          <div>
            <button class="outlined" @click=${() => void chrome.runtime.openOptionsPage()}>
              ${t('ext.popup.open_settings')}
            </button>
          </div>`;
      case 'locked':
        return this.#unlockForm();
      case 'ready':
        return prompt.kind === 'get' ? this.#signIn(prompt) : this.#create(prompt);
    }
  }

  #signIn(prompt: PasskeyPrompt): TemplateResult {
    if (prompt.candidates.length === 0) {
      return html`<p class="notice" id="passkey-none">${t('ext.passkey.none')}</p>`;
    }
    return html`<p>${t('ext.passkey.choose')}</p>
      <ul id="passkey-candidates">
        ${prompt.candidates.map(
          (candidate) =>
            html`<li>
              <button
                class="candidate"
                ?disabled=${this.busy}
                @click=${() => this.#sign(candidate)}
              >
                <span class="ellipsis">${candidate.username || candidate.title}</span>
                <span class="small muted ellipsis"
                  >${candidate.title}${candidate.groupName ? ` · ${candidate.groupName}` : ''}</span
                >
              </button>
            </li>`,
        )}
      </ul>`;
  }

  #create(prompt: PasskeyPrompt): TemplateResult {
    if (prompt.excluded) {
      return html`<p class="notice warning" id="passkey-excluded">${t('ext.passkey.excluded')}</p>
        <div>
          <button
            class="primary"
            id="passkey-excluded-ok"
            ?disabled=${this.busy}
            @click=${() => this.#end('passkey.excluded')}
          >
            ${t('ext.passkey.excluded_ok')}
          </button>
        </div>`;
    }
    const isNew = this.choice === NEW_ENTRY;
    return html`<fieldset>
        <legend>${t('ext.passkey.save_where')}</legend>
        ${prompt.sameUser.map(
          (entry) =>
            html`<label class="check">
              <input
                type="radio"
                name="target"
                class="replace"
                .checked=${this.choice === entry.entryId}
                @change=${() => (this.choice = entry.entryId)}
              />
              <span class="ellipsis">${t('ext.passkey.replace', { title: entry.title })}</span>
            </label>`,
        )}
        <label class="check">
          <input
            type="radio"
            name="target"
            id="passkey-new"
            .checked=${isNew}
            @change=${() => (this.choice = NEW_ENTRY)}
          />
          ${t('ext.passkey.new_entry')}
        </label>
        <label
          >${t('ext.popup.group_label')}
          <select
            id="passkey-group"
            ?disabled=${!isNew}
            @change=${(event: Event) => (this.groupId = (event.target as HTMLSelectElement).value)}
          >
            <option value="" ?selected=${this.groupId === ''}>
              ${t('ext.popup.default_group')}
            </option>
            ${prompt.groups.map(
              (group) =>
                html`<option value=${group.id} ?selected=${group.id === this.groupId}>
                  ${group.path || t('groups.root')}
                </option>`,
            )}
          </select>
        </label>
      </fieldset>
      <div>
        <button
          class="primary"
          id="passkey-save"
          ?disabled=${this.busy}
          @click=${() => this.#save()}
        >
          ${this.busy ? t('ext.passkey.saving') : t('ext.passkey.save')}
        </button>
      </div>`;
  }

  #unlockForm(): TemplateResult {
    const ui = this.ui;
    const vaults = ui?.vaults ?? [];
    const vaultId = this.selectedVault;
    const pin =
      ui?.quick.pin && !this.usePassword && ui.quick.pin.vaultId === vaultId ? ui.quick.pin : null;
    const passkey = vaultId !== null && (ui?.quick.passkeyVaults ?? []).includes(vaultId);
    return html`<p class="row" id="passkey-locked">
        ${icon(mdiLockOutline)} <span class="grow">${t('ext.passkey.locked')}</span>
      </p>
      ${
        vaults.length > 1
          ? html`<label
              >${t('unlock.vault_label')}
              <select
                id="vault"
                @change=${(event: Event) => {
                  this.selectedVault = (event.target as HTMLSelectElement).value;
                  this.keyFile = null;
                }}
              >
                ${vaults.map(
                  (vault) =>
                    html`<option value=${vault.vault_id} ?selected=${vault.vault_id === vaultId}>
                      ${vault.label}
                    </option>`,
                )}
              </select>
            </label>`
          : nothing
      }
      ${
        pin
          ? html`<label
                >${t('ext.quick.pin_label')}
                <input
                  id="pin"
                  type="password"
                  inputmode="numeric"
                  autocomplete="off"
                  @keydown=${onEnter(() => void this.#pinUnlock())}
                />
              </label>
              <p class="muted small">${t('ext.quick.pin_attempts', { count: pin.attemptsLeft })}</p>
              <div class="actions">
                <button
                  class="primary"
                  id="pin-unlock"
                  ?disabled=${this.busy}
                  @click=${() => void this.#pinUnlock()}
                >
                  ${t('ext.quick.pin_submit')}
                </button>
                <button @click=${() => (this.usePassword = true)}>
                  ${t('ext.quick.use_password')}
                </button>
              </div>`
          : html`<label
                >${t('unlock.password_label')}
                <input
                  id="master"
                  type="password"
                  autocomplete="current-password"
                  @keydown=${onEnter(() => void this.#unlock())}
                />
              </label>
              ${this.#keyFileField()}
              <div>
                <button
                  class="primary"
                  id="unlock"
                  ?disabled=${this.busy}
                  @click=${() => void this.#unlock()}
                >
                  ${this.busy ? t('unlock.unlocking') : t('unlock.submit')}
                </button>
              </div>`
      }
      ${
        passkey
          ? html`<div>
              <button class="outlined" ?disabled=${this.busy} @click=${() => this.#passkeyUnlock()}>
                ${icon(mdiFingerprint)} ${t('ext.quick.passkey_submit')}
              </button>
            </div>`
          : nothing
      }`;
  }

  #keyFileField(): TemplateResult {
    const vaultId = this.selectedVault;
    if (vaultId && this.keyFiles.includes(vaultId)) {
      return html`<p class="row small">
        ${icon(mdiFileKeyOutline)}
        <span class="grow">${t('ext.popup.key_file_remembered')}</span>
      </p>`;
    }
    if (this.keyFile) {
      return html`<div class="stack">
        <div class="row small">
          ${icon(mdiFileKeyOutline)}
          <span class="grow ellipsis">${this.keyFile.name}</span>
          <button
            class="icon-button"
            aria-label=${t('unlock.key_file_clear')}
            title=${t('unlock.key_file_clear')}
            @click=${() => (this.keyFile = null)}
          >
            ${icon(mdiClose)}
          </button>
        </div>
        <label class="check small">
          <input
            type="checkbox"
            .checked=${this.rememberKeyFile}
            @change=${(event: Event) =>
              (this.rememberKeyFile = (event.target as HTMLInputElement).checked)}
          />
          ${t('ext.popup.key_file_remember')}
        </label>
      </div>`;
    }
    return html`<label class="file-button small">
      ${icon(mdiFileKeyOutline)} ${t('unlock.key_file')}
      <input type="file" @change=${(event: Event) => void this.#pickKeyFile(event)} />
    </label>`;
  }
}

if (!customElements.get('haskp-passkey')) customElements.define('haskp-passkey', PasskeyApp);
