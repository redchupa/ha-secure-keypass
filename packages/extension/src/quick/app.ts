/**
 * Passkey quick unlock window (M5, PLAN.md §4.10). A small extension window
 * of its own because the toolbar popup closes as soon as Windows Hello or a
 * security key dialog takes the focus. The PRF output goes straight to the
 * vault engine; this page keeps nothing.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import { mdiFingerprint, mdiLockOpenVariantOutline } from '@mdi/js';
import { evaluatePrf, WebAuthnError } from '@haskp/core/quickunlock/webauthn';
import { applyAppearance } from '../shared/appearance';
import { applyLanguage, t, translator } from '../shared/i18n';
import {
  askBackground,
  errorCode,
  type EngineStatus,
  type QuickPasskey,
  type UiState,
} from '../shared/messages';
import { baseStyles, icon } from '../shared/ui';

const VAULT_ID = /^[0-9a-f]{32}$/;
const CLOSE_AFTER_MS = 900;

function errorKey(code: string): string {
  if (code === 'wrong_password') return 'ext.errors.quick_stale';
  return translator.has(`ext.errors.${code}`) ? `ext.errors.${code}` : 'errors.generic';
}

export class QuickUnlockApp extends LitElement {
  static override properties = {
    label: { state: true },
    passkeys: { state: true },
    error: { state: true },
    busy: { state: true },
    done: { state: true },
  };

  declare label: string;
  declare passkeys: QuickPasskey[] | null;
  declare error: string | null;
  declare busy: boolean;
  declare done: boolean;
  readonly #vaultId = new URLSearchParams(location.search).get('vault') ?? '';

  constructor() {
    super();
    this.label = '';
    this.passkeys = null;
    this.error = null;
    this.busy = false;
    this.done = false;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        padding: 18px;
        display: grid;
        gap: 14px;
      }
      .big {
        justify-self: start;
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
      const state = await askBackground<UiState>({ kind: 'state' });
      applyLanguage(state.settings.language);
      applyAppearance(state.settings);
      document.title = t('ext.quick.window_title');
      if (!VAULT_ID.test(this.#vaultId)) throw new Error('vault');
      this.label = state.vaults.find((vault) => vault.vault_id === this.#vaultId)?.label ?? '';
      const all = await askBackground<QuickPasskey[]>({ kind: 'quick.list' });
      this.passkeys = all.filter((passkey) => passkey.vaultId === this.#vaultId);
      if (this.passkeys.length > 0) await this.#unlock();
    } catch (error) {
      this.error = errorKey(errorCode(error));
    }
  }

  async #unlock(): Promise<void> {
    const passkeys = this.passkeys ?? [];
    if (this.busy || passkeys.length === 0) return;
    this.busy = true;
    this.error = null;
    try {
      const result = await evaluatePrf(passkeys);
      await askBackground<EngineStatus>({
        kind: 'quick.unlock',
        vaultId: this.#vaultId,
        credentialId: result.credentialId,
        prfOutput: result.prfOutput,
      });
      this.done = true;
      setTimeout(() => window.close(), CLOSE_AFTER_MS);
    } catch (error) {
      this.error = errorKey(error instanceof WebAuthnError ? error.code : errorCode(error));
      if (errorCode(error) === 'quick_stale') {
        // The passkey was dropped: show what is left.
        const all = await askBackground<QuickPasskey[]>({ kind: 'quick.list' }).catch(() => []);
        this.passkeys = all.filter((passkey) => passkey.vaultId === this.#vaultId);
      }
    } finally {
      this.busy = false;
    }
  }

  override render(): TemplateResult {
    const passkeys = this.passkeys;
    return html`
      <h1>${t('ext.quick.window_title')}</h1>
      ${this.label ? html`<p class="muted ellipsis" id="vault-label">${this.label}</p>` : nothing}
      ${
        this.error
          ? html`<p class="notice error" role="alert" id="quick-error">${t(this.error)}</p>`
          : nothing
      }
      ${
        this.done
          ? html`<p class="notice info" id="quick-done">
              ${icon(mdiLockOpenVariantOutline)} ${t('ext.quick.unlocked')}
            </p>`
          : passkeys && passkeys.length === 0
            ? html`<p class="muted" id="quick-none">${t('ext.quick.none')}</p>`
            : html`<p class="small muted">${t('ext.quick.window_hint')}</p>
                <button
                  class="primary big"
                  id="quick-start"
                  ?disabled=${this.busy || passkeys === null}
                  @click=${() => void this.#unlock()}
                >
                  ${icon(mdiFingerprint)}
                  ${this.busy ? t('unlock.unlocking') : t('ext.quick.passkey_submit')}
                </button>`
      }
    `;
  }
}

if (!customElements.get('haskp-quick-unlock')) {
  customElements.define('haskp-quick-unlock', QuickUnlockApp);
}
