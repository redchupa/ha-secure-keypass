/**
 * Password and passphrase generator (KeePassXC PasswordGeneratorWidget).
 * Used on its own (toolbar) and inside the entry editor ("apply").
 *
 * Settings come from and go back to the panel preferences (`prefs.generator`),
 * which are not secrets; the generated value stays in the frame.
 */
import { css, html, LitElement, nothing, type PropertyValues } from 'lit';
import { mdiCheck, mdiContentCopy, mdiDice5, mdiEye, mdiEyeOff } from '@mdi/js';
import { DEFAULT_GENERATOR_PREFS, type GeneratorPrefs } from '@haskp/core/frame-protocol';
import {
  effLargeWords,
  generatePassphrase,
  MIN_WORDLIST_SIZE,
  parseWordList,
  passphraseEntropy,
  type WordCase,
} from '@haskp/core/generator/passphrase';
import {
  generateFromSettings,
  passwordEntropy,
  qualityOf,
  validatePasswordSettings,
  type PasswordSettings,
} from '@haskp/core/generator/password';
import { cssProps } from './css-props';
import { baseStyles, icon, tabList, tabPanel, type T } from './shared';

export function toPasswordSettings(prefs: GeneratorPrefs): PasswordSettings {
  return {
    length: prefs.length,
    lower: prefs.lower,
    upper: prefs.upper,
    numbers: prefs.numbers,
    special: prefs.special,
    eascii: prefs.eascii,
    advanced: prefs.advanced,
    braces: prefs.braces,
    punctuation: prefs.punctuation,
    quotes: prefs.quotes,
    dashes: prefs.dashes,
    math: prefs.math,
    logograms: prefs.logograms,
    additional: prefs.additional,
    excluded: prefs.excluded,
    excludeLookAlike: prefs.exclude_look_alike,
    everyGroup: prefs.every_group,
  };
}

/** One value from the remembered settings (new entries, the "dice" button). */
export function generateFromPrefs(prefs: GeneratorPrefs): string {
  try {
    if (prefs.type === 'passphrase') {
      return generatePassphrase({
        wordCount: prefs.word_count,
        separator: prefs.separator,
        wordCase: prefs.word_case,
      });
    }
    return generateFromSettings(toPasswordSettings(prefs));
  } catch {
    return generateFromSettings(toPasswordSettings(DEFAULT_GENERATOR_PREFS));
  }
}

export class GeneratorPanel extends LitElement {
  static override properties = {
    t: { attribute: false },
    settings: { attribute: false },
    applyLabel: { attribute: false },
    value: { state: true },
    visible: { state: true },
    customWords: { state: true },
    error: { state: true },
  };

  declare t: T;
  declare settings: GeneratorPrefs;
  /** When set, an "apply" button sends the value to the caller. */
  declare applyLabel: string | null;
  declare value: string;
  declare visible: boolean;
  declare customWords: string[] | null;
  declare error: string | null;

