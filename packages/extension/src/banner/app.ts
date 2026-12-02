/**
 * Save banner (M4, KeePassXC-Browser content/banner.js): after a page sent a
 * login, offers to save it or update the password of the matching login.
 * An extension page in an iframe; the sent values stay in the service
 * worker's session memory and never come here. Acts only while fully visible
 * (VisibilityGuard).
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import { mdiAlertOutline, mdiClose, mdiKeyPlus, mdiKeyChange, mdiLockOutline } from '@mdi/js';
import { t, translator } from '../shared/i18n';
import { errorCode } from '../shared/messages';
import type { BannerData } from '../shared/page-messages';
import { askWorker, pageSettings, VisibilityGuard } from '../shared/page-ui';
import { baseStyles, icon } from '../shared/ui';

function errorKey(code: string): string {
  return translator.has(`ext.errors.${code}`) ? `ext.errors.${code}` : 'errors.generic';
}

export class BannerApp extends LitElement {
  static override properties = {
    data: { state: true },
    error: { state: true },
    blocked: { state: true },
    busy: { state: true },
    group: { state: true },
  };

  declare data: BannerData | null;
  declare error: string | null;
  declare blocked: boolean;
  declare busy: boolean;
  declare group: string | null;
  #guard: VisibilityGuard | null = null;

  constructor() {
    super();
    this.data = null;
    this.error = null;
    this.blocked = false;
    this.busy = false;
    this.group = null;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        /* Exactly the frame: anything larger never counts as fully visible. */
        box-sizing: border-box;
        height: 100vh;
        overflow: hidden;
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 12px;
        border-bottom: 1px solid var(--divider);
        box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
      }
      .text {
        flex: 1;
        min-width: 0;
        display: grid;
      }
      .actions {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      select {
        width: auto;
        max-width: 180px;
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    translator.onChange(() => this.requestUpdate());
    void this.#load();
  }

  override firstUpdated(): void {
    this.#guard = new VisibilityGuard(document.documentElement, (armed) =>
      document.body.toggleAttribute('data-armed', armed),
    );
  }

  override disconnectedCallback(): void {
    this.#guard?.disconnect();
    super.disconnectedCallback();
  }

  async #load(): Promise<void> {
    try {
      await pageSettings();
      this.data = await askWorker<BannerData>({ kind: 'banner.data' });
      this.group = this.data.defaultGroup;
    } catch (error) {
      this.error = errorKey(errorCode(error));
    }
  }

  #run(action: 'save' | 'update' | 'never' | 'close'): void {
    if (this.busy) return;
    // Closing is always allowed; anything that writes needs a visible banner.
    if (action !== 'close' && !this.#guard?.armed) {
      this.blocked = true;
      return;
    }
    this.busy = true;
    this.error = null;
    askWorker({ kind: 'banner.action', action, groupId: this.group })
      .catch((error: unknown) => {
        this.error = errorKey(errorCode(error));
      })
      .finally(() => {
        this.busy = false;
      });
  }

  override render(): TemplateResult {
    const data = this.data;
    if (!data) {
      return html`${this.error ? html`<p class="error">${t(this.error)}</p>` : nothing}`;
    }
    const message =
      data.kind === 'update'
        ? t('ext.page.banner_update', { site: data.site, user: data.userName || '—' })
        : data.kind === 'locked'
          ? t('ext.page.banner_locked', { site: data.site })
          : t('ext.page.banner_save', { site: data.site, user: data.userName || '—' });
    return html`
      ${icon(data.kind === 'locked' ? mdiLockOutline : data.kind === 'update' ? mdiKeyChange : mdiKeyPlus)}
      <div class="text">
        <span class="ellipsis">${message}</span>
        ${
          this.blocked
            ? html`<span class="small error" role="alert">
                ${icon(mdiAlertOutline)} ${t('ext.page.menu_hidden')}
              </span>`
            : this.error
              ? html`<span class="small error" role="alert">${t(this.error)}</span>`
              : nothing
        }
      </div>
      <div class="actions">
        ${
          data.groups
            ? html`<select
                aria-label=${t('ext.page.banner_group')}
                @change=${(event: Event) => (this.group = (event.target as HTMLSelectElement).value || null)}
              >
                ${data.groups.map(
                  (group) =>
                    html`<option value=${group.id} ?selected=${group.id === this.group}>
                      ${group.path || t('groups.root')}
                    </option>`,
                )}
              </select>`
            : nothing
        }
        ${
          data.kind === 'save'
            ? html`<button
                class="primary"
                id="banner-save"
                ?disabled=${this.busy}
                @click=${() => this.#run('save')}
              >
                ${t('common.save')}
              </button>`
            : nothing
        }
        ${
          data.kind === 'update'
            ? html`<button
                class="primary"
                id="banner-update"
                ?disabled=${this.busy}
                @click=${() => this.#run('update')}
              >
                ${t('ext.page.banner_update_button')}
              </button>`
            : nothing
        }
        ${
          data.kind !== 'locked'
            ? html`<button
                id="banner-never"
                ?disabled=${this.busy}
                @click=${() => this.#run('never')}
              >
                ${t('ext.page.banner_never')}
              </button>`
            : nothing
        }
        <button
          class="icon-button"
          id="banner-close"
          aria-label=${t('common.close')}
          @click=${() => this.#run('close')}
        >
          ${icon(mdiClose)}
        </button>
      </div>
    `;
  }
}

if (!customElements.get('haskp-banner')) customElements.define('haskp-banner', BannerApp);
