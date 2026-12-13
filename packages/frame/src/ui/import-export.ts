/**
 * Import wizard and export dialog (KeePassXC ImportWizard, CSV import widget,
 * export menu). Files are picked and written inside the frame; parsing and
 * decryption happen here, so plaintext never reaches the shell.
 */
import { css, html, LitElement, nothing } from 'lit';
import { mdiExport, mdiImport } from '@mdi/js';
import {
  CSV_FIELDS,
  decodeText,
  detectFormat,
  detectPreset,
  detectSeparator,
  guessMapping,
  importBitwarden,
  importCsv,
  ImportError,
  importKdbx,
  importOnePux,
  importProtonPass,
  importXml,
  isEncryptedBitwarden,
  parseCsv,
  type CsvField,
  type CsvMapping,
  type ImportFormat,
} from '@haskp/core/io';
import { flattenGroups, isKdbxError, ErrorCodes, type Kdbx } from '@haskp/core/vault';
import type { ExportFormat, FrameController, FrameState } from '../controller';
import { baseStyles, icon, readFile, type T } from './shared';

const ENCODINGS = ['utf-8', 'utf-16le', 'windows-1252', 'euc-kr', 'shift_jis', 'gb18030'];
const SEPARATORS: [string, string][] = [
  [',', ','],
  [';', ';'],
  ['\t', 'Tab'],
  [':', ':'],
];