  constructor() {
    super();
    this.settings = { ...DEFAULT_GENERATOR_PREFS };
    this.applyLabel = null;
    this.value = '';
    this.visible = true;
    this.customWords = null;
    this.error = null;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
      }
      .tabs {
        display: flex;
        gap: 4px;
        border-bottom: 1px solid var(--divider);
        margin-bottom: 12px;
      }
      .tabs button[aria-selected='true'] {
        border-bottom: 2px solid var(--primary);
        border-radius: 0;
      }
      .output {
        display: flex;
        gap: 4px;
        align-items: center;
      }
      .output input {
        font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
        flex: 1;
      }
      .meter {
        height: 6px;
        border-radius: 3px;
        background: var(--divider);
        overflow: hidden;
        margin-top: 6px;
      }
      .meter span {
        display: block;
        height: 100%;
      }
      .meter[data-quality='bad'] span,
      .meter[data-quality='poor'] span {
        background: var(--error);
      }
      .meter[data-quality='weak'] span {
        background: var(--warning);
      }
      .meter[data-quality='good'] span,
      .meter[data-quality='excellent'] span {
        background: var(--success);
      }
      .checks {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
        gap: 4px 12px;
        margin: 8px 0;
      }
      .checks label,
      .inline {
        display: flex;
        gap: 6px;
        align-items: center;
        font-size: 0.9rem;
      }
      .checks input,
      .inline input[type='checkbox'] {
        width: auto;
        min-height: 0;
      }
      .length {
        display: flex;
        gap: 8px;
        align-items: center;
      }
      .length input[type='range'] {
        flex: 1;
        padding: 0;
      }
      .length input[type='number'] {
        width: 80px;
      }
    `,
  ];

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('settings') || changed.has('customWords')) this.#regenerate();
  }

  #emit(settings: GeneratorPrefs): void {
    this.settings = settings;
    this.dispatchEvent(new CustomEvent('settings-changed', { detail: settings }));
  }

  #patch(patch: Partial<GeneratorPrefs>): void {
    this.#emit({ ...this.settings, ...patch });
  }

  #regenerate(): void {
    const s = this.settings;
    try {
      if (s.type === 'passphrase') {
        this.value = generatePassphrase(
          { wordCount: s.word_count, separator: s.separator, wordCase: s.word_case },
          this.customWords ?? effLargeWords(),
        );
      } else {
        this.value = generateFromSettings(toPasswordSettings(s));
      }
      this.error = null;
    } catch (caught) {
      this.value = '';
      this.error = `generator.${(caught as Error).message}`;
    }
  }

  #entropy(): number {
    const s = this.settings;
    if (s.type === 'passphrase') {
      return passphraseEntropy(s.word_count, (this.customWords ?? effLargeWords()).length);
    }
    return passwordEntropy(this.value);
  }

  async #loadWordList(event: Event): Promise<void> {
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) {
      this.customWords = null;
      return;
    }
    const words = parseWordList(await file.text());
    if (words.length < MIN_WORDLIST_SIZE) {
      this.error = 'generator.wordlist_too_small';
      this.customWords = null;
      return;
    }
    this.customWords = words;
  }

  #check(key: keyof GeneratorPrefs, label: string) {
    return html`<label>
      <input
        type="checkbox"
        .checked=${Boolean(this.settings[key])}
        @change=${(e: Event) =>
          this.#patch({ [key]: (e.target as HTMLInputElement).checked } as Partial<GeneratorPrefs>)}
      />
      ${label}
    </label>`;
  }

  #passwordOptions() {
    const { t } = this;
    const s = this.settings;
    const invalid = validatePasswordSettings(toPasswordSettings(s));
    return html`
      <div class="length">
        <label class="visually-hidden" for="gen-length">${t('generator.length')}</label>
        <span>${t('generator.length')}</span>
        <input
          type="range"
          min="4"
          max="128"
          .value=${String(s.length)}
          aria-label=${t('generator.length')}
          @input=${(e: Event) => this.#patch({ length: Number((e.target as HTMLInputElement).value) })}
        />
        <input
          id="gen-length"
          type="number"
          min="1"
          max="128"
          .value=${String(s.length)}
          @change=${(e: Event) => {
            const value = Math.min(
              128,
              Math.max(1, Number((e.target as HTMLInputElement).value) || 1),
            );
            this.#patch({ length: value });
          }}
        />
      </div>
      <div class="checks">
        ${this.#check('upper', t('generator.upper'))} ${this.#check('lower', t('generator.lower'))}
        ${this.#check('numbers', t('generator.numbers'))}
        ${s.advanced ? nothing : this.#check('special', t('generator.special'))}
        ${this.#check('eascii', t('generator.eascii'))}
      </div>
      <label class="inline">
        <input
          type="checkbox"
          .checked=${s.advanced}
          @change=${(e: Event) => this.#patch({ advanced: (e.target as HTMLInputElement).checked })}
        />
        ${t('generator.advanced')}
      </label>
      ${
        s.advanced
          ? html`<div class="checks">
                ${this.#check('braces', t('generator.braces'))}
                ${this.#check('punctuation', t('generator.punctuation'))}
                ${this.#check('quotes', t('generator.quotes'))}
                ${this.#check('dashes', t('generator.dashes'))}
                ${this.#check('math', t('generator.math'))}
                ${this.#check('logograms', t('generator.logograms'))}
              </div>
              <label class="field">
                ${t('generator.additional')}
                <input
                  .value=${s.additional}
                  maxlength="128"
                  @change=${(e: Event) => this.#patch({ additional: (e.target as HTMLInputElement).value })}
                />
              </label>
              <label class="field">
                ${t('generator.excluded')}
                <input
                  .value=${s.excluded}
                  maxlength="128"
                  @change=${(e: Event) => this.#patch({ excluded: (e.target as HTMLInputElement).value })}
                />
              </label>`
          : nothing
      }
      <div class="checks">
        ${this.#check('exclude_look_alike', t('generator.exclude_look_alike'))}
        ${this.#check('every_group', t('generator.every_group'))}
      </div>
      ${invalid ? html`<p class="error" role="alert">${t(`generator.${invalid}`)}</p>` : nothing}
    `;
  }

  #passphraseOptions() {
    const { t } = this;
    const s = this.settings;
    const cases: WordCase[] = ['lower', 'upper', 'title', 'mixed'];
    return html`
      <div class="length">
        <span>${t('generator.word_count')}</span>
        <input
          type="range"
          min="1"
          max="40"
          .value=${String(s.word_count)}
          aria-label=${t('generator.word_count')}
          @input=${(e: Event) =>
            this.#patch({ word_count: Number((e.target as HTMLInputElement).value) })}
        />
        <input
          type="number"
          min="1"
          max="40"
          aria-label=${t('generator.word_count')}
          .value=${String(s.word_count)}
          @change=${(e: Event) => {
            const value = Math.min(
              40,
              Math.max(1, Number((e.target as HTMLInputElement).value) || 1),
            );
            this.#patch({ word_count: value });
          }}
        />
      </div>
      <label class="field">
        ${t('generator.separator')}
        <input
          .value=${s.separator}
          maxlength="8"
          @change=${(e: Event) => this.#patch({ separator: (e.target as HTMLInputElement).value })}
        />
      </label>
      <label class="field">
        ${t('generator.word_case')}
        <select
          @change=${(e: Event) =>
            this.#patch({ word_case: (e.target as HTMLSelectElement).value as WordCase })}
        >
          ${cases.map(
            (c) =>
              html`<option value=${c} ?selected=${s.word_case === c}>
                ${t(`generator.case_${c}`)}
              </option>`,
          )}
        </select>
      </label>
      <label class="field">
        ${t('generator.wordlist')}
        <input
          type="file"
          accept=".txt,.wordlist,text/plain"
          @change=${(e: Event) => void this.#loadWordList(e)}
        />
        <span class="hint">
          ${
            this.customWords
              ? t('generator.wordlist_custom', { count: this.customWords.length })
              : t('generator.wordlist_default', { count: effLargeWords().length })
          }
        </span>
      </label>
    `;
  }

  override render() {
    const { t } = this;
    const s = this.settings;
    const bits = this.#entropy();
    const quality = qualityOf(bits);
    return html`
      ${tabList({
        idPrefix: 'gen',
        label: t('generator.title'),
        tabs: [
          ['password', t('generator.type_password')],
          ['passphrase', t('generator.type_passphrase')],
        ],
        selected: s.type,
        select: (type) => this.#patch({ type }),
      })}
      ${tabPanel(
        'gen',
        s.type,
        html`<div class="output">
            <input
              id="generated"
              aria-label=${t('generator.value')}
              readonly
              type=${this.visible ? 'text' : 'password'}
              .value=${this.value}
            />
            <button
              type="button"
              class="icon-button"
              aria-label=${this.visible ? t('entry.hide_password') : t('entry.show_password')}
              title=${this.visible ? t('entry.hide_password') : t('entry.show_password')}
              @click=${() => (this.visible = !this.visible)}
            >
              ${icon(this.visible ? mdiEyeOff : mdiEye)}
            </button>
            <button
              type="button"
              class="icon-button"
              id="regenerate"
              aria-label=${t('generator.regenerate')}
              title=${t('generator.regenerate')}
              @click=${() => this.#regenerate()}
            >
              ${icon(mdiDice5)}
            </button>
            <button
              type="button"
              class="icon-button"
              aria-label=${t('common.copy')}
              title=${t('common.copy')}
              ?disabled=${!this.value}
              @click=${() => this.dispatchEvent(new CustomEvent('copy', { detail: this.value }))}
            >
              ${icon(mdiContentCopy)}
            </button>
          </div>
          <div class="meter" data-quality=${quality} aria-hidden="true">
            <span ${cssProps({ width: `${Math.min(100, Math.round(bits))}%` })}></span>
          </div>
          <p class="hint" id="entropy">
            ${t('generator.entropy', { bits: Math.round(bits * 10) / 10 })} ·
            ${t(`generator.quality_${quality}`)}
          </p>
          ${this.error ? html`<p class="error" role="alert">${t(this.error)}</p>` : nothing}
          ${s.type === 'passphrase' ? this.#passphraseOptions() : this.#passwordOptions()}`,
      )}
      ${
        this.applyLabel
          ? html`<div class="actions">
              <button
                type="button"
                class="primary"
                id="apply-generated"
                ?disabled=${!this.value}
                @click=${() => this.dispatchEvent(new CustomEvent('apply', { detail: this.value }))}
              >
                ${icon(mdiCheck)} ${this.applyLabel}
              </button>
            </div>`
          : nothing
      }
    `;
  }
}

customElements.define('haskp-generator', GeneratorPanel);
