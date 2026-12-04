/**
 * Help and upkeep on the options page (M7, PARITY rows 206, 208, 210):
 * the getting-started steps (with the two permission tiers explained),
 * troubleshooting, the settings file and secret-free diagnostics.
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import {
  mdiCheckCircle,
  mdiCircleOutline,
  mdiContentCopy,
  mdiFileExportOutline,
  mdiFileImportOutline,
} from '@mdi/js';
import { browserLabel, diagnosticsReport } from '../shared/diagnostics';
import { t, translator } from '../shared/i18n';
import { askBackground, type IntegrationInfo, type UiState } from '../shared/messages';
import type { ExtensionSettings } from '../shared/settings';
import {
  parseSettingsFile,
  settingsFile,
  SETTINGS_FILE_MAX_BYTES,
  SETTINGS_FILE_NAME,
} from '../shared/settings-file';
import { baseStyles, icon } from '../shared/ui';

type Save = (patch: Partial<ExtensionSettings>) => Promise<boolean>;

/** Which optional permissions are granted (null when the worker does not answer). */
function integrationInfo(): Promise<IntegrationInfo | null> {
  return askBackground<IntegrationInfo>({ kind: 'integration.info' }).catch(() => null);
}

const sectionStyles = css`
  section {
    border: 1px solid var(--divider);
    border-radius: var(--radius);
    padding: 16px;
    display: grid;
    gap: 12px;
  }
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
`;

// ------------------------------------------------------- getting started

export class GettingStarted extends LitElement {
  static override properties = {
    state: { attribute: false },
    signedIn: { attribute: false },
    allowed: { attribute: false },
    pages: { state: true },
  };

  declare state: UiState;
  declare signedIn: boolean;
  /** At least one address has host access. */
  declare allowed: boolean;
  /** Page integration (tier 2) is on; null = not known yet. */
  declare pages: boolean | null;

  constructor() {
    super();
    this.pages = null;
  }

  override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('state')) {
      void integrationInfo().then((info) => (this.pages = info?.pages ?? null));
    }
  }

  static override styles = [
    baseStyles,
    sectionStyles,
    css`
      summary {
        cursor: pointer;
        font-weight: 600;
        font-size: 15px;
      }
      ol {
        margin: 12px 0 0;
        padding: 0;
        list-style: none;
        display: grid;
        gap: 8px;
      }
      li {
        display: flex;
        gap: 8px;
        align-items: flex-start;
      }
      li .icon {
        color: var(--muted);
      }
      li.done .icon {
        color: var(--success);
      }
      .tiers {
        margin-top: 12px;
        display: grid;
        gap: 6px;
      }
    `,
  ];

  #steps(): [string, boolean][] {
    const { settings, status } = this.state;
    return [
      ['ext.guide.step_address', settings.servers.length > 0],
      ['ext.guide.step_allow', this.allowed],
      ['ext.guide.step_sign_in', this.signedIn],
      ['ext.guide.step_vault', this.signedIn && settings.vaultId !== null],
      ['ext.guide.step_unlock', status === 'ready'],
    ];
  }

  override render(): TemplateResult {
    const steps = this.#steps();
    const done = steps.every(([, finished]) => finished);
    return html`<section aria-labelledby="guide-heading" id="getting-started">
      <details ?open=${!done}>
        <summary id="guide-heading">${t('ext.guide.title')}</summary>
        <ol id="guide-steps">
          ${steps.map(
            ([key, finished]) =>
              html`<li class=${finished ? 'done' : ''} data-done=${finished ? 'yes' : 'no'}>
                ${icon(finished ? mdiCheckCircle : mdiCircleOutline)}
                <span
                  >${t(key)}${
                    finished
                      ? html`<span class="visually-hidden"> — ${t('ext.guide.done')}</span>`
                      : nothing
                  }</span
                >
              </li>`,
          )}
        </ol>
        <div class="tiers small">
          <p><strong>${t('ext.guide.tier1_title')}</strong> ${t('ext.guide.tier1')}</p>
          <p><strong>${t('ext.guide.tier2_title')}</strong> ${t('ext.guide.tier2')}</p>
          ${
            this.pages === null
              ? nothing
              : html`<p class="muted" id="guide-pages">
                  ${t(this.pages ? 'ext.guide.tier2_on' : 'ext.guide.tier2_off')}
                </p>`
          }
        </div>
      </details>
    </section>`;
  }
}

// -------------------------------------------------------- troubleshooting

const PROBLEMS = [
  'connect',
  'sign_in',
  'icons',
  'chrome_offers',
  'locks',
  'offline',
  'removed',
] as const;

export class Troubleshooting extends LitElement {
  static override styles = [
    baseStyles,
    sectionStyles,
    css`
      details {
        border-top: 1px solid var(--divider);
        padding-top: 8px;
      }
      summary {
        cursor: pointer;
      }
      details p {
        margin-top: 6px;
      }
    `,
  ];

