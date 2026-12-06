/**
 * Options for the M4 features (KeePassXC-Browser settings): page integration
 * (tier 2 permission), filling, saving, HTTP authentication, site rules,
 * chosen login fields, Chrome's own password saving and shortcuts. M8 adds
 * passkeys (KeePassXC-Browser `passkeys`, `passkeysFallback`).
 *
 * Permission requests run first thing in the click handler (Chrome requires
 * a user gesture).
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import { mdiDelete, mdiKeyboardOutline, mdiPlus } from '@mdi/js';
import { t } from '../shared/i18n';
import {
  askBackground,
  errorCode,
  type GroupChoice,
  type IntegrationInfo,
} from '../shared/messages';
import { BANNER_POSITIONS, CREDENTIAL_SORTING, type ExtensionSettings } from '../shared/settings';
import { IGNORE_LEVELS, isValidPattern, type SitePreference } from '../shared/site-rules';
import { baseStyles, icon, onEnter } from '../shared/ui';

const PAGE_HOSTS: string[] = __HASKP_PAGE_HOSTS__;
const HTTP_AUTH_PERMISSIONS: chrome.runtime.ManifestPermission[] = [
  'webRequest',
  'webRequestAuthProvider',
];

type Save = (patch: Partial<ExtensionSettings>) => Promise<boolean>;

export class IntegrationSettings extends LitElement {
  static override properties = {
    settings: { attribute: false },
    save: { attribute: false },
    signedIn: { attribute: false },
    info: { state: true },
    groups: { state: true },
    passwordSaving: { state: true },
    shortcuts: { state: true },
    note: { state: true },
    error: { state: true },
  };

  declare settings: ExtensionSettings;
  declare save: Save;
  declare signedIn: boolean;
  declare info: IntegrationInfo | null;
  declare groups: GroupChoice[] | null;
  declare passwordSaving: boolean | null;
  declare shortcuts: chrome.commands.Command[];
  declare note: string | null;
  declare error: string | null;

  constructor() {
    super();
    this.info = null;
    this.groups = null;
    this.passwordSaving = null;
    this.shortcuts = [];
    this.note = null;
    this.error = null;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        display: grid;
        gap: 18px;
      }
      section {
        border: 1px solid var(--divider);
        border-radius: var(--radius);
        padding: 16px;
        display: grid;
        gap: 10px;
      }
      ul.rules {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: 8px;
      }
      ul.rules li {
        display: grid;
        gap: 6px;
        padding: 8px;
        border-radius: 8px;
        background: var(--surface);
      }
      .flags {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 14px;
      }
      .status-on {
        color: var(--success);
      }
      table {
        border-collapse: collapse;
        width: 100%;
      }
      td {
        padding: 4px 6px;
        border-bottom: 1px solid var(--divider);
      }
      kbd {
        font-family: inherit;
        padding: 1px 6px;
        border: 1px solid var(--divider);
        border-radius: 4px;
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    void this.refresh();
  }

  async refresh(): Promise<void> {
    this.info = await askBackground<IntegrationInfo>({ kind: 'integration.info' }).catch(
      () => null,
    );
    this.groups = this.signedIn
      ? await askBackground<GroupChoice[]>({ kind: 'vault.groups' }).catch(() => null)
      : null;
    this.shortcuts = await chrome.commands.getAll().catch(() => []);
    const privacy = (chrome as { privacy?: typeof chrome.privacy }).privacy;
    if (privacy) {
      const detail = await privacy.services.passwordSavingEnabled.get({}).catch(() => null);
      this.passwordSaving = detail ? Boolean(detail.value) : null;
    } else {
      this.passwordSaving = null;
    }
  }

  #say(key: string, params?: Record<string, string | number>): void {
    this.note = t(key, params);
    this.error = null;
  }

  #check(key: keyof ExtensionSettings, label: string, disabled = false): TemplateResult {
    return html`<label class="check">
      <input
        type="checkbox"
        id=${`opt-${key}`}
        ?disabled=${disabled}
        .checked=${Boolean(this.settings[key])}
        @change=${(event: Event) =>
          void this.save({ [key]: (event.target as HTMLInputElement).checked })}
      />
      ${label}
    </label>`;
  }

  // ------------------------------------------------------- permissions

  #enablePages(): void {
    const request = chrome.permissions.request({ origins: PAGE_HOSTS }).catch(() => false);
    void request.then(async (granted) => {
      if (!granted) this.error = 'ext.options.permission_needed';
      await this.refresh();
    });
  }

  #disablePages(): void {
    void chrome.permissions
      .remove({ origins: PAGE_HOSTS })
      .catch(() => false)
      .then(() => this.refresh());
  }

  #toggleHttpAuth(enable: boolean): void {
    if (!enable) {
      void this.save({ httpAuth: false });
      return;
    }
    const request = chrome.permissions
      .request({ permissions: HTTP_AUTH_PERMISSIONS })
      .catch(() => false);
    void request.then(async (granted) => {
      if (granted) await this.save({ httpAuth: true });
      else this.error = 'ext.options.permission_needed';
      await this.refresh();
    });
  }

  #setPasswordSaving(chromeSaves: boolean): void {
    const request = chrome.permissions.request({ permissions: ['privacy'] }).catch(() => false);
    void request.then(async (granted) => {
      const privacy = (chrome as { privacy?: typeof chrome.privacy }).privacy;
      if (!granted || !privacy) {
        this.error = 'ext.options.permission_needed';
        return;
      }
      if (chromeSaves) await privacy.services.passwordSavingEnabled.clear({});
      else await privacy.services.passwordSavingEnabled.set({ value: false });
      await this.refresh();
    });
  }

  // -------------------------------------------------------- site rules

  #addRule(): void {
    const input = this.renderRoot.querySelector<HTMLInputElement>('#site-pattern');
    const pattern = input?.value.trim() ?? '';
    if (!isValidPattern(pattern)) {
      this.error = 'ext.options.site_invalid';
      return;
    }
    const rule: SitePreference = {
      url: pattern,
      ignore: 'nothing',
      usernameOnly: false,
      improvedFieldDetection: false,
      allowIframes: false,
    };
    const rules = [...this.settings.sitePreferences.filter((r) => r.url !== pattern), rule];
    void this.save({ sitePreferences: rules }).then((ok) => {
      if (ok && input) input.value = '';
    });
  }

  #updateRule(url: string, patch: Partial<SitePreference>): void {
    void this.save({
      sitePreferences: this.settings.sitePreferences.map((rule) =>
        rule.url === url ? { ...rule, ...patch } : rule,
      ),
    });
  }

  #removeRule(url: string): void {
    void this.save({
      sitePreferences: this.settings.sitePreferences.filter((rule) => rule.url !== url),
    });
  }

  #removeCustomFields(key: string): void {
    const customFields = { ...this.settings.customFields };
    delete customFields[key];
    void this.save({ customFields });
  }

  async #forgetAccess(): Promise<void> {
    try {
      const result = await askBackground<{ count: number }>({
        kind: 'integration.forget_access',
      });
      this.#say('ext.options.forget_access_done', { count: result.count });
    } catch (error) {
      this.error = `ext.errors.${errorCode(error)}`;
    }
  }

  /** Tier 2 page integration (M4). */
  #pages(pagesOn: boolean): TemplateResult {
    const s = this.settings;
    return html`<section aria-labelledby="pages-heading">
      <h2 id="pages-heading">${t('ext.options.pages')}</h2>
      <p class="small muted">${t('ext.options.pages_hint')}</p>
      <div class="row">
        <span class="grow ${pagesOn ? 'status-on' : 'muted'}" id="pages-state"
          >${pagesOn ? t('ext.options.pages_on') : t('ext.options.pages_off')}</span
        >
        ${
          pagesOn
            ? html`<button class="outlined" id="pages-disable" @click=${() => this.#disablePages()}>
                ${t('ext.options.pages_disable')}
              </button>`
            : html`<button class="primary" id="pages-enable" @click=${() => this.#enablePages()}>
                ${t('ext.options.pages_enable')}
              </button>`
        }
      </div>
      ${this.#check('showLoginFormIcon', t('ext.options.show_login_icon'), !pagesOn)}
      ${this.#check('autoCompleteUsernames', t('ext.options.menu_on_click'), !pagesOn)}
      ${this.#check('showOTPIcon', t('ext.options.show_otp_icon'), !pagesOn)}
      ${this.#check('usePasswordGeneratorIcons', t('ext.options.generator_icons'), !pagesOn)}
      ${this.#check('showLoginNotifications', t('ext.options.save_banner'), !pagesOn)}
      <label
        >${t('ext.options.banner_position')}
        <select
          id="banner-position"
          ?disabled=${!pagesOn}
          @change=${(event: Event) =>
            void this.save({
              bannerPosition: (event.target as HTMLSelectElement)
                .value as ExtensionSettings['bannerPosition'],
            })}
        >
          ${BANNER_POSITIONS.map(
            (position) =>
              html`<option value=${position} ?selected=${position === s.bannerPosition}>
                ${t(`ext.options.banner_${position}`)}
              </option>`,
          )}
        </select>
      </label>
      ${this.#check('usePredefinedSites', t('ext.options.predefined_sites'), !pagesOn)}
    </section>`;
  }

  /** Firefox (M10): nothing in web pages; what to use instead. */
  #firefoxPages(): TemplateResult {
    return html`<section aria-labelledby="pages-heading" id="firefox-pages">
      <h2 id="pages-heading">${t('ext.options.pages')}</h2>
      <p class="notice small">${t('ext.options.firefox_pages')}</p>
    </section>`;
  }

  /** HTTP authentication and passkeys (Chrome build only, build/firefox.mjs). */
  #httpAuthAndPasskeys(pagesOn: boolean): TemplateResult {
    const s = this.settings;
    return html`<section aria-labelledby="httpauth-heading">
        <h2 id="httpauth-heading">${t('ext.options.http_auth')}</h2>
        <p class="small muted">${t('ext.options.http_auth_hint')}</p>
        <label class="check">
          <input
            type="checkbox"
            id="opt-httpAuth"
            .checked=${s.httpAuth && (this.info?.httpAuth ?? false)}
            @change=${(event: Event) => this.#toggleHttpAuth((event.target as HTMLInputElement).checked)}
          />
          ${t('ext.options.http_auth_enable')}
        </label>
        ${this.#check('autoFillAndSend', t('ext.options.auto_send'), !s.httpAuth)}
      </section>

      <section aria-labelledby="passkeys-heading">
        <h2 id="passkeys-heading">${t('ext.options.passkeys')}</h2>
        <p class="small muted">${t('ext.options.passkeys_hint')}</p>
        ${
          pagesOn
            ? nothing
            : html`<p class="notice small" id="passkeys-needs-pages">
                ${t('ext.options.passkeys_needs_pages')}
              </p>`
        }
        ${this.#check('passkeys', t('ext.options.passkeys_enable'), !pagesOn)}
        ${this.#check('passkeysFallback', t('ext.options.passkeys_fallback'), !s.passkeys)}
        <label
          >${t('ext.options.default_passkey_group')}
          ${
            this.groups
              ? html`<select
                  id="default-passkey-group"
                  ?disabled=${!s.passkeys}
                  @change=${(event: Event) =>
                    void this.save({
                      defaultPasskeyGroup: (event.target as HTMLSelectElement).value || null,
                    })}
                >
                  <option value="" ?selected=${s.defaultPasskeyGroup === null}>
                    ${t('ext.options.default_passkey_group_same')}
                  </option>
                  ${this.groups.map(
                    (group) =>
                      html`<option
                        value=${group.id}
                        ?selected=${group.id === s.defaultPasskeyGroup}
                      >
                        ${group.path || t('groups.root')}
                      </option>`,
                  )}
                </select>`
              : html`<span class="small muted">${t('ext.options.group_unknown')}</span>`
          }
        </label>
        ${this.#check('passkeysAllowLocalhost', t('ext.options.passkeys_localhost'), !s.passkeys)}
      </section>`;
  }

  // ------------------------------------------------------------ render

  override render(): TemplateResult {
    const s = this.settings;
    const pagesOn = this.info?.pages ?? false;
    return html`
      ${
        this.error
          ? html`<p class="notice error" role="alert">${t(this.error)}</p>`
          : this.note
            ? html`<p class="notice" role="status">${this.note}</p>`
            : nothing
      }
      ${__HASKP_FIREFOX__ ? this.#firefoxPages() : this.#pages(pagesOn)}

      <section aria-labelledby="filling-heading">
        <h2 id="filling-heading">${t('ext.options.filling')}</h2>
        <p class="notice warning small">${t('ext.options.auto_warning')}</p>
        ${
          __HASKP_FIREFOX__
            ? nothing
            : html`${this.#check('autoFillSingleEntry', t('ext.options.auto_fill_single'), !pagesOn)}
              ${this.#check('autoFillSingleTotp', t('ext.options.auto_fill_totp'), !pagesOn)}`
        }
        ${this.#check('autoSubmit', t('ext.options.auto_submit'))}
        ${this.#check('accessConfirmation', t('ext.options.access_confirm'))}
        <div>
          <button
            id="forget-access"
            ?disabled=${!this.signedIn}
            @click=${() => void this.#forgetAccess()}
          >
            ${t('ext.options.forget_access')}
          </button>
        </div>
        ${this.#check('bestMatchOnly', t('ext.options.best_match'))}
        ${this.#check('allowExpired', t('ext.options.allow_expired'))}
        <label
          >${t('ext.options.sorting')}
          <select
            id="credential-sorting"
            @change=${(event: Event) =>
              void this.save({
                credentialSorting: (event.target as HTMLSelectElement)
                  .value as ExtensionSettings['credentialSorting'],
              })}
          >
            ${CREDENTIAL_SORTING.map(
              (order) =>
                html`<option value=${order} ?selected=${order === s.credentialSorting}>
                  ${t(`ext.options.sort_${order}`)}
                </option>`,
            )}
          </select>
        </label>
        ${this.#check('showGroupNameInAutocomplete', t('ext.options.show_group'))}
      </section>

      <section aria-labelledby="saving-heading">
        <h2 id="saving-heading">${t('ext.options.saving')}</h2>
        ${this.#check('saveDomainOnly', t('ext.options.save_domain_only'))}
        <label
          >${t('ext.options.default_group')}
          ${
            this.groups
              ? html`<select
                  id="default-group"
                  @change=${(event: Event) =>
                    void this.save({
                      defaultGroup: (event.target as HTMLSelectElement).value || null,
                    })}
                >
                  <option value="" ?selected=${s.defaultGroup === null}>
                    ${t('ext.popup.default_group')}
                  </option>
                  ${this.groups.map(
                    (group) =>
                      html`<option value=${group.id} ?selected=${group.id === s.defaultGroup}>
                        ${group.path || t('groups.root')}
                      </option>`,
                  )}
                </select>`
              : html`<span class="small muted">${t('ext.options.group_unknown')}</span>`
          }
        </label>
        ${this.#check('defaultGroupAlwaysAsk', t('ext.options.always_ask_group'))}
        ${this.#check('downloadFavicon', t('ext.options.download_favicon'))}
      </section>

      ${__HASKP_FIREFOX__ ? nothing : this.#httpAuthAndPasskeys(pagesOn)}

      <section aria-labelledby="rules-heading">
        <h2 id="rules-heading">${t('ext.options.site_rules')}</h2>
        <p class="small muted">${t('ext.options.site_rules_hint')}</p>
        <div class="row">
          <input
            id="site-pattern"
            class="grow"
            placeholder="https://example.com/*"
            aria-label=${t('ext.options.site_pattern')}
            @keydown=${onEnter(() => this.#addRule())}
          />
          <button class="outlined" id="site-add" @click=${() => this.#addRule()}>
            ${icon(mdiPlus)} ${t('ext.options.site_add')}
          </button>
        </div>
        <ul class="rules" id="site-rules">
          ${s.sitePreferences.map((rule) => this.#rule(rule))}
        </ul>
      </section>

      <section aria-labelledby="custom-heading">
        <h2 id="custom-heading">${t('ext.options.custom_fields')}</h2>
        ${
          Object.keys(s.customFields).length === 0
            ? html`<p class="small muted">${t('ext.options.custom_fields_none')}</p>`
            : html`<ul class="rules">
                ${Object.keys(s.customFields).map(
                  (key) =>
                    html`<li class="row">
                      <span class="grow ellipsis">${key}</span>
                      <button
                        class="icon-button"
                        aria-label=${t('ext.options.remove')}
                        @click=${() => this.#removeCustomFields(key)}
                      >
                        ${icon(mdiDelete)}
                      </button>
                    </li>`,
                )}
              </ul>`
        }
      </section>

      <section aria-labelledby="pm-heading">
        <h2 id="pm-heading">${t('ext.options.password_manager')}</h2>
        <p class="small muted">${t('ext.options.password_manager_hint')}</p>
        ${
          this.passwordSaving === null
            ? nothing
            : html`<p class="small">
                ${
                  this.passwordSaving
                    ? t('ext.options.password_manager_state_on')
                    : t('ext.options.password_manager_state_off')
                }
              </p>`
        }
        <div class="row">
          <button class="outlined" id="pm-off" @click=${() => this.#setPasswordSaving(false)}>
            ${t('ext.options.password_manager_off')}
          </button>
          <button id="pm-restore" @click=${() => this.#setPasswordSaving(true)}>
            ${t('ext.options.password_manager_restore')}
          </button>
        </div>
      </section>

      <section aria-labelledby="shortcuts-heading">
        <h2 id="shortcuts-heading">${t('ext.options.shortcuts')}</h2>
        <table>
          ${this.shortcuts
            .filter((command) => command.name && command.name !== '_execute_action')
            .map(
              (command) =>
                html`<tr>
                  <td>${t(`ext.commands.${command.name}`)}</td>
                  <td>
                    ${
                      command.shortcut
                        ? html`<kbd>${command.shortcut}</kbd>`
                        : html`<span class="muted">${t('ext.options.shortcut_none')}</span>`
                    }
                  </td>
                </tr>`,
            )}
        </table>
        <div>
          <button
            class="outlined"
            @click=${() => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })}
          >
            ${icon(mdiKeyboardOutline)} ${t('ext.options.shortcuts_change')}
          </button>
        </div>
      </section>
    `;
  }

  #rule(rule: SitePreference): TemplateResult {
    const flag = (key: 'usernameOnly' | 'improvedFieldDetection' | 'allowIframes', label: string) =>
      html`<label class="check small">
        <input
          type="checkbox"
          .checked=${rule[key]}
          @change=${(event: Event) =>
            this.#updateRule(rule.url, { [key]: (event.target as HTMLInputElement).checked })}
        />
        ${label}
      </label>`;
    return html`<li data-rule=${rule.url}>
      <div class="row">
        <span class="grow ellipsis mono">${rule.url}</span>
        <button
          class="icon-button"
          aria-label=${t('ext.options.remove')}
          @click=${() => this.#removeRule(rule.url)}
        >
          ${icon(mdiDelete)}
        </button>
      </div>
      <select
        aria-label=${t('ext.options.site_rules')}
        @change=${(event: Event) =>
          this.#updateRule(rule.url, {
            ignore: (event.target as HTMLSelectElement).value as SitePreference['ignore'],
          })}
      >
        ${IGNORE_LEVELS.map(
          (level) =>
            html`<option value=${level} ?selected=${level === rule.ignore}>
              ${t(`ext.options.ignore_${level}`)}
            </option>`,
        )}
      </select>
      <div class="flags">
        ${flag('usernameOnly', t('ext.options.username_only'))}
        ${flag('improvedFieldDetection', t('ext.options.improved_detection'))}
        ${flag('allowIframes', t('ext.options.allow_iframes'))}
      </div>
    </li>`;
  }
}

if (!customElements.get('haskp-integration-settings')) {
  customElements.define('haskp-integration-settings', IntegrationSettings);
}
