/**
 * Lovelace card `custom:ha-secure-keypass-status-card` (M11): a vault's
 * health at a glance, from the statistics sensors only — security score ring,
 * weak, reused and expired passwords, the next expiry, and the "Lock all
 * vaults" button. It never opens a vault and holds nothing secret: the
 * sensors carry counts and a time (invariant I6), and they exist only when
 * an administrator and the vault's owner both agreed (I10). Without them the
 * card says how to turn them on.
 *
 * Plain DOM in Home Assistant's own theme, like the vault card: card.js
 * loads on every dashboard page and must stay small.
 */
import { mdiLockOutline, mdiOpenInNew, mdiShieldKeyOutline } from '@mdi/js';
import { toPrefs, type Prefs } from '@haskp/core/frame-protocol';
import { PANEL_PATH } from './card-config';
import { lookFields, STATUS_VARS, statusThemeVars } from './card-look';
import { hassLanguage, type Hass } from './hass';
import { translator } from './i18n';
import {
  checkStatusConfig,
  findStatus,
  scoreBand,
  STATUS_EDITOR_TYPE,
  STATUS_TYPE,
  statusEntities,
  type StatusConfig,
  type StatusHass,
  type StatusView,
} from './status-model';

export { STATUS_EDITOR_TYPE, STATUS_TYPE } from './status-model';

const NS = 'http://www.w3.org/2000/svg';

function svgIcon(path: string): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const shape = document.createElementNS(NS, 'path');
  shape.setAttribute('d', path);
  svg.append(shape);
  return svg;
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const STYLE = `
  :host { display: block; }
  /* Outside Home Assistant (no ha-card): the same background ha-card uses. */
  div.card { background: var(--ha-card-background, var(--card-background-color, #fff));
    border-radius: 12px; }
  ha-card, .card { display: flex; flex-direction: column; gap: 12px; padding: 16px;
    box-sizing: border-box; height: 100%; }
  .head { display: flex; align-items: center; gap: 8px;
    color: var(--ha-card-header-color, var(--primary-text-color)); }
  .head svg { width: 24px; height: 24px; fill: var(--primary-color); flex: none; }
  .title { flex: 1; font-size: 18px; font-weight: 500; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; }
  .icon-button { display: inline-flex; align-items: center; justify-content: center;
    width: 40px; height: 40px; border: 0; border-radius: 50%; padding: 0;
    background: transparent; color: var(--secondary-text-color); cursor: pointer; }
  .icon-button:hover, .icon-button:focus-visible { color: var(--primary-text-color);
    background: color-mix(in srgb, var(--primary-color) 12%, transparent); }
  .icon-button svg { width: 22px; height: 22px; fill: currentColor; }
  :focus-visible { outline: 2px solid var(--primary-text-color); outline-offset: 2px; }
  .main { display: flex; align-items: center; gap: 16px; }
  .ring { position: relative; width: 88px; height: 88px; flex: none; }
  .ring svg { width: 100%; height: 100%; transform: rotate(-90deg); }
  .ring .track { stroke: var(--divider-color); }
  .ring .value { stroke-linecap: round; transition: stroke-dasharray 0.4s; }
  .ring[data-band='good'] .value { stroke: var(--success-color, #2e7d32); }
  .ring[data-band='fair'] .value { stroke: var(--warning-color, #b26a00); }
  .ring[data-band='low'] .value { stroke: var(--error-color, #c62828); }
  .ring .number { position: absolute; inset: 0; display: grid; place-items: center;
    font-size: 26px; font-weight: 600; color: var(--primary-text-color); }
  .facts { flex: 1; display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px;
    margin: 0; }
  .fact { display: grid; gap: 2px; text-align: center; }
  .fact dt { font-size: 12px; color: var(--secondary-text-color); }
  .fact dd { margin: 0; font-size: 20px; font-weight: 600; color: var(--primary-text-color); }
  /* A mark, not red text: Home Assistant's error colour is under 4.5:1 on a
     light card, a bar needs only 3:1. */
  .fact[data-alert] dd::after { content: ''; display: block; width: 18px; height: 3px;
    margin: 3px auto 0; border-radius: 2px; background: var(--error-color, #c62828); }
  .expiry { display: flex; justify-content: space-between; gap: 8px; font-size: 14px;
    color: var(--secondary-text-color); }
  .expiry strong { color: var(--primary-text-color); font-weight: 500; }
  .setup { display: grid; gap: 4px; }
  .setup strong { color: var(--primary-text-color); }
  .setup p { margin: 0; font-size: 14px; color: var(--secondary-text-color); }
  button.lock { display: inline-flex; align-items: center; justify-content: center; gap: 8px;
    min-height: 40px; padding: 0 16px; border-radius: 20px; font: inherit; font-weight: 500;
    border: 1px solid var(--primary-color); background: transparent; cursor: pointer;
    color: var(--primary-text-color); }
  button.lock:hover { background: color-mix(in srgb, var(--primary-color) 12%, transparent); }
  button.lock svg { width: 20px; height: 20px; fill: currentColor; }
  button.lock[disabled] { cursor: default; opacity: 0.7; }
  .status { min-height: 1em; margin: 0; font-size: 13px; color: var(--secondary-text-color); }
  @media (prefers-reduced-motion: reduce) { .ring .value { transition: none; } }
`;

