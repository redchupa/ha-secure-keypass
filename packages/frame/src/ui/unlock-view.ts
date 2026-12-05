/**
 * "Unlock vault": vault choice, master password or passkey, kept-changes
 * notices. `compact` is the Lovelace card's form (M6): no "create another",
 * no vault choice when the card names one, and nothing that needs a modal.
 * M9: with vaults open it offers another one ("Back" returns); a shared
 * vault opens with the sharing key, so it asks for the password of the
 * vault keeping that key, or nothing when that vault is open.
 */
import { css, html, LitElement, nothing } from 'lit';
import {
  mdiAccountMultipleOutline,
  mdiArrowLeft,
  mdiEye,
  mdiEyeOff,
  mdiFingerprint,
  mdiShieldKeyOutline,
} from '@mdi/js';
import type { FrameController, FrameState } from '../controller';
import { baseStyles, icon, onEnter, readFile, type T } from './shared';

export class UnlockView extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
    compact: { type: Boolean, reflect: true },
    show: { state: true },
    keyFile: { state: true },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;
  declare compact: boolean;
  declare show: boolean;
  /** Optional key file (KeePassXC "key file"), read inside the frame only. */
  declare keyFile: { name: string; data: ArrayBuffer } | null;

  constructor() {
    super();
    this.compact = false;
    this.show = false;
    this.keyFile = null;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
        max-width: 440px;
        margin: 48px auto;
        padding: 0 16px;
      }
      :host([compact]) {
        margin: 8px auto;
      }
      :host([compact]) .card {
        padding: 16px;
        box-shadow: none;
        background: transparent;
      }
      :host([compact]) .badge,
      :host([compact]) h1 {
        display: none;
      }
      .badge {
        display: flex;
        justify-content: center;
        color: var(--primary);
        margin-bottom: 8px;
      }
      .badge .icon {
        width: 48px;
        height: 48px;
      }
      h1 {
        text-align: center;
      }
      .notice {
        border-inline-start: 4px solid var(--primary);
        padding: 8px 12px;
        margin: 12px 0;
        background: color-mix(in srgb, var(--tint-primary) 8%, transparent);
        border-radius: 4px;
      }
      .notice.warning {
        border-color: var(--warning);
        background: color-mix(in srgb, var(--tint-warning) 10%, transparent);
      }
      .vault-name {
        font-weight: 500;
        color: var(--text);
      }
    `,
  ];

  override firstUpdated(): void {
    // Only when the frame already has focus (e.g. right after "Lock");
    // otherwise browsers block focusing a cross-origin frame. A card on a
    // dashboard never takes the focus by itself.
    if (this.compact || !document.hasFocus()) return;
    this.renderRoot.querySelector<HTMLInputElement>('#password')?.focus();
  }

  readonly #submit = (): void => {
    if (this.state.busy) return;
    const input = this.renderRoot.querySelector<HTMLInputElement>('#password');
    const vaultId = this.state.selectedVaultId;
    if (!input || !vaultId) return;
    const password = input.value;
    void this.controller.unlock(vaultId, password, this.keyFile?.data).then((ok) => {
      if (ok) {
        input.value = '';
        this.keyFile = null;
      } else input.select();
    });
  };

  readonly #passkey = (): void => {
    const vaultId = this.state.selectedVaultId;
    if (this.state.busy || !vaultId) return;
    void this.controller.unlockWithPasskey(vaultId);
  };

  /** A shared vault whose sharing key is ready: no password needed (M9). */
  readonly #openShared = (): void => {
    const vaultId = this.state.selectedVaultId;
    if (this.state.busy || !vaultId) return;
    void this.controller.openSharedVault(vaultId);
  };

  readonly #show = (): void => {
    const vaultId = this.state.selectedVaultId;
    if (vaultId) void this.controller.switchVault(vaultId);
  };

  /** The vault list: open and shared vaults say so (M9). */
  #optionLabel(vaultId: string, label: string): string {
    const open = this.controller.isOpen(vaultId);
    const shared = this.controller.isShared(vaultId);
    if (open && shared) return this.t('unlock.option_shared_open', { label });
    if (open) return this.t('unlock.option_open', { label });
    if (shared) return this.t('unlock.option_shared', { label });
    return label;
  }

  /** Master password and key file of the vault to open (or of the vault keeping the sharing key). */
  #passwordFields() {
    const { t } = this;
    return html`<label class="field">
        ${t('unlock.password_label')}
        <span class="row">
          <input
            id="password"
            type=${this.show ? 'text' : 'password'}
            autocomplete="current-password"
            data-lpignore="true"
            data-1p-ignore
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
      </label>

      <div class="row">
        <label class="file-button">
          ${t('unlock.key_file')}
          <input
            type="file"
            id="key-file"
            @change=${async (event: Event) => {
              const file = (event.target as HTMLInputElement).files?.[0];
              this.keyFile = file ? { name: file.name, data: await readFile(file) } : null;
            }}
          />
        </label>
        ${
          this.keyFile
            ? html`<span class="hint">${this.keyFile.name}</span>
                <button type="button" @click=${() => (this.keyFile = null)}>
                  ${t('unlock.key_file_clear')}
                </button>`
            : nothing
        }
      </div>`;
  }

  #discardPending(vaultId: string): void {
    if (window.confirm(this.t('unlock.discard_pending_confirm'))) {
      this.controller.discardPending(vaultId);
    }
  }

  override render() {
    const { t, state } = this;
    const selected = state.vaults.find((vault) => vault.vault_id === state.selectedVaultId);
    const pending = selected
      ? state.pending.find((item) => item.vault_id === selected.vault_id)
      : undefined;
    const unreadable = selected ? state.unreadablePending.includes(selected.vault_id) : false;
    const busy = state.busy === 'unlocking';
    const vaultId = state.selectedVaultId;
    const isOpen = vaultId !== null && this.controller.isOpen(vaultId);
    const shared = this.controller.isShared(vaultId);
    // A shared vault opens through the vault keeping the sharing key.
    const target = this.controller.unlockTarget(vaultId);
    const holder = shared ? state.vaults.find((vault) => vault.vault_id === target) : undefined;
    const holderOpen = holder !== undefined && this.controller.isOpen(holder.vault_id);
    const needsKey = shared && !holder;
    const askPassword = !isOpen && !needsKey && !(shared && holderOpen);
    const passkeys = askPassword ? this.controller.passkeysFor(target) : [];
    const anyOpen = state.openVaultIds.length > 0;
    const submit = isOpen
      ? this.#show
      : askPassword
        ? this.#submit
        : shared && holderOpen
          ? this.#openShared
          : () => undefined;
    return html`
      <form class="card" @keydown=${onEnter(submit)}>
        <div class="badge">${icon(mdiShieldKeyOutline)}</div>
        <h1>${anyOpen && !this.compact ? t('unlock.title_another') : t('unlock.title')}</h1>

        ${
          state.vaults.length > 1 && !(this.compact && this.controller.pinnedVaultId)
            ? html`<label class="field">
                ${t('unlock.vault_label')}
                <select
                  id="vault"
                  @change=${(e: Event) =>
                    this.controller.selectVault((e.target as HTMLSelectElement).value)}
                >
                  ${state.vaults.map(
                    (vault) =>
                      html`<option
                        value=${vault.vault_id}
                        ?selected=${vault.vault_id === state.selectedVaultId}
                      >
                        ${this.#optionLabel(vault.vault_id, vault.label)}
                      </option>`,
                  )}
                </select>
              </label>`
            : html`<p class="hint">
                ${t('unlock.vault_label')}:
                <span class="vault-name">${selected?.label ?? ''}</span>
              </p>`
        }
        ${
          isOpen
            ? html`<p class="notice" id="vault-open-notice">${t('unlock.already_open')}</p>`
            : nothing
        }
        ${
          shared && !isOpen
            ? html`<p class="notice" id="shared-notice">
                ${icon(mdiAccountMultipleOutline)}
                ${
                  needsKey
                    ? t('unlock.shared_needs_key')
                    : holderOpen
                      ? t('unlock.shared_ready')
                      : t('unlock.shared_through', { label: holder?.label ?? '' })
                }
              </p>`
            : nothing
        }
        ${askPassword ? this.#passwordFields() : nothing}
        ${pending && !unreadable ? html`<p class="notice">${t('unlock.pending_notice')}</p>` : nothing}
        ${
          unreadable && selected
            ? html`<div class="notice warning">
                <p>${t('unlock.pending_unreadable')}</p>
                <div class="actions">
                  <button
                    type="button"
                    class="danger"
                    @click=${() => this.#discardPending(selected.vault_id)}
                  >
                    ${t('unlock.discard_pending')}
                  </button>
                  <button
                    type="button"
                    class="outlined"
                    @click=${() => this.controller.downloadPending(selected.vault_id)}
                  >
                    ${t('unlock.download_pending')}
                  </button>
                </div>
              </div>`
            : nothing
        }
        ${state.error ? html`<p class="error" role="alert">${t(state.error)}</p>` : nothing}
        ${
          passkeys.length > 0
            ? html`<div class="actions">
                <button
                  type="button"
                  class="outlined"
                  id="passkey-unlock"
                  ?disabled=${busy}
                  @click=${this.#passkey}
                >
                  ${icon(mdiFingerprint)} ${t('quick.unlock')}
                </button>
              </div>`
            : nothing
        }

        <div class="actions">
          ${
            anyOpen && !this.compact
              ? html`<button
                  type="button"
                  id="back-to-vault"
                  @click=${() => this.controller.backToVault()}
                >
                  ${icon(mdiArrowLeft)} ${t('common.back')}
                </button>`
              : nothing
          }
          ${
            this.compact
              ? nothing
              : html`<button type="button" @click=${() => this.controller.showCreate()}>
                  ${t('create.another')}
                </button>`
          }
          ${
            needsKey && !isOpen
              ? nothing
              : html`<button
                  class="primary"
                  type="button"
                  id="unlock-submit"
                  ?disabled=${busy}
                  @click=${submit}
                >
                  ${
                    busy
                      ? t('unlock.unlocking')
                      : isOpen
                        ? t('common.show')
                        : askPassword
                          ? t('unlock.submit')
                          : t('unlock.open_shared')
                  }
                </button>`
          }
        </div>
      </form>
    `;
  }
}

customElements.define('haskp-unlock', UnlockView);
