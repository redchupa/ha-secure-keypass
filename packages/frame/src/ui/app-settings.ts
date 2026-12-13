/**
 * Panel settings (KeePassXC application settings that apply here) and the
 * connected browsers (PLAN.md §4.9). Stored per Home Assistant user on the
 * server; none of them is a secret.
 */
import { css, html, LitElement, nothing } from 'lit';
import {
  mdiFileExportOutline,
  mdiFileImportOutline,
  mdiLinkOff,
  mdiLock,
  mdiPencil,
  mdiWeb,
} from '@mdi/js';
import { PREFS_FILE_MAX_BYTES, type DeviceInfo, type Prefs } from '@haskp/core/frame-protocol';
import type { FrameController, FrameState } from '../controller';
import { LANGUAGES } from '../i18n';
import { baseStyles, formatDateTime, icon, onEnter, tabList, type T } from './shared';
import './appearance-settings';

type SettingsTab = 'general' | 'appearance' | 'display' | 'browsers';

export class AppSettingsDialog extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
    language: { attribute: false },
    renamingDevice: { state: true },
    tab: { state: true },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;
  declare language: string;
  declare renamingDevice: string | null;
  declare tab: SettingsTab;

  constructor() {
    super();
    this.renamingDevice = null;
    this.tab = 'general';
  }

  static override styles = [
    baseStyles,
    css`
      dialog {
        width: min(680px, calc(100vw - 24px));
      }
      [role='tabpanel'][hidden] {
        display: none;
      }
      .inline {
        display: flex;
        gap: 8px;
        align-items: center;
        margin: 6px 0;
      }
      .inline input {
        width: auto;
        min-height: 0;
      }
      .actions.start {
        justify-content: flex-start;
        margin-top: 8px;
      }
      .settings-file {
        border-top: 1px solid var(--divider);
        margin-top: 12px;
        padding-top: 12px;
      }
      .device-list {
        list-style: none;
        margin: 8px 0 0;
        padding: 0;
        display: grid;
        gap: 6px;
        max-height: 240px;
        overflow-y: auto;
      }
      .device {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .device-text {
        flex: 1;
        min-width: 0;
        display: grid;
      }
      .device-name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
    `,
  ];

  override firstUpdated(): void {
    this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.showModal();
    void this.controller.loadDevices();
  }

  #close(): void {
    this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.close();
  }

  readonly #save = (): void => {
    const form = this.renderRoot.querySelector<HTMLFormElement>('form');
    if (!form) return;
    const data = new FormData(form);
    const flag = (name: string) => data.get(name) === 'on';
    const patch: Partial<Prefs> = {
      language: String(data.get('language')),
      auto_lock_minutes: Number(data.get('auto_lock_minutes')),
      lock_on_hidden_minutes: Number(data.get('lock_on_hidden_minutes')),
      clipboard_clear_seconds: Number(data.get('clipboard_clear_seconds')),
      clear_search_minutes: Number(data.get('clear_search_minutes')),
      expiring_days: Number(data.get('expiring_days')),
      hide_usernames: flag('hide_usernames'),
      hide_notes: flag('hide_notes'),
      hide_password_preview: flag('hide_password_preview'),
      hide_totp_preview: flag('hide_totp_preview'),
      copy_on_double_click: flag('copy_on_double_click'),
      confirm_recycle: flag('confirm_recycle'),
      autogenerate_password: flag('autogenerate_password'),
      autocomplete_usernames: flag('autocomplete_usernames'),
      hide_when_inactive: flag('hide_when_inactive'),
    };
    void this.controller.savePrefs(patch).then((ok) => {
      if (ok) this.#close();
    });
  };

  #option(value: number | string, label: string, current: number | string) {
    return html`<option value=${value} ?selected=${value === current}>${label}</option>`;
  }

  #check(name: keyof Prefs, label: string) {
    return html`<label class="inline">
      <input type="checkbox" name=${name} .checked=${Boolean(this.state.prefs[name])} />
      ${label}
    </label>`;
  }

  async #importFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    // A settings file is small; a big file is not one (and is not read).
    const text = file.size <= PREFS_FILE_MAX_BYTES ? await file.text() : '';
    // The dialog closes on success: the form would show the old values.
    if (await this.controller.importPrefs(text)) this.#close();
  }

  #saveDeviceName(device: DeviceInfo): void {
    const input = this.renderRoot.querySelector<HTMLInputElement>(
      `#device-name-${device.device_id}`,
    );
    void this.controller.renameDevice(device.device_id, input?.value ?? '').then((ok) => {
      if (ok) this.renamingDevice = null;
    });
  }

  #revokeDevice(device: DeviceInfo): void {
    // allow-modals is part of the frame sandbox; the dialog is the browser's own.
    if (!confirm(this.t('devices.revoke_body', { name: device.name }))) return;
    void this.controller.revokeDevice(device.device_id);
  }

  #date(iso: string | null): string {
    if (!iso) return '';
    const time = Date.parse(iso);
    return Number.isNaN(time) ? '' : formatDateTime(time, this.language);
  }

  #deviceRow(device: DeviceInfo) {
    const { t } = this;
    const renaming = this.renamingDevice === device.device_id;
    const details = [
      device.client_version ? t('devices.version', { version: device.client_version }) : '',
      t('devices.added', { date: this.#date(device.created_at) }),
      device.last_used_at
        ? t('devices.last_used', { date: this.#date(device.last_used_at) })
        : t('devices.never_used'),
    ].filter(Boolean);
    return html`<li class="device" data-device=${device.device_id}>
      ${icon(mdiWeb)}
      <div class="device-text">
        ${
          renaming
            ? html`<input
                id=${`device-name-${device.device_id}`}
                aria-label=${t('devices.name_label')}
                maxlength="64"
                .value=${device.name}
                @keydown=${(event: KeyboardEvent) => {
                  // Keep Enter away from the save handler of the settings form.
                  event.stopPropagation();
                  if (event.key === 'Enter' && !event.isComposing) {
                    event.preventDefault();
                    this.#saveDeviceName(device);
                  }
                }}
              />`
            : html`<strong class="device-name">${device.name}</strong> ${
                  device.current
                    ? html`<span class="hint">(${t('devices.this_browser')})</span>`
                    : nothing
                }`
        }
        <span class="hint">${details.join(' · ')}</span>
      </div>
      ${
        renaming
          ? html`<button type="button" @click=${() => this.#saveDeviceName(device)}>
                ${t('common.save')}
              </button>
              <button type="button" @click=${() => (this.renamingDevice = null)}>
                ${t('common.cancel')}
              </button>`
          : html`<button
                type="button"
                class="icon-button"
                aria-label=${t('devices.rename')}
                title=${t('devices.rename')}
                @click=${() => (this.renamingDevice = device.device_id)}
              >
                ${icon(mdiPencil)}
              </button>
              <button
                type="button"
                class="danger revoke"
                aria-label=${`${t('devices.revoke')}: ${device.name}`}
                @click=${() => this.#revokeDevice(device)}
              >
                ${icon(mdiLinkOff)} ${t('devices.revoke')}
              </button>`
      }
    </li>`;
  }

  #devices() {
    const { t } = this;
    const devices = this.state.devices;
    return html`<section class="devices" aria-labelledby="devices-title">
      <h3 id="devices-title">${t('devices.title')}</h3>
      <p class="hint">${t('devices.hint')}</p>
      ${
        this.state.devicesError
          ? html`<p class="hint" role="alert">${t('devices.load_failed')}</p>`
          : devices === null
            ? html`<p class="hint">${t('common.loading')}</p>`
            : devices.length === 0
              ? html`<p class="hint" id="devices-empty">${t('devices.empty')}</p>`
              : html`<ul class="device-list">
                  ${devices.map((device) => this.#deviceRow(device))}
                </ul>`
      }
    </section>`;
  }

  #panel(tab: SettingsTab, body: unknown) {
    return html`<div
      role="tabpanel"
      id=${`as-panel-${tab}`}
      aria-labelledby=${`as-${tab}`}
      ?hidden=${this.tab !== tab}
    >
      ${body}
    </div>`;
  }

  #general() {
    const { t } = this;
    const prefs = this.state.prefs;
    const option = this.#option.bind(this);
    return html`<label class="field">
        ${t('settings.language')}
        <select name="language">
          ${option('auto', t('settings.language_auto'), prefs.language)}
          ${Object.entries(LANGUAGES).map(([code, name]) => option(code, name, prefs.language))}
        </select>
      </label>
      <label class="field">
        ${t('settings.auto_lock')}
        <select name="auto_lock_minutes">
          ${[1, 5, 15, 30, 60, 240].map((m) => option(m, t('common.minutes', { count: m }), prefs.auto_lock_minutes))}
        </select>
      </label>
      <label class="field">
        ${t('settings.lock_on_hidden')}
        <select name="lock_on_hidden_minutes">
          ${option(-1, t('common.never'), prefs.lock_on_hidden_minutes)}
          ${option(0, t('settings.hidden_immediately'), prefs.lock_on_hidden_minutes)}
          ${[1, 5, 15].map((m) => option(m, t('settings.hidden_after', { count: m }), prefs.lock_on_hidden_minutes))}
        </select>
      </label>
      <label class="field">
        ${t('settings.clipboard')}
        <select name="clipboard_clear_seconds">
          ${[10, 20, 30, 60].map((s) => option(s, t('common.seconds', { count: s }), prefs.clipboard_clear_seconds))}
          ${option(0, t('common.never'), prefs.clipboard_clear_seconds)}
        </select>
      </label>
      <label class="field">
        ${t('settings.clear_search')}
        <select name="clear_search_minutes">
          ${option(0, t('common.never'), prefs.clear_search_minutes)}
          ${[1, 5, 15, 60].map((m) => option(m, t('common.minutes', { count: m }), prefs.clear_search_minutes))}
        </select>
      </label>
      <label class="field">
        ${t('settings.expiring')}
        <select name="expiring_days">
          ${option(-1, t('settings.expiring_off'), prefs.expiring_days)}
          ${option(0, t('settings.expiring_expired'), prefs.expiring_days)}
          ${[3, 7, 14, 30].map((d) => option(d, t('settings.expiring_days', { count: d }), prefs.expiring_days))}
        </select>
      </label>`;
  }

  #display() {
    const { t } = this;
    return html`<h3>${t('settings.display')}</h3>
      ${this.#check('hide_usernames', t('settings.hide_usernames'))}
      ${this.#check('hide_notes', t('settings.hide_notes'))}
      ${this.#check('hide_password_preview', t('settings.hide_password_preview'))}
      ${this.#check('hide_totp_preview', t('settings.hide_totp_preview'))}
      ${this.#check('hide_when_inactive', t('settings.hide_when_inactive'))}
      <h3>${t('settings.editing')}</h3>
      ${this.#check('copy_on_double_click', t('settings.copy_on_double_click'))}
      ${this.#check('confirm_recycle', t('settings.confirm_recycle'))}
      ${this.#check('autogenerate_password', t('settings.autogenerate_password'))}
      ${this.#check('autocomplete_usernames', t('settings.autocomplete_usernames'))}`;
  }

  #browsers() {
    const { t } = this;
    return html`${this.#devices()}
      <div class="actions start">
        <button type="button" class="danger" @click=${() => void this.controller.lockEverywhere()}>
          ${icon(mdiLock)} ${t('settings.lock_everywhere')}
        </button>
      </div>
      <p class="hint">${t('settings.lock_everywhere_hint')}</p>
      <section class="settings-file" aria-labelledby="settings-file-title">
        <h3 id="settings-file-title">${t('settings.file')}</h3>
        <p class="hint">${t('settings.file_hint')}</p>
        <div class="actions start">
          <button
            type="button"
            class="outlined"
            id="export-settings"
            @click=${() => this.controller.exportPrefs()}
          >
            ${icon(mdiFileExportOutline)} ${t('settings.export')}
          </button>
          <label class="file-button">
            ${icon(mdiFileImportOutline)} ${t('settings.import')}
            <input
              type="file"
              id="import-settings"
              accept=".json,application/json"
              @change=${(event: Event) => void this.#importFile(event)}
            />
          </label>
        </div>
      </section>`;
  }

  override render() {
    const { t } = this;
    const tabs: [SettingsTab, string][] = [
      ['general', t('settings.tab_general')],
      ['appearance', t('settings.tab_appearance')],
      ['display', t('settings.tab_display')],
      ['browsers', t('settings.tab_browsers')],
    ];
    return html`<dialog
      id="settings-dialog"
      aria-labelledby="settings-dialog-title"
      @close=${() => this.dispatchEvent(new CustomEvent('closed'))}
    >
      <form @keydown=${onEnter(this.#save)}>
        <h2 id="settings-dialog-title">${t('settings.title')}</h2>
        ${tabList({
          idPrefix: 'as',
          tabs,
          selected: this.tab,
          select: (tab) => (this.tab = tab),
          labelledBy: 'settings-dialog-title',
          controls: (tab) => `as-panel-${tab}`,
        })}
        ${this.#panel('general', this.#general())}
        ${this.#panel(
          'appearance',
          html`<haskp-appearance-settings
            .controller=${this.controller}
            .state=${this.state}
            .t=${t}
          ></haskp-appearance-settings>`,
        )}
        ${this.#panel('display', this.#display())} ${this.#panel('browsers', this.#browsers())}
        <div class="actions">
          <button type="button" @click=${() => this.#close()}>${t('common.cancel')}</button>
          <button class="primary" type="button" @click=${this.#save}>${t('common.save')}</button>
        </div>
      </form>
    </dialog>`;
  }
}

customElements.define('haskp-app-settings', AppSettingsDialog);
