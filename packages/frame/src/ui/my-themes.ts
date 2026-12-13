/**
 * "My themes" in the Appearance tab (M11 step 4): make a theme from any
 * colours, keep up to ten in the Home Assistant user's settings, share one
 * as a short code or a file, and add one someone shared. A theme is colours
 * and a name; every way in is checked (`@haskp/core/theme/custom`), and a
 * theme with text that would be hard to read cannot be saved or added.
 */
import { css, html, LitElement, nothing } from 'lit';
import {
  mdiContentCopy,
  mdiDelete,
  mdiFileImportOutline,
  mdiDownload,
  mdiPencil,
  mdiPlus,
} from '@mdi/js';
import type { Prefs } from '@haskp/core/frame-protocol';
import {
  checkTokens,
  fixedTheme,
  TOKEN_NAMES,
  type ContrastFailure,
  type ThemeTokens,
  type TokenName,
} from '@haskp/core/theme';
import {
  CUSTOM_NAME_MAX,
  CUSTOM_THEME_MAX,
  customRef,
  isThemeName,
  newCustomThemeId,
  parseThemeFile,
  parseThemeShareCode,
  themeShareCode,
  uniqueThemeName,
  type CustomTheme,
  type ThemeDraft,
  type ThemeImport,
} from '@haskp/core/theme/custom';
import { appearance } from '../appearance';
import type { FrameController, FrameState } from '../controller';
import { cssProps } from './css-props';
import { baseStyles, icon, readFile, type T } from './shared';

interface Editing {
  /** null = a new theme. */
  id: string | null;
  draft: ThemeDraft;
}

interface Message {
  key: string;
  params?: Record<string, string | number> | undefined;
  tone: 'info' | 'error';
}

/** The theme a new one starts from: the one in use, else Paper or Midnight. */
function startingTheme(prefs: Prefs): ThemeDraft {
  const id = appearance.themeId;
  const own = prefs.custom_themes.find((theme) => customRef(theme.id) === id);
  if (own) return { name: own.name, dark: own.dark, tokens: { ...own.tokens } };
  const fixed = fixedTheme(id) ?? fixedTheme(appearance.haDark ? 'midnight' : 'paper')!;
  return { name: '', dark: fixed.dark, tokens: { ...fixed.tokens } };
}

/** Preview colours of a theme (the same look as the gallery cards). */
export const themeSwatch = (tokens: ThemeTokens) => ({
  '--p-bg': tokens.bg,
  '--p-surface': tokens.surface,
  '--p-text': tokens.text,
  '--p-muted': tokens.muted,
  '--p-accent': tokens.accent,
  '--p-hero-from': tokens.heroFrom,
  '--p-hero-to': tokens.heroTo,
});

