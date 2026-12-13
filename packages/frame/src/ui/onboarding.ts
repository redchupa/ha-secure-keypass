/**
 * First-run guide (M11), shown while the open vault is empty, in place of
 * "No logins yet": keep the emergency kit, connect a browser (store link,
 * this Home Assistant's address to copy, "Connected" as soon as the
 * extension signs in), bring passwords over (drop an export on the guide),
 * or add the first item. Every step can be skipped; nothing is required.
 *
 * The picture is drawn here (inline SVG, theme colours, no network).
 */
import { css, html, LitElement, nothing, svg } from 'lit';
import {
  mdiCheckCircle,
  mdiContentCopy,
  mdiFileDocumentOutline,
  mdiImport,
  mdiOpenInNew,
  mdiPlus,
  mdiPuzzleOutline,
} from '@mdi/js';
import type { FrameController, FrameState } from '../controller';
import { baseStyles, icon, type T } from './shared';

/** The extension's Chrome Web Store page (also opens in Edge). */
export const STORE_URL =
  'https://chromewebstore.google.com/detail/ha-secure-keypass/njnjddlbflinibkpmebiifnohkonlhgp';

const PICTURE = svg`<svg class="picture" viewBox="0 0 160 120" aria-hidden="true">
  <rect x="8" y="96" width="144" height="10" rx="5" class="floor" />
  <rect x="34" y="22" width="92" height="76" rx="14" class="body" />
  <rect x="42" y="30" width="76" height="60" rx="9" class="door" />
  <circle cx="80" cy="60" r="17" class="dial" />
  <circle cx="80" cy="60" r="6" class="hub" />
  <path d="M80 43v6M80 71v6M63 60h6M91 60h6" class="ticks" />
  <path d="M118 44h8M118 76h8" class="hinge" />
  <g class="key" transform="rotate(-24 128 30)">
    <circle cx="128" cy="30" r="9" />
    <circle cx="128" cy="30" r="3.5" class="hole" />
    <path d="M137 30h18v6M149 30v5" />
  </g>
  <path d="M22 30l3 6 6 1-5 4 1 6-5-3-6 3 1-6-4-4 6-1z" class="spark" />
</svg>`;

