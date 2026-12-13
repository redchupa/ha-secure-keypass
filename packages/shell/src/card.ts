/**
 * Lovelace card `custom:ha-secure-keypass-card` and its editor (PLAN.md §4.7,
 * M6), loaded on every dashboard page through `frontend.add_extra_js_url`.
 *
 * The card hosts the sandboxed frame in card mode: a read-only table of one
 * vault (saved date, site, address, user name, masked password with a show
 * button). Every card unlocks on its own. Frames never share an unlocked
 * vault, because the key would have to pass through the Home Assistant
 * origin to get from one to the other.
 *
 * The configuration holds no secrets: an optional title and vault id.
 */
import { mdiOpenInNew } from '@mdi/js';
import { toVaultMeta, type VaultMeta } from '@haskp/core/frame-protocol';
import {
  CARD_TYPE,
  checkConfig,
  EDITOR_TYPE,
  lookOf,
  PANEL_PATH,
  type CardConfig,
} from './card-config';
import { lookFields } from './card-look';
import { FrameHost } from './frame-host';
import { hassLanguage, type Hass } from './hass';
import { noticeBox, translator } from './i18n';
import { STATUS_TYPE } from './status-card';

export { CARD_TYPE, checkConfig, EDITOR_TYPE, type CardConfig } from './card-config';

function svgIcon(path: string): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const shape = document.createElementNS(ns, 'path');
  shape.setAttribute('d', path);
  svg.append(shape);
  return svg;
}

const CARD_STYLE = `
  :host { display: block; height: 100%; }
  ha-card, .card {
    display: flex; flex-direction: column; height: 100%; overflow: hidden;
    box-sizing: border-box;
  }
  .header {
    display: flex; align-items: center; gap: 8px; padding: 8px 8px 0 16px;
    color: var(--ha-card-header-color, var(--primary-text-color));
  }
  .title { flex: 1; font-size: 20px; line-height: 40px; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; }
  button.open {
    display: inline-flex; align-items: center; justify-content: center;
    width: 40px; height: 40px; border: 0; border-radius: 50%; padding: 0;
    background: transparent; color: var(--secondary-text-color); cursor: pointer;
  }
  button.open:hover, button.open:focus-visible {
    background: color-mix(in srgb, var(--primary-color) 12%, transparent);
    color: var(--primary-text-color);
  }
  button.open:focus-visible {
    outline: 2px solid var(--primary-text-color); outline-offset: 2px;
  }
  button.open svg { width: 22px; height: 22px; fill: currentColor; }
  .body { flex: 1; display: flex; flex-direction: column; min-height: 360px; }
  iframe { flex: 1; width: 100%; border: 0; display: block; background: transparent; }
`;

export class SecureKeyPassCard extends HTMLElement {
  #config: CardConfig | undefined;
  #hass: Hass | undefined;
  #host: FrameHost | undefined;
  #hostVault: string | undefined;
  #hostLook = '';
  readonly #root: ShadowRoot;
  readonly #title: HTMLSpanElement;
  readonly #open: HTMLButtonElement;
  readonly #body: HTMLDivElement;

  static getConfigElement(): HTMLElement {
    return document.createElement(EDITOR_TYPE);
  }

