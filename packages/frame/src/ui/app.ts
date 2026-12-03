/**
 * Root element: picks the screen, shows notices and toasts, tracks activity
 * and visibility for auto-lock, and keeps the UI language in sync. In card
 * mode (the Lovelace card, M6) it shows the compact unlock form and the
 * read-only card view, never the editing screens.
 */
import { css, html, LitElement, nothing } from 'lit';
import { mdiAlertOutline, mdiClose, mdiFileDownloadOutline, mdiPrinterOutline } from '@mdi/js';
import type { Translator } from '@haskp/core/i18n';
import type { FrameController, FrameState, Toast } from '../controller';
import { downloadKit, kitSheet, printKit } from './kit';
import { baseStyles, icon } from './shared';
import './card-view';
import './create-view';
import './unlock-view';
import './vault-view';

export class FrameApp extends LitElement {
  static override properties = {
    state: { state: true },
    toast: { state: true },
  };

  declare state: FrameState;
  declare toast: Toast | null;
  controller!: FrameController;
  translator!: Translator;
  #unsubscribe: (() => void)[] = [];
  #toastTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #activity = () => this.controller.touch();
  readonly #visibility = () => this.controller.setHidden(document.hidden);

  constructor() {
    super();
    this.toast = null;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
        min-height: 100vh;
        background: var(--bg);
      }
      .notices {
        max-width: 1280px;
        margin: 8px auto 0;
        padding: 0 16px;
        display: grid;
        gap: 8px;
      }
      .notice {
        display: flex;
        gap: 8px;
        align-items: flex-start;
        padding: 10px 12px;
        border-radius: 8px;
        background: color-mix(in srgb, var(--primary) 10%, var(--card));
      }
      .notice[data-tone='warning'] {
        background: color-mix(in srgb, var(--warning) 15%, var(--card));
      }
      .notice[data-tone='error'] {
        background: color-mix(in srgb, var(--error) 12%, var(--card));
      }
      .notice p {
        margin: 0;
        flex: 1;
      }
      .card-message {
        max-width: 440px;
        margin: 32px auto;
        padding: 0 16px;
        text-align: center;
        color: var(--muted);
      }
      .toast {
        position: fixed;
        inset-inline: 0;
        bottom: 24px;
        margin: 0 auto;
        width: fit-content;
        max-width: calc(100vw - 32px);
        background: #323232;
        color: #ffffff;
        padding: 10px 16px;
        border-radius: 8px;
        box-shadow: 0 2px 6px rgba(0, 0, 0, 0.3);
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    this.state = this.controller.state;
    this.#unsubscribe = [
      this.controller.subscribe(() => {
        this.state = this.controller.state;
        this.translator.setLanguage(this.controller.language);
      }),
      this.controller.onToast((toast) => this.#showToast(toast)),
      this.translator.onChange(() => {
        document.documentElement.lang = this.translator.language;
        this.requestUpdate();
      }),
    ];
    this.translator.setLanguage(this.controller.language);
    document.documentElement.lang = this.translator.language;
    window.addEventListener('pointerdown', this.#activity, { capture: true, passive: true });
    window.addEventListener('keydown', this.#activity, { capture: true, passive: true });
    document.addEventListener('visibilitychange', this.#visibility);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#unsubscribe.forEach((unsubscribe) => unsubscribe());
    window.removeEventListener('pointerdown', this.#activity, { capture: true });
    window.removeEventListener('keydown', this.#activity, { capture: true });
    document.removeEventListener('visibilitychange', this.#visibility);
  }

  #showToast(toast: Toast): void {
    this.toast = toast;
    clearTimeout(this.#toastTimer);
    this.#toastTimer = setTimeout(() => (this.toast = null), 4000);
  }

  readonly #t = (key: string, params?: Record<string, string | number>) =>
    this.translator.t(key, params);

  /** The Lovelace card: one vault, unlock and read only. */
  #cardScreen() {
    const { state, controller } = this;
    const t = this.#t;
    if (state.cardVaultMissing) {
      return html`<p class="card-message" id="card-vault-missing">${t('card.vault_missing')}</p>`;
    }
    switch (state.screen) {
      case 'create':
        return html`<p class="card-message" id="card-no-vault">${t('card.no_vault')}</p>`;
      case 'unlock':
        return html`<haskp-unlock
          compact
          .controller=${controller}
          .state=${state}
          .t=${t}
        ></haskp-unlock>`;
      case 'unlocked':
        return html`<haskp-card-view
          .controller=${controller}
          .state=${state}
          .t=${t}
          .language=${this.translator.language}
        ></haskp-card-view>`;
    }
  }

  #screen() {
    const { state, controller } = this;
    const t = this.#t;
    if (state.mode === 'card') return this.#cardScreen();
    switch (state.screen) {
      case 'create':
        return html`<haskp-create
          .controller=${controller}
          .state=${state}
          .t=${t}
        ></haskp-create>`;
      case 'unlock':
        return html`<haskp-unlock
          .controller=${controller}
          .state=${state}
          .t=${t}
        ></haskp-unlock>`;
      case 'unlocked':
        return html`<haskp-vault
          .controller=${controller}
          .state=${state}
          .t=${t}
          .language=${this.translator.language}
        ></haskp-vault>`;
    }
  }

  #notices() {
    const t = this.#t;
    const { state } = this;
    // The card never uploads: it shows the warnings, the panel offers the choices.
    const panel = state.mode === 'panel';
    const rolledBack = state.screen === 'unlocked' ? state.rolledBack : null;
    // The in-session choice comes first; the cross-session warning waits for it.
    const older = state.screen === 'unlocked' && !rolledBack ? state.olderServerCopy : null;
    if (state.notices.length === 0 && !rolledBack && !older) return nothing;
    return html`<div class="notices" role="status">
      ${
        older
          ? html`<div class="notice" data-tone="warning" id="older-server-copy">
              ${icon(mdiAlertOutline)}
              <p>${t('sync.older_server', { server: older.server, seen: older.seen })}</p>
              ${
                panel
                  ? html`<button type="button" @click=${() => this.controller.acceptOlderCopy()}>
                      ${t('sync.accept_older')}
                    </button>`
                  : nothing
              }
            </div>`
          : nothing
      }
      ${
        rolledBack
          ? html`<div class="notice" data-tone="warning">
              ${icon(mdiAlertOutline)}
              <p>${t('sync.rolled_back', { server: rolledBack.server, seen: rolledBack.seen })}</p>
              ${
                panel
                  ? html`<button type="button" @click=${() => void this.controller.useServer()}>
                        ${t('sync.use_server')}
                      </button>
                      <button
                        type="button"
                        class="primary"
                        @click=${() => void this.controller.keepMine()}
                      >
                        ${t('sync.keep_mine')}
                      </button>`
                  : nothing
              }
            </div>`
          : nothing
      }
      ${state.notices.map(
        (notice) =>
          html`<div class="notice" data-tone=${notice.tone}>
            ${icon(mdiAlertOutline)}
            <p>${t(notice.key, notice.params)}</p>
            <button
              type="button"
              class="icon-button"
              aria-label=${t('common.close')}
              title=${t('common.close')}
              @click=${() => this.controller.dismissNotice(notice.key)}
            >
              ${icon(mdiClose)}
            </button>
          </div>`,
      )}
    </div>`;
  }

  #unsavedDialog() {
    const t = this.#t;
    if (!this.state.unsavedPrompt) return nothing;
    return html`<dialog id="unsaved-dialog" @cancel=${() => this.controller.cancelLock()}>
      <h2>${t('sync.unsaved_title')}</h2>
      <p>${t('sync.unsaved_body')}</p>
      <div class="actions">
        <button type="button" @click=${() => this.controller.cancelLock()}>
          ${t('sync.keep_editing')}
        </button>
        <button type="button" class="outlined" @click=${() => void this.controller.downloadCopy()}>
          ${t('sync.download_copy')}
        </button>
        <button
          type="button"
          class="primary danger"
          @click=${() => this.controller.discardAndLock()}
        >
          ${t('sync.lock_anyway')}
        </button>
      </div>
    </dialog>`;
  }

  /** Right after a vault is created: print the emergency kit (M5). */
  #kitDialog() {
    const t = this.#t;
    if (!this.state.kitOffer || this.state.screen !== 'unlocked') return nothing;
    const sheet = () => kitSheet(this.controller, t, this.translator.language);
    return html`<dialog id="kit-dialog" @cancel=${() => this.controller.dismissKitOffer()}>
      <h2>${t('kit.offer_title')}</h2>
      <p>${t('kit.offer_body')}</p>
      <div class="actions">
        <button type="button" @click=${() => this.controller.dismissKitOffer()}>
          ${t('kit.later')}
        </button>
        <button
          type="button"
          class="outlined"
          id="kit-download"
          @click=${() => downloadKit(this.controller, sheet())}
        >
          ${icon(mdiFileDownloadOutline)} ${t('kit.download')}
        </button>
        <button
          type="button"
          class="primary"
          id="kit-print"
          @click=${() => {
            printKit(sheet());
            this.controller.dismissKitOffer();
          }}
        >
          ${icon(mdiPrinterOutline)} ${t('kit.print')}
        </button>
      </div>
    </dialog>`;
  }

  override updated(): void {
    for (const id of ['#unsaved-dialog', '#kit-dialog']) {
      const dialog = this.renderRoot.querySelector<HTMLDialogElement>(id);
      if (dialog && !dialog.open) dialog.showModal();
    }
  }

  override render() {
    const t = this.#t;
    return html`
      ${this.#notices()} ${this.#screen()} ${this.#unsavedDialog()} ${this.#kitDialog()}
      ${
        this.toast
          ? html`<div class="toast" role="status" aria-live="polite">
              ${t(this.toast.key, this.toast.params)}
            </div>`
          : nothing
      }
    `;
  }
}

customElements.define('haskp-app', FrameApp);
