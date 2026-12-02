/**
 * HTTP authentication window (M4, KeePassXC-Browser popups/popup_httpauth):
 * the logins for the address that asks; picking one answers the request.
 * A normal extension window (not inside the page), so no clickjacking guard.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import { mdiLockOutline, mdiWeb } from '@mdi/js';
import { t, translator } from '../shared/i18n';
import { errorCode, type LoginSummary } from '../shared/messages';
import type { AuthPrompt } from '../shared/page-messages';
import { askWorker, pageSettings } from '../shared/page-ui';
import { baseStyles, hostOf, icon } from '../shared/ui';

export class HttpAuthApp extends LitElement {
  static override properties = {
    prompt: { state: true },
    error: { state: true },
    busy: { state: true },
  };

  declare prompt: AuthPrompt | null;
  declare error: string | null;
  declare busy: boolean;
  readonly #id = location.hash.slice(1);

  constructor() {
    super();
    this.prompt = null;
    this.error = null;
    this.busy = false;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        padding: 14px;
        display: grid;
        gap: 12px;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: 4px;
      }
      li button {
        width: 100%;
        justify-content: flex-start;
        text-align: start;
        color: var(--text);
        display: grid;
        gap: 0;
        min-height: 44px;
        padding: 4px 8px;
        background: var(--surface);
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    translator.onChange(() => this.requestUpdate());
    void this.#load();
  }

  async #load(): Promise<void> {
    try {
      await pageSettings();
      document.title = t('ext.page.auth_title');
      this.prompt = await askWorker<AuthPrompt>({ kind: 'auth.data', id: this.#id });
    } catch (error) {
      this.error = `ext.errors.${errorCode(error)}`;
    }
  }

  #choose(login: LoginSummary): void {
    if (this.busy) return;
    this.busy = true;
    askWorker({ kind: 'auth.choose', id: this.#id, entryId: login.id })
      .then(() => window.close())
      .catch((error: unknown) => {
        this.error = `ext.errors.${errorCode(error)}`;
        this.busy = false;
      });
  }

  #cancel(): void {
    void askWorker({ kind: 'auth.cancel', id: this.#id })
      .catch(() => undefined)
      .then(() => window.close());
  }

  override render(): TemplateResult {
    const prompt = this.prompt;
    return html`
      <h1>${t('ext.page.auth_title')}</h1>
      ${
        this.error
          ? html`<p class="notice error" role="alert">
              ${translator.has(this.error) ? t(this.error) : t('errors.generic')}
            </p>`
          : nothing
      }
      ${
        prompt
          ? html`<p class="row">
                ${icon(mdiWeb)}
                <span class="grow ellipsis">${hostOf(prompt.url)}</span>
              </p>
              ${prompt.realm ? html`<p class="small muted ellipsis">${prompt.realm}</p>` : nothing}
              ${
                prompt.state === 'locked'
                  ? html`<p class="notice warning">
                      ${icon(mdiLockOutline)} ${t('ext.page.menu_locked')}
                    </p>`
                  : html`<ul>
                      ${prompt.logins.map(
                        (login) =>
                          html`<li>
                            <button ?disabled=${this.busy} @click=${() => this.#choose(login)}>
                              <span class="ellipsis">${login.title || hostOf(login.url)}</span>
                              <span class="small muted ellipsis">${login.userName || '—'}</span>
                            </button>
                          </li>`,
                      )}
                    </ul>`
              }`
          : nothing
      }
      <div><button @click=${() => this.#cancel()}>${t('ext.page.auth_browser')}</button></div>
    `;
  }
}

if (!customElements.get('haskp-httpauth')) customElements.define('haskp-httpauth', HttpAuthApp);