const RING_RADIUS = 15.9155; // circumference 100

export class SecureKeyPassStatusCard extends HTMLElement {
  #config: StatusConfig = { type: `custom:${STATUS_TYPE}` };
  #hass: StatusHass | undefined;
  #key = '';
  #message = '';
  #busy = false;
  /** The user's KeyPass look, read once (M11 step 4); null = not read or none. */
  #prefs: Prefs | null = null;
  #prefsAsked = false;
  readonly #root: ShadowRoot;
  readonly #card: HTMLElement;

  static getConfigElement(): HTMLElement {
    return document.createElement(STATUS_EDITOR_TYPE);
  }

  static getStubConfig(hass?: StatusHass): Omit<StatusConfig, 'type'> {
    const entity = hass ? statusEntities(hass)[0] : undefined;
    return entity ? { entity } : {};
  }

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
    const style = element('style');
    style.textContent = STYLE;
    this.#card = document.createElement(customElements.get('ha-card') ? 'ha-card' : 'div');
    this.#card.classList.add('card');
    this.#root.append(style, this.#card);
  }

  setConfig(config: unknown): void {
    this.#config = checkStatusConfig(config);
    this.#key = '';
    this.#render();
  }

  set hass(hass: Hass) {
    const first = this.#hass === undefined;
    this.#hass = hass as StatusHass;
    if (first) translator.setLanguage(hassLanguage(hass));
    if (!this.#prefsAsked) void this.#loadPrefs();
    this.#render();
  }

  /**
   * The user's KeyPass look, once per card: one request when the card first
   * gets `hass` (no polling). Settings hold no secrets.
   */
  async #loadPrefs(): Promise<void> {
    this.#prefsAsked = true;
    try {
      const result = await this.#hass!.callWS<{ prefs: unknown }>({
        type: 'ha_secure_keypass/prefs/get',
      });
      this.#prefs = toPrefs(result.prefs);
    } catch {
      this.#prefs = null;
    }
    this.#key = '';
    this.#render();
  }

  /** KeyPass theme colours as Home Assistant variables on the card (or HA's own). */
  #applyTheme(): void {
    const vars = statusThemeVars(
      this.#config.theme,
      this.#prefs,
      this.#hass?.themes?.darkMode ?? false,
    );
    for (const name of STATUS_VARS) this.style.removeProperty(name);
    this.dataset.themed = vars ? 'true' : 'false';
    for (const [name, value] of Object.entries(vars ?? {})) this.style.setProperty(name, value);
  }

  getCardSize(): number {
    return 4;
  }

  getGridOptions(): Record<string, number> {
    return { columns: 6, rows: 4, min_columns: 6, min_rows: 4 };
  }

  #render(): void {
    if (!this.#hass) return;
    const view = findStatus(this.#hass, this.#config);
    // Home Assistant sets `hass` on every state change anywhere: redraw only
    // when what this card shows changed.
    const key = JSON.stringify([
      view,
      this.#message,
      this.#busy,
      translator.language,
      this.#config.theme,
      this.#prefs?.theme,
      this.#prefs?.theme_light,
      this.#prefs?.theme_dark,
      this.#hass.themes?.darkMode,
    ]);
    if (key === this.#key) return;
    this.#key = key;
    this.#applyTheme();
    this.#card.replaceChildren(
      this.#head(),
      ...(view.score === undefined ? [this.#setup()] : this.#facts(view)),
      ...this.#actions(view),
    );
  }

  #head(): HTMLElement {
    const head = element('div', 'head');
    const title = element('span', 'title', this.#config.title ?? translator.t('common.app_name'));
    const open = element('button', 'icon-button');
    open.type = 'button';
    open.id = 'status-open';
    const label = translator.t('card.open_panel');
    open.title = label;
    open.setAttribute('aria-label', label);
    open.append(svgIcon(mdiOpenInNew));
    open.addEventListener('click', () => {
      history.pushState(null, '', PANEL_PATH);
      window.dispatchEvent(new CustomEvent('location-changed', { detail: { replace: false } }));
    });
    head.append(svgIcon(mdiShieldKeyOutline), title, open);
    return head;
  }

  #setup(): HTMLElement {
    const setup = element('div', 'setup');
    setup.id = 'status-setup';
    setup.append(
      element('strong', undefined, translator.t('card.status_setup_title')),
      element('p', undefined, translator.t('card.status_setup_body')),
    );
    return setup;
  }

  #facts(view: StatusView): HTMLElement[] {
    const main = element('div', 'main');
    const ring = element('div', 'ring');
    ring.id = 'status-score';
    ring.dataset.band = scoreBand(view.score ?? null);
    ring.setAttribute('role', 'img');
    ring.setAttribute(
      'aria-label',
      view.score === null || view.score === undefined
        ? translator.t('card.status_score')
        : translator.t('card.status_score_of', { score: view.score }),
    );
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 36 36');
    svg.setAttribute('aria-hidden', 'true');
    for (const [name, dash] of [
      ['track', '100 0'],
      ['value', `${view.score ?? 0} 100`],
    ] as const) {
      const circle = document.createElementNS(NS, 'circle');
      circle.setAttribute('class', name);
      circle.setAttribute('cx', '18');
      circle.setAttribute('cy', '18');
      circle.setAttribute('r', String(RING_RADIUS));
      circle.setAttribute('fill', 'none');
      circle.setAttribute('stroke-width', '3.2');
      circle.setAttribute('stroke-dasharray', dash);
      svg.append(circle);
    }
    const number = element('span', 'number', view.score == null ? '–' : String(view.score));
    number.setAttribute('aria-hidden', 'true');
    ring.append(svg, number);

    const facts = element('dl', 'facts');
    for (const [key, value] of [
      ['weak', view.weak],
      ['reused', view.reused],
      ['expired', view.expired],
    ] as const) {
      const fact = element('div', 'fact');
      fact.dataset.fact = key;
      if (value !== null && value > 0) fact.dataset.alert = '';
      fact.append(
        element('dt', undefined, translator.t(`card.status_${key}`)),
        element('dd', undefined, value === null ? '–' : String(value)),
      );
      facts.append(fact);
    }
    main.append(ring, facts);

    const expiry = element('div', 'expiry');
    expiry.id = 'status-expiry';
    const when = element(
      'strong',
      undefined,
      view.nextExpiry === null
        ? translator.t('card.status_no_expiry')
        : relativeDays(view.nextExpiry, translator.language),
    );
    if (view.nextExpiry !== null)
      when.title = new Date(view.nextExpiry).toLocaleString(translator.language);
    expiry.append(element('span', undefined, translator.t('card.status_next_expiry')), when);
    return [main, expiry];
  }

  #actions(view: StatusView): HTMLElement[] {
    if (!view.lockEntity) return [];
    const lock = element('button', 'lock');
    lock.type = 'button';
    lock.id = 'status-lock';
    lock.disabled = this.#busy;
    lock.append(
      svgIcon(mdiLockOutline),
      element('span', undefined, translator.t('card.status_lock')),
    );
    lock.addEventListener('click', () => void this.#lock(view.lockEntity!));
    const status = element('p', 'status', this.#message);
    status.setAttribute('role', 'status');
    return [lock, status];
  }

  async #lock(entityId: string): Promise<void> {
    if (!this.#hass?.callService || this.#busy) return;
    this.#busy = true;
    this.#render();
    try {
      // The button entity: anyone who sees the dashboard may lock (PLAN M11).
      await this.#hass.callService('button', 'press', { entity_id: entityId });
      this.#message = translator.t('card.status_locked');
    } catch {
      this.#message = translator.t('card.status_lock_failed');
    }
    this.#busy = false;
    this.#render();
  }
}

/** "in 5 days", "tomorrow", "2 days ago" in the dashboard's language. */
function relativeDays(at: number, language: string): string {
  const days = Math.round((at - Date.now()) / 86_400_000);
  try {
    return new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(days, 'day');
  } catch {
    return new Date(at).toLocaleDateString();
  }
}

const EDITOR_STYLE = `
  :host { display: block; }
  label { display: grid; gap: 4px; margin-bottom: 16px; color: var(--primary-text-color); }
  input, select {
    font: inherit; min-height: 40px; padding: 0 12px; border-radius: 8px;
    border: 1px solid var(--divider-color); box-sizing: border-box; width: 100%;
    background: var(--card-background-color); color: var(--primary-text-color);
  }
  p { margin: 0; color: var(--secondary-text-color); font-size: 0.9em; }
`;

/** Status card editor: a title and the vault, by its score sensor. */
export class SecureKeyPassStatusCardEditor extends HTMLElement {
  #config: StatusConfig = { type: `custom:${STATUS_TYPE}` };
  #hass: StatusHass | undefined;
  readonly #root: ShadowRoot;

  constructor() {
    super();
    this.#root = this.attachShadow({ mode: 'open' });
  }

  setConfig(config: unknown): void {
    try {
      this.#config = checkStatusConfig(config);
    } catch {
      this.#config = { type: `custom:${STATUS_TYPE}` };
    }
    this.#render();
  }

  set hass(hass: Hass) {
    const first = this.#hass === undefined;
    this.#hass = hass as StatusHass;
    if (first) {
      translator.setLanguage(hassLanguage(hass));
      this.#render();
    }
  }

  #changed(patch: Partial<StatusConfig>): void {
    const next: StatusConfig = { ...this.#config, ...patch };
    if (!next.title) delete next.title;
    if (!next.entity) delete next.entity;
    if (!next.theme) delete next.theme;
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
    const style = element('style');
    style.textContent = EDITOR_STYLE;
    const titleLabel = element('label', undefined, translator.t('card.title_label'));
    const title = element('input');
    title.name = 'title';
    title.value = this.#config.title ?? '';
    title.placeholder = translator.t('common.app_name');
    title.maxLength = 100;
    title.addEventListener('change', () => this.#changed({ title: title.value.trim() }));
    titleLabel.append(title);

    const entityLabel = element('label', undefined, translator.t('card.status_entity_label'));
    const select = element('select');
    select.name = 'entity';
    select.append(new Option(translator.t('card.status_entity_first'), ''));
    for (const entityId of this.#hass ? statusEntities(this.#hass) : []) {
      const name = this.#hass?.states?.[entityId]?.attributes?.friendly_name;
      // Text only: the name is the vault's label (I9).
      select.append(new Option(typeof name === 'string' ? name : entityId, entityId));
    }
    select.value = this.#config.entity ?? '';
    select.addEventListener('change', () => this.#changed({ entity: select.value }));
    entityLabel.append(select);
    const look = lookFields(
      this.#config,
      (patch) => this.#changed(patch as Partial<StatusConfig>),
      false,
    );
    const hint = element('p', undefined, translator.t('card.look_hint'));
    this.#root.replaceChildren(style, titleLabel, entityLabel, ...look, hint);
  }
}

if (!customElements.get(STATUS_TYPE)) customElements.define(STATUS_TYPE, SecureKeyPassStatusCard);
if (!customElements.get(STATUS_EDITOR_TYPE)) {
  customElements.define(STATUS_EDITOR_TYPE, SecureKeyPassStatusCardEditor);
}
