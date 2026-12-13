/**
 * Reports (KeePassXC ReportsDialog, M6 and M8): Health check, Have I Been
 * Pwned, Statistics, Browser statistics and Passkeys of the open vault, with
 * KeePassXC's row actions (edit, exclude from reports, expire, delete, forget
 * browser decisions, export and import passkeys).
 *
 * Every vault string is rendered as text (I9). The HIBP check runs in the
 * controller; only hash prefixes leave the frame (`hibp_range`).
 */
import { css, html, LitElement, nothing, type PropertyValues } from 'lit';
import {
  mdiAlertOutline,
  mdiCalendarRemove,
  mdiDelete,
  mdiExport,
  mdiEyeOffOutline,
  mdiEyeOutline,
  mdiImport,
  mdiPencil,
  mdiShieldSearch,
  mdiStop,
  mdiWebRemove,
} from '@mdi/js';
import {
  DEFAULT_BROWSER_STATS_OPTIONS,
  exposureBucket,
  visibleBrowserItems,
  visibleHealthItems,
  type BrowserStatsItem,
  type BrowserStatsOptions,
  type HealthDetail,
  type HealthReason,
  type HealthReport,
  type HibpItem,
  type PasskeyReportItem,
  type StatsWarnings,
  type VaultStats,
} from '@haskp/core/reports';
import type { FrameController, FrameState } from '../controller';
import './passkey-import';
import { baseStyles, formatDate, formatDateTime, icon, tabList, tabPanel, type T } from './shared';

type Tab = 'health' | 'hibp' | 'stats' | 'browser' | 'passkeys';
type StatsInfo = ReturnType<FrameController['statistics']>;

interface Row {
  id: string;
  title: string;
  excluded: boolean;
}