export class ImportDialog extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
    file: { state: true },
    format: { state: true },
    encoding: { state: true },
    separator: { state: true },
    hasHeader: { state: true },
    mapping: { state: true },
    rows: { state: true },
    mode: { state: true },
    targetGroup: { state: true },
    error: { state: true },
    result: { state: true },
    busy: { state: true },
    keyFile: { state: true },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;
  declare file: { name: string; bytes: Uint8Array } | null;
  declare format: ImportFormat | null;
  declare encoding: string;
  declare separator: string;
  declare hasHeader: boolean;
  declare mapping: CsvMapping;
  declare rows: string[][];
  declare mode: 'group' | 'vault';
  declare targetGroup: string;
  declare error: string | null;
  declare result: { entries: number; groups: number } | null;
  declare busy: boolean;
  declare keyFile: { name: string; data: ArrayBuffer } | null;

  constructor() {
    super();
    this.file = null;
    this.format = null;
    this.encoding = 'utf-8';
    this.separator = ',';
    this.hasHeader = true;
    this.mapping = {};
    this.rows = [];
    this.mode = 'group';
    this.targetGroup = '';
    this.error = null;
    this.result = null;
    this.busy = false;
    this.keyFile = null;
  }

  static override styles = [
    baseStyles,
    css`
      dialog {
        width: min(760px, calc(100vw - 24px));
      }
      .grid2 {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 0 12px;
      }
      @media (max-width: 560px) {
        .grid2 {
          grid-template-columns: 1fr;
        }
      }
      .inline {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .inline input {
        width: auto;
        min-height: 0;
      }
      .mapping {
        display: grid;
        grid-template-columns: max-content 1fr;
        gap: 4px 12px;
        align-items: center;
      }
      .preview {
        overflow: auto;
        max-height: 200px;
        border: 1px solid var(--divider);
        border-radius: var(--radius-sm);
        margin-top: 8px;
      }
      .preview table {
        border-collapse: collapse;
        font-size: 0.8rem;
      }
      .preview td,
      .preview th {
        border-bottom: 1px solid var(--divider);
        padding: 2px 6px;
        white-space: nowrap;
        max-width: 200px;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .info {
        color: var(--success);
      }
    `,
  ];

  override firstUpdated(): void {
    this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.showModal();
  }

  #close(): void {
    this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.close();
  }

  async #pick(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (file) await this.loadFile(file);
  }

  /** A file chosen in the dialog, or dropped on the first-run guide (M11). */
  async loadFile(file: File): Promise<void> {
    const bytes = new Uint8Array(await readFile(file));
    this.file = { name: file.name, bytes };
    this.format = detectFormat(file.name, bytes);
    this.error = this.format
      ? null
      : file.name.toLowerCase().endsWith('.passkey')
        ? 'import.error_passkey_file'
        : 'import.error_unknown_format';
    this.result = null;
    this.mode = 'group';
    if (this.format === 'csv') this.#parseCsv(true);
  }

  #parseCsv(detect = false): void {
    if (!this.file) return;
    try {
      const text = decodeText(this.file.bytes, this.encoding);
      if (detect) this.separator = detectSeparator(text);
      this.rows = parseCsv(text, this.separator);
      if (detect || Object.keys(this.mapping).length === 0) {
        this.mapping = this.hasHeader && this.rows[0] ? guessMapping(this.rows[0]) : {};
      }
      this.error = null;
    } catch {
      this.rows = [];
      this.error = 'import.error_decode';
    }
  }

  #labels() {
    const { t } = this;
    return {
      favorite: t('import.tag_favorite'),
      passkey: t('import.tag_passkey'),
      archived: t('import.tag_archived'),
      unknownType: t('import.unknown_type'),
    };
  }

  /** Builds the temporary database for the chosen format. */
  async #read(): Promise<Kdbx> {
    const file = this.file!;
    const value = (name: string) =>
      this.renderRoot.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value ?? '';
    const labels = this.#labels();
    switch (this.format) {
      case 'kdbx':
        return importKdbx(
          file.bytes.slice().buffer as ArrayBuffer,
          value('kdbx-password'),
          this.keyFile?.data,
        );
      case 'csv': {
        const preset = this.rows[0] ? detectPreset(this.rows[0]) : 'custom';
        return importCsv(this.rows, this.mapping, {
          hasHeader: this.hasHeader,
          rootName: this.t('import.root_csv'),
          titleFromUrl: preset === 'firefox' || this.mapping.title === undefined,
        });
      }
      case 'bitwarden':
        return importBitwarden(new TextDecoder().decode(file.bytes), value('bitwarden-password'), {
          rootName: this.t('import.root_bitwarden'),
          favorite: labels.favorite,
          passkey: labels.passkey,
        });
      case 'onepux':
        return importOnePux(file.bytes, {
          rootName: this.t('import.root_onepux'),
          favorite: labels.favorite,
          archived: labels.archived,
        });
      case 'protonpass':
        return importProtonPass(file.bytes, {
          rootName: this.t('import.root_protonpass'),
          favorite: labels.favorite,
          unknownType: labels.unknownType,
        });
      case 'xml':
        return importXml(new TextDecoder().decode(file.bytes));
      default:
        throw new ImportError('unknown_format');
    }
  }

  async #import(): Promise<void> {
    if (!this.file || !this.format) return;
    this.busy = true;
    this.error = null;
    try {
      if (this.format === 'kdbx' && this.mode === 'vault') {
        const value = (name: string) =>
          this.renderRoot.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value ?? '';
        const error = await this.controller.uploadAsNewVault(
          value('vault-label') || this.file.name.replace(/\.kdbx$/i, ''),
          this.file.bytes.slice().buffer as ArrayBuffer,
          value('kdbx-password'),
          this.keyFile?.data,
        );
        if (error) this.error = error;
        else this.#close();
        return;
      }
      const source = await this.#read();
      const summary = this.controller.importDatabase(source, this.targetGroup || null);
      this.result = { entries: summary.entries, groups: summary.groups };
    } catch (caught) {
      if (caught instanceof ImportError) this.error = `import.error_${caught.code}`;
      else if (isKdbxError(caught, ErrorCodes.InvalidKey)) this.error = 'unlock.wrong_password';
      else if (isKdbxError(caught)) this.error = 'import.error_invalid_kdbx';
      else this.error = 'import.error_generic';
    } finally {
      this.busy = false;
    }
  }

  #csvOptions() {
    const { t } = this;
    const header = this.hasHeader ? (this.rows[0] ?? []) : [];
    const columns = Math.max(0, ...this.rows.slice(0, 20).map((row) => row.length));
    const columnName = (index: number) =>
      header[index] || t('import.column', { number: index + 1 });
    const preview = this.rows.slice(this.hasHeader ? 1 : 0, (this.hasHeader ? 1 : 0) + 5);
    const preset = this.rows[0] ? detectPreset(this.rows[0]) : 'custom';
    return html`
      <div class="grid2">
        <label class="field">
          ${t('import.encoding')}
          <select
            @change=${(e: Event) => {
              this.encoding = (e.target as HTMLSelectElement).value;
              this.#parseCsv();
            }}
          >
            ${ENCODINGS.map((name) => html`<option value=${name} ?selected=${this.encoding === name}>${name}</option>`)}
          </select>
        </label>
        <label class="field">
          ${t('import.separator')}
          <select
            @change=${(e: Event) => {
              this.separator = (e.target as HTMLSelectElement).value;
              this.mapping = {};
              this.#parseCsv();
            }}
          >
            ${SEPARATORS.map(([value, label]) => html`<option .value=${value} ?selected=${this.separator === value}>${label}</option>`)}
          </select>
        </label>
      </div>
      <label class="inline">
        <input
          type="checkbox"
          .checked=${this.hasHeader}
          @change=${(e: Event) => {
            this.hasHeader = (e.target as HTMLInputElement).checked;
            this.mapping = {};
            this.#parseCsv();
          }}
        />
        ${t('import.has_header')}
      </label>
      <p class="hint" id="csv-preset">${t(`import.preset_${preset}`)}</p>
      <h3>${t('import.mapping')}</h3>
      <div class="mapping" id="csv-mapping">
        ${CSV_FIELDS.map(
          (field: CsvField) =>
            html`<label for=${`map-${field}`}>${t(`import.field_${field}`)}</label>
              <select
                id=${`map-${field}`}
                @change=${(e: Event) => {
                  const value = (e.target as HTMLSelectElement).value;
                  const next = { ...this.mapping };
                  if (value === '') delete next[field];
                  else next[field] = Number(value);
                  this.mapping = next;
                }}
              >
                <option value="" ?selected=${this.mapping[field] === undefined}>
                  ${t('import.not_present')}
                </option>
                ${Array.from({ length: columns }, (_v, index) => html`<option value=${index} ?selected=${this.mapping[field] === index}>${columnName(index)}</option>`)}
              </select>`,
        )}
      </div>
      <div class="preview" aria-label=${t('import.preview')}>
        <table>
          <tbody>
            ${preview.map(
              (row) =>
                html`<tr>
                  ${row.map((cell) => html`<td>${cell}</td>`)}
                </tr>`,
            )}
          </tbody>
        </table>
      </div>
      <p class="hint">
        ${t('import.rows', { count: Math.max(0, this.rows.length - (this.hasHeader ? 1 : 0)) })}
      </p>
    `;
  }

  #kdbxOptions() {
    const { t } = this;
    return html`
      <label class="field">
        ${t('import.kdbx_password')}
        <input name="kdbx-password" type="password" autocomplete="off" />
      </label>
      <label class="file-button">
        ${t('unlock.key_file')}
        <input
          type="file"
          @change=${async (e: Event) => {
            const file = (e.target as HTMLInputElement).files?.[0];
            this.keyFile = file ? { name: file.name, data: await readFile(file) } : null;
          }}
        />
      </label>
      ${this.keyFile ? html`<span class="hint">${this.keyFile.name}</span>` : nothing}
      <fieldset>
        <legend>${t('import.kdbx_mode')}</legend>
        <label class="inline">
          <input
            type="radio"
            name="mode"
            .checked=${this.mode === 'group'}
            @change=${() => (this.mode = 'group')}
          />
          ${t('import.kdbx_into_group')}
        </label>
        <label class="inline">
          <input
            type="radio"
            name="mode"
            id="mode-vault"
            .checked=${this.mode === 'vault'}
            @change=${() => (this.mode = 'vault')}
          />
          ${t('import.kdbx_as_vault')}
        </label>
      </fieldset>
      ${
        this.mode === 'vault'
          ? html`<label class="field">
              ${t('create.name_label')}
              <input
                name="vault-label"
                maxlength="100"
                .value=${this.file?.name.replace(/\.kdbx$/i, '') ?? ''}
              />
              <span class="hint">${t('import.kdbx_as_vault_hint')}</span>
            </label>`
          : nothing
      }
    `;
  }

  override render() {
    const { t } = this;
    const groups = this.state.groups
      ? flattenGroups(this.state.groups).filter((g) => !g.inRecycleBin)
      : [];
    const encryptedBitwarden =
      this.format === 'bitwarden' && this.file
        ? (() => {
            try {
              return isEncryptedBitwarden(JSON.parse(new TextDecoder().decode(this.file.bytes)));
            } catch {
              return false;
            }
          })()
        : false;
    const formats: ImportFormat[] = ['kdbx', 'csv', 'bitwarden', 'onepux', 'protonpass', 'xml'];
    return html`<dialog
      id="import-dialog"
      aria-labelledby="import-dialog-title"
      @close=${() => this.dispatchEvent(new CustomEvent('closed'))}
    >
      <h2 id="import-dialog-title">${t('import.title')}</h2>
      <p class="hint">${t('import.intro')}</p>
      <label class="file-button">
        ${icon(mdiImport)} ${this.file ? this.file.name : t('import.choose_file')}
        <input type="file" id="import-file" @change=${(e: Event) => void this.#pick(e)} />
      </label>
      ${
        this.file
          ? html`<label class="field">
              ${t('import.format')}
              <select
                id="import-format"
                @change=${(e: Event) => {
                  this.format = (e.target as HTMLSelectElement).value as ImportFormat;
                  this.error = null;
                  if (this.format === 'csv') this.#parseCsv(true);
                }}
              >
                ${formats.map((format) => html`<option value=${format} ?selected=${this.format === format}>${t(`import.format_${format}`)}</option>`)}
              </select>
            </label>`
          : nothing
      }
      ${this.format === 'csv' ? this.#csvOptions() : nothing}
      ${this.format === 'kdbx' ? this.#kdbxOptions() : nothing}
      ${
        encryptedBitwarden
          ? html`<label class="field">
              ${t('import.bitwarden_password')}
              <input name="bitwarden-password" type="password" autocomplete="off" />
            </label>`
          : nothing
      }
      ${
        this.file && this.format && !(this.format === 'kdbx' && this.mode === 'vault')
          ? html`<label class="field">
              ${t('import.target_group')}
              <select
                id="import-target"
                @change=${(e: Event) => (this.targetGroup = (e.target as HTMLSelectElement).value)}
              >
                ${groups.map(
                  (group) =>
                    html`<option
                      value=${group.isRoot ? '' : group.id}
                      ?selected=${(this.targetGroup || '') === (group.isRoot ? '' : group.id)}
                    >
                      ${group.isRoot ? t('groups.root') : group.path.join(' / ')}
                    </option>`,
                )}
              </select>
              <span class="hint">${t('import.target_hint')}</span>
            </label>`
          : nothing
      }
      ${this.error ? html`<p class="error" role="alert">${t(this.error)}</p>` : nothing}
      ${
        this.result
          ? html`<p class="info" role="status" id="import-result">
              ${t('import.done', { entries: this.result.entries, groups: this.result.groups })}
            </p>`
          : nothing
      }
      <div class="actions">
        <button type="button" @click=${() => this.#close()}>${t('common.close')}</button>
        <button
          type="button"
          class="primary"
          id="run-import"
          ?disabled=${!this.file || !this.format || this.busy}
          @click=${() => void this.#import()}
        >
          ${icon(mdiImport)} ${this.busy ? t('import.importing') : t('import.run')}
        </button>
      </div>
    </dialog>`;
  }
}

