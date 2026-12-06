/**
 * Options › Quick unlock (M5, PLAN.md §4.10): passkeys (WebAuthn PRF) that
 * open the vault in this browser, and the session PIN. Both need the vault
 * open, because they seal its composite key; a new master key voids them.
 * Registration runs here (a full tab keeps the focus while the operating
 * system's dialog is open); unlocking runs in the quick unlock window.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import { mdiDelete, mdiDialpad, mdiFingerprint } from '@mdi/js';
import { PIN_MIN_LENGTH } from '@haskp/core/quickunlock/format';
import { registerPrfPasskey, WebAuthnError } from '@haskp/core/quickunlock/webauthn';
import { t, translator } from '../shared/i18n';
import { askBackground, errorCode, type QuickPasskey, type QuickState } from '../shared/messages';
import { baseStyles, icon, onEnter } from '../shared/ui';

function errorKey(code: string): string {
  return translator.has(`ext.errors.${code}`) ? `ext.errors.${code}` : 'errors.generic';
}

export class QuickSettings extends LitElement {
  static override properties = {
    vaultId: { attribute: false },
    vaultLabel: { attribute: false },
    unlocked: { attribute: false },
    pin: { attribute: false },
    passkeys: { state: true },
    error: { state: true },
    message: { state: true },
    busy: { state: true },
  };

  declare vaultId: string | null;
  declare vaultLabel: string;
  /** The selected vault is open in this browser. */
  declare unlocked: boolean;
  declare pin: QuickState['pin'];
  declare passkeys: QuickPasskey[];
  declare error: string | null;
  declare message: string | null;
  declare busy: boolean;

  constructor() {
    super();
    this.vaultId = null;
    this.vaultLabel = '';
    this.unlocked = false;
    this.pin = null;
    this.passkeys = [];
    this.error = null;
    this.message = null;
    this.busy = false;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: 6px;
      }
      li {
        display: flex;
        align-items: center;
        gap: 8px;
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    void this.#load();
  }

  async #load(): Promise<void> {
    try {
      this.passkeys = await askBackground<QuickPasskey[]>({ kind: 'quick.list' });
    } catch {
      this.passkeys = [];
    }
  }

  async #run(task: () => Promise<unknown>, success?: string): Promise<void> {
    this.busy = true;
    this.error = null;
    this.message = null;
    try {
      await task();
      if (success) this.message = t(success);
    } catch (error) {
      this.error = errorKey(error instanceof WebAuthnError ? error.code : errorCode(error));
    } finally {
      this.busy = false;
    }
  }

  async #register(): Promise<void> {
    const vaultId = this.vaultId;
    if (!vaultId || !this.unlocked) return;
    const input = this.renderRoot.querySelector<HTMLInputElement>('#passkey-label');
    const label = (input?.value.trim() || t('ext.quick.default_label')).slice(0, 64);
    await this.#run(async () => {
      const result = await registerPrfPasskey({
        rpName: 'HA Secure KeyPass',
        name: this.vaultLabel || 'HA Secure KeyPass',
        displayName: label,
      });
      this.passkeys = await askBackground<QuickPasskey[]>({
        kind: 'quick.register',
        vaultId,
        credentialId: result.credentialId,
        prfSalt: result.prfSalt,
        prfOutput: result.prfOutput,
        label,
      });
      if (input) input.value = '';
    }, 'ext.quick.registered');
  }

  async #remove(passkey: QuickPasskey): Promise<void> {
    if (!confirm(t('ext.quick.remove_confirm', { label: passkey.label }))) return;
    await this.#run(async () => {
      this.passkeys = await askBackground<QuickPasskey[]>({
        kind: 'quick.remove',
        vaultId: passkey.vaultId,
        credentialId: passkey.credentialId,
      });
    });
  }

  async #setPin(): Promise<void> {
    const input = this.renderRoot.querySelector<HTMLInputElement>('#pin-new');
    const pin = input?.value ?? '';
    if (pin.length < PIN_MIN_LENGTH) {
      this.error = 'ext.errors.pin_invalid';
      return;
    }
    await this.#run(async () => {
      this.pin = await askBackground<QuickState['pin']>({ kind: 'pin.set', pin });
      if (input) input.value = '';
    }, 'ext.quick.pin_saved');
  }

  async #clearPin(): Promise<void> {
    await this.#run(async () => {
      this.pin = await askBackground<QuickState['pin']>({ kind: 'pin.clear' });
    }, 'ext.quick.pin_cleared');
  }

  /**
   * Passkeys with the PRF extension (Chrome build only: Firefox's extension
   * pages are not a WebAuthn origin the vault could rely on, M10).
   */
  #passkeySection(passkeys: QuickPasskey[]): TemplateResult {
    return html`<h3>${icon(mdiFingerprint)} ${t('ext.quick.passkeys')}</h3>
      ${
        passkeys.length === 0
          ? html`<p class="small muted" id="passkeys-none">${t('ext.quick.none')}</p>`
          : html`<ul id="passkeys">
              ${passkeys.map(
                (passkey) =>
                  html`<li>
                    <span class="grow ellipsis">${passkey.label}</span>
                    <span class="small muted">
                      ${new Date(passkey.createdAt).toLocaleDateString()}
                    </span>
                    <button
                      class="icon-button"
                      aria-label=${t('ext.quick.remove')}
                      title=${t('ext.quick.remove')}
                      ?disabled=${this.busy}
                      @click=${() => void this.#remove(passkey)}
                    >
                      ${icon(mdiDelete)}
                    </button>
                  </li>`,
              )}
            </ul>`
      }
      <div class="row">
        <input
          id="passkey-label"
          class="grow"
          maxlength="64"
          placeholder=${t('ext.quick.default_label')}
          aria-label=${t('ext.quick.label')}
          ?disabled=${!this.unlocked}
        />
        <button
          class="outlined"
          id="passkey-register"
          ?disabled=${this.busy || !this.unlocked || !this.vaultId}
          @click=${() => void this.#register()}
        >
          ${t('ext.quick.register')}
        </button>
      </div>`;
  }

  override render(): TemplateResult {
    const vaultId = this.vaultId;
    const passkeys = this.passkeys.filter((passkey) => passkey.vaultId === vaultId);
    const pinHere = this.pin !== null && this.pin.vaultId === vaultId;
    return html`<section aria-labelledby="quick-heading" id="quick-section">
      <h2 id="quick-heading">${t('ext.quick.title')}</h2>
      <p class="small muted">
        ${t(__HASKP_FIREFOX__ ? 'ext.quick.hint_pin_only' : 'ext.quick.hint')}
      </p>
      ${this.error ? html`<p class="notice error" role="alert">${t(this.error)}</p>` : nothing}
      ${this.message ? html`<p class="notice info" role="status">${this.message}</p>` : nothing}
      ${
        this.unlocked
          ? nothing
          : html`<p class="notice warning small" id="quick-needs-unlock">
              ${t('ext.quick.needs_unlock')}
            </p>`
      }
      ${__HASKP_FIREFOX__ ? nothing : this.#passkeySection(passkeys)}

      <h3>${icon(mdiDialpad)} ${t('ext.quick.pin_title')}</h3>
      <p class="small muted">${t('ext.quick.pin_hint')}</p>
      ${
        pinHere
          ? html`<div class="row">
              <span class="grow" id="pin-state">${t('ext.quick.pin_on')}</span>
              <button
                class="outlined"
                id="pin-clear"
                ?disabled=${this.busy}
                @click=${() => void this.#clearPin()}
              >
                ${t('ext.quick.pin_clear')}
              </button>
            </div>`
          : html`<div class="row">
              <input
                id="pin-new"
                class="grow"
                type="password"
                inputmode="numeric"
                autocomplete="new-password"
                maxlength="64"
                aria-label=${t('ext.quick.pin_label')}
                ?disabled=${!this.unlocked}
                @keydown=${onEnter(() => void this.#setPin())}
              />
              <button
                class="outlined"
                id="pin-set"
                ?disabled=${this.busy || !this.unlocked}
                @click=${() => void this.#setPin()}
              >
                ${t('ext.quick.pin_set')}
              </button>
            </div>`
      }
    </section>`;
  }
}

if (!customElements.get('haskp-quick-settings')) {
  customElements.define('haskp-quick-settings', QuickSettings);
}
