/**
 * The Lovelace card's unlocked view (PLAN.md §4.7, M6): one vault, read-only.
 * Saved date, site, address, username and a masked password with a show
 * button, plus copy buttons and a search box. Edits happen in the panel.
 *
 * Every vault string is rendered as text (I9). No `confirm`/`alert`: the
 * card's frame has no `allow-modals`.
 */
import { css, html, LitElement, nothing } from 'lit';
import { mdiContentCopy, mdiEye, mdiEyeOff, mdiLock, mdiMagnify } from '@mdi/js';
import { isHttpUrl, type EntrySummary } from '@haskp/core/vault';
import type { FrameController, FrameState } from '../controller';
import { filterEntries, hostOf, sortEntries } from '../table-model';
import { baseStyles, formatDate, icon, type T } from './shared';

export const CARD_REVEAL_MS = 30_000;

export class CardView extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
    language: { attribute: false },
    query: { state: true },
    revealed: { state: true },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;
  declare language: string;
  declare query: string;
  declare revealed: Map<string, string>;
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor() {
    super();
    this.query = '';
    this.revealed = new Map();
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        height: 100vh;
        padding: 8px 12px;
      }
      .bar {
        display: flex;
        gap: 8px;
        align-items: center;
        margin-bottom: 8px;
      }
      .search {
        flex: 1;
        position: relative;
      }
      .search .icon {
        position: absolute;
        inset-inline-start: 10px;
        top: 10px;
        color: var(--muted);
      }
      .search input {
        padding-inline-start: 36px;
      }
      .vault {
        font-weight: 500;
        max-width: 40%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .table-wrap {
        flex: 1;
        overflow: auto;
        min-height: 0;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 0.9rem;
      }
      th,
      td {
        text-align: start;
        padding: 4px 6px;
        border-bottom: 1px solid var(--divider);
        vertical-align: middle;
      }
      th {
        position: sticky;
        top: 0;
        background: var(--bg);
        color: var(--muted);
        font-weight: 500;
        z-index: 1;
      }
      td.secret {
        font-family: ui-monospace, monospace;
        overflow-wrap: anywhere;
      }
      .cell {
        display: flex;
        align-items: center;
        gap: 2px;
        min-width: 0;
      }
      .cell .text {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      button.link {
        min-height: 0;
        padding: 0;
        text-align: start;
        justify-content: flex-start;
        overflow-wrap: anywhere;
      }
      button.icon-button {
        width: 32px;
        min-width: 32px;
        min-height: 32px;
      }
      .footer {
        display: flex;
        gap: 8px;
        justify-content: space-between;
        color: var(--muted);
        font-size: 0.8rem;
        padding-top: 6px;
      }
      @media (max-width: 480px) {
        .col-saved {
          display: none;
        }
      }
    `,
  ];

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#timers.forEach((timer) => clearTimeout(timer));
    this.#timers.clear();
  }

  #rows(): EntrySummary[] {
    const live = this.state.entries.filter((entry) => !entry.inRecycleBin);
    return sortEntries(filterEntries(live, this.query), 'title', true);
  }

  #toggleReveal(id: string): void {
    const next = new Map(this.revealed);
    clearTimeout(this.#timers.get(id));
    if (next.has(id)) {
      next.delete(id);
      this.#timers.delete(id);
    } else {
      next.set(id, this.controller.readField(id, 'Password'));
      this.#timers.set(
        id,
        setTimeout(() => {
          const later = new Map(this.revealed);
          later.delete(id);
          this.revealed = later;
          this.#timers.delete(id);
        }, CARD_REVEAL_MS),
      );
    }
    this.revealed = next;
  }

  #copyButton(id: string, field: 'UserName' | 'Password', label: string) {
    return html`<button
      type="button"
      class="icon-button"
      aria-label=${label}
      title=${label}
      @click=${() => void this.controller.copyField(id, field)}
    >
      ${icon(mdiContentCopy)}
    </button>`;
  }

  #row(entry: EntrySummary) {
    const { t } = this;
    const title = entry.title || t('table.untitled');
    const shown = this.revealed.get(entry.id);
    const host = hostOf(entry.url);
    return html`<tr data-id=${entry.id}>
      <td class="col-saved">${formatDate(entry.created, this.language)}</td>
      <td>${title}</td>
      <td>
        ${
          isHttpUrl(entry.url)
            ? html`<button
                type="button"
                class="link open-url"
                title=${t('table.open_url', { url: entry.url })}
                @click=${() => this.controller.openUrl(entry.id)}
              >
                ${host || entry.url}
              </button>`
            : entry.url
        }
      </td>
      <td>
        <div class="cell">
          <span class="text">${entry.userName}</span>
          ${entry.userName ? this.#copyButton(entry.id, 'UserName', t('table.copy_username')) : nothing}
        </div>
      </td>
      <td class="secret">
        ${
          entry.hasPassword
            ? html`<div class="cell">
                <span class="text password">${shown ?? '••••••••'}</span>
                <button
                  type="button"
                  class="icon-button reveal"
                  aria-label=${shown === undefined ? t('table.reveal') : t('table.conceal')}
                  title=${shown === undefined ? t('table.reveal') : t('table.conceal')}
                  @click=${() => this.#toggleReveal(entry.id)}
                >
                  ${icon(shown === undefined ? mdiEye : mdiEyeOff)}
                </button>
                ${this.#copyButton(entry.id, 'Password', t('table.copy_password'))}
              </div>`
            : nothing
        }
      </td>
    </tr>`;
  }

  override render() {
    const { t, state } = this;
    const vault = state.vaults.find((item) => item.vault_id === state.selectedVaultId);
    const live = state.entries.filter((entry) => !entry.inRecycleBin);
    const rows = this.#rows();
    return html`
      <div class="bar">
        <span class="vault">${vault?.label ?? ''}</span>
        <label class="search">
          ${icon(mdiMagnify)}
          <span class="visually-hidden">${t('common.search')}</span>
          <input
            type="search"
            id="card-search"
            placeholder=${t('common.search')}
            .value=${this.query}
            @input=${(e: Event) => (this.query = (e.target as HTMLInputElement).value)}
          />
        </label>
        <button
          type="button"
          class="icon-button"
          id="card-lock"
          aria-label=${t('common.lock')}
          title=${t('common.lock')}
          @click=${() => void this.controller.lock('manual')}
        >
          ${icon(mdiLock)}
        </button>
      </div>
      <div class="table-wrap">
        ${
          live.length === 0
            ? html`<p class="hint" id="card-empty">${t('card.empty')}</p>`
            : rows.length === 0
              ? html`<p class="hint" id="card-no-match">${t('card.no_match')}</p>`
              : html`<table id="card-table">
                  <thead>
                    <tr>
                      <th class="col-saved">${t('table.created')}</th>
                      <th>${t('table.title')}</th>
                      <th>${t('table.url')}</th>
                      <th>${t('table.username')}</th>
                      <th>${t('table.password')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${rows.map((entry) => this.#row(entry))}
                  </tbody>
                </table>`
        }
      </div>
      <div class="footer">
        <span>${t('card.read_only')}</span>
        <span>${t('vault.count', { count: live.length })}</span>
      </div>
    `;
  }
}

customElements.define('haskp-card-view', CardView);
