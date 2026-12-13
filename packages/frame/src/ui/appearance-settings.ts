/**
 * The "Appearance" tab of the panel settings (M11): a gallery of themes and
 * the look of the panel. Every choice applies at once and is saved to the
 * Home Assistant user's settings; "Undo changes" goes back to the look the
 * dialog opened with. None of this is a secret.
 */
import { css, html, LitElement, nothing } from 'lit';
import { mdiRestore, mdiUndoVariant } from '@mdi/js';
import type { Prefs } from '@haskp/core/frame-protocol';
import {
  DEFAULT_APPEARANCE,
  DENSITIES,
  FIXED_THEMES,
  FONT_SCALES,
  LIST_STYLES,
  RADII,
  type Appearance,
  type ModeThemeId,
  type ThemeId,
} from '@haskp/core/theme';
import { appearance, effectiveDensity } from '../appearance';
import type { FrameController, FrameState } from '../controller';
import { derivePalette } from '../theme';
import { cssProps } from './css-props';
import { baseStyles, icon, type T } from './shared';

type Look = Appearance & Pick<Prefs, 'compact'>;

/** The settings this tab changes, taken from the panel settings. */
export function lookOf(prefs: Prefs): Look {
  const look = {} as Record<string, unknown>;
  for (const key of [...Object.keys(DEFAULT_APPEARANCE), 'compact']) {
    look[key] = prefs[key as keyof Prefs];
  }
  return look as unknown as Look;
}

/** Colours of a theme's preview card. */
interface Swatch {
  bg: string;
  surface: string;
  text: string;
  muted: string;
  accent: string;
  heroFrom: string;
  heroTo: string;
}

function haSwatch(): Swatch {
  const ha = appearance.haTheme;
  const palette = derivePalette(ha);
  const bg = ha.vars['--primary-background-color'] ?? (ha.dark ? '#111111' : '#fafafa');
  const card = ha.vars['--card-background-color'] ?? (ha.dark ? '#1c1c1c' : '#ffffff');
  return {
    bg,
    surface: card,
    text: palette['--haskp-text']!,
    muted: palette['--haskp-muted']!,
    accent: palette['--haskp-primary-fill']!,
    heroFrom: palette['--haskp-hero-from']!,
    heroTo: palette['--haskp-hero-to']!,
  };
}

function swatchOf(id: ModeThemeId): Swatch {
  if (id === 'ha') return haSwatch();
  const tokens = FIXED_THEMES.find((theme) => theme.id === id)!.tokens;
  return { ...tokens };
}

const swatchProps = (s: Swatch, prefix = '--p') => ({
  [`${prefix}-bg`]: s.bg,
  [`${prefix}-surface`]: s.surface,
  [`${prefix}-text`]: s.text,
  [`${prefix}-muted`]: s.muted,
  [`${prefix}-accent`]: s.accent,
  [`${prefix}-hero-from`]: s.heroFrom,
  [`${prefix}-hero-to`]: s.heroTo,
});