  #unsubscribe: (() => void) | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    this.#unsubscribe = translator.onChange(() => this.requestUpdate());
  }

  override disconnectedCallback(): void {
    this.#unsubscribe?.();
    super.disconnectedCallback();
  }

  override render(): TemplateResult {
    return html`<section aria-labelledby="help-heading" id="troubleshooting">
      <h2 id="help-heading">${t('ext.help.title')}</h2>
      ${PROBLEMS.map(
        (problem) =>
          html`<details data-problem=${problem}>
            <summary>${t(`ext.help.${problem}_q`)}</summary>
            <p class="small">${t(`ext.help.${problem}_a`)}</p>
          </details>`,
      )}
    </section>`;
  }
}

// ---------------------------------------------------------- settings file

export class SettingsFileSection extends LitElement {
  static override properties = {
    settings: { attribute: false },
    save: { attribute: false },
    note: { state: true },
    failed: { state: true },
  };

  declare settings: ExtensionSettings;
  declare save: Save;
  declare note: string | null;
  declare failed: boolean;

  constructor() {
    super();
    this.note = null;
    this.failed = false;
  }

  static override styles = [baseStyles, sectionStyles];

  #export(): void {
    const blob = new Blob([settingsFile(this.settings)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = SETTINGS_FILE_NAME;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  async #import(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const patch =
      file.size <= SETTINGS_FILE_MAX_BYTES ? parseSettingsFile(await file.text()) : null;
    if (!patch) {
      this.failed = true;
      this.note = t('ext.options.settings_import_invalid');
      return;
    }
    const saved = await this.save(patch);
    this.failed = !saved;
    this.note = saved
      ? t('ext.options.settings_imported', { count: Object.keys(patch).length })
      : null;
  }

  override render(): TemplateResult {
    return html`<section aria-labelledby="settings-file-heading" id="settings-file">
      <h2 id="settings-file-heading">${t('ext.options.settings_file')}</h2>
      <p class="small muted">${t('ext.options.settings_file_hint')}</p>
      <div class="row">
        <button class="outlined" id="settings-export" @click=${() => this.#export()}>
          ${icon(mdiFileExportOutline)} ${t('ext.options.settings_export')}
        </button>
        <label class="file-button">
          ${icon(mdiFileImportOutline)} ${t('ext.options.settings_import')}
          <input
            type="file"
            id="settings-import"
            accept=".json,application/json"
            @change=${(event: Event) => void this.#import(event)}
          />
        </label>
      </div>
      <p
        class="small ${this.failed ? 'error' : 'muted'}"
        id="settings-file-note"
        role="status"
        aria-live="polite"
      >
        ${this.note ?? ''}
      </p>
    </section>`;
  }
}

// ------------------------------------------------------------ diagnostics

export class DiagnosticsSection extends LitElement {
  static override properties = {
    state: { attribute: false },
    signIn: { attribute: false },
    allowed: { attribute: false },
    integration: { state: true },
    copied: { state: true },
  };

  declare state: UiState;
  declare signIn: 'oauth' | 'token' | null;
  /** Addresses with host access. */
  declare allowed: number;
  declare integration: IntegrationInfo | null;
  declare copied: boolean;

  constructor() {
    super();
    this.integration = null;
    this.copied = false;
  }

  static override styles = [
    baseStyles,
    sectionStyles,
    css`
      pre {
        margin: 0;
        padding: 10px;
        border-radius: 8px;
        background: var(--surface);
        font:
          12px/1.45 ui-monospace,
          'Cascadia Mono',
          Consolas,
          monospace;
        white-space: pre-wrap;
        word-break: break-word;
        max-height: 260px;
        overflow: auto;
      }
    `,
  ];

  override willUpdate(changed: Map<string, unknown>): void {
    if (changed.has('state')) void integrationInfo().then((info) => (this.integration = info));
  }

  #text(): string {
    return diagnosticsReport({
      version: chrome.runtime.getManifest().version,
      testBuild: __HASKP_TEST_BUILD__,
      browser: browserLabel(),
      uiLanguage: translator.language,
      state: this.state,
      signIn: this.signIn,
      serversAllowed: this.allowed,
      integration: this.integration,
    });
  }

  async #copy(): Promise<void> {
    await navigator.clipboard.writeText(this.#text());
    this.copied = true;
    setTimeout(() => (this.copied = false), 2500);
  }

  override render(): TemplateResult {
    return html`<section aria-labelledby="diagnostics-heading" id="diagnostics">
      <h2 id="diagnostics-heading">${t('ext.options.diagnostics')}</h2>
      <p class="small muted">${t('ext.options.diagnostics_hint')}</p>
      <pre id="diagnostics-text" tabindex="0" aria-labelledby="diagnostics-heading">
${this.#text()}</pre>
      <div class="row">
        <button class="outlined" id="diagnostics-copy" @click=${() => void this.#copy()}>
          ${icon(mdiContentCopy)} ${t('ext.options.diagnostics_copy')}
        </button>
        <span class="small muted" role="status" aria-live="polite"
          >${this.copied ? t('ext.options.diagnostics_copied') : ''}</span
        >
      </div>
    </section>`;
  }
}

for (const [name, element] of [
  ['haskp-getting-started', GettingStarted],
  ['haskp-troubleshooting', Troubleshooting],
  ['haskp-settings-file', SettingsFileSection],
  ['haskp-diagnostics', DiagnosticsSection],
] as const) {
  if (!customElements.get(name)) customElements.define(name, element);
}