export class MyThemes extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
    editing: { state: true },
    importing: { state: true },
    message: { state: true },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;
  declare editing: Editing | null;
  declare importing: boolean;
  declare message: Message | null;

  constructor() {
    super();
    this.editing = null;
    this.importing = false;
    this.message = null;
  }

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
      ul {
        list-style: none;
        margin: 8px 0 0;
        padding: 0;
        display: grid;
        gap: 6px;
      }
      li {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 6px 8px;
        border: 1px solid var(--divider);
        border-radius: var(--radius-sm);
      }
      .mini {
        width: 44px;
        height: 28px;
        flex: none;
        border-radius: 6px;
        border: 1px solid var(--divider);
        background: linear-gradient(120deg, var(--p-hero-from), var(--p-hero-to));
        position: relative;
        overflow: hidden;
      }
      .mini::after {
        content: '';
        position: absolute;
        inset: 12px 6px 4px;
        border-radius: 3px;
        background: var(--p-surface);
      }
      .theme-name {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .row {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
        margin-top: 10px;
      }
      .panel {
        margin-top: 10px;
        padding: 12px;
        border: 1px solid var(--border);
        border-radius: var(--radius);
      }
      .colours {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
        gap: 8px 12px;
        margin-top: 10px;
      }
      .colours label {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 0.9rem;
      }
      .colours input[type='color'] {
        width: 40px;
        min-height: 32px;
        padding: 2px;
        flex: none;
      }
      .preview {
        margin-top: 10px;
        border-radius: var(--radius-sm);
        overflow: hidden;
        border: 1px solid var(--divider);
        background: var(--p-bg);
      }
      .preview .band {
        padding: 8px 12px;
        background: linear-gradient(120deg, var(--p-hero-from), var(--p-hero-to));
        color: var(--p-on-hero);
        font-weight: 600;
      }
      .preview .sheet {
        margin: 10px;
        padding: 10px;
        border-radius: 6px;
        background: var(--p-surface);
        display: grid;
        gap: 4px;
      }
      .preview .text {
        color: var(--p-text);
      }
      .preview .muted {
        color: var(--p-muted);
        font-size: 0.85rem;
      }
      .preview .chip {
        justify-self: start;
        padding: 2px 10px;
        border-radius: 999px;
        background: var(--p-accent);
        color: var(--p-on-accent);
        font-size: 0.85rem;
      }
      .check {
        margin: 10px 0 0;
      }
      .check.ok {
        color: var(--success);
      }
      .check.bad {
        color: var(--error);
      }
      .check ul {
        margin: 4px 0 0;
        gap: 2px;
      }
      .check li {
        border: 0;
        padding: 0;
        display: list-item;
        list-style: disc inside;
      }
      .inline {
        display: flex;
        gap: 8px;
        align-items: center;
      }
      .inline input {
        width: auto;
        min-height: 0;
      }
      .message.error {
        color: var(--error);
      }
      input[type='file'] {
        display: none;
      }
    `,
  ];

  get #themes(): CustomTheme[] {
    return this.state.prefs.custom_themes;
  }

  #say(key: string, tone: Message['tone'] = 'info', params?: Message['params']): void {
    this.message = { key, tone, params };
  }

  async #save(list: CustomTheme[], extra: Partial<Prefs> = {}): Promise<boolean> {
    return this.controller.setAppearance({ custom_themes: list, ...extra });
  }

  #startNew(): void {
    const draft = startingTheme(this.state.prefs);
    draft.name = uniqueThemeName(
      this.t('appearance.my_theme_default'),
      this.#themes.map((theme) => theme.name),
    );
    this.message = null;
    this.importing = false;
    this.editing = { id: null, draft };
  }

  #edit(theme: CustomTheme): void {
    this.message = null;
    this.importing = false;
    this.editing = {
      id: theme.id,
      draft: { name: theme.name, dark: theme.dark, tokens: { ...theme.tokens } },
    };
  }

  #setDraft(patch: Partial<ThemeDraft>): void {
    if (!this.editing) return;
    this.editing = { ...this.editing, draft: { ...this.editing.draft, ...patch } };
  }

  #setToken(token: TokenName, value: string): void {
    if (!this.editing) return;
    this.#setDraft({ tokens: { ...this.editing.draft.tokens, [token]: value.toLowerCase() } });
  }

  async #saveEditing(): Promise<void> {
    const editing = this.editing;
    if (!editing) return;
    const name = editing.draft.name.trim();
    if (!isThemeName(name) || checkTokens(editing.draft.tokens).length > 0) return;
    const others = this.#themes.filter((theme) => theme.id !== editing.id);
    const theme: CustomTheme = {
      id: editing.id ?? newCustomThemeId(this.#themes.map((x) => x.id)),
      name: uniqueThemeName(
        name,
        others.map((x) => x.name),
      ),
      dark: editing.draft.dark,
      tokens: editing.draft.tokens,
    };
    const list =
      editing.id === null
        ? [...this.#themes, theme]
        : this.#themes.map((x) => (x.id === editing.id ? theme : x));
    // A new theme is put to use at once; an edited one is already in use or not.
    const ok = await this.#save(list, editing.id === null ? { theme: customRef(theme.id) } : {});
    if (ok) {
      this.editing = null;
      this.#say('appearance.my_theme_saved', 'info', { name: theme.name });
    }
  }

  async #delete(theme: CustomTheme): Promise<void> {
    const prefs = this.state.prefs;
    const ref = customRef(theme.id);
    // Nothing may point at a theme that is gone.
    const extra: Partial<Prefs> = {};
    if (prefs.theme === ref) extra.theme = 'ha';
    if (prefs.theme_light === ref) extra.theme_light = 'paper';
    if (prefs.theme_dark === ref) extra.theme_dark = 'midnight';
    const list = this.#themes.filter((x) => x.id !== theme.id);
    if (await this.#save(list, extra)) {
      if (this.editing?.id === theme.id) this.editing = null;
      this.#say('appearance.my_theme_deleted', 'info', { name: theme.name });
    }
  }

  async #copyCode(theme: CustomTheme): Promise<void> {
    const ok = await this.controller.copyText(themeShareCode(theme), false);
    if (ok) this.#say('appearance.my_theme_code_copied', 'info', { name: theme.name });
  }

  async #add(result: ThemeImport): Promise<void> {
    if (!result.ok) {
      this.#say(
        result.reason === 'unreadable'
          ? 'appearance.my_theme_unreadable'
          : 'appearance.my_theme_invalid',
        'error',
      );
      return;
    }
    if (this.#themes.length >= CUSTOM_THEME_MAX) {
      this.#say('appearance.my_theme_limit', 'error', { max: CUSTOM_THEME_MAX });
      return;
    }
    const theme: CustomTheme = {
      id: newCustomThemeId(this.#themes.map((x) => x.id)),
      name: uniqueThemeName(
        result.theme.name,
        this.#themes.map((x) => x.name),
      ),
      dark: result.theme.dark,
      tokens: result.theme.tokens,
    };
    if (await this.#save([...this.#themes, theme])) {
      this.importing = false;
      this.#say('appearance.my_theme_added', 'info', { name: theme.name });
    }
  }

  async #addFromFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > 8 * 1024) {
      this.#say('appearance.my_theme_invalid', 'error');
      return;
    }
    const text = new TextDecoder().decode(await readFile(file));
    await this.#add(parseThemeFile(text));
  }

  #failureText(failure: ContrastFailure): string {
    const { t } = this;
    return t('appearance.my_theme_failure', {
      what: t(`appearance.token_${failure.token}`),
      where: t(`appearance.token_${failure.against}`),
      ratio: failure.ratio.toFixed(2),
      min: failure.minimum,
    });
  }

  #editor(editing: Editing) {
    const { t } = this;
    const { draft } = editing;
    const failures = checkTokens(draft.tokens);
    const nameOk = isThemeName(draft.name.trim());
    const preview = {
      ...themeSwatch(draft.tokens),
      '--p-on-hero': draft.tokens.onHero,
      '--p-on-accent': draft.tokens.onAccent,
    };
    return html`<section class="panel" id="theme-editor" aria-labelledby="theme-editor-title">
      <h3 id="theme-editor-title">
        ${editing.id === null ? t('appearance.my_theme_new') : t('appearance.my_theme_edit')}
      </h3>
      <label class="field">
        ${t('appearance.my_theme_name')}
        <input
          id="theme-name"
          maxlength=${CUSTOM_NAME_MAX}
          .value=${draft.name}
          @input=${(event: Event) =>
            this.#setDraft({ name: (event.target as HTMLInputElement).value })}
        />
      </label>
      <label class="inline">
        <input
          type="checkbox"
          id="theme-dark"
          .checked=${draft.dark}
          @change=${(event: Event) =>
            this.#setDraft({ dark: (event.target as HTMLInputElement).checked })}
        />
        ${t('appearance.my_theme_dark')}
      </label>
      <div class="preview" aria-hidden="true" ${cssProps(preview)}>
        <div class="band">${draft.name || t('appearance.my_theme_default')}</div>
        <div class="sheet">
          <span class="text">${t('appearance.my_theme_sample')}</span>
          <span class="muted">user@example.com</span>
          <span class="chip">${t('common.copy')}</span>
        </div>
      </div>
      <div class="colours">
        ${TOKEN_NAMES.map(
          (token) =>
            html`<label>
              <input
                type="color"
                data-token=${token}
                .value=${draft.tokens[token]}
                @input=${(event: Event) =>
                  this.#setToken(token, (event.target as HTMLInputElement).value)}
              />
              ${t(`appearance.token_${token}`)}
            </label>`,
        )}
      </div>
      <div class=${failures.length ? 'check bad' : 'check ok'} role="status" id="theme-check">
        ${
          failures.length === 0
            ? t('appearance.my_theme_readable')
            : html`${t('appearance.my_theme_hard_to_read')}
                <ul>
                  ${failures.slice(0, 6).map((f) => html`<li>${this.#failureText(f)}</li>`)}
                </ul>`
        }
      </div>
      <div class="row">
        <button
          type="button"
          class="primary"
          id="theme-save"
          ?disabled=${failures.length > 0 || !nameOk}
          @click=${() => void this.#saveEditing()}
        >
          ${t('common.save')}
        </button>
        <button type="button" class="outlined" @click=${() => (this.editing = null)}>
          ${t('common.cancel')}
        </button>
      </div>
    </section>`;
  }

  #importer() {
    const { t } = this;
    const code = (): string =>
      this.renderRoot.querySelector<HTMLInputElement>('#theme-code')?.value ?? '';
    return html`<section class="panel" id="theme-import" aria-labelledby="theme-import-title">
      <h3 id="theme-import-title">${t('appearance.my_theme_import')}</h3>
      <label class="field">
        ${t('appearance.my_theme_code')}
        <input id="theme-code" autocomplete="off" spellcheck="false" placeholder="HKP1-…" />
      </label>
      <div class="row">
        <button
          type="button"
          class="primary"
          id="theme-code-add"
          @click=${() => void this.#add(parseThemeShareCode(code()))}
        >
          ${icon(mdiPlus)} ${t('common.add')}
        </button>
        <button
          type="button"
          class="outlined"
          id="theme-file-choose"
          @click=${() => this.renderRoot.querySelector<HTMLInputElement>('#theme-file')?.click()}
        >
          ${icon(mdiFileImportOutline)} ${t('appearance.my_theme_choose_file')}
        </button>
        <input
          type="file"
          id="theme-file"
          accept=".json,application/json"
          @change=${(event: Event) => void this.#addFromFile(event)}
        />
        <button type="button" @click=${() => (this.importing = false)}>
          ${t('common.cancel')}
        </button>
      </div>
    </section>`;
  }

  override render() {
    const { t } = this;
    const themes = this.#themes;
    const full = themes.length >= CUSTOM_THEME_MAX;
    return html`
      <h3 id="my-themes-title">${t('appearance.my_themes')}</h3>
      <p class="hint">${t('appearance.my_themes_hint', { max: CUSTOM_THEME_MAX })}</p>
      ${
        themes.length > 0
          ? html`<ul id="my-themes" aria-labelledby="my-themes-title">
              ${themes.map(
                (theme) =>
                  html`<li data-own-theme=${theme.id}>
                    <span
                      class="mini"
                      aria-hidden="true"
                      ${cssProps(themeSwatch(theme.tokens))}
                    ></span>
                    <span class="theme-name">${theme.name}</span>
                    <button
                      type="button"
                      class="icon-button"
                      data-action="edit"
                      aria-label=${t('appearance.my_theme_edit_named', { name: theme.name })}
                      title=${t('common.edit')}
                      @click=${() => this.#edit(theme)}
                    >
                      ${icon(mdiPencil)}
                    </button>
                    <button
                      type="button"
                      class="icon-button"
                      data-action="code"
                      aria-label=${t('appearance.my_theme_copy_code_named', { name: theme.name })}
                      title=${t('appearance.my_theme_copy_code')}
                      @click=${() => void this.#copyCode(theme)}
                    >
                      ${icon(mdiContentCopy)}
                    </button>
                    <button
                      type="button"
                      class="icon-button"
                      data-action="file"
                      aria-label=${t('appearance.my_theme_file_named', { name: theme.name })}
                      title=${t('appearance.my_theme_file')}
                      @click=${() => this.controller.exportTheme(theme)}
                    >
                      ${icon(mdiDownload)}
                    </button>
                    <button
                      type="button"
                      class="icon-button danger"
                      data-action="delete"
                      aria-label=${t('appearance.my_theme_delete_named', { name: theme.name })}
                      title=${t('common.delete')}
                      @click=${() => void this.#delete(theme)}
                    >
                      ${icon(mdiDelete)}
                    </button>
                  </li>`,
              )}
            </ul>`
          : nothing
      }
      <div class="row">
        <button
          type="button"
          class="outlined"
          id="theme-new"
          ?disabled=${full}
          @click=${() => this.#startNew()}
        >
          ${icon(mdiPlus)} ${t('appearance.my_theme_new')}
        </button>
        <button
          type="button"
          class="outlined"
          id="theme-import-open"
          ?disabled=${full}
          @click=${() => {
            this.editing = null;
            this.message = null;
            this.importing = true;
          }}
        >
          ${icon(mdiFileImportOutline)} ${t('appearance.my_theme_import')}
        </button>
      </div>
      <p
        class=${this.message?.tone === 'error' ? 'hint message error' : 'hint message'}
        role="status"
        id="my-themes-message"
      >
        ${this.message ? t(this.message.key, this.message.params) : nothing}
      </p>
      ${this.editing ? this.#editor(this.editing) : nothing}
      ${this.importing ? this.#importer() : nothing}
    `;
  }
}

customElements.define('haskp-my-themes', MyThemes);
