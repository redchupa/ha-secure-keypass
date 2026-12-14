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
 *
 * Its frame fits the content: the page measures itself after each change
 * and asks the page script, through the service worker, for that height
 * (`menu.resize`, see menu-frame.ts).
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
import { MENU_LAYOUT, MENU_MAX_HEIGHT, MENU_MIN_HEIGHT } from '../shared/menu-frame';
import { errorCode } from '../shared/messages';
import type { MenuData, MenuLogin } from '../shared/page-messages';
import { askWorker, pageSettings, VisibilityGuard } from '../shared/page-ui';
import { baseStyles, hostOf, icon } from '../shared/ui';

type Pending =
  { kind: 'frame'; action: () => Promise<void> } | { kind: 'access'; login: MenuLogin };

/** Longest wait for the frame to take the height the page script applied. */
const RESIZE_WAIT_MS = 1000;

function errorKey(code: string): string {
  return translator.has(`ext.errors.${code}`) ? `ext.errors.${code}` : 'errors.generic';
}

/** Resolves once the frame is `height` tall (a resize event), or after a while. */
function frameHeight(height: number): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      removeEventListener('resize', check);
      clearTimeout(timer);
      resolve();
    };
    const check = (): void => {
      if (innerHeight === height) done();
    };
    const timer = setTimeout(done, RESIZE_WAIT_MS);
    addEventListener('resize', check);
    check();
  });
}

const { border, header, padding, row, unlock } = MENU_LAYOUT;

export class MenuApp extends LitElement {
  static override properties = {
    data: { state: true },
    error: { state: true },
    armed: { state: true },
    blocked: { state: true },
    pending: { state: true },
    generated: { state: true },
    busy: { state: true },
    unlockRefused: { state: true },
  };

