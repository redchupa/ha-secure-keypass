/**
 * Options page (PLAN.md §4.8, §4.9): Home Assistant addresses with their
 * optional host permissions, sign-in (OAuth or a pasted long-lived token),
 * this browser's device name, the vault to use and its key file, locking,
 * matching, language. M5: quick unlock (passkeys, session PIN). M7: getting
 * started, appearance, settings file, troubleshooting and diagnostics.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import {
  mdiAlertOutline,
  mdiArrowUp,
  mdiCheck,
  mdiDelete,
  mdiFileKeyOutline,
  mdiSync,
} from '@mdi/js';
import { applyAppearance } from '../shared/appearance';
import { applyLanguage, minutesLabel, t, translator } from '../shared/i18n';
import {
  askBackground,
  bytesToBase64,
  errorCode,
  KEY_FILE_MAX_BYTES,
  type UiState,
  type VaultSummary,
} from '../shared/messages';
import { hostPermissionFor } from '../shared/oauth';
import { oneAtATime } from '../shared/one-at-a-time';
import {
  AUTO_LOCK_CHOICES,
  CLIPBOARD_CHOICES,
  defaultDeviceName,
  LANGUAGES,
  MAX_SERVERS,
  serverOriginFrom,
  THEMES,
  type ExtensionSettings,
  type Theme,
} from '../shared/settings';
import { baseStyles, icon, LANGUAGE_NAMES, onEnter } from '../shared/ui';
import './integration';
import './quick';
import './support';

interface AuthInfo {
  server: string;
  user: string | null;
  deviceId: string | null;
  kind: 'oauth' | 'token';
}

function errorKey(code: string): string {
  return translator.has(`ext.errors.${code}`) ? `ext.errors.${code}` : 'errors.generic';
}

export class OptionsApp extends LitElement {
  static override properties = {
    state: { state: true },
    auth: { state: true },
    permissions: { state: true },
    vaults: { state: true },
    keyFiles: { state: true },
    showToken: { state: true },
    message: { state: true },
    error: { state: true },
    busy: { state: true },
  };

  declare state: UiState | null;
  declare auth: AuthInfo | null;
  declare permissions: Record<string, boolean>;
  declare vaults: VaultSummary[];
  /** Vaults whose key file this browser remembers. */
  declare keyFiles: string[];
  declare showToken: boolean;
  declare message: string | null;
  declare error: string | null;
  declare busy: boolean;
  #messageTimer: ReturnType<typeof setTimeout> | undefined;
  /**
   * Reloads what the page shows. Loads overlapped (one per storage change)
   * and an older one could finish last, bringing back what had changed since,
   * such as the user's name right after signing in; now they run one at a
   * time and the last one starts after the last change.
   */
  readonly #refresh = oneAtATime(() => this.#load());

  readonly #onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && ('settings' in changes || 'auth' in changes)) void this.#refresh();
    // M5: the session PIN changed (set, used up, dropped by a remote lock).
    if (area === 'session' && 'pin' in changes) void this.#refresh();
  };
  readonly #onMessage = (message: unknown): boolean => {
    // Lock and unlock decide what quick unlock can offer; never answered here.
    if ((message as { kind?: unknown } | null)?.kind === 'engine.changed') void this.#refresh();
    return false;
  };

  constructor() {
    super();
    this.state = null;
    this.auth = null;
    this.permissions = {};
    this.vaults = [];
    this.keyFiles = [];
    this.showToken = false;
    this.message = null;
    this.error = null;
    this.busy = false;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        max-width: 720px;
        margin: 0 auto;
        padding: 24px 20px 48px;
        display: grid;
        gap: 18px;
      }
      section {
        border: 1px solid var(--divider);
        border-radius: var(--radius);
        padding: 16px;
        display: grid;
        gap: 12px;
      }
      ul.servers {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: 6px;
      }
      ul.servers li {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        border-radius: 8px;
        background: var(--surface);
      }
      .granted {
        color: var(--success);
        display: inline-flex;
        gap: 4px;
        align-items: center;
        font-size: 13px;
      }
      .message {
        position: fixed;
        bottom: 20px;
        inset-inline: 0;
        margin: 0 auto;
        width: fit-content;
        background: #323232;
        color: #fff;
        padding: 8px 14px;
        border-radius: 8px;
      }
      .grid2 {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 12px;
      }
      @media (max-width: 560px) {
        .grid2 {
          grid-template-columns: 1fr;
        }
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    chrome.storage.onChanged.addListener(this.#onStorage);
    chrome.runtime.onMessage.addListener(this.#onMessage);
    translator.onChange(() => {
      document.title = t('ext.options.title');
      this.requestUpdate();
    });
    void this.#refresh().then(() => this.#loadVaults());
  }

  override disconnectedCallback(): void {
    chrome.storage.onChanged.removeListener(this.#onStorage);
    chrome.runtime.onMessage.removeListener(this.#onMessage);
    super.disconnectedCallback();
  }

  get #settings(): ExtensionSettings | null {
    return this.state?.settings ?? null;
  }

  async #load(): Promise<void> {
    try {
      const [state, auth] = await Promise.all([
        askBackground<UiState>({ kind: 'state' }),
        askBackground<AuthInfo | null>({ kind: 'auth.info' }),
      ]);
      applyLanguage(state.settings.language);
      applyAppearance(state.settings);
      document.title = t('ext.options.title');
      this.state = state;
      this.auth = auth;
      if (state.vaults?.length && this.vaults.length === 0) this.vaults = state.vaults;
      const entries = await Promise.all(
        state.settings.servers.map(
          async (server) =>
            [
              server,
              await chrome.permissions.contains({ origins: [hostPermissionFor(server)] }),
            ] as const,
        ),
      );
      this.permissions = Object.fromEntries(entries);
    } catch (error) {
      this.error = errorKey(errorCode(error));
    }
  }

  async #loadVaults(): Promise<void> {
    if (!this.auth) return;
    try {
      this.vaults = (await askBackground<VaultSummary[] | null>({ kind: 'vault.list' })) ?? [];
    } catch {
      // Offline: keep the cached list.
    }
    try {
      this.keyFiles = await askBackground<string[]>({ kind: 'vault.key_files' });
    } catch {
      this.keyFiles = [];
    }
  }

  async #setKeyFile(event: Event, vaultId: string): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > KEY_FILE_MAX_BYTES) {
      this.error = 'ext.errors.key_file_too_large';
      return;
    }
    const keyFile = bytesToBase64(await file.arrayBuffer());
    await this.#run(async () => {
      this.keyFiles = await askBackground<string[]>({
        kind: 'vault.key_file_set',
        vaultId,
        keyFile,
      });
    }, 'ext.options.key_file_saved');
  }

  async #forgetKeyFile(vaultId: string): Promise<void> {
    await this.#run(async () => {
      this.keyFiles = await askBackground<string[]>({ kind: 'vault.key_file_forget', vaultId });
    }, 'ext.popup.key_file_forgotten');
  }

  #say(key: string, params?: Record<string, string | number>): void {
    this.message = t(key, params);
    clearTimeout(this.#messageTimer);
    this.#messageTimer = setTimeout(() => (this.message = null), 3000);
  }

  async #run(task: () => Promise<unknown>, success?: string): Promise<boolean> {
    this.busy = true;
    this.error = null;
    try {
      await task();
      if (success) this.#say(success);
      return true;
    } catch (error) {
      this.error = errorKey(errorCode(error));
      return false;
    } finally {
      this.busy = false;
      await this.#refresh();
    }
  }

  #save(patch: Partial<ExtensionSettings>): Promise<boolean> {
    return this.#run(() => askBackground({ kind: 'settings.save', patch }), 'settings.saved');
  }

  // ---------------------------------------------------------- servers

  #addServer(): void {
    const input = this.renderRoot.querySelector<HTMLInputElement>('#new-server');
    const settings = this.#settings;
    if (!input || !settings) return;
    let origin: string;
    try {
      origin = serverOriginFrom(input.value);
    } catch {
      this.error = 'ext.options.server_invalid';
      return;
    }
    if (settings.servers.includes(origin)) {
      this.error = 'ext.options.server_duplicate';
      return;
    }
    // Ask for the host permission right away, inside the click (user gesture).
    const request = chrome.permissions
      .request({ origins: [hostPermissionFor(origin)] })
      .catch(() => false);
    void (async () => {
      const granted = await request;
      if (await this.#save({ servers: [...settings.servers, origin] })) input.value = '';
      if (!granted) this.error = 'ext.options.permission_denied';
    })();
  }

  #allow(server: string): void {
    void chrome.permissions
      .request({ origins: [hostPermissionFor(server)] })
      .catch(() => false)
      .then((granted) => {
        if (!granted) this.error = 'ext.options.permission_denied';
        return this.#refresh();
      });
  }

  async #removeServer(server: string): Promise<void> {
    const settings = this.#settings;
    if (!settings) return;
    await chrome.permissions.remove({ origins: [hostPermissionFor(server)] }).catch(() => false);
    await this.#save({ servers: settings.servers.filter((item) => item !== server) });
  }

  async #moveUp(server: string): Promise<void> {
    const servers = [...(this.#settings?.servers ?? [])];
    const index = servers.indexOf(server);
    if (index <= 0) return;
    servers.splice(index - 1, 2, servers[index]!, servers[index - 1]!);
    await this.#save({ servers });
  }

  // ------------------------------------------------------------- auth

  #loginServer(): string | undefined {
    return this.#settings?.servers.find((server) => this.permissions[server]);
  }

  async #login(): Promise<void> {
    const server = this.#loginServer();
    if (!server) {
      this.error = 'ext.errors.permission_needed';
      return;
    }
    if (
      await this.#run(() => askBackground({ kind: 'auth.login', server }), 'ext.options.signed_in')
    ) {
      await this.#loadVaults();
    }
  }

  async #pasteToken(): Promise<void> {
    const server = this.#loginServer();
    const input = this.renderRoot.querySelector<HTMLInputElement>('#token');
    if (!server || !input?.value.trim()) {
      this.error = server ? 'ext.errors.invalid_token' : 'ext.errors.permission_needed';
      return;
    }
    const token = input.value.trim();
    input.value = '';
    if (
      await this.#run(
        () => askBackground({ kind: 'auth.paste', server, token }),
        'ext.options.signed_in',
      )
    ) {
      this.showToken = false;
      await this.#loadVaults();
    }
  }

  async #logout(): Promise<void> {
    if (this.state?.engine?.pending && !confirm(t('ext.options.logout_pending'))) return;
    await this.#run(() => askBackground({ kind: 'auth.logout' }));
    this.vaults = [];
    this.keyFiles = [];
  }

  // ----------------------------------------------------------- render

  override render(): TemplateResult {
    const settings = this.#settings;
    if (!settings) return html`<p class="muted">${t('common.loading')}</p>`;
    return html`
      <h1>${t('ext.options.title')}</h1>
      ${
        this.error
          ? html`<p class="notice error" role="alert">${icon(mdiAlertOutline)} ${t(this.error)}</p>`
          : nothing
      }
      <haskp-getting-started
        .state=${this.state}
        .signedIn=${this.auth !== null}
        .allowed=${this.#allowedCount() > 0}
      ></haskp-getting-started>
      ${this.#connection(settings)} ${this.#account()} ${this.#device(settings)}
      ${this.#vault(settings)} ${this.#security(settings)} ${this.#quick(settings)}
      <haskp-integration-settings
        .settings=${settings}
        .save=${(patch: Partial<ExtensionSettings>) => this.#save(patch)}
        .signedIn=${this.auth !== null}
      ></haskp-integration-settings>
      ${this.#language(settings)} ${this.#appearance(settings)}
      <haskp-settings-file
        .settings=${settings}
        .save=${(patch: Partial<ExtensionSettings>) => this.#save(patch)}
      ></haskp-settings-file>
      <haskp-troubleshooting></haskp-troubleshooting>
      <haskp-diagnostics
        .state=${this.state}
        .signIn=${this.auth?.kind ?? null}
        .allowed=${this.#allowedCount()}
      ></haskp-diagnostics>
      <p class="small muted">
        ${t('ext.options.version', { version: chrome.runtime.getManifest().version })}
      </p>
      ${this.message ? html`<div class="message" role="status">${this.message}</div>` : nothing}
    `;
  }

  #connection(settings: ExtensionSettings): TemplateResult {
    return html`<section aria-labelledby="connection">
      <h2 id="connection">${t('ext.options.connection')}</h2>
      <p class="small muted">${t('ext.options.servers_hint')}</p>
      ${
        settings.servers.length > 0
          ? html`<ul class="servers" id="servers">
              ${settings.servers.map(
                (server, index) =>
                  html`<li data-server=${server}>
                    <span class="grow ellipsis mono">${server}</span>
                    ${
                      this.permissions[server]
                        ? html`<span class="granted"
                            >${icon(mdiCheck)} ${t('ext.options.access_granted')}</span
                          >`
                        : html`<button class="outlined allow" @click=${() => this.#allow(server)}>
                            ${t('ext.options.allow_access')}
                          </button>`
                    }
                    ${
                      index > 0
                        ? html`<button
                            class="icon-button"
                            aria-label=${t('ext.options.move_up')}
                            @click=${() => void this.#moveUp(server)}
                          >
                            ${icon(mdiArrowUp)}
                          </button>`
                        : nothing
                    }
                    <button
                      class="icon-button"
                      aria-label=${t('ext.options.remove')}
                      @click=${() => void this.#removeServer(server)}
                    >
                      ${icon(mdiDelete)}
                    </button>
                  </li>`,
              )}
            </ul>`
          : nothing
      }
      ${
        settings.servers.some((server) => server.startsWith('http:'))
          ? html`<p class="notice warning small">${t('ext.options.http_warning')}</p>`
          : nothing
      }
      ${
        settings.servers.length < MAX_SERVERS
          ? html`<div class="row">
              <input
                id="new-server"
                class="grow"
                type="url"
                placeholder=${t('ext.options.server_placeholder')}
                aria-label=${t('ext.options.add_server')}
                @keydown=${onEnter(() => this.#addServer())}
              />
              <button class="outlined" id="add-server" @click=${() => this.#addServer()}>
                ${t('ext.options.add_server')}
              </button>
            </div>`
          : nothing
      }
    </section>`;
  }

  #account(): TemplateResult {
    const auth = this.auth;
    const status = this.state?.status;
    return html`<section aria-labelledby="account">
      <h2 id="account">${t('ext.options.account')}</h2>
      ${
        auth
          ? html`<p id="signed-in">
                ${
                  auth.kind === 'token'
                    ? t('ext.options.signed_in_token')
                    : auth.user
                      ? t('ext.options.signed_in_as', { user: auth.user })
                      : t('ext.options.signed_in')
                }
              </p>
              <div>
                <button
                  class="outlined"
                  id="logout"
                  ?disabled=${this.busy}
                  @click=${() => void this.#logout()}
                >
                  ${t('ext.options.logout')}
                </button>
              </div>`
          : html`<p class="muted" id="signed-out">${t('ext.options.signed_out')}</p>
              <p class="small muted">${t('ext.options.login_hint')}</p>
              <div class="row">
                <button
                  class="primary"
                  id="login"
                  ?disabled=${this.busy || status === 'not_configured' || !this.#loginServer()}
                  @click=${() => void this.#login()}
                >
                  ${t('ext.options.login')}
                </button>
                <button @click=${() => (this.showToken = !this.showToken)}>
                  ${t('ext.options.token_toggle')}
                </button>
              </div>
              ${
                this.showToken
                  ? html`<label
                        >${t('ext.options.token_label')}
                        <input
                          id="token"
                          type="password"
                          autocomplete="off"
                          @keydown=${onEnter(() => void this.#pasteToken())}
                        />
                      </label>
                      <p class="small muted">${t('ext.options.token_hint')}</p>
                      <div>
                        <button
                          class="outlined"
                          id="token-connect"
                          ?disabled=${this.busy}
                          @click=${() => void this.#pasteToken()}
                        >
                          ${t('ext.options.token_connect')}
                        </button>
                      </div>`
                  : nothing
              }`
      }
    </section>`;
  }

  #device(settings: ExtensionSettings): TemplateResult {
    return html`<section aria-labelledby="device">
      <h2 id="device">${t('ext.options.device')}</h2>
      <label
        >${t('ext.options.device_name')}
        <input
          id="device-name"
          maxlength="64"
          .value=${settings.deviceName}
          placeholder=${defaultDeviceName()}
          @change=${(event: Event) => void this.#save({ deviceName: (event.target as HTMLInputElement).value })}
        />
      </label>
      <p class="small muted">${t('ext.options.device_hint')}</p>
    </section>`;
  }

  /** The user's own vaults: a shared vault opens with the sharing key, not here (M9). */
  #ownVaults(): VaultSummary[] {
    return this.vaults.filter((vault) => !vault.share);
  }

  #vault(settings: ExtensionSettings): TemplateResult {
    const vaults = this.#ownVaults();
    const chosen = vaults.some((vault) => vault.vault_id === settings.vaultId);
    return html`<section aria-labelledby="vault-heading">
      <h2 id="vault-heading">${t('ext.options.vault')}</h2>
      ${
        vaults.length === 0
          ? html`<p class="small muted">
              ${this.vaults.length === 0 ? t('ext.options.vault_none') : t('sharing.needs_key')}
            </p>`
          : html`<label
              >${t('ext.options.vault_label')}
              <select
                id="vault"
                @change=${(event: Event) => void this.#save({ vaultId: (event.target as HTMLSelectElement).value })}
              >
                ${chosen ? nothing : html`<option value="" selected disabled>—</option>`}
                ${vaults.map(
                  (vault) =>
                    html`<option
                      value=${vault.vault_id}
                      ?selected=${vault.vault_id === settings.vaultId}
                    >
                      ${vault.label}
                    </option>`,
                )}
              </select>
            </label>`
      }
      ${
        this.auth
          ? html`<div>
              <button @click=${() => void this.#loadVaults()}>
                ${icon(mdiSync)} ${t('ext.options.refresh')}
              </button>
            </div>`
          : nothing
      }
      ${this.auth && settings.vaultId && chosen ? this.#keyFile(settings.vaultId) : nothing}
    </section>`;
  }

  /** The vault's key file, remembered in this browser (PARITY A). */
  #keyFile(vaultId: string): TemplateResult {
    const remembered = this.keyFiles.includes(vaultId);
    return html`<div class="stack" id="key-file-section">
      <h3>${t('ext.options.key_file')}</h3>
      <p class="small muted">${t('ext.options.key_file_hint')}</p>
      ${
        remembered
          ? html`<div class="row">
              ${icon(mdiFileKeyOutline)}
              <span class="grow" id="key-file-state">${t('ext.popup.key_file_remembered')}</span>
              <button
                class="outlined"
                id="key-file-forget"
                ?disabled=${this.busy}
                @click=${() => void this.#forgetKeyFile(vaultId)}
              >
                ${t('ext.popup.key_file_forget')}
              </button>
            </div>`
          : html`<label class="file-button">
              ${icon(mdiFileKeyOutline)} ${t('ext.options.key_file_choose')}
              <input
                type="file"
                id="key-file"
                @change=${(event: Event) => void this.#setKeyFile(event, vaultId)}
              />
            </label>`
      }
    </div>`;
  }

  #quick(settings: ExtensionSettings): TemplateResult | typeof nothing {
    const state = this.state;
    if (!this.auth || !state || !settings.vaultId) return nothing;
    const vaultId = settings.vaultId;
    // A shared vault has no quick unlock of its own: it opens with the vault keeping the sharing key.
    if (this.vaults.some((vault) => vault.vault_id === vaultId && vault.share)) return nothing;
    return html`<haskp-quick-settings
      .vaultId=${vaultId}
      .vaultLabel=${this.vaults.find((vault) => vault.vault_id === vaultId)?.label ?? ''}
      .unlocked=${state.engine?.unlocked === true && state.engine.vaultId === vaultId}
      .pin=${state.quick?.pin ?? null}
    ></haskp-quick-settings>`;
  }

  #security(settings: ExtensionSettings): TemplateResult {
    return html`<section aria-labelledby="security">
      <h2 id="security">${t('ext.options.security')}</h2>
      <div class="grid2">
        <label
          >${t('settings.auto_lock')}
          <select
            id="auto-lock"
            aria-describedby="auto-lock-hint"
            @change=${(event: Event) =>
              void this.#save({
                autoLockMinutes: Number((event.target as HTMLSelectElement).value),
              })}
          >
            ${AUTO_LOCK_CHOICES.map(
              (minutes) =>
                html`<option value=${minutes} ?selected=${minutes === settings.autoLockMinutes}>
                  ${minutesLabel(minutes)}
                </option>`,
            )}
          </select>
        </label>
        <label
          >${t('settings.clipboard')}
          <select
            id="clipboard"
            @change=${(event: Event) =>
              void this.#save({
                clipboardClearSeconds: Number((event.target as HTMLSelectElement).value),
              })}
          >
            ${CLIPBOARD_CHOICES.map(
              (seconds) =>
                html`<option
                  value=${seconds}
                  ?selected=${seconds === settings.clipboardClearSeconds}
                >
                  ${seconds === 0 ? t('ext.options.clipboard_never') : t('common.seconds', { count: seconds })}
                </option>`,
            )}
          </select>
        </label>
      </div>
      <p class="small muted" id="auto-lock-hint">${t('ext.options.auto_lock_hint')}</p>
      ${
        // Firefox reports no "locked" idle state (M10).
        __HASKP_FIREFOX__
          ? nothing
          : html`<label class="check">
              <input
                type="checkbox"
                id="lock-on-screen"
                .checked=${settings.lockOnScreenLock}
                @change=${(event: Event) => void this.#save({ lockOnScreenLock: (event.target as HTMLInputElement).checked })}
              />
              ${t('ext.options.lock_on_screen_lock')}
            </label>`
      }
      <h3>${t('ext.options.matching')}</h3>
      <label class="check">
        <input
          type="checkbox"
          id="match-scheme"
          .checked=${settings.matchScheme}
          @change=${(event: Event) => void this.#save({ matchScheme: (event.target as HTMLInputElement).checked })}
        />
        ${t('ext.options.match_scheme')}
      </label>
      <label class="check">
        <input
          type="checkbox"
          id="search-all-vaults"
          .checked=${settings.searchAllVaults}
          @change=${(event: Event) =>
            void this.#save({ searchAllVaults: (event.target as HTMLInputElement).checked })}
        />
        ${t('ext.options.search_all_vaults')}
      </label>
      <p class="small muted">${t('ext.options.search_all_vaults_hint')}</p>
    </section>`;
  }

  #allowedCount(): number {
    return Object.values(this.permissions).filter(Boolean).length;
  }

  #appearance(settings: ExtensionSettings): TemplateResult {
    const check = (key: 'compact' | 'monochromeIcon', id: string, label: string) =>
      html`<label class="check">
        <input
          type="checkbox"
          id=${id}
          .checked=${settings[key]}
          @change=${(event: Event) =>
            void this.#save({ [key]: (event.target as HTMLInputElement).checked })}
        />
        ${label}
      </label>`;
    const follow = settings.followAccountLook;
    return html`<section aria-labelledby="appearance">
      <h2 id="appearance">${t('ext.options.appearance')}</h2>
      <label class="check">
        <input
          type="checkbox"
          id="follow-account-look"
          .checked=${follow}
          aria-describedby="follow-account-look-hint"
          @change=${(event: Event) =>
            void this.#save({ followAccountLook: (event.target as HTMLInputElement).checked })}
        />
        ${t('ext.options.follow_account_look')}
      </label>
      <p class="small muted" id="follow-account-look-hint">
        ${t(follow ? 'ext.options.follow_account_look_hint' : 'ext.options.browser_look_hint')}
      </p>
      <label
        >${t('ext.options.theme')}
        <select
          id="theme"
          ?disabled=${follow}
          @change=${(event: Event) =>
            void this.#save({ theme: (event.target as HTMLSelectElement).value as Theme })}
        >
          ${THEMES.map(
            (theme) =>
              html`<option value=${theme} ?selected=${theme === settings.theme}>
                ${t(
                  theme === 'system' || theme === 'light' || theme === 'dark'
                    ? `ext.options.theme_${theme}`
                    : `appearance.theme_${theme}`,
                )}
              </option>`,
          )}
        </select>
      </label>
      ${follow ? null : check('compact', 'compact', t('ext.options.compact'))}
      ${check('monochromeIcon', 'monochrome-icon', t('ext.options.monochrome_icon'))}
    </section>`;
  }

  #language(settings: ExtensionSettings): TemplateResult {
    return html`<section aria-labelledby="language">
      <h2 id="language">${t('settings.language')}</h2>
      <select
        id="language-select"
        aria-labelledby="language"
        @change=${(event: Event) =>
          void this.#save({
            language: (event.target as HTMLSelectElement).value as ExtensionSettings['language'],
          })}
      >
        ${LANGUAGES.map(
          (language) =>
            html`<option value=${language} ?selected=${language === settings.language}>
              ${language === 'auto' ? t('ext.options.language_auto') : (LANGUAGE_NAMES[language] ?? language)}
            </option>`,
        )}
      </select>
    </section>`;
  }
}

if (!customElements.get('haskp-options')) customElements.define('haskp-options', OptionsApp);