  static getStubConfig(): Omit<CardConfig, 'type'> {
    return {};
  }

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CARD_STYLE;
    // ha-card exists in Home Assistant; elsewhere it is a plain element.
    const card = document.createElement(customElements.get('ha-card') ? 'ha-card' : 'div');
    card.classList.add('card');
    const header = document.createElement('div');
    header.className = 'header';
    this.#title = document.createElement('span');
    this.#title.className = 'title';
    this.#open = document.createElement('button');
    this.#open.type = 'button';
    this.#open.className = 'open';
    this.#open.append(svgIcon(mdiOpenInNew));
    this.#open.addEventListener('click', () => {
      history.pushState(null, '', PANEL_PATH);
      window.dispatchEvent(new CustomEvent('location-changed', { detail: { replace: false } }));
    });
    header.append(this.#title, this.#open);
    this.#body = document.createElement('div');
    this.#body.className = 'body';
    card.append(header, this.#body);
    this.#root.append(style, card);
  }

  setConfig(config: unknown): void {
    this.#config = checkConfig(config);
    this.#renderHeader();
    // A different vault or look needs a new frame (and a new unlock).
    const look = JSON.stringify(lookOf(this.#config) ?? {});
    if (this.#host && (this.#hostVault !== this.#config.vault_id || this.#hostLook !== look)) {
      this.#restart();
    } else if (!this.#host && this.isConnected) this.#start();
  }

  set hass(hass: Hass) {
    const first = this.#hass === undefined;
    this.#hass = hass;
    if (first) translator.setLanguage(hassLanguage(hass));
    this.#renderHeader();
    if (this.#host) this.#host.hass = hass;
    else if (this.isConnected) this.#start();
  }

  getCardSize(): number {
    return 8;
  }

  getGridOptions(): Record<string, number> {
    // Seven rows of a sections view (7 × 56px + 6 × 8px gaps = 440px) hold
    // the header and the frame's 360px minimum; six (376px) cut off its foot.
    return { columns: 12, rows: 7, min_columns: 6, min_rows: 7 };
  }

  connectedCallback(): void {
    this.#start();
  }

  disconnectedCallback(): void {
    this.#stop();
  }

  #renderHeader(): void {
    this.#title.textContent = this.#config?.title ?? translator.t('common.app_name');
    const label = translator.t('card.open_panel');
    this.#open.title = label;
    this.#open.setAttribute('aria-label', label);
  }

  #start(): void {
    if (this.#host || !this.#hass || !this.#config) return;
    if (!window.isSecureContext) {
      this.#body.replaceChildren(noticeBox('shell.https_title', 'shell.https_body'));
      return;
    }
    const host = new FrameHost({
      mode: 'card',
      vaultId: this.#config.vault_id,
      look: lookOf(this.#config),
      themeSource: this,
      onMissing: () => this.#body.append(noticeBox('shell.frame_missing')),
    });
    this.#body.replaceChildren(host.frame);
    host.hass = this.#hass;
    host.attach();
    this.#host = host;
    this.#hostVault = this.#config.vault_id;
    this.#hostLook = JSON.stringify(lookOf(this.#config) ?? {});
  }

  #stop(): void {
    this.#host?.detach();
    this.#host = undefined;
    this.#hostVault = undefined;
    this.#hostLook = '';
    this.#body.replaceChildren();
  }

  #restart(): void {
    this.#stop();
    if (this.isConnected) this.#start();
  }
}

const EDITOR_STYLE = `
  :host { display: block; }
  label { display: grid; gap: 4px; margin-bottom: 16px; color: var(--primary-text-color); }
  input, select {
    font: inherit; min-height: 40px; padding: 0 12px; border-radius: 8px;
    border: 1px solid var(--divider-color); box-sizing: border-box; width: 100%;
    background: var(--card-background-color); color: var(--primary-text-color);
  p { margin: 0 0 12px; color: var(--secondary-text-color); font-size: 0.9em; }
  p { margin: 0; color: var(--secondary-text-color); font-size: 0.9em; }
`;

/** Card editor: a title and the vault to show (public metadata only). */
export class SecureKeyPassCardEditor extends HTMLElement {
  #config: CardConfig = { type: `custom:${CARD_TYPE}` };
  #hass: Hass | undefined;
  #vaults: VaultMeta[] = [];
  #loaded = false;
  readonly #root: ShadowRoot;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
  }

  setConfig(config: unknown): void {
    try {
      this.#config = checkConfig(config);
    } catch {
      this.#config = { type: `custom:${CARD_TYPE}` };
    }
    this.#render();
  }

  set hass(hass: Hass) {
    const first = this.#hass === undefined;
    this.#hass = hass;
    if (first) {
      translator.setLanguage(hassLanguage(hass));
      void this.#loadVaults();
    }
  }

  async #loadVaults(): Promise<void> {
    try {
      const result = await this.#hass!.callWS<{ vaults: unknown[] }>({
        type: 'ha_secure_keypass/vaults/list',
      });
      this.#vaults = result.vaults
        .map(toVaultMeta)
        .filter((meta): meta is VaultMeta => meta !== null);
    } catch {
      this.#vaults = [];
    }
    this.#loaded = true;
    this.#render();
  }

  #changed(patch: Partial<CardConfig>): void {
    const next: CardConfig = { ...this.#config, ...patch };
    if (!next.title) delete next.title;
    if (!next.vault_id) delete next.vault_id;
    if (!next.theme) delete next.theme;
    if (!next.density) delete next.density;
    this.#config = next;
    this.dispatchEvent(
      new CustomEvent('config-changed', {
        detail: { config: next },
        bubbles: true,
        composed: true,
      }),
    );
  }

  #render(): void {
    const style = document.createElement('style');
    style.textContent = EDITOR_STYLE;

    const titleLabel = document.createElement('label');
    titleLabel.append(translator.t('card.title_label'));
    const title = document.createElement('input');
    title.name = 'title';
    title.value = this.#config.title ?? '';
    title.placeholder = translator.t('common.app_name');
    title.maxLength = 100;
    title.addEventListener('change', () => this.#changed({ title: title.value.trim() }));
    titleLabel.append(title);

    const vaultLabel = document.createElement('label');
    vaultLabel.append(translator.t('card.vault_label'));
    const select = document.createElement('select');
    select.name = 'vault_id';
    const first = document.createElement('option');
    first.value = '';
    first.textContent = translator.t('card.vault_first');
    select.append(first);
    const known = new Set<string>();
    for (const vault of this.#vaults) {
      const option = document.createElement('option');
      option.value = vault.vault_id;
      option.textContent = vault.label; // text only (I9)
      known.add(vault.vault_id);
      select.append(option);
    }
    const current = this.#config.vault_id;
    if (current && this.#loaded && !known.has(current)) {
      // Keep a configured vault the user cannot list (another user's, or deleted).
      const option = document.createElement('option');
      option.value = current;
      option.textContent = translator.t('card.vault_unknown');
      select.append(option);
    }
    select.value = current ?? '';
    select.addEventListener('change', () => this.#changed({ vault_id: select.value }));
    vaultLabel.append(select);

    const look = lookFields(
      this.#config,
      (patch) => this.#changed(patch as Partial<CardConfig>),
      true,
    );
    const lookHint = document.createElement('p');
    lookHint.textContent = translator.t('card.look_hint');
    const hint = document.createElement('p');
    hint.textContent = translator.t('card.editor_hint');
    this.#root.replaceChildren(style, titleLabel, vaultLabel, ...look, lookHint, hint);
  }
}

if (!customElements.get(CARD_TYPE)) customElements.define(CARD_TYPE, SecureKeyPassCard);
if (!customElements.get(EDITOR_TYPE)) customElements.define(EDITOR_TYPE, SecureKeyPassCardEditor);

interface CustomCardInfo {
  type: string;
  name: string;
  description: string;
  preview?: boolean;
  documentationURL?: string;
}

const registry = window as unknown as { customCards?: CustomCardInfo[] };
registry.customCards ??= [];
if (!registry.customCards.some((card) => card.type === CARD_TYPE)) {
  translator.setLanguage(document.documentElement.lang || navigator.language || 'en');
  registry.customCards.push(
    {
      type: CARD_TYPE,
      name: translator.t('common.app_name'),
      description: translator.t('card.description'),
      preview: false,
      documentationURL: 'https://github.com/redchupa/ha-secure-keypass',
    },
    // M11: sensors only, safe to preview in the card picker.
    {
      type: STATUS_TYPE,
      name: translator.t('card.status_name'),
      description: translator.t('card.status_description'),
      preview: true,
      documentationURL: 'https://github.com/redchupa/ha-secure-keypass',
    },
  );
}
