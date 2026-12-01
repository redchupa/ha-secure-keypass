/**
 * Unlocked vault: toolbar, entry table (saved date, site, address, username,
 * masked password with a reveal button) and the add/edit/delete dialogs.
 */
import { css, html, LitElement, nothing, type PropertyValues } from 'lit';
import {
  mdiCloudCheckOutline,
  mdiCloudOffOutline,
  mdiCloudSyncOutline,
  mdiCog,
  mdiContentCopy,
  mdiDelete,
  mdiLinkOff,
  mdiDice5,
  mdiEye,
  mdiEyeOff,
  mdiFormatListGroup,
  mdiLock,
  mdiMagnify,
  mdiOpenInNew,
  mdiPencil,
  mdiPlus,
  mdiWeb,
} from '@mdi/js';
import type { DeviceInfo } from '@haskp/core/frame-protocol';
import { DEFAULT_GENERATOR, generatePassword } from '@haskp/core/generator';
import { isHttpUrl, type EntrySummary } from '@haskp/core/vault';
import type { FrameController, FrameState } from '../controller';
import { baseStyles, icon, onEnter, type T } from './shared';
import { filterEntries, groupBySite, hostOf, sortEntries, type SortKey } from '../table-model';
import { LANGUAGES } from '../i18n';

const REVEAL_MS = 30_000;

interface Editing {
  id: string | null;
  title: string;
  url: string;
  userName: string;
  password: string;
  notes: string;
  showPassword: boolean;
  error: string | null;
}