  declare data: MenuData | null;
  declare error: string | null;
  declare armed: boolean;
  declare blocked: boolean;
  declare pending: Pending | null;
  declare generated: string;
  declare busy: boolean;
  /** Chrome did not open the toolbar popup: the menu says where its button is. */
  declare unlockRefused: boolean;
  readonly #token: string;
  readonly #keyboard: boolean;
  #guard: VisibilityGuard | null = null;
  /** The frame height last asked for (0: none yet, the page script's estimate). */
  #asked = 0;
  #sizeObserver: ResizeObserver | null = null;
  readonly #onResize = (): void => this.#measure();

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
    this.unlockRefused = false;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        /*
         * Never taller than the frame: a page larger than its frame never
         * counts as fully visible. The frame is sized to the content
         * (#measure); until then, or past MENU_MAX_HEIGHT, the list scrolls.
         * Sizes come from MENU_LAYOUT, which the page script's first
         * estimate uses too.
         */
        box-sizing: border-box;
        max-height: 100vh;
        display: flex;
        flex-direction: column;
        border: ${border}px solid var(--divider);
        border-radius: 8px;
        overflow: hidden;
      }
      header {
        flex: none;
        height: ${header}px;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 0 6px 0 10px;
        border-bottom: 1px solid var(--divider);
        font-size: 12px;
        color: var(--muted);
      }
      main {
        flex: 0 1 auto;
        min-height: 0;
        overflow: hidden;
      }
      main.scroll {
        overflow-y: auto;
      }
      .content {
        padding: ${padding}px;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      li button.login {
        width: 100%;
        min-height: ${row}px;
        justify-content: flex-start;
        text-align: start;
        color: var(--text);
        display: grid;
        gap: 0;
        padding: 4px 8px;
      }
      li button.login .title {
        line-height: 20px;
      }
      li button.login .detail {
        line-height: 16px;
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
        display: flex;
        align-items: flex-start;
        gap: 6px;
        padding: 12px;
        line-height: 20px;
        color: var(--muted);
      }
      .empty .icon {
        margin-top: 1px;
      }
      .actions.unlock {
        padding: 0 12px 12px;
      }
      .actions.unlock button {
        /* Not the density's size: the frame opens at MENU_LAYOUT.unlock. */
        min-height: ${unlock - 12}px;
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
    this.#guard = new VisibilityGuard(
      document.documentElement,
      (armed) => {
        this.armed = armed;
        document.body.toggleAttribute('data-armed', armed);
      },
      { resizes: true },
    );
    if (!this.#guard.supported) this.blocked = true;
    // Text that wraps differently (a narrower frame, a late font) changes the
    // height without a render; a new frame height changes what scrolls.
    this.#sizeObserver = new ResizeObserver(() => this.#measure());
    for (const part of this.renderRoot.querySelectorAll('header, .content')) {
      this.#sizeObserver.observe(part);
    }
    addEventListener('resize', this.#onResize);
  }

  override updated(): void {
    // Right after the change is drawn, in the same task: a resize asked for
    // here unarms the menu before anything can click the new content.
    this.#measure();
  }

  override disconnectedCallback(): void {
    this.#guard?.disconnect();
    this.#sizeObserver?.disconnect();
    removeEventListener('resize', this.#onResize);
    super.disconnectedCallback();
  }

  // --------------------------------------------------------------- size

  /** The menu's height with nothing scrolled away: header, content, border. */
  #naturalHeight(): number | null {
    const top = this.renderRoot.querySelector('header');
    const content = this.renderRoot.querySelector('.content');
    if (!top || !content) return null;
    return top.getBoundingClientRect().height + content.getBoundingClientRect().height + 2 * border;
  }

  #measure(): void {
    const main = this.renderRoot.querySelector('main');
    const natural = this.#naturalHeight();
    if (!main || natural === null) return;
    // Scroll only for a real overflow: a fraction of a pixel (page zoom)
    // gets no scroll bar.
    main.classList.toggle('scroll', natural > innerHeight + 1);
    // While loading, the frame keeps the page script's estimate.
    if (!this.data && !this.error) return;
    // The access question takes the full height whatever the login's title,
    // so that the page cannot tell the title's length from the frame.
    const wanted =
      this.pending?.kind === 'access'
        ? MENU_MAX_HEIGHT
        : Math.max(MENU_MIN_HEIGHT, Math.min(MENU_MAX_HEIGHT, Math.ceil(natural - 0.05)));
    if (wanted === this.#asked) return;
    this.#asked = wanted;
    void this.#resize(wanted);
  }

  /** Asks for a frame height; unarmed until the frame has it (page-ui.ts). */
  async #resize(height: number): Promise<void> {
    const release = height === innerHeight ? null : (this.#guard?.hold() ?? null);
    try {
      const reply = await askWorker<{ height: number | null }>({
        kind: 'menu.resize',
        token: this.#token,
        height,
      });
      if (release && reply.height !== null && reply.height !== innerHeight) {
        await frameHeight(reply.height);
      }
    } catch {
      // The menu is closing.
    } finally {
      release?.();
    }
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
      // The warning is for a page that hides or covers the menu, not for a
      // click while the frame takes its new size (refused all the same).
      if (!this.#guard?.settling) this.blocked = true;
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

  /** Opens the toolbar popup, where the vault is unlocked; it closes this menu. */
  #unlock(): void {
    void this.#act(async () => {
      const reply = await askWorker<{ opened: boolean }>({
        kind: 'menu.unlock',
        token: this.#token,
      });
      if (!reply.opened) this.unlockRefused = true;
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
        <div class="content">
          ${
            this.blocked
              ? html`<p class="notice warning small" role="alert">
                  ${icon(mdiAlertOutline)} ${t('ext.page.menu_hidden')}
                </p>`
              : nothing
          }
          ${
            this.error
              ? html`<p class="notice error small" role="alert">${t(this.error)}</p>`
              : nothing
          }
          ${data ? this.#body(data) : nothing}
        </div>
      </main>
    `;
  }

  #body(data: MenuData): TemplateResult {
    if (this.pending) return this.#confirm(this.pending, data);
    if (data.state === 'signed_out') {
      return html`<p class="empty">${t('ext.page.menu_signed_out')}</p>`;
    }
    if (data.state === 'locked') {
      if (this.unlockRefused) {
        return html`<p class="empty">${icon(mdiLockOutline)} ${t('ext.page.menu_locked')}</p>`;
      }
      return html`<p class="empty">${icon(mdiLockOutline)} ${t('ext.errors.locked')}</p>
        <div class="actions unlock">
          <button class="primary" id="unlock" ?disabled=${this.busy} @click=${() => this.#unlock()}>
            ${t('unlock.submit')}
          </button>
        </div>`;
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
                <span class="detail small muted ellipsis"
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