export class ReportsDialog extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
    language: { attribute: false },
    tab: { state: true },
    health: { state: true },
    hibpRows: { state: true },
    stats: { state: true },
    browser: { state: true },
    passkeys: { state: true },
    importing: { state: true },
    showExcluded: { state: true },
    showExpired: { state: true },
    browserOptions: { state: true },
    selected: { state: true },
    message: { state: true },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;
  declare language: string;
  declare tab: Tab;
  declare health: HealthReport | null;
  declare hibpRows: HibpItem[];
  declare stats: StatsInfo | null;
  declare browser: BrowserStatsItem[] | null;
  declare passkeys: PasskeyReportItem[] | null;
  declare importing: boolean;
  declare showExcluded: boolean;
  declare showExpired: boolean;
  declare browserOptions: BrowserStatsOptions;
  declare selected: Set<string>;
  declare message: string | null;
  #hibpLoad = 0;

  constructor() {
    super();
    this.tab = 'health';
    this.health = null;
    this.hibpRows = [];
    this.stats = null;
    this.browser = null;
    this.passkeys = null;
    this.importing = false;
    this.showExcluded = false;
    this.showExpired = false;
    this.browserOptions = { ...DEFAULT_BROWSER_STATS_OPTIONS };
    this.selected = new Set();
    this.message = null;
  }

  static override styles = [
    baseStyles,
    css`
      dialog {
        width: min(1080px, calc(100vw - 24px));
      }
      .options {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 16px;
        margin: 8px 0;
      }
      .options label {
        display: inline-flex;
        gap: 6px;
        align-items: center;
        font-size: 0.9rem;
      }
      .options input,
      td input[type='checkbox'],
      th input[type='checkbox'] {
        width: auto;
        min-height: 0;
      }
      .table-wrap {
        max-height: min(56vh, 560px);
        overflow: auto;
        border: 1px solid var(--divider);
        border-radius: var(--radius-sm);
      }
      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 0.9rem;
      }
      th,
      td {
        text-align: start;
        padding: 6px 8px;
        border-bottom: 1px solid var(--divider);
        vertical-align: top;
      }
      th {
        position: sticky;
        top: 0;
        background: var(--card);
        font-weight: 500;
        color: var(--muted);
        z-index: 1;
      }
      td.check,
      th.check {
        width: 32px;
      }
      td.num {
        text-align: end;
        font-variant-numeric: tabular-nums;
      }
      button.link {
        min-height: 0;
        padding: 0;
        color: var(--primary);
        text-align: start;
        justify-content: flex-start;
      }
      .badge {
        display: inline-block;
        margin-inline-start: 6px;
        padding: 0 6px;
        border-radius: var(--radius-sm);
        font-size: 0.75rem;
        background: color-mix(in srgb, var(--tint-muted) 12%, transparent);
        color: var(--muted);
      }
      .quality::before {
        content: '';
        display: inline-block;
        width: 8px;
        height: 8px;
        border-radius: 50%;
        margin-inline-end: 6px;
        background: var(--warning);
      }
      .quality[data-quality='bad']::before,
      .quality[data-quality='poor']::before {
        background: var(--error);
      }
      .details {
        margin: 2px 0 0;
        padding: 0;
        list-style: none;
        color: var(--muted);
        font-size: 0.8rem;
      }
      .bulk {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
        align-items: center;
        margin: 8px 0;
        min-height: 36px;
      }
      .bulk .count {
        margin-inline-end: 8px;
        color: var(--muted);
      }
      .hibp-bar {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
        margin: 8px 0;
      }
      progress {
        flex: 1;
        min-width: 160px;
      }
      .stats td:first-child {
        color: var(--muted);
        width: 40%;
      }
      .warn {
        display: inline-flex;
        gap: 4px;
        align-items: flex-start;
        color: var(--warning);
        font-size: 0.85rem;
      }
      .ok {
        color: var(--success);
      }
      .urls {
        margin: 0;
        padding: 0;
        list-style: none;
        overflow-wrap: anywhere;
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    this.#load(this.tab);
  }

  override firstUpdated(): void {
    this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.showModal();
  }

  override willUpdate(changed: PropertyValues<this>): void {
    const previous = changed.get('state') as FrameState | undefined;
    if (!previous) return;
    // Edits (here, in the entry editor or merged from elsewhere) refresh the report.
    if (previous.entries !== this.state.entries) this.#load(this.tab);
    else if (
      this.tab === 'hibp' &&
      (previous.hibp.found !== this.state.hibp.found ||
        previous.hibp.running !== this.state.hibp.running)
    ) {
      void this.#loadHibp();
    }
  }

  #load(tab: Tab): void {
    switch (tab) {
      case 'health':
        this.health = this.controller.healthReport();
        break;
      case 'hibp':
        void this.#loadHibp();
        break;
      case 'stats':
        this.stats = this.controller.statistics();
        break;
      case 'browser':
        this.browser = this.controller.browserStatistics();
        break;
      case 'passkeys':
        this.passkeys = this.controller.passkeyReport();
        break;
    }
    this.#pruneSelection();
  }

  async #loadHibp(): Promise<void> {
    const load = ++this.#hibpLoad;
    const rows = await this.controller.hibpReport();
    if (load !== this.#hibpLoad) return;
    this.hibpRows = rows;
    this.#pruneSelection();
  }

  #select(tab: Tab): void {
    this.tab = tab;
    this.selected = new Set();
    this.message = null;
    this.#load(tab);
  }

  #close(): void {
    this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.close();
  }

  // ------------------------------------------------------------ rows and selection

  #rows(): Row[] {
    switch (this.tab) {
      case 'health':
        return this.health
          ? visibleHealthItems(this.health, {
              showExcluded: this.showExcluded,
              showExpired: this.showExpired,
            })
          : [];
      case 'hibp':
        return this.hibpRows.filter((row) => this.showExcluded || !row.excluded);
      case 'browser':
        return this.browser ? visibleBrowserItems(this.browser, this.browserOptions) : [];
      case 'passkeys':
        return this.#passkeyRows();
      default:
        return [];
    }
  }

  #pruneSelection(): void {
    if (this.selected.size === 0) return;
    const ids = new Set(this.#rows().map((row) => row.id));
    const kept = [...this.selected].filter((id) => ids.has(id));
    if (kept.length !== this.selected.size) this.selected = new Set(kept);
  }

  #toggle(id: string, on: boolean): void {
    const next = new Set(this.selected);
    if (on) next.add(id);
    else next.delete(id);
    this.selected = next;
  }

  #checkboxCell(row: Row) {
    return html`<td class="check">
      <input
        type="checkbox"
        aria-label=${this.t('reports.select_row', { title: row.title })}
        .checked=${this.selected.has(row.id)}
        @change=${(e: Event) => this.#toggle(row.id, (e.target as HTMLInputElement).checked)}
      />
    </td>`;
  }

  #selectAllHeader(rows: Row[]) {
    const all = rows.length > 0 && rows.every((row) => this.selected.has(row.id));
    return html`<th class="check">
      <input
        type="checkbox"
        aria-label=${this.t('reports.select_all')}
        .checked=${all}
        ?disabled=${rows.length === 0}
        @change=${(e: Event) =>
          (this.selected = (e.target as HTMLInputElement).checked
            ? new Set(rows.map((row) => row.id))
            : new Set())}
      />
    </th>`;
  }

  #titleCell(row: Row & { expired?: boolean }) {
    const { t } = this;
    return html`<td>
      <button type="button" class="link" @click=${() => this.#edit(row.id)}>
        ${row.title || '—'}
      </button>
      ${row.excluded ? html`<span class="badge">${t('reports.excluded_badge')}</span>` : nothing}
      ${row.expired ? html`<span class="badge">${t('reports.expired_badge')}</span>` : nothing}
    </td>`;
  }

  // ------------------------------------------------------------ actions

  #edit(id: string): void {
    this.dispatchEvent(new CustomEvent('edit-entry', { detail: id }));
  }

  #done(count: number): void {
    this.selected = new Set();
    this.message = this.t('reports.changed', { count });
  }

  #bulk(rows: Row[]) {
    const { t } = this;
    const ids = [...this.selected];
    if (ids.length === 0) return html`<div class="bulk"></div>`;
    const chosen = rows.filter((row) => this.selected.has(row.id));
    const allExcluded = chosen.length > 0 && chosen.every((row) => row.excluded);
    const count = ids.length;
    if (this.tab === 'passkeys') return this.#passkeyBulk(ids);
    return html`<div class="bulk" role="toolbar" aria-label=${t('reports.selected', { count })}>
      <span class="count">${t('reports.selected', { count })}</span>
      <button
        type="button"
        class="outlined"
        id="report-edit"
        ?disabled=${count !== 1}
        @click=${() => this.#edit(ids[0]!)}
      >
        ${icon(mdiPencil)} ${t('reports.edit')}
      </button>
      ${
        allExcluded
          ? html`<button
              type="button"
              class="outlined"
              id="report-include"
              @click=${() => this.#done(this.controller.setExcludedFromReports(ids, false))}
            >
              ${icon(mdiEyeOutline)} ${t('reports.include')}
            </button>`
          : html`<button
              type="button"
              class="outlined"
              id="report-exclude"
              @click=${() => this.#done(this.controller.setExcludedFromReports(ids, true))}
            >
              ${icon(mdiEyeOffOutline)} ${t('reports.exclude')}
            </button>`
      }
      ${
        this.tab === 'browser'
          ? html`<button
              type="button"
              class="outlined"
              id="report-forget"
              @click=${() => {
                if (confirm(t('reports.forget_confirm', { count }))) {
                  this.#done(this.controller.forgetBrowserDecisions(ids));
                }
              }}
            >
              ${icon(mdiWebRemove)} ${t('reports.forget_browser')}
            </button>`
          : html`<button
              type="button"
              class="outlined"
              id="report-expire"
              @click=${() => {
                if (confirm(t('reports.expire_confirm', { count }))) {
                  this.#done(this.controller.expireNow(ids));
                }
              }}
            >
              ${icon(mdiCalendarRemove)} ${t('reports.expire')}
            </button>`
      }
      <button
        type="button"
        class="outlined danger"
        id="report-delete"
        @click=${() => {
          if (confirm(t('reports.delete_confirm', { count }))) {
            const { recycled, deleted } = this.controller.deleteEntries(ids);
            this.#done(recycled + deleted);
          }
        }}
      >
        ${icon(mdiDelete)} ${t('common.delete')}
      </button>
    </div>`;
  }

  // ------------------------------------------------------------ health check

  #reasonText(reason: HealthReason): string {
    const { t } = this;
    switch (reason.kind) {
      case 'reused':
        return t('reports.reason_reused', { count: reason.count });
      case 'expires_in':
        return t('reports.reason_expires_in', { days: reason.days });
      default:
        return t(`reports.reason_${reason.kind}`);
    }
  }

  #detailText(detail: HealthDetail): string {
    const { t } = this;
    switch (detail.kind) {
      case 'entropy':
        return t('reports.detail_entropy', { bits: detail.bits.toFixed(2) });
      case 'used_in':
        return t('reports.detail_used_in', { path: detail.path, title: detail.title });
      case 'more':
        return t('reports.detail_more');
      case 'expired_on':
        return t('reports.detail_expired_on', {
          date: formatDateTime(detail.time, this.language),
        });
      case 'expires_on':
        return t('reports.detail_expires_on', {
          date: formatDateTime(detail.time, this.language),
        });
    }
  }

  #healthTab() {
    const { t } = this;
    const report = this.health;
    if (!report) return nothing;
    const rows = visibleHealthItems(report, {
      showExcluded: this.showExcluded,
      showExpired: this.showExpired,
    });
    const hidden = report.items.length - rows.length;
    return html`
      <div class="options">
        <label>
          <input
            type="checkbox"
            id="health-show-excluded"
            .checked=${this.showExcluded}
            @change=${(e: Event) => {
              this.showExcluded = (e.target as HTMLInputElement).checked;
              this.#pruneSelection();
            }}
          />
          ${t('reports.show_excluded')}
        </label>
        <label>
          <input
            type="checkbox"
            id="health-show-expired"
            .checked=${this.showExpired}
            @change=${(e: Event) => {
              this.showExpired = (e.target as HTMLInputElement).checked;
              this.#pruneSelection();
            }}
          />
          ${t('reports.show_expired')}
        </label>
      </div>
      ${this.#bulk(rows)}
      ${
        rows.length === 0
          ? html`<p class="hint ok" id="health-empty">${t('reports.health_empty')}</p>`
          : html`<div class="table-wrap">
              <table id="health-table">
                <thead>
                  <tr>
                    ${this.#selectAllHeader(rows)}
                    <th>${t('table.title')}</th>
                    <th>${t('reports.col_path')}</th>
                    <th>${t('reports.col_score')}</th>
                    <th>${t('reports.col_quality')}</th>
                    <th>${t('reports.col_reason')}</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.map(
                    (row) =>
                      html`<tr data-id=${row.id}>
                        ${this.#checkboxCell(row)} ${this.#titleCell(row)}
                        <td>${row.path}</td>
                        <td class="num">${row.health.score}</td>
                        <td>
                          <span class="quality" data-quality=${row.health.quality}
                            >${t(`generator.quality_${row.health.quality}`)}</span
                          >
                        </td>
                        <td>
                          ${row.health.reasons.map((reason) => this.#reasonText(reason)).join(', ')}
                          <ul class="details">
                            ${row.health.details.map(
                              (detail) => html`<li>${this.#detailText(detail)}</li>`,
                            )}
                          </ul>
                        </td>
                      </tr>`,
                  )}
                </tbody>
              </table>
            </div>`
      }
      ${hidden > 0 ? html`<p class="hint">${t('reports.health_hidden', { count: hidden })}</p>` : nothing}
    `;
  }

  // ------------------------------------------------------------ HIBP

  #hibpTab() {
    const { t } = this;
    const hibp = this.state.hibp;
    const rows = this.hibpRows.filter((row) => this.showExcluded || !row.excluded);
    const finished = !hibp.running && hibp.checkedAt !== null;
    return html`
      <p class="hint">${t('reports.hibp_intro')}</p>
      <div class="hibp-bar">
        ${
          hibp.running
            ? html`<button
                type="button"
                class="outlined"
                id="hibp-stop"
                @click=${() => this.controller.stopHibp()}
              >
                ${icon(mdiStop)} ${t('reports.hibp_stop')}
              </button>`
            : html`<button
                type="button"
                class="primary"
                id="hibp-start"
                @click=${() => void this.controller.checkHibp()}
              >
                ${icon(mdiShieldSearch)}
                ${t(hibp.checkedAt !== null || hibp.error ? 'reports.hibp_again' : 'reports.hibp_start')}
              </button>`
        }
        ${
          hibp.running || hibp.total > 0
            ? html`<progress
                  max=${Math.max(hibp.total, 1)}
                  .value=${hibp.done}
                  aria-label=${t('reports.hibp_progress', { done: hibp.done, total: hibp.total })}
                ></progress>
                <span class="hint" id="hibp-progress" role="status"
                  >${t('reports.hibp_progress', { done: hibp.done, total: hibp.total })}</span
                >`
            : nothing
        }
      </div>
      ${hibp.error ? html`<p class="error" role="alert" id="hibp-error">${t(hibp.error)}</p>` : nothing}
      ${
        finished
          ? html`<p class=${rows.length === 0 ? 'hint ok' : 'hint'} id="hibp-summary">
              ${
                hibp.total === 0
                  ? t('reports.hibp_nothing')
                  : rows.length === 0
                    ? t('reports.hibp_none')
                    : t('reports.hibp_found', { count: rows.length })
              }
              ·
              ${t('reports.hibp_checked_at', { time: formatDateTime(hibp.checkedAt!, this.language) })}
            </p>`
          : nothing
      }
      <div class="options">
        <label>
          <input
            type="checkbox"
            .checked=${this.showExcluded}
            @change=${(e: Event) => {
              this.showExcluded = (e.target as HTMLInputElement).checked;
              this.#pruneSelection();
            }}
          />
          ${t('reports.show_excluded')}
        </label>
      </div>
      ${
        rows.length === 0
          ? nothing
          : html`${this.#bulk(rows)}
              <div class="table-wrap">
                <table id="hibp-table">
                  <thead>
                    <tr>
                      ${this.#selectAllHeader(rows)}
                      <th>${t('table.title')}</th>
                      <th>${t('reports.col_path')}</th>
                      <th>${t('reports.col_seen')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${rows.map(
                      (row) =>
                        html`<tr data-id=${row.id}>
                          ${this.#checkboxCell(row)} ${this.#titleCell(row)}
                          <td>${row.path}</td>
                          <td>${t(`reports.seen_${exposureBucket(row.count)}`)}</td>
                        </tr>`,
                    )}
                  </tbody>
                </table>
              </div>`
      }
    `;
  }

  // ------------------------------------------------------------ statistics

  #statsTab() {
    const { t } = this;
    const info = this.stats;
    if (!info) return nothing;
    const general = this.controller.generalSettings();
    const s: VaultStats = info.stats;
    const w: StatsWarnings = info.warnings;
    const yesNo = (value: boolean) => t(value ? 'reports.stats_yes' : 'reports.stats_no');
    const rows: [string, string | number, string | null][] = [
      ['reports.stats_name', general.name, null],
      ['reports.stats_description', general.description, null],
      ['reports.stats_revision', info.revision, null],
      ['reports.stats_unsaved', yesNo(info.unsaved), null],
      ['reports.stats_groups', s.groupCount, null],
      ['reports.stats_entries', s.entryCount, null],
      ['reports.stats_expired', s.expiredEntries, w.anyExpired ? 'reports.warn_expired' : null],
      [
        'reports.stats_next_expiry',
        s.nextExpiry === null ? t('reports.stats_none') : formatDate(s.nextExpiry, this.language),
        null,
      ],
      ['reports.stats_excluded', s.excludedEntries, w.anyExcluded ? 'reports.warn_excluded' : null],
      ['reports.stats_totp', s.totpEntries, null],
      ['reports.stats_passkeys', s.passkeys, null],
      ['reports.stats_unique', s.uniquePasswords, null],
      [
        'reports.stats_reused',
        s.reusedPasswords,
        w.tooManyReused ? 'reports.warn_too_many_reused' : null,
      ],
      [
        'reports.stats_max_reuse',
        s.maxPasswordReuse,
        w.reusedTooOften ? 'reports.warn_reused_too_often' : null,
      ],
      ['reports.stats_short', s.shortPasswords, w.anyShort ? 'reports.warn_short' : null],
      ['reports.stats_weak', s.weakPasswords, w.anyWeak ? 'reports.warn_weak' : null],
      [
        'reports.stats_average',
        t('reports.stats_characters', { count: s.averagePasswordLength }),
        w.averageTooShort ? 'reports.warn_average' : null,
      ],
    ];
    return html`<div class="table-wrap">
      <table class="stats" id="stats-table">
        <tbody>
          ${rows.map(
            ([key, value, warning]) =>
              html`<tr>
                <td>${t(key)}</td>
                <td>
                  <span class="value">${value}</span>
                  ${
                    warning
                      ? html`<div class="warn">
                          ${icon(mdiAlertOutline)} <span>${t(warning)}</span>
                        </div>`
                      : nothing
                  }
                </td>
              </tr>`,
          )}
        </tbody>
      </table>
    </div>`;
  }

  // ------------------------------------------------------------ browser statistics

  #browserOption(key: keyof BrowserStatsOptions, label: string, id: string) {
    return html`<label>
      <input
        type="checkbox"
        id=${id}
        .checked=${this.browserOptions[key]}
        @change=${(e: Event) => {
          this.browserOptions = {
            ...this.browserOptions,
            [key]: (e.target as HTMLInputElement).checked,
          };
          this.#pruneSelection();
        }}
      />
      ${label}
    </label>`;
  }

  #browserTab() {
    const { t } = this;
    if (!this.browser) return nothing;
    const rows = visibleBrowserItems(this.browser, this.browserOptions);
    const list = (values: string[]) =>
      values.length === 0
        ? nothing
        : html`<ul class="urls">
            ${values.map((value) => html`<li>${value}</li>`)}
          </ul>`;
    return html`
      <div class="options">
        ${this.#browserOption('onlyWithUrls', t('reports.only_with_urls'), 'browser-only-urls')}
        ${this.#browserOption('onlyWithSettings', t('reports.only_with_settings'), 'browser-only-settings')}
        ${this.#browserOption('showExpired', t('reports.show_expired'), 'browser-show-expired')}
      </div>
      ${this.#bulk(rows)}
      ${
        rows.length === 0
          ? html`<p class="hint" id="browser-empty">${t('reports.browser_empty')}</p>`
          : html`<div class="table-wrap">
              <table id="browser-table">
                <thead>
                  <tr>
                    ${this.#selectAllHeader(rows)}
                    <th>${t('table.title')}</th>
                    <th>${t('reports.col_path')}</th>
                    <th>${t('reports.col_urls')}</th>
                    <th>${t('reports.col_allowed')}</th>
                    <th>${t('reports.col_denied')}</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.map(
                    (row) =>
                      html`<tr data-id=${row.id}>
                        ${this.#checkboxCell(row)} ${this.#titleCell(row)}
                        <td>${row.path}</td>
                        <td>${list(row.urls)}</td>
                        <td>${list(row.allowed)}</td>
                        <td>${list(row.denied)}</td>
                      </tr>`,
                  )}
                </tbody>
              </table>
            </div>`
      }
    `;
  }

  // ------------------------------------------------------------ passkeys (M8)

  /** KeePassXC hides expired entries unless "Show expired" is on. */
  #passkeyRows(): (PasskeyReportItem & { excluded: boolean })[] {
    return (this.passkeys ?? [])
      .filter((item) => this.showExpired || !item.expired)
      .map((item) => ({ ...item, excluded: false }));
  }

  #passkeyBulk(ids: string[]) {
    const { t } = this;
    const count = ids.length;
    return html`<div class="bulk" role="toolbar" aria-label=${t('reports.selected', { count })}>
      <span class="count">${t('reports.selected', { count })}</span>
      <button
        type="button"
        class="outlined"
        id="report-edit"
        ?disabled=${count !== 1}
        @click=${() => this.#edit(ids[0]!)}
      >
        ${icon(mdiPencil)} ${t('reports.edit')}
      </button>
      <button
        type="button"
        class="outlined"
        id="report-export-passkeys"
        @click=${() => {
          // ReportsWidgetPasskeys::exportPasskey asks first.
          if (!confirm(t('passkeys.export_confirm'))) return;
          const written = this.controller.exportPasskeyFiles(ids);
          this.message = t('passkeys.exported', { count: written });
        }}
      >
        ${icon(mdiExport)} ${t('passkeys.export_selected')}
      </button>
      <button
        type="button"
        class="outlined danger"
        id="report-delete"
        @click=${() => {
          if (confirm(t('reports.delete_confirm', { count }))) {
            const { recycled, deleted } = this.controller.deleteEntries(ids);
            this.#done(recycled + deleted);
          }
        }}
      >
        ${icon(mdiDelete)} ${t('common.delete')}
      </button>
    </div>`;
  }

  #passkeysTab() {
    const { t } = this;
    if (!this.passkeys) return nothing;
    const rows = this.#passkeyRows();
    return html`
      <div class="options">
        <label>
          <input
            type="checkbox"
            id="passkeys-show-expired"
            .checked=${this.showExpired}
            @change=${(e: Event) => {
              this.showExpired = (e.target as HTMLInputElement).checked;
              this.#pruneSelection();
            }}
          />
          ${t('reports.show_expired')}
        </label>
        <button
          type="button"
          class="outlined"
          id="passkeys-import"
          @click=${() => (this.importing = true)}
        >
          ${icon(mdiImport)} ${t('passkeys.import_title')}
        </button>
      </div>
      ${this.#bulk(rows)}
      ${
        rows.length === 0
          ? html`<p class="hint" id="passkeys-empty">${t('passkeys.report_empty')}</p>`
          : html`<div class="table-wrap">
              <table id="passkeys-table">
                <thead>
                  <tr>
                    ${this.#selectAllHeader(rows)}
                    <th>${t('table.title')}</th>
                    <th>${t('reports.col_path')}</th>
                    <th>${t('passkeys.username')}</th>
                    <th>${t('passkeys.relying_party')}</th>
                    <th>${t('reports.col_urls')}</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows.map(
                    (row) =>
                      html`<tr data-id=${row.id}>
                        ${this.#checkboxCell(row)} ${this.#titleCell(row)}
                        <td>${row.path}</td>
                        <td>${row.username}</td>
                        <td>${row.relyingParty}</td>
                        <td>
                          <ul class="urls">
                            ${row.urls.map((url) => html`<li>${url}</li>`)}
                          </ul>
                        </td>
                      </tr>`,
                  )}
                </tbody>
              </table>
            </div>`
      }
      ${
        this.importing
          ? html`<haskp-passkey-import
              .controller=${this.controller}
              .state=${this.state}
              .t=${t}
              @closed=${() => (this.importing = false)}
            ></haskp-passkey-import>`
          : nothing
      }
    `;
  }

  // ------------------------------------------------------------ render

  override render() {
    const { t } = this;
    const tabs: [Tab, string][] = [
      ['health', t('reports.tab_health')],
      ['hibp', t('reports.tab_hibp')],
      ['stats', t('reports.tab_stats')],
      ['browser', t('reports.tab_browser')],
      ['passkeys', t('reports.tab_passkeys')],
    ];
    let body;
    switch (this.tab) {
      case 'hibp':
        body = this.#hibpTab();
        break;
      case 'stats':
        body = this.#statsTab();
        break;
      case 'browser':
        body = this.#browserTab();
        break;
      case 'passkeys':
        body = this.#passkeysTab();
        break;
      default:
        body = this.#healthTab();
    }
    return html`<dialog
      id="reports"
      aria-labelledby="reports-title"
      @close=${() => this.dispatchEvent(new CustomEvent('closed'))}
    >
      <h2 id="reports-title">${t('reports.title')}</h2>
      ${tabList({
        idPrefix: 'reports',
        labelledBy: 'reports-title',
        tabs,
        selected: this.tab,
        select: (tab) => this.#select(tab),
      })}
      ${tabPanel('reports', this.tab, body)}
      ${this.message ? html`<p class="hint" role="status" id="reports-message">${this.message}</p>` : nothing}
      <div class="actions">
        <button type="button" @click=${() => this.#close()}>${t('common.close')}</button>
      </div>
    </dialog>`;
  }
}

customElements.define('haskp-reports', ReportsDialog);