export class Onboarding extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
    dragging: { state: true },
    copied: { state: true },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;
  declare dragging: boolean;
  declare copied: boolean;

  constructor() {
    super();
    this.dragging = false;
    this.copied = false;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
        padding: 8px 0 24px;
      }
      .intro {
        display: flex;
        align-items: center;
        gap: 20px;
        flex-wrap: wrap;
        margin-bottom: 16px;
      }
      .picture {
        width: 160px;
        height: 120px;
        flex: none;
      }
      .picture .floor {
        fill: var(--surface2);
      }
      .picture .body {
        fill: var(--primary);
      }
      .picture .door {
        fill: var(--card);
      }
      .picture .dial {
        fill: none;
        stroke: var(--primary);
        stroke-width: 4;
      }
      .picture .hub {
        fill: var(--primary);
      }
      .picture .ticks,
      .picture .hinge {
        stroke: var(--primary);
        stroke-width: 3;
        stroke-linecap: round;
      }
      .picture .key circle,
      .picture .key path {
        fill: none;
        stroke: var(--accent2);
        stroke-width: 4;
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      .picture .spark {
        fill: var(--accent2);
      }
      h2 {
        margin: 0 0 4px;
        font-size: 1.3rem;
      }
      .intro p {
        margin: 0;
        color: var(--muted);
      }
      /* M11: the main action sits with the title, not under the steps. */
      .intro-text {
        display: grid;
        gap: 4px;
      }
      .intro-text .row {
        margin-top: 10px;
      }
      ol {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
        gap: 12px;
      }
      li {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 16px;
        border-radius: var(--radius);
        background: var(--card);
        border: 1px solid var(--divider);
      }
      li.drop[data-dragging='true'] {
        border: 2px dashed var(--primary);
      }
      h3 {
        display: flex;
        align-items: center;
        gap: 8px;
        margin: 0;
        font-size: 1rem;
      }
      .step-number {
        display: inline-grid;
        place-items: center;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        background: var(--primary);
        color: var(--on-primary);
        font-size: 0.8rem;
        flex: none;
      }
      li p {
        margin: 0;
        color: var(--muted);
        font-size: 0.92rem;
      }
      .row {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
        margin-top: auto;
      }
      code {
        overflow-wrap: anywhere;
        font-size: 0.9rem;
      }
      .connected {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: var(--success);
        font-weight: 600;
      }
      .waiting {
        color: var(--muted);
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    // "Connected" needs the device list; the server's `device_added` event
    // reloads it while the guide is open.
    if (this.state.devices === null) void this.controller.loadDevices();
  }

  #emit(name: string, detail: unknown = null): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  async #copyAddress(): Promise<void> {
    const ok = await this.controller.copyText(this.controller.haUrl, false);
    if (ok) this.copied = true;
  }

  #drop(event: DragEvent): void {
    event.preventDefault();
    this.dragging = false;
    const file = event.dataTransfer?.files?.[0];
    if (file) this.#emit('open-import', file);
  }

  override render() {
    const { t } = this;
    const devices = this.state.devices ?? [];
    const connected = devices.length > 0;
    const haUrl = this.controller.haUrl;
    return html`<section id="onboarding" aria-labelledby="onboarding-title">
      <div class="intro">
        ${PICTURE}
        <div class="intro-text">
          <h2 id="onboarding-title">${t('onboarding.title')}</h2>
          <p>${t('vault.empty')}</p>
          <div class="row">
            <button
              type="button"
              class="primary"
              id="onboarding-add"
              @click=${() => this.#emit('add-entry')}
            >
              ${icon(mdiPlus)} ${t('onboarding.add')}
            </button>
          </div>
        </div>
      </div>
      <ol>
        <li>
          <h3><span class="step-number" aria-hidden="true">1</span>${t('onboarding.kit_title')}</h3>
          <p>${t('onboarding.kit_body')}</p>
          <div class="row">
            <button type="button" id="onboarding-kit" @click=${() => this.controller.offerKit()}>
              ${icon(mdiFileDocumentOutline)} ${t('onboarding.kit_button')}
            </button>
          </div>
        </li>
        <li>
          <h3>
            <span class="step-number" aria-hidden="true">2</span>${t('onboarding.browser_title')}
          </h3>
          <p>${t('onboarding.browser_body')}</p>
          ${
            haUrl
              ? html`<p>
                  ${t('onboarding.address')} <code id="onboarding-address">${haUrl}</code>
                </p>`
              : nothing
          }
          <div class="row">
            <button
              type="button"
              id="onboarding-store"
              @click=${() => this.controller.openExternal(STORE_URL)}
            >
              ${icon(mdiPuzzleOutline)} ${t('onboarding.store')} ${icon(mdiOpenInNew)}
            </button>
            ${
              haUrl
                ? html`<button
                    type="button"
                    id="onboarding-copy-address"
                    @click=${() => void this.#copyAddress()}
                  >
                    ${icon(mdiContentCopy)}
                    ${this.copied ? t('onboarding.copied') : t('onboarding.copy_address')}
                  </button>`
                : nothing
            }
          </div>
          <p role="status" id="onboarding-browser-status">
            ${
              connected
                ? html`<span class="connected"
                    >${icon(mdiCheckCircle)}
                    ${t('onboarding.connected', { count: devices.length })}</span
                  >`
                : html`<span class="waiting">${t('onboarding.waiting')}</span>`
            }
          </p>
        </li>
        <li
          class="drop"
          id="onboarding-drop"
          data-dragging=${this.dragging ? 'true' : 'false'}
          @dragover=${(event: DragEvent) => {
            event.preventDefault();
            this.dragging = true;
          }}
          @dragleave=${() => (this.dragging = false)}
          @drop=${(event: DragEvent) => this.#drop(event)}
        >
          <h3>
            <span class="step-number" aria-hidden="true">3</span>${t('onboarding.import_title')}
          </h3>
          <p>${t('onboarding.import_body')}</p>
          <div class="row">
            <button type="button" id="onboarding-import" @click=${() => this.#emit('open-import')}>
              ${icon(mdiImport)} ${t('onboarding.import_button')}
            </button>
          </div>
        </li>
      </ol>
    </section>`;
  }
}

customElements.define('haskp-onboarding', Onboarding);
