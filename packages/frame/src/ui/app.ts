/**
 * Root element: picks the screen, shows notices and toasts, tracks activity
 * and visibility for auto-lock, and keeps the UI language in sync. In card
 * mode (the Lovelace card, M6) it shows the compact unlock form and the
 * read-only card view, never the editing screens. M7: compact density and
 * the cover shown while the window is inactive (`hide_when_inactive`). M9:
 * the question when a shared vault's owner key changed.
 */
import { appearance } from '../appearance';
import { css, html, LitElement, nothing } from 'lit';
import {
  mdiAccountKeyOutline,
  mdiAlertOutline,
  mdiClose,
  mdiEyeOffOutline,
  mdiFileDownloadOutline,
  mdiPrinterOutline,
} from '@mdi/js';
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
    clipLeft: { state: true },
  };

  declare state: FrameState;
  declare toast: Toast | null;
  /** Seconds until the copied secret leaves the clipboard (M11), or 0. */
  declare clipLeft: number;
  #clipTotal = 0;
  #clipTimer: ReturnType<typeof setInterval> | undefined;
  controller!: FrameController;
  translator!: Translator;
  #unsubscribe: (() => void)[] = [];
  #toastTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #activity = () => this.controller.touch();
  readonly #visibility = () => this.controller.setHidden(document.hidden);
  readonly #focus = () => this.controller.setFrameFocus(true);
  readonly #blur = () => this.controller.setFrameFocus(false);

  constructor() {
    super();
    this.toast = null;
    this.clipLeft = 0;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        /* flow-root keeps a view's top margin inside: as a plain block it
           collapsed through, and the document ran that margin past the
           frame (a scroll bar on the unlock and create screens). */
        display: flow-root;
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
        border-radius: var(--radius-sm);
        background: color-mix(in srgb, var(--tint-primary) 10%, var(--card));
      }
      .notice[data-tone='warning'] {
        background: color-mix(in srgb, var(--tint-warning) 12%, var(--card));
      }
      .notice[data-tone='error'] {
        background: color-mix(in srgb, var(--tint-error) 12%, var(--card));
      }
      .notice p {
        margin: 0;
        flex: 1;
      }
      /* The Lovelace card: exactly the frame's height, the read-only view
         taking what the notices leave (it scrolls inside, not the page). */
      :host([card]) {
        display: flex;
        flex-direction: column;
        height: 100vh;
        min-height: 0;
      }
      :host([card]) > * {
        flex: none;
      }
      :host([card]) haskp-card-view {
        flex: 1 1 0;
        height: auto;
        min-height: 0;
      }
      :host([card]) haskp-unlock,
      :host([card]) .card-message {
        width: 100%;
        box-sizing: border-box;
      }
      .card-message {
        max-width: 440px;
        margin: 32px auto;
        padding: 0 16px;
        text-align: center;
        color: var(--muted);
      }
      dialog.cover {
        width: 100vw;
        height: 100vh;
        max-width: none;
        max-height: none;
        margin: 0;
        border-radius: 0;
        background: var(--bg);
        color: var(--muted);
        display: grid;
        place-content: center;
        justify-items: center;
        gap: 8px;
        text-align: center;
      }
      dialog.cover::backdrop {
        background: var(--bg);
      }
      dialog.cover .icon {
        width: 40px;
        height: 40px;
      }
      .fingerprint {
        font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
        font-size: 1.05rem;
        margin: 4px 0 8px;
        overflow-wrap: anywhere;
      }
      .fingerprint.after {
        font-weight: 600;
      }
      .toast {
        position: fixed;
        inset-inline: 0;
        bottom: 24px;
        margin: 0 auto;
        width: fit-content;
        max-width: calc(100vw - 32px);
        background: var(--text);
        color: var(--card);
        padding: 10px 16px;
        border-radius: var(--radius-sm);
        box-shadow: 0 6px 20px rgba(0, 0, 0, 0.28);
        animation: toast-in calc(220ms * var(--haskp-motion, 1)) ease-out;
      }
      /* Movement only: a fading toast would be unreadable while it fades. */
      @keyframes toast-in {
        from {
          transform: translateY(12px);
        }
      }
      /* M11: how long a copied secret stays on the clipboard. */
      .clip {
        position: fixed;
        inset-inline-end: 16px;
        bottom: 16px;
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 4px 4px 4px 12px;
        border-radius: 999px;
        background: var(--card);
        color: var(--text);
        border: 1px solid var(--divider);
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.18);
        font-size: 0.9rem;
      }
      .clip svg.ring {
        width: 22px;
        height: 22px;
        transform: rotate(-90deg);
      }
      .clip .track {
        stroke: var(--divider);
      }
      .clip .left {
        stroke: var(--primary);
      }
      .clip button {
        min-height: 30px;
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
        this.#applyDensity();
      }),
      this.controller.onToast((toast) => this.#showToast(toast)),
      this.controller.onClipboardChange(() => this.#clipboardChanged()),
      this.translator.onChange(() => {
        document.documentElement.lang = this.translator.language;
        this.requestUpdate();
      }),
    ];
    this.translator.setLanguage(this.controller.language);
    document.documentElement.lang = this.translator.language;
    this.#applyDensity();
    window.addEventListener('pointerdown', this.#activity, { capture: true, passive: true });
    window.addEventListener('keydown', this.#activity, { capture: true, passive: true });
    document.addEventListener('visibilitychange', this.#visibility);
    window.addEventListener('focus', this.#focus);
    window.addEventListener('blur', this.#blur);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearInterval(this.#clipTimer);
    this.#unsubscribe.forEach((unsubscribe) => unsubscribe());
    window.removeEventListener('pointerdown', this.#activity, { capture: true });
    window.removeEventListener('keydown', this.#activity, { capture: true });
    document.removeEventListener('visibilitychange', this.#visibility);
    window.removeEventListener('focus', this.#focus);
    window.removeEventListener('blur', this.#blur);
  }

  /** Theme, density, corners, text size and motion (M7 compact mode, M11). */
  #applyDensity(): void {
    appearance.setSettings(this.controller.state.prefs);
  }

  /** Starts or stops the countdown pill when a secret is copied or cleared. */
  #clipboardChanged(): void {
    clearInterval(this.#clipTimer);
    const clearAt = this.controller.clipboardClearAt;
    if (clearAt === null) {
      this.clipLeft = 0;
      return;
    }
    this.#clipTotal = Math.max(1, Math.ceil((clearAt - Date.now()) / 1000));
    const tick = () => {
      this.clipLeft = Math.max(0, Math.ceil((clearAt - Date.now()) / 1000));
      if (this.clipLeft === 0) clearInterval(this.#clipTimer);
    };
    tick();
    this.#clipTimer = setInterval(tick, 1000);
  }

  #clipboardPill() {
    if (this.clipLeft <= 0 || !this.controller.unlocked) return nothing;
    const t = this.#t;
    const circumference = 2 * Math.PI * 9;
    const left = (this.clipLeft / this.#clipTotal) * circumference;
    return html`<div class="clip" id="clipboard-countdown">
      <svg class="ring" viewBox="0 0 22 22" aria-hidden="true">
        <circle class="track" cx="11" cy="11" r="9" fill="none" stroke-width="3"></circle>
        <circle
          class="left"
          cx="11"
          cy="11"
          r="9"
          fill="none"
          stroke-width="3"
          stroke-linecap="round"
          stroke-dasharray=${`${left} ${circumference}`}
        ></circle>
      </svg>
      <span>${t('clipboard.clears_in', { seconds: this.clipLeft })}</span>
      <button
        type="button"
        id="clipboard-clear-now"
        @click=${() => void this.controller.clearClipboard()}
      >
        ${t('clipboard.clear_now')}
      </button>
    </div>`;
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
    return html`<dialog
      id="unsaved-dialog"
      aria-labelledby="unsaved-dialog-title"
      @cancel=${() => this.controller.cancelLock()}
    >
      <h2 id="unsaved-dialog-title">${t('sync.unsaved_title')}</h2>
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
    return html`<dialog
      id="kit-dialog"
      aria-labelledby="kit-dialog-title"
      @cancel=${() => this.controller.dismissKitOffer()}
    >
      <h2 id="kit-dialog-title">${t('kit.offer_title')}</h2>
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

  /**
   * A shared vault came with an owner key other than the one accepted before
   * (M9). The member compares the words with the owner before accepting;
   * the card only says so (it never remembers a key).
   */
  #ownerKeyDialog() {
    const change = this.state.ownerKeyChanged;
    if (!change) return nothing;
    const t = this.#t;
    const vault = this.state.vaults.find((item) => item.vault_id === change.vaultId)?.label ?? '';
    const owner = change.ownerName || t('sharing.unknown_person');
    if (this.state.mode === 'card') {
      return html`<div class="notices" role="status">
        <div class="notice" data-tone="warning" id="owner-key-notice">
          ${icon(mdiAlertOutline)}
          <p>${t('sharing.owner_changed_card', { vault })}</p>
          <button
            type="button"
            class="icon-button"
            aria-label=${t('common.close')}
            title=${t('common.close')}
            @click=${() => this.controller.dismissOwnerKeyChange()}
          >
            ${icon(mdiClose)}
          </button>
        </div>
      </div>`;
    }
    return html`<dialog
      id="owner-key-dialog"
      aria-labelledby="owner-key-title"
      aria-describedby="owner-key-body"
      @cancel=${() => this.controller.dismissOwnerKeyChange()}
    >
      <h2 id="owner-key-title">${t('sharing.owner_changed_title')}</h2>
      <p id="owner-key-body">${t('sharing.owner_changed_body', { owner, vault })}</p>
      <h3>${t('sharing.fingerprint_before')}</h3>
      <p class="fingerprint" id="owner-key-before">${change.before.join(' ')}</p>
      <h3>${t('sharing.fingerprint_after')}</h3>
      <p class="fingerprint after" id="owner-key-after">${change.after.join(' ')}</p>
      <p class="hint">${t('sharing.owner_changed_hint', { owner })}</p>
      <div class="actions">
        <button type="button" @click=${() => this.controller.dismissOwnerKeyChange()}>
          ${t('sharing.not_now')}
        </button>
        <button
          type="button"
          class="primary"
          id="owner-key-accept"
          @click=${() => void this.controller.acceptOwnerKey()}
        >
          ${icon(mdiAccountKeyOutline)} ${t('sharing.accept_key')}
        </button>
      </div>
    </dialog>`;
  }

  /**
   * Covers everything, open dialogs included (a modal dialog opened last is
   * on top), while the window is inactive. Focus coming back to the frame or
   * to Home Assistant removes it; Escape does not.
   */
  #cover() {
    if (!this.controller.covered) return nothing;
    const t = this.#t;
    return html`<dialog
      id="privacy-cover"
      class="cover"
      aria-labelledby="privacy-cover-text"
      @cancel=${(event: Event) => event.preventDefault()}
    >
      ${icon(mdiEyeOffOutline)}
      <p id="privacy-cover-text">${t('settings.cover_text')}</p>
    </dialog>`;
  }

  override willUpdate(): void {
    this.toggleAttribute('card', this.state.mode === 'card');
  }

  override updated(): void {
    // The cover comes last so that it is above every other modal dialog.
    for (const id of ['#unsaved-dialog', '#kit-dialog', '#owner-key-dialog', '#privacy-cover']) {
      const dialog = this.renderRoot.querySelector<HTMLDialogElement>(id);
      if (dialog && !dialog.open) dialog.showModal();
    }
  }

  override render() {
    const t = this.#t;
    return html`
      ${this.#notices()} ${this.#screen()} ${this.#unsavedDialog()} ${this.#kitDialog()}
      ${this.#ownerKeyDialog()} ${this.#cover()} ${this.#clipboardPill()}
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