export class ExportDialog extends LitElement {
  static override properties = {
    controller: { attribute: false },
    t: { attribute: false },
    format: { state: true },
    confirmed: { state: true },
    busy: { state: true },
  };

  declare controller: FrameController;
  declare t: T;
  declare format: ExportFormat;
  declare confirmed: boolean;
  declare busy: boolean;

  constructor() {
    super();
    this.format = 'kdbx';
    this.confirmed = false;
    this.busy = false;
  }

  static override styles = [
    baseStyles,
    css`
      .choice {
        display: flex;
        gap: 8px;
        align-items: flex-start;
        margin: 8px 0;
      }
      .choice input {
        width: auto;
        min-height: 0;
        margin-top: 4px;
      }
      .warning {
        color: var(--error);
      }
    `,
  ];

  override firstUpdated(): void {
    this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.showModal();
  }

  async #export(): Promise<void> {
    const { t } = this;
    this.busy = true;
    await this.controller.exportVault(this.format, {
      userName: t('entry.username_label'),
      password: t('entry.password_label'),
      url: t('entry.url_label'),
      notes: t('entry.notes_label'),
    });
    this.busy = false;
    this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.close();
  }

  override render() {
    const { t } = this;
    const plaintext = this.format !== 'kdbx';
    const formats: ExportFormat[] = ['kdbx', 'csv', 'xml', 'html'];
    return html`<dialog
      id="export-dialog"
      aria-labelledby="export-dialog-title"
      @close=${() => this.dispatchEvent(new CustomEvent('closed'))}
    >
      <h2 id="export-dialog-title">${t('export.title')}</h2>
      ${formats.map(
        (format) =>
          html`<label class="choice">
            <input
              type="radio"
              name="format"
              value=${format}
              .checked=${this.format === format}
              @change=${() => {
                this.format = format;
                this.confirmed = false;
              }}
            />
            <span
              ><strong>${t(`export.format_${format}`)}</strong><br /><span class="hint"
                >${t(`export.hint_${format}`)}</span
              ></span
            >
          </label>`,
      )}
      ${
        plaintext
          ? html`<p class="warning" role="alert">${t('export.plaintext_warning')}</p>
              <label class="choice">
                <input
                  type="checkbox"
                  id="export-confirm"
                  .checked=${this.confirmed}
                  @change=${(e: Event) => (this.confirmed = (e.target as HTMLInputElement).checked)}
                />
                <span>${t('export.plaintext_confirm')}</span>
              </label>`
          : nothing
      }
      <div class="actions">
        <button
          type="button"
          @click=${() => this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.close()}
        >
          ${t('common.cancel')}
        </button>
        <button
          type="button"
          class="primary"
          id="run-export"
          ?disabled=${this.busy || (plaintext && !this.confirmed)}
          @click=${() => void this.#export()}
        >
          ${icon(mdiExport)} ${t('export.run')}
        </button>
      </div>
    </dialog>`;
  }
}

customElements.define('haskp-import', ImportDialog);
customElements.define('haskp-export', ExportDialog);