export class VaultView extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
    language: { attribute: false },
    query: { state: true },
    sortKey: { state: true },
    ascending: { state: true },
    revealed: { state: true },
    editing: { state: true },
    deleting: { state: true },
    settingsOpen: { state: true },
    grouped: { state: true },
    renamingDevice: { state: true },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;
  declare language: string;
  declare query: string;
  declare sortKey: SortKey;
  declare ascending: boolean;
  declare revealed: Map<string, string>;
  declare editing: Editing | null;
  declare deleting: EntrySummary | null;
  declare settingsOpen: boolean;
  declare grouped: boolean;
  declare renamingDevice: string | null;
  readonly #revealTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor() {
    super();
    this.query = '';
    this.sortKey = 'title';
    this.ascending = true;
    this.revealed = new Map();
    this.editing = null;
    this.deleting = null;
    this.settingsOpen = false;
    this.grouped = false;
    this.renamingDevice = null;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
        padding: 16px;
        max-width: 1280px;
        margin: 0 auto;
      }
      .toolbar {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
        margin-bottom: 12px;
      }
      .search {
        flex: 1 1 240px;
        position: relative;
      }
      .search .icon {
        position: absolute;
        inset-inline-start: 10px;
        top: 10px;
        color: var(--muted);
      }
      .search input {
        padding-inline-start: 38px;
      }
      .sync {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        color: var(--muted);
        font-size: 0.85rem;
        min-height: 36px;
      }
      .sync[data-status='offline'],
      .sync[data-status='stashed'] {
        color: var(--warning);
      }
      .table-wrap {
        overflow-x: auto;
        background: var(--card);
        border-radius: var(--radius);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
      }
      table {
        width: 100%;
        border-collapse: collapse;
        min-width: 720px;
      }
      th,
      td {
        text-align: start;
        padding: 6px 10px;
        border-bottom: 1px solid var(--divider);
        vertical-align: middle;
      }
      th {
        font-weight: 500;
        font-size: 0.85rem;
        color: var(--muted);
        white-space: nowrap;
      }
      th button {
        color: inherit;
        padding: 0 4px;
        font-weight: 500;
      }
      tr:last-child td {
        border-bottom: none;
      }
      td.date {
        white-space: nowrap;
        color: var(--muted);
        font-size: 0.9rem;
      }
      td.title {
        font-weight: 500;
        overflow-wrap: anywhere;
      }
      .group {
        display: block;
        font-weight: 400;
        font-size: 0.8rem;
        color: var(--muted);
      }
      .link {
        padding: 0;
        min-height: 0;
        text-align: start;
        overflow-wrap: anywhere;
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      .plain-url {
        color: var(--muted);
        overflow-wrap: anywhere;
      }
      .cell {
        display: flex;
        align-items: center;
        gap: 2px;
        min-width: 0;
      }
      .cell > span {
        overflow-wrap: anywhere;
        flex: 1;
      }
      .secret {
        font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
        letter-spacing: 0.04em;
      }
      .masked {
        letter-spacing: 0.15em;
        color: var(--muted);
      }
      .site-row th {
        background: color-mix(in srgb, var(--primary) 8%, transparent);
        color: var(--text);
        font-size: 0.9rem;
      }
      .site-count {
        margin-inline-start: 8px;
        color: var(--muted);
        font-weight: 400;
      }
      .account {
        display: inline-block;
        margin-inline-end: 6px;
        padding: 0 6px;
        border-radius: 8px;
        font-size: 0.75rem;
        font-weight: 500;
        color: var(--primary);
        border: 1px solid currentColor;
      }
      button[aria-pressed='true'].icon-button {
        color: var(--primary);
        background: color-mix(in srgb, var(--primary) 12%, transparent);
      }
      .empty {
        padding: 40px 16px;
        text-align: center;
        color: var(--muted);
      }
      .count {
        color: var(--muted);
        font-size: 0.85rem;
        margin: 8px 4px;
      }
      .devices {
        border-top: 1px solid var(--divider);
        margin-top: 12px;
        padding-top: 12px;
      }
      .devices h3 {
        margin: 0 0 4px;
        font-size: 1rem;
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
      @media (max-width: 720px) {
        .col-created {
          display: none;
        }
        table {
          min-width: 560px;
        }
      }
    `,
  ];

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#concealAll();
  }

  override updated(changed: PropertyValues<this>): void {
    if (changed.has('editing') && this.editing) this.#openDialog('#entry-dialog');
    if (changed.has('deleting') && this.deleting) this.#openDialog('#delete-dialog');
    if (changed.has('settingsOpen') && this.settingsOpen) {
      this.#openDialog('#settings-dialog');
      void this.controller.loadDevices();
    }
  }

  #openDialog(selector: string): void {
    const dialog = this.renderRoot.querySelector<HTMLDialogElement>(selector);
    if (dialog && !dialog.open) dialog.showModal();
  }

  // ------------------------------------------------------------- reveal

  #toggleReveal(id: string): void {
    const next = new Map(this.revealed);
    if (next.has(id)) {
      next.delete(id);
      clearTimeout(this.#revealTimers.get(id));
    } else {
      next.set(id, this.controller.readField(id, 'Password'));
      clearTimeout(this.#revealTimers.get(id));
      this.#revealTimers.set(
        id,
        setTimeout(() => {
          const after = new Map(this.revealed);
          after.delete(id);
          this.revealed = after;
        }, REVEAL_MS),
      );
    }
    this.revealed = next;
  }

  #concealAll(): void {
    this.#revealTimers.forEach((timer) => clearTimeout(timer));
    this.#revealTimers.clear();
    this.revealed = new Map();
  }

  // ------------------------------------------------------------- editing

  #startAdd(): void {
    this.editing = {
      id: null,
      title: '',
      url: '',
      userName: '',
      password: generatePassword(DEFAULT_GENERATOR),
      notes: '',
      showPassword: false,
      error: null,
    };
  }

  #startEdit(entry: EntrySummary): void {
    this.editing = {
      id: entry.id,
      title: entry.title,
      url: entry.url,
      userName: entry.userName,
      password: this.controller.readField(entry.id, 'Password'),
      notes: entry.notes,
      showPassword: false,
      error: null,
    };
  }

  #closeEntryDialog(): void {
    this.renderRoot.querySelector<HTMLDialogElement>('#entry-dialog')?.close();
    this.editing = null;
  }

  readonly #saveEntry = (): void => {
    const editing = this.editing;
    if (!editing) return;
    const fields = {
      title: editing.title.trim(),
      url: editing.url.trim(),
      userName: editing.userName,
      password: editing.password,
      notes: editing.notes,
    };
    const error = this.controller.validateEntry(fields);
    if (error) {
      this.editing = { ...editing, error };
      return;
    }
    if (editing.id) {
      this.controller.updateEntry(editing.id, fields);
      const next = new Map(this.revealed);
      next.delete(editing.id);
      this.revealed = next;
    } else {
      this.controller.addEntry(fields);
    }
    this.#closeEntryDialog();
  };

  #edit(patch: Partial<Editing>): void {
    if (this.editing) this.editing = { ...this.editing, ...patch, error: null };
  }

  #confirmDelete(): void {
    if (this.deleting) this.controller.deleteEntry(this.deleting.id);
    this.renderRoot.querySelector<HTMLDialogElement>('#delete-dialog')?.close();
    this.deleting = null;
  }

  // ------------------------------------------------------------- render

  #sortButton(key: SortKey, label: string) {
    const active = this.sortKey === key;
    return html`<button
      type="button"
      title=${this.t('table.sort_by', { column: label })}
      @click=${() => {
        this.ascending = active ? !this.ascending : true;
        this.sortKey = key;
      }}
    >
      ${label}${active ? (this.ascending ? ' ▲' : ' ▼') : ''}
    </button>`;
  }

  #ariaSort(key: SortKey): 'ascending' | 'descending' | 'none' {
    if (this.sortKey !== key) return 'none';
    return this.ascending ? 'ascending' : 'descending';
  }

  #syncBadge() {
    const { t } = this;
    const status = this.state.sync;
    const path =
      status === 'saved'
        ? mdiCloudCheckOutline
        : status === 'saving'
          ? mdiCloudSyncOutline
          : mdiCloudOffOutline;
    return html`<span class="sync" data-status=${status} role="status">
      ${icon(path)} ${t(`sync.${status}`)}
      ${
        status === 'offline' || status === 'stashed'
          ? html`<button type="button" @click=${() => void this.controller.retrySync()}>
              ${t('common.retry')}
            </button>`
          : nothing
      }
    </span>`;
  }

  #row(entry: EntrySummary, accountNumber?: number) {
    const { t } = this;
    const revealed = this.revealed.get(entry.id);
    const title = entry.title || t('table.untitled');
    return html`<tr data-entry=${entry.id}>
      <td class="date col-created">${entry.created ? this.#formatDate(entry.created) : ''}</td>
      <td class="title">
        ${
          accountNumber !== undefined
            ? html`<span class="account"
                >${t('table.account_number', { number: accountNumber })}</span
              >`
            : nothing
        }
        ${title}${entry.groupName ? html`<span class="group">${entry.groupName}</span>` : nothing}
      </td>
      <td>
        ${
          entry.url && isHttpUrl(entry.url)
            ? html`<button
                type="button"
                class="link"
                title=${t('table.open_url', { url: entry.url })}
                @click=${() => this.controller.openUrl(entry.id)}
              >
                ${hostOf(entry.url)} ${icon(mdiOpenInNew)}
              </button>`
            : html`<span class="plain-url">${entry.url}</span>`
        }
      </td>
      <td>
        <span class="cell">
          <span>${entry.userName}</span>
          ${
            entry.userName
              ? html`<button
                  type="button"
                  class="icon-button"
                  aria-label=${t('table.copy_username')}
                  title=${t('table.copy_username')}
                  @click=${() => void this.controller.copyField(entry.id, 'UserName')}
                >
                  ${icon(mdiContentCopy)}
                </button>`
              : nothing
          }
        </span>
      </td>
      <td>
        ${
          entry.hasPassword
            ? html`<span class="cell">
                ${
                  revealed !== undefined
                    ? html`<span class="secret" data-revealed>${revealed}</span>`
                    : html`<span class="masked" aria-label=${t('table.password')}>••••••••</span>`
                }
                <button
                  type="button"
                  class="icon-button"
                  aria-label=${revealed !== undefined ? t('table.conceal') : t('table.reveal')}
                  title=${revealed !== undefined ? t('table.conceal') : t('table.reveal')}
                  aria-pressed=${revealed !== undefined ? 'true' : 'false'}
                  @click=${() => this.#toggleReveal(entry.id)}
                >
                  ${icon(revealed !== undefined ? mdiEyeOff : mdiEye)}
                </button>
                <button
                  type="button"
                  class="icon-button"
                  aria-label=${t('table.copy_password')}
                  title=${t('table.copy_password')}
                  @click=${() => void this.controller.copyField(entry.id, 'Password')}
                >
                  ${icon(mdiContentCopy)}
                </button>
              </span>`
            : nothing
        }
      </td>
      <td>
        <span class="cell">
          <button
            type="button"
            class="icon-button"
            aria-label=${t('common.edit')}
            title=${t('common.edit')}
            @click=${() => this.#startEdit(entry)}
          >
            ${icon(mdiPencil)}
          </button>
          <button
            type="button"
            class="icon-button danger"
            aria-label=${t('common.delete')}
            title=${t('common.delete')}
            @click=${() => (this.deleting = entry)}
          >
            ${icon(mdiDelete)}
          </button>
        </span>
      </td>
    </tr>`;
  }

  #formatDate(epochMs: number): string {
    return new Intl.DateTimeFormat(this.language, { dateStyle: 'medium' }).format(epochMs);
  }

  override render() {
    const { t, state } = this;
    const rows = sortEntries(
      filterEntries(state.entries, this.query),
      this.sortKey,
      this.ascending,
    );
    return html`
      <div class="toolbar">
        <label class="search">
          ${icon(mdiMagnify)}
          <span class="visually-hidden">${t('common.search')}</span>
          <input
            type="search"
            placeholder=${t('vault.search_placeholder')}
            .value=${this.query}
            @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
          />
        </label>
        ${this.#syncBadge()}
        <button class="primary" type="button" id="add" @click=${() => this.#startAdd()}>
          ${icon(mdiPlus)} ${t('vault.add')}
        </button>
        <button
          type="button"
          class="icon-button"
          id="group-by-site"
          aria-label=${t('vault.group_by_site')}
          title=${t('vault.group_by_site')}
          aria-pressed=${this.grouped ? 'true' : 'false'}
          @click=${() => (this.grouped = !this.grouped)}
        >
          ${icon(mdiFormatListGroup)}
        </button>
        <button
          type="button"
          class="icon-button"
          aria-label=${t('common.settings')}
          title=${t('common.settings')}
          @click=${() => (this.settingsOpen = true)}
        >
          ${icon(mdiCog)}
        </button>
        <button
          type="button"
          class="outlined"
          id="lock"
          @click=${() => void this.controller.lock('manual')}
        >
          ${icon(mdiLock)} ${t('common.lock')}
        </button>
      </div>

      <div class="table-wrap">
        ${
          state.entries.length === 0
            ? html`<p class="empty">${t('vault.empty')}</p>`
            : rows.length === 0
              ? html`<p class="empty">${t('vault.no_results', { query: this.query })}</p>`
              : html`<table>
                  <thead>
                    <tr>
                      <th class="col-created" aria-sort=${this.#ariaSort('created')}>
                        ${this.#sortButton('created', t('table.created'))}
                      </th>
                      <th aria-sort=${this.#ariaSort('title')}>
                        ${this.#sortButton('title', t('table.title'))}
                      </th>
                      <th aria-sort=${this.#ariaSort('url')}>
                        ${this.#sortButton('url', t('table.url'))}
                      </th>
                      <th aria-sort=${this.#ariaSort('userName')}>
                        ${this.#sortButton('userName', t('table.username'))}
                      </th>
                      <th>${t('table.password')}</th>
                      <th><span class="visually-hidden">${t('table.actions')}</span></th>
                    </tr>
                  </thead>
                  ${
                    this.grouped
                      ? groupBySite(rows).map(
                          ([site, entries]) =>
                            html`<tbody class="site-group">
                              <tr class="site-row">
                                <th colspan="6" scope="rowgroup">
                                  ${site || t('table.untitled')}
                                  <span class="site-count">
                                    ${t('vault.count', { count: entries.length })}
                                  </span>
                                </th>
                              </tr>
                              ${entries.map((entry, index) =>
                                this.#row(entry, entries.length > 1 ? index + 1 : undefined),
                              )}
                            </tbody>`,
                        )
                      : html`<tbody>
                          ${rows.map((entry) => this.#row(entry))}
                        </tbody>`
                  }
                </table>`
        }
      </div>
      <p class="count">${t('vault.count', { count: state.entries.length })}</p>

      ${this.#entryDialog()} ${this.#deleteDialog()} ${this.#settingsDialog()}
    `;
  }

  #entryDialog() {
    const { t } = this;
    const editing = this.editing;
    if (!editing) return nothing;
    return html`<dialog id="entry-dialog" @close=${() => (this.editing = null)}>
      <form @keydown=${onEnter(this.#saveEntry)} novalidate>
        <h2>${editing.id ? t('entry.edit_title') : t('entry.add_title')}</h2>
        <label class="field">
          ${t('entry.title_label')}
          <input
            name="title"
            autocomplete="off"
            .value=${editing.title}
            @input=${(e: Event) => this.#edit({ title: (e.target as HTMLInputElement).value })}
          />
        </label>
        <label class="field">
          ${t('entry.url_label')}
          <input
            name="url"
            type="url"
            inputmode="url"
            autocomplete="off"
            placeholder="https://"
            .value=${editing.url}
            @input=${(e: Event) => this.#edit({ url: (e.target as HTMLInputElement).value })}
          />
        </label>
        <label class="field">
          ${t('entry.username_label')}
          <input
            name="username"
            autocomplete="off"
            data-lpignore="true"
            data-1p-ignore
            .value=${editing.userName}
            @input=${(e: Event) => this.#edit({ userName: (e.target as HTMLInputElement).value })}
          />
        </label>
        <label class="field">
          ${t('entry.password_label')}
          <span class="row">
            <input
              name="password"
              type=${editing.showPassword ? 'text' : 'password'}
              autocomplete="new-password"
              data-lpignore="true"
              data-1p-ignore
              .value=${editing.password}
              @input=${(e: Event) => this.#edit({ password: (e.target as HTMLInputElement).value })}
            />
            <button
              type="button"
              class="icon-button"
              aria-label=${editing.showPassword ? t('entry.hide_password') : t('entry.show_password')}
              title=${editing.showPassword ? t('entry.hide_password') : t('entry.show_password')}
              @click=${() => this.#edit({ showPassword: !editing.showPassword })}
            >
              ${icon(editing.showPassword ? mdiEyeOff : mdiEye)}
            </button>
            <button
              type="button"
              class="icon-button"
              aria-label=${t('entry.generate')}
              title=${t('entry.generate')}
              @click=${() => this.#edit({ password: generatePassword(DEFAULT_GENERATOR), showPassword: true })}
            >
              ${icon(mdiDice5)}
            </button>
          </span>
        </label>
        <label class="field">
          ${t('entry.notes_label')}
          <textarea
            name="notes"
            .value=${editing.notes}
            @input=${(e: Event) => this.#edit({ notes: (e.target as HTMLTextAreaElement).value })}
          ></textarea>
        </label>
        ${editing.error ? html`<p class="error" role="alert">${t(editing.error)}</p>` : nothing}
        <div class="actions">
          <button type="button" @click=${() => this.#closeEntryDialog()}>
            ${t('common.cancel')}
          </button>
          <button class="primary" type="button" @click=${this.#saveEntry}>
            ${t('common.save')}
          </button>
        </div>
      </form>
    </dialog>`;
  }

  #deleteDialog() {
    const { t } = this;
    const deleting = this.deleting;
    if (!deleting) return nothing;
    return html`<dialog id="delete-dialog" @close=${() => (this.deleting = null)}>
      <h2>${t('entry.delete_title')}</h2>
      <p>${t('entry.delete_body', { title: deleting.title || t('table.untitled') })}</p>
      <div class="actions">
        <button
          type="button"
          @click=${() => this.renderRoot.querySelector<HTMLDialogElement>('#delete-dialog')?.close()}
        >
          ${t('common.cancel')}
        </button>
        <button type="button" class="primary danger" @click=${() => this.#confirmDelete()}>
          ${t('common.delete')}
        </button>
      </div>
    </dialog>`;
  }

  #settingsDialog() {
    const { t } = this;
    if (!this.settingsOpen) return nothing;
    const prefs = this.state.prefs;
    const close = () => {
      this.renderRoot.querySelector<HTMLDialogElement>('#settings-dialog')?.close();
      this.settingsOpen = false;
    };
    const save = () => {
      const form = this.renderRoot.querySelector<HTMLFormElement>('#settings-dialog form');
      if (!form) return;
      const data = new FormData(form);
      void this.controller
        .savePrefs({
          language: String(data.get('language')),
          auto_lock_minutes: Number(data.get('auto_lock_minutes')),
          lock_on_hidden_minutes: Number(data.get('lock_on_hidden_minutes')),
          clipboard_clear_seconds: Number(data.get('clipboard_clear_seconds')),
        })
        .then((ok) => {
          if (ok) close();
        });
    };
    const option = (value: number | string, label: string, current: number | string) =>
      html`<option value=${value} ?selected=${value === current}>${label}</option>`;
    return html`<dialog id="settings-dialog" @close=${() => (this.settingsOpen = false)}>
      <form @keydown=${onEnter(save)}>
        <h2>${t('settings.title')}</h2>
        <label class="field">
          ${t('settings.language')}
          <select name="language">
            ${option('auto', t('settings.language_auto'), prefs.language)}
            ${Object.entries(LANGUAGES).map(([code, name]) => option(code, name, prefs.language))}
          </select>
        </label>
        <label class="field">
          ${t('settings.auto_lock')}
          <select name="auto_lock_minutes">
            ${[1, 5, 15, 30, 60, 240].map((m) =>
              option(m, t('common.minutes', { count: m }), prefs.auto_lock_minutes),
            )}
          </select>
        </label>
        <label class="field">
          ${t('settings.lock_on_hidden')}
          <select name="lock_on_hidden_minutes">
            ${option(-1, t('common.never'), prefs.lock_on_hidden_minutes)}
            ${option(0, t('settings.hidden_immediately'), prefs.lock_on_hidden_minutes)}
            ${[1, 5, 15].map((m) =>
              option(m, t('settings.hidden_after', { count: m }), prefs.lock_on_hidden_minutes),
            )}
          </select>
        </label>
        <label class="field">
          ${t('settings.clipboard')}
          <select name="clipboard_clear_seconds">
            ${[10, 20, 30, 60].map((s) =>
              option(s, t('common.seconds', { count: s }), prefs.clipboard_clear_seconds),
            )}
            ${option(0, t('common.never'), prefs.clipboard_clear_seconds)}
          </select>
        </label>
        <div class="actions">
          <button
            type="button"
            class="danger"
            @click=${() => void this.controller.lockEverywhere()}
          >
            ${icon(mdiLock)} ${t('settings.lock_everywhere')}
          </button>
        </div>
        <p class="hint">${t('settings.lock_everywhere_hint')}</p>
        ${this.#devicesSection()}
        <div class="actions">
          <button type="button" @click=${close}>${t('common.cancel')}</button>
          <button class="primary" type="button" @click=${save}>${t('common.save')}</button>
        </div>
      </form>
    </dialog>`;
  }

  // ------------------------------------------------------------ devices

  #formatDateTime(iso: string | null): string {
    if (!iso) return '';
    const time = Date.parse(iso);
    if (Number.isNaN(time)) return '';
    return new Intl.DateTimeFormat(this.language, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(time));
  }

  #saveDeviceName(device: DeviceInfo): void {
    const input = this.renderRoot.querySelector<HTMLInputElement>(
      `#device-name-${device.device_id}`,
    );
    const name = input?.value ?? '';
    void this.controller.renameDevice(device.device_id, name).then((ok) => {
      if (ok) this.renamingDevice = null;
    });
  }

  #revokeDevice(device: DeviceInfo): void {
    // allow-modals is part of the frame sandbox; the dialog is the browser's own.
    if (!confirm(this.t('devices.revoke_body', { name: device.name }))) return;
    void this.controller.revokeDevice(device.device_id);
  }

  #deviceRow(device: DeviceInfo) {
    const { t } = this;
    const renaming = this.renamingDevice === device.device_id;
    const details = [
      device.client_version ? t('devices.version', { version: device.client_version }) : '',
      t('devices.added', { date: this.#formatDateTime(device.created_at) }),
      device.last_used_at
        ? t('devices.last_used', { date: this.#formatDateTime(device.last_used_at) })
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

  #devicesSection() {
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
}

customElements.define('haskp-vault', VaultView);
