/**
 * Login menu (M4, PLAN.md §4.8 "인라인 UI"): an extension page in an iframe
 * under a login field. It lists the page's logins (the page cannot read
 * them), fills the one the user picks, one-time codes and generated
 * passwords. Values never pass through here: the service worker sends the
 * picked entry's values to the field's document.
 *
 * It acts only while fully visible (VisibilityGuard, clickjacking), asks
 * before filling a frame of another origin than the page, and, with access
 * confirmation on, before a login is used on a site for the first time.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import {
  mdiAccountOutline,
  mdiAlertOutline,
  mdiClose,
  mdiDiceMultipleOutline,
  mdiLockOutline,
  mdiRefresh,
} from '@mdi/js';
import { DEFAULT_GENERATOR, generatePassword } from '@haskp/core/generator';
import { t, translator } from '../shared/i18n';
import { errorCode } from '../shared/messages';
import type { MenuData, MenuLogin } from '../shared/page-messages';
import { askWorker, pageSettings, VisibilityGuard } from '../shared/page-ui';
import { baseStyles, hostOf, icon } from '../shared/ui';

type Pending =
  { kind: 'frame'; action: () => Promise<void> } | { kind: 'access'; login: MenuLogin };

function errorKey(code: string): string {
  return translator.has(`ext.errors.${code}`) ? `ext.errors.${code}` : 'errors.generic';
}

export class MenuApp extends LitElement {
  static override properties = {
    data: { state: true },
    error: { state: true },
    armed: { state: true },
    blocked: { state: true },
    pending: { state: true },
    generated: { state: true },
    busy: { state: true },
  };

  declare data: MenuData | null;
  declare error: string | null;
  declare armed: boolean;
  declare blocked: boolean;
  declare pending: Pending | null;
  declare generated: string;
  declare busy: boolean;
  readonly #token: string;
  readonly #keyboard: boolean;
  #guard: VisibilityGuard | null = null;

  constructor() {
    super();
    const [token = '', flag] = location.hash.slice(1).split('&');
    this.#token = token;
    this.#keyboard = flag === 'kbd';
    this.data = null;
    this.error = null;
    this.armed = false;
    this.blocked = false;
    this.pending = null;
    this.generated = '';
    this.busy = false;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        /* Exactly the frame: anything larger never counts as fully visible. */
        box-sizing: border-box;
        height: 100vh;
        display: flex;
        flex-direction: column;
        border: 1px solid var(--divider);
        border-radius: 8px;
        overflow: hidden;
      }
      header {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 6px 6px 10px;
        border-bottom: 1px solid var(--divider);
        font-size: 12px;
        color: var(--muted);
      }
      main {
        flex: 1;
        overflow-y: auto;
        padding: 4px;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      li button.login {
        width: 100%;
        min-height: 44px;
        justify-content: flex-start;
        text-align: start;
        color: var(--text);
        display: grid;
        gap: 0;
        padding: 4px 8px;
      }
      .title {
        font-weight: 500;
      }
      .confirm {
        margin: 6px;
        display: grid;
        gap: 8px;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .password {
        font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
        word-break: break-all;
        padding: 8px;
        background: var(--surface);
        border-radius: 6px;
      }
      .empty {
        padding: 12px;
        color: var(--muted);
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    translator.onChange(() => this.requestUpdate());
    void this.#load();
    addEventListener('keydown', (event) => {
      if (event.key === 'Escape') void this.#close();
    });
  }

  override firstUpdated(): void {
    this.#guard = new VisibilityGuard(document.documentElement, (armed) => {
      this.armed = armed;
      document.body.toggleAttribute('data-armed', armed);
    });
    if (!this.#guard.supported) this.blocked = true;
  }

  override disconnectedCallback(): void {
    this.#guard?.disconnect();
    super.disconnectedCallback();
  }

  async #load(): Promise<void> {
    try {
      await pageSettings();
      this.data = await askWorker<MenuData>({ kind: 'menu.data', token: this.#token });
      if (this.data.mode === 'generator') this.generated = generatePassword(DEFAULT_GENERATOR);
      if (this.#keyboard) {
        await this.updateComplete;
        this.renderRoot.querySelector<HTMLButtonElement>('button.login, button.primary')?.focus();
      }
    } catch (error) {
      this.error = errorKey(errorCode(error));
    }
  }

  /** Every action goes through here: refused unless the menu is fully visible. */
  async #act(action: () => Promise<void>): Promise<void> {
    if (this.busy) return;
    if (!this.#guard?.armed) {
      this.blocked = true;
      return;
    }
    this.blocked = false;
    this.busy = true;
    this.error = null;
    try {
      await action();
    } catch (error) {
      this.error = errorKey(errorCode(error));
    } finally {
      this.busy = false;
    }
  }

  #needsFrameConfirm(): boolean {
    return this.data?.crossOrigin !== null && this.data?.crossOrigin !== undefined;
  }

  #pick(login: MenuLogin): void {
    void this.#act(async () => {
      if (login.confirm) {
        this.pending = { kind: 'access', login };
        return;
      }
      // Confirming the frame is what lets the worker fill it (`confirmed`).
      if (this.#needsFrameConfirm()) {
        this.pending = { kind: 'frame', action: () => this.#fill(login, true, false) };
      } else {
        await this.#fill(login, false, false);
      }
    });
  }

  async #fill(login: MenuLogin, confirmed: boolean, remember: boolean): Promise<void> {
    const mode = this.data?.mode;
    if (mode === 'totp') {
      await askWorker({ kind: 'menu.totp', token: this.#token, entryId: login.id, confirmed });
    } else {
      await askWorker({
        kind: 'menu.fill',
        token: this.#token,
        entryId: login.id,
        mode: 'both',
        confirmed,
        remember,
      });
    }
  }

  #useGenerated(): void {
    void this.#act(async () => {
      const run = async (confirmed: boolean) => {
        await askWorker({
          kind: 'menu.generated',
          token: this.#token,
          password: this.generated,
          confirmed,
        });
      };
      if (this.#needsFrameConfirm()) this.pending = { kind: 'frame', action: () => run(true) };
      else await run(false);
    });
  }

  #confirmFrame(): void {
    const pending = this.pending;
    if (pending?.kind !== 'frame') return;
    void this.#act(async () => {
      this.pending = null;
      await pending.action();
    });
  }

  #answerAccess(answer: 'once' | 'always' | 'deny'): void {
    const pending = this.pending;
    if (pending?.kind !== 'access') return;
    void this.#act(async () => {
      this.pending = null;
      if (answer === 'deny') {
        this.data = await askWorker<MenuData>({
          kind: 'menu.deny',
          token: this.#token,
          entryId: pending.login.id,
        });
        return;
      }
      await this.#fill(pending.login, true, answer === 'always');
    });
  }

  async #close(): Promise<void> {
    await askWorker({ kind: 'menu.close', token: this.#token }).catch(() => undefined);
  }

  // ------------------------------------------------------------- render

  override render(): TemplateResult {
    const data = this.data;
    return html`
      <header>
        ${icon(data?.mode === 'generator' ? mdiDiceMultipleOutline : mdiAccountOutline)}
        <span class="grow ellipsis">${data ? data.site : t('common.loading')}</span>
        <button
          class="icon-button"
          aria-label=${t('common.close')}
          @click=${() => void this.#close()}
        >
          ${icon(mdiClose)}
        </button>
      </header>
      <main>
        ${
          this.blocked
            ? html`<p class="notice warning small" role="alert">
                ${icon(mdiAlertOutline)} ${t('ext.page.menu_hidden')}
              </p>`
            : nothing
        }
        ${this.error ? html`<p class="notice error small" role="alert">${t(this.error)}</p>` : nothing}
        ${data ? this.#body(data) : nothing}
      </main>
    `;
  }

  #body(data: MenuData): TemplateResult {
    if (this.pending) return this.#confirm(this.pending, data);
    if (data.state === 'signed_out') {
      return html`<p class="empty">${t('ext.page.menu_signed_out')}</p>`;
    }
    if (data.state === 'locked') {
      return html`<p class="empty">${icon(mdiLockOutline)} ${t('ext.page.menu_locked')}</p>`;
    }
    const frame = data.crossOrigin
      ? html`<p class="notice warning small">
          ${icon(mdiAlertOutline)}
          ${t('ext.page.frame_notice', { frame: hostOf(data.crossOrigin.frame), top: hostOf(data.crossOrigin.top) })}
        </p>`
      : nothing;
    if (data.mode === 'generator') {
      return html`${frame}
        <div class="confirm">
          <div class="password" id="generated">${this.generated}</div>
          <div class="actions">
            <button class="primary" ?disabled=${this.busy} @click=${() => this.#useGenerated()}>
              ${t('ext.page.use_password')}
            </button>
            <button
              aria-label=${t('ext.page.regenerate')}
              @click=${() => (this.generated = generatePassword(DEFAULT_GENERATOR))}
            >
              ${icon(mdiRefresh)}
            </button>
          </div>
          <p class="small muted">${t('ext.page.generator_hint')}</p>
        </div>`;
    }
    if (data.logins.length === 0) {
      return html`${frame}
        <p class="empty">
          ${t(data.mode === 'totp' ? 'ext.page.menu_no_totp' : 'ext.page.menu_empty')}
        </p>`;
    }
    return html`${frame}
      <ul>
        ${data.logins.map(
          (login) =>
            html`<li>
              <button
                class="login"
                data-entry=${login.id}
                ?disabled=${this.busy}
                @click=${() => this.#pick(login)}
              >
                <span class="title ellipsis"
                  >${login.title || hostOf(login.url) || t('table.untitled')}</span
                >
                <span class="small muted ellipsis"
                  >${login.userName || '—'}${
                    data.showGroupName && login.groupName ? ` · ${login.groupName}` : ''
                  }</span
                >
              </button>
            </li>`,
        )}
      </ul>`;
  }

  #confirm(pending: Pending, data: MenuData): TemplateResult {
    if (pending.kind === 'frame') {
      return html`<div class="confirm" id="confirm-frame">
        <p>
          ${t('ext.page.frame_confirm', {
            frame: hostOf(data.crossOrigin?.frame ?? ''),
            top: hostOf(data.crossOrigin?.top ?? ''),
          })}
        </p>
        <div class="actions">
          <button class="primary" ?disabled=${this.busy} @click=${() => this.#confirmFrame()}>
            ${t('ext.page.fill_anyway')}
          </button>
          <button @click=${() => (this.pending = null)}>${t('common.cancel')}</button>
        </div>
      </div>`;
    }
    const title = pending.login.title || hostOf(pending.login.url);
    return html`<div class="confirm" id="confirm-access">
      <p>${t('ext.page.access_confirm', { title, site: data.site })}</p>
      <div class="actions">
        <button class="primary" @click=${() => this.#answerAccess('always')}>
          ${t('ext.page.access_always')}
        </button>
        <button @click=${() => this.#answerAccess('once')}>${t('ext.page.access_once')}</button>
        <button class="danger" @click=${() => this.#answerAccess('deny')}>
          ${t('ext.page.access_deny')}
        </button>
      </div>
    </div>`;
  }
}

if (!customElements.get('haskp-menu')) customElements.define('haskp-menu', MenuApp);