export class AppearanceSettings extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;

  /** The look when the dialog opened ("Undo changes"). */
  #opened: Look | null = null;
  #unsubscribe: (() => void) | null = null;

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
      }
      h3 {
        margin: 16px 0 4px;
        font-size: 1rem;
      }
      .themes {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(124px, 1fr));
        gap: 10px;
        margin-top: 8px;
      }
      .theme-card {
        position: relative;
        display: grid;
        gap: 6px;
        padding: 6px;
        border-radius: var(--radius);
        border: 2px solid transparent;
        cursor: pointer;
        color: var(--text);
      }
      .theme-card:has(input:checked) {
        border-color: var(--primary);
      }
      .theme-card:has(input:focus-visible) {
        outline: 2px solid var(--primary);
        outline-offset: 2px;
      }
      .theme-card input {
        position: absolute;
        opacity: 0;
        width: 1px;
        height: 1px;
        margin: 0;
        pointer-events: none;
      }
      .name {
        font-size: 0.85rem;
        display: flex;
        justify-content: space-between;
        gap: 4px;
      }
      .mode {
        color: var(--muted);
      }
      .swatch {
        display: grid;
        grid-template-rows: 18px 1fr;
        height: 72px;
        border-radius: var(--radius-sm);
        overflow: hidden;
        background: var(--p-bg);
        border: 1px solid var(--divider);
      }
      .swatch.split {
        grid-template-rows: none;
        grid-template-columns: 1fr 1fr;
      }
      .swatch.split > .half {
        display: grid;
        grid-template-rows: 18px 1fr;
        background: var(--p-bg);
      }
      .hero {
        background: linear-gradient(120deg, var(--p-hero-from), var(--p-hero-to));
      }
      .body {
        margin: 6px;
        padding: 6px;
        border-radius: 4px;
        background: var(--p-surface);
        display: grid;
        gap: 4px;
        align-content: start;
      }
      .line {
        height: 5px;
        border-radius: 3px;
        background: var(--p-text);
        width: 80%;
      }
      .line.short {
        width: 50%;
        background: var(--p-muted);
      }
      .pill {
        height: 8px;
        width: 34%;
        border-radius: 4px;
        background: var(--p-accent);
      }
      fieldset {
        border: 0;
        padding: 0;
        margin: 14px 0 0;
      }
      legend {
        padding: 0;
        margin-bottom: 6px;
        font-weight: 600;
      }
      .segments {
        display: inline-flex;
        flex-wrap: wrap;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        overflow: hidden;
      }
      .segments label {
        position: relative;
        display: inline-flex;
        align-items: center;
        min-height: var(--haskp-control, 36px);
        padding: 0 14px;
        cursor: pointer;
      }
      .segments label + label {
        border-inline-start: 1px solid var(--border);
      }
      .segments input {
        position: absolute;
        opacity: 0;
        width: 1px;
        height: 1px;
        margin: 0;
      }
      .segments label:has(input:checked) {
        background: var(--primary-fill);
        color: var(--on-primary);
      }
      .segments label:has(input:focus-visible) {
        outline: 2px solid var(--primary);
        outline-offset: -4px;
      }
      .accent-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 10px;
      }
      .accent-row input[type='color'] {
        width: 48px;
        min-height: 36px;
        padding: 2px;
      }
      .modes {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
        gap: 0 12px;
      }
      .inline {
        display: flex;
        gap: 8px;
        align-items: center;
        margin: 14px 0 0;
      }
      .inline input {
        width: auto;
        min-height: 0;
      }
      .actions.start {
        justify-content: flex-start;
        margin-top: 16px;
        flex-wrap: wrap;
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    this.#opened ??= lookOf(this.state.prefs);
    this.#unsubscribe = appearance.onChange(() => this.requestUpdate());
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#unsubscribe?.();
  }

  #set(patch: Partial<Look>, save = true): void {
    void this.controller.setAppearance(patch, save);
  }

  #changed(): boolean {
    if (!this.#opened) return false;
    const now = lookOf(this.state.prefs);
    return JSON.stringify(now) !== JSON.stringify(this.#opened);
  }

  #themeCard(id: ThemeId, label: string, current: ThemeId) {
    const { t } = this;
    const dark = id === 'ha' ? appearance.haDark : FIXED_THEMES.find((x) => x.id === id)?.dark;
    const swatch =
      id === 'auto'
        ? html`<span class="swatch split" aria-hidden="true">
            <span class="half" ${cssProps(swatchProps(swatchOf(this.state.prefs.theme_light)))}>
              <span class="hero"></span><span class="body"><span class="line"></span></span>
            </span>
            <span class="half" ${cssProps(swatchProps(swatchOf(this.state.prefs.theme_dark)))}>
              <span class="hero"></span><span class="body"><span class="line"></span></span>
            </span>
          </span>`
        : html`<span class="swatch" aria-hidden="true" ${cssProps(swatchProps(swatchOf(id)))}>
            <span class="hero"></span>
            <span class="body">
              <span class="line"></span><span class="line short"></span><span class="pill"></span>
            </span>
          </span>`;
    const mode = id === 'auto' ? '' : dark ? t('appearance.dark') : t('appearance.light');
    return html`<label class="theme-card" data-theme-choice=${id}>
      <input
        type="radio"
        name="appearance-theme"
        value=${id}
        .checked=${id === current}
        @change=${() => this.#set({ theme: id })}
      />
      ${swatch}
      <span class="name"><span>${label}</span><span class="mode">${mode}</span></span>
    </label>`;
  }

  #segments<V extends string | number>(
    name: keyof Look,
    legend: string,
    values: readonly V[],
    label: (value: V) => string,
    current: V,
    onPick: (value: V) => void,
  ) {
    return html`<fieldset>
      <legend>${legend}</legend>
      <div class="segments">
        ${values.map(
          (value) =>
            html`<label>
              <input
                type="radio"
                name=${`appearance-${String(name)}`}
                .value=${String(value)}
                .checked=${value === current}
                @change=${() => onPick(value)}
              />${label(value)}
            </label>`,
        )}
      </div>
    </fieldset>`;
  }

  #modeSelect(name: 'theme_light' | 'theme_dark', label: string) {
    const { t } = this;
    const value = this.state.prefs[name];
    return html`<label class="field">
      ${label}
      <select
        name=${`appearance-${name}`}
        @change=${(event: Event) =>
          this.#set({ [name]: (event.target as HTMLSelectElement).value as ModeThemeId })}
      >
        <option value="ha" ?selected=${value === 'ha'}>${t('appearance.theme_ha')}</option>
        ${FIXED_THEMES.map(
          (theme) =>
            html`<option value=${theme.id} ?selected=${value === theme.id}>
              ${t(`appearance.theme_${theme.id}`)}
            </option>`,
        )}
      </select>
    </label>`;
  }

  override render() {
    const { t } = this;
    const prefs = this.state.prefs;
    const accent = prefs.accent;
    const density = effectiveDensity(prefs);
    return html`
      <h3 id="theme-title">${t('appearance.theme')}</h3>
      <p class="hint">${t('appearance.theme_hint')}</p>
      <div class="themes" role="radiogroup" aria-labelledby="theme-title">
        ${this.#themeCard('ha', t('appearance.theme_ha'), prefs.theme)}
        ${this.#themeCard('auto', t('appearance.theme_auto'), prefs.theme)}
        ${FIXED_THEMES.map((theme) =>
          this.#themeCard(theme.id, t(`appearance.theme_${theme.id}`), prefs.theme),
        )}
      </div>
      ${
        prefs.theme === 'auto'
          ? html`<div class="modes">
                ${this.#modeSelect('theme_light', t('appearance.when_light'))}
                ${this.#modeSelect('theme_dark', t('appearance.when_dark'))}
              </div>
              <p class="hint">${t('appearance.auto_hint')}</p>`
          : nothing
      }

      <fieldset>
        <legend>${t('appearance.accent')}</legend>
        <div class="accent-row">
          <input
            type="color"
            id="appearance-accent"
            aria-label=${t('appearance.accent')}
            .value=${accent || appearance.palette['--haskp-primary-fill'] || '#027eb6'}
            @input=${(event: Event) =>
              this.#set({ accent: (event.target as HTMLInputElement).value.toLowerCase() }, false)}
            @change=${(event: Event) =>
              this.#set({ accent: (event.target as HTMLInputElement).value.toLowerCase() })}
          />
          <button
            type="button"
            class="outlined"
            id="appearance-accent-reset"
            ?disabled=${!accent}
            @click=${() => this.#set({ accent: '' })}
          >
            ${t('appearance.accent_theme')}
          </button>
          ${
            appearance.accentAdjusted
              ? html`<span class="hint" id="accent-adjusted" role="status"
                  >${t('appearance.accent_adjusted')}</span
                >`
              : nothing
          }
        </div>
      </fieldset>

      ${this.#segments(
        'radius',
        t('appearance.radius'),
        RADII,
        (value) => t(`appearance.radius_${value}`),
        prefs.radius,
        (radius) => this.#set({ radius }),
      )}
      ${this.#segments(
        'density',
        t('appearance.density'),
        DENSITIES,
        (value) => t(`appearance.density_${value}`),
        density,
        (value) => this.#set({ density: value, compact: value === 'compact' }),
      )}
      ${this.#segments(
        'font_scale',
        t('appearance.font_scale'),
        FONT_SCALES,
        (value) => `${value}%`,
        prefs.font_scale,
        (font_scale) => this.#set({ font_scale }),
      )}
      ${this.#segments(
        'list_style',
        t('appearance.list_style'),
        LIST_STYLES,
        (value) => t(`appearance.list_${value}`),
        prefs.list_style,
        (list_style) => this.#set({ list_style }),
      )}
      <label class="inline">
        <input
          type="checkbox"
          id="appearance-animations"
          .checked=${prefs.animations}
          @change=${(event: Event) =>
            this.#set({ animations: (event.target as HTMLInputElement).checked })}
        />
        ${t('appearance.animations')}
      </label>

      <div class="actions start">
        <button
          type="button"
          class="outlined"
          id="appearance-undo"
          ?disabled=${!this.#changed()}
          @click=${() => this.#opened && this.#set(this.#opened)}
        >
          ${icon(mdiUndoVariant)} ${t('appearance.undo')}
        </button>
        <button
          type="button"
          id="appearance-reset"
          @click=${() => this.#set({ ...DEFAULT_APPEARANCE, compact: false })}
        >
          ${icon(mdiRestore)} ${t('appearance.reset')}
        </button>
      </div>
    `;
  }
}

customElements.define('haskp-appearance-settings', AppearanceSettings);
