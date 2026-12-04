/** "Create your vault": name, master password with strength meter, warning. */
import { css, html, LitElement, nothing } from 'lit';
import { mdiEye, mdiEyeOff } from '@mdi/js';
import { strengthOf, type FrameController, type FrameState } from '../controller';
import { baseStyles, icon, onEnter, type T } from './shared';

export class CreateView extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
    password: { state: true },
    confirm: { state: true },
    show: { state: true },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;
  declare password: string;
  declare confirm: string;
  declare show: boolean;

  constructor() {
    super();
    this.password = '';
    this.confirm = '';
    this.show = false;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
        max-width: 560px;
        margin: 24px auto;
        padding: 0 16px;
      }
      .meter {
        display: grid;
        grid-template-columns: repeat(5, 1fr);
        gap: 4px;
        margin-top: 8px;
      }
      .meter span {
        height: 6px;
        border-radius: 3px;
        background: var(--divider);
      }
      .meter[data-score='0'] span:nth-child(-n + 1),
      .meter[data-score='1'] span:nth-child(-n + 2) {
        background: var(--error);
      }
      .meter[data-score='2'] span:nth-child(-n + 3) {
        background: var(--warning);
      }
      .meter[data-score='3'] span:nth-child(-n + 4),
      .meter[data-score='4'] span:nth-child(-n + 5) {
        background: var(--success);
      }
      .warning {
        border-inline-start: 4px solid var(--warning);
        padding: 8px 12px;
        margin: 16px 0 8px;
        background: color-mix(in srgb, var(--tint-warning) 10%, transparent);
        border-radius: 4px;
      }
      .check {
        display: flex;
        gap: 10px;
        align-items: flex-start;
        margin: 8px 0;
      }
      .check input {
        width: 20px;
        min-height: 20px;
        margin-top: 2px;
      }
    `,
  ];

  readonly #submit = (): void => {
    const form = this.renderRoot.querySelector('form');
    if (!form || this.state.busy) return;
    const data = new FormData(form);
    void this.controller
      .createVault(
        String(data.get('label') ?? ''),
        this.password,
        this.confirm,
        data.get('understand') === 'on',
      )
      .then((ok) => {
        if (ok) {
          this.password = '';
          this.confirm = '';
        }
      });
  };

  override render() {
    const { t, state } = this;
    const busy = state.busy;
    const strength = this.password ? strengthOf(this.password) : null;
    const type = this.show ? 'text' : 'password';
    return html`
      <form class="card" @keydown=${onEnter(this.#submit)} novalidate>
        <h1>${t('create.title')}</h1>
        <p class="hint">${t('create.intro')}</p>

        <label class="field">
          ${t('create.name_label')}
          <input
            name="label"
            maxlength="100"
            autocomplete="off"
            .value=${t('create.name_default')}
            required
          />
          <span class="hint">${t('create.name_hint')}</span>
        </label>

        <label class="field">
          ${t('create.password_label')}
          <span class="row">
            <input
              id="password"
              type=${type}
              autocomplete="new-password"
              data-lpignore="true"
              data-1p-ignore
              .value=${this.password}
              @input=${(e: Event) => (this.password = (e.target as HTMLInputElement).value)}
              required
            />
            <button
              type="button"
              class="icon-button"
              aria-label=${this.show ? t('entry.hide_password') : t('entry.show_password')}
              title=${this.show ? t('entry.hide_password') : t('entry.show_password')}
              @click=${() => (this.show = !this.show)}
            >
              ${icon(this.show ? mdiEyeOff : mdiEye)}
            </button>
          </span>
          ${
            strength
              ? html`<div class="meter" data-score=${strength.score} aria-hidden="true">
                    <span></span><span></span><span></span><span></span><span></span>
                  </div>
                  <span class="hint" id="strength">
                    ${t('create.strength_label', {
                      level: t(`create.strength.${strength.score}`),
                    })}
                  </span>`
              : nothing
          }
        </label>

        <label class="field">
          ${t('create.confirm_label')}
          <input
            id="confirm"
            type=${type}
            autocomplete="new-password"
            data-lpignore="true"
            data-1p-ignore
            .value=${this.confirm}
            @input=${(e: Event) => (this.confirm = (e.target as HTMLInputElement).value)}
            required
          />
        </label>

        <p class="warning">${t('create.forget_warning')}</p>
        <label class="check">
          <input type="checkbox" name="understand" />
          <span>${t('create.understand')}</span>
        </label>

        ${state.error ? html`<p class="error" role="alert">${t(state.error)}</p>` : nothing}

        <div class="actions">
          ${
            state.vaults.length > 0
              ? html`<button type="button" @click=${() => this.controller.showUnlock()}>
                  ${t('create.back_to_unlock')}
                </button>`
              : nothing
          }
          <button class="primary" type="button" ?disabled=${busy !== null} @click=${this.#submit}>
            ${busy ? t(`create.${busy}`) : t('create.submit')}
          </button>
        </div>
      </form>
    `;
  }
}

customElements.define('haskp-create', CreateView);
