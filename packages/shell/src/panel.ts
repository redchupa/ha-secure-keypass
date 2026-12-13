/**
 * Home Assistant sidebar panel `ha-secure-keypass-panel` (PLAN.md §4.7).
 *
 * A toolbar and the sandboxed frame, hosted by FrameHost (frame-host.ts),
 * which the Lovelace card shares. Over plain HTTP it refuses to start the
 * frame (D7).
 */
import { FrameHost } from './frame-host';
import { hassLanguage, type Hass } from './hass';
import { noticeBox, translator } from './i18n';

export { cleanEvent } from './frame-host';
export type { Hass } from './hass';

interface PanelInfo {
  config?: { frame_url?: string };
}

export class SecureKeyPassPanel extends HTMLElement {
  #hass: Hass | undefined;
  #panel: PanelInfo | undefined;
  #narrow = false;
  #host: FrameHost | undefined;
  #menuButton: HTMLElement | undefined;
  #started = false;

  set hass(hass: Hass) {
    const first = this.#hass === undefined;
    this.#hass = hass;
    if (this.#menuButton) Object.assign(this.#menuButton, { hass });
    if (first && this.isConnected) this.#start();
    if (this.#host) this.#host.hass = hass;
  }

  set narrow(narrow: boolean) {
    this.#narrow = narrow;
    if (this.#menuButton) Object.assign(this.#menuButton, { narrow });
  }

  set panel(panel: PanelInfo) {
    this.#panel = panel;
  }

  set route(_route: unknown) {
    // Not used: the panel has a single view.
  }

  connectedCallback(): void {
    if (this.#hass) this.#start();
  }

  disconnectedCallback(): void {
    this.#host?.detach();
    this.#host = undefined;
    this.#started = false;
    this.replaceChildren();
  }

  #start(): void {
    if (this.#started) return;
    this.#started = true;
    translator.setLanguage(hassLanguage(this.#hass));
    this.style.display = 'flex';
    this.style.flexDirection = 'column';
    this.style.boxSizing = 'border-box';
    // Home Assistant's <ha-panel-custom> has no height of its own (height:
    // auto, plus the safe-area padding it adds around the panel), so
    // `height: 100%` resolved to auto and the frame shrank to the 150px
    // default of an iframe. Fill the viewport instead, as Home Assistant sizes
    // its own embedded-iframe panels (100vh, then 100dvh where supported),
    // less that safe-area padding. The sidebar sits beside the panel, so the
    // width is left to the layout.
    const insets = 'var(--safe-area-inset-top, 0px) - var(--safe-area-inset-bottom, 0px)';
    this.style.height = `calc(100vh - ${insets})`;
    this.style.height = `calc(100dvh - ${insets})`; // ignored without dvh support
    this.style.background = 'var(--primary-background-color)';

    const toolbar = document.createElement('div');
    toolbar.style.cssText =
      'display:flex;align-items:center;height:var(--header-height,56px);padding:0 12px;' +
      'box-sizing:border-box;border-bottom:1px solid var(--divider-color);' +
      'color:var(--app-header-text-color,var(--primary-text-color));' +
      'background:var(--app-header-background-color,var(--primary-background-color));';
    const menu = document.createElement('ha-menu-button');
    Object.assign(menu, { hass: this.#hass, narrow: this.#narrow });
    this.#menuButton = menu;
    const title = document.createElement('div');
    title.textContent = translator.t('common.app_name');
    title.style.cssText = 'margin-inline-start:12px;font-size:20px;font-weight:400;';
    toolbar.append(menu, title);
    this.replaceChildren(toolbar);

    if (!window.isSecureContext) {
      // D7: the frame (and so the unlock screen) never starts over plain HTTP.
      this.append(noticeBox('shell.https_title', 'shell.https_body'));
      return;
    }

    const host = new FrameHost({
      mode: 'panel',
      frameUrl: this.#panel?.config?.frame_url,
      themeSource: this,
      onMissing: () => this.append(noticeBox('shell.frame_missing')),
    });
    host.frame.style.cssText = 'flex:1;min-height:0;width:100%;border:0;display:block;';
    this.append(host.frame);
    host.hass = this.#hass!;
    host.attach();
    this.#host = host;
  }
}

if (!customElements.get('ha-secure-keypass-panel')) {
  customElements.define('ha-secure-keypass-panel', SecureKeyPassPanel);
}
