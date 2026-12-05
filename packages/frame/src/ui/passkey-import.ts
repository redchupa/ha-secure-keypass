/**
 * Import passkeys (KeePassXC PasskeyImporter and PasskeyImportDialog, M8):
 * KeePassXC `.passkey` files, or a zip of them as exported here. Each one
 * becomes a new entry in the chosen group (KeePassXC's "Imported Passkeys"
 * group by default); a single file may instead go onto an existing entry of
 * that group.
 *
 * Files are read inside the frame; the relying party and user name come from
 * the file and are rendered as text only (I9).
 */
import { css, html, LitElement, nothing } from 'lit';
import { mdiAccountKeyOutline, mdiImport } from '@mdi/js';
import {
  readPasskeyFiles,
  type PasskeyFile,
  type PasskeyFileRead,
  type PasskeyFileResult,
} from '@haskp/core/passkeys';
import { flattenGroups } from '@haskp/core/vault';
import type { FrameController, FrameState } from '../controller';
import { baseStyles, icon, readFile, type T } from './shared';

/** The message for a file that cannot be imported (KeePassXC's import errors). */
export function passkeyFileError(t: T, result: PasskeyFileResult): string {
  if (result.ok) return '';
  switch (result.error) {
    case 'missing_fields':
      return t('passkeys.error_missing', { fields: result.missing.join(', ') });
    case 'bad_private_key':
      return t('passkeys.error_private_key');
    default:
      return t('passkeys.error_invalid');
  }
}

export class PasskeyImportDialog extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
    reads: { state: true },
    groupId: { state: true },
    entryId: { state: true },
    result: { state: true },
    busy: { state: true },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;
  declare reads: PasskeyFileRead[];
  /** '' = the default group ("Imported Passkeys"). */
  declare groupId: string;
  /** '' = a new entry. */
  declare entryId: string;
  declare result: number | null;
  declare busy: boolean;

  constructor() {
    super();
    this.reads = [];
    this.groupId = '';
    this.entryId = '';
    this.result = null;
    this.busy = false;
  }

  static override styles = [
    baseStyles,
    css`
      dialog {
        width: min(640px, calc(100vw - 24px));
      }
      .files {
        list-style: none;
        margin: 8px 0;
        padding: 0;
        display: grid;
        gap: 6px;
        max-height: 240px;
        overflow: auto;
      }
      .files li {
        display: flex;
        gap: 8px;
        align-items: flex-start;
        overflow-wrap: anywhere;
      }
      .files .name {
        color: var(--muted);
        font-size: 0.85rem;
      }
      .files .error {
        margin: 0;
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
    const files = [...(input.files ?? [])];
    input.value = '';
    if (files.length === 0) return;
    this.busy = true;
    try {
      const picked = await Promise.all(
        files.map(async (file) => ({
          name: file.name,
          bytes: new Uint8Array(await readFile(file)),
        })),
      );
      this.reads = readPasskeyFiles(picked);
    } finally {
      this.busy = false;
    }
    this.entryId = '';
    this.result = null;
  }

  #valid(): PasskeyFile[] {
    return this.reads.flatMap((read) => (read.result.ok ? [read.result.file] : []));
  }

  #import(): void {
    const files = this.#valid();
    if (files.length === 0) return;
    const target =
      this.entryId && files.length === 1
        ? { entryId: this.entryId }
        : { groupId: this.groupId || null };
    this.result = this.controller.importPasskeyFiles(files, target).length;
    this.reads = [];
    this.entryId = '';
  }

  override render() {
    const { t, state } = this;
    const groups = state.groups
      ? flattenGroups(state.groups).filter((group) => !group.inRecycleBin)
      : [];
    const valid = this.#valid();
    // KeePassXC lists the entries of the chosen group, by title, for a single passkey.
    const entries =
      valid.length === 1 && this.groupId
        ? state.entries
            .filter((entry) => entry.groupId === this.groupId && !entry.inRecycleBin)
            .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }))
        : [];
    return html`<dialog
      id="passkey-import-dialog"
      aria-labelledby="passkey-import-title"
      @close=${() => this.dispatchEvent(new CustomEvent('closed'))}
    >
      <h2 id="passkey-import-title">${t('passkeys.import_title')}</h2>
      <p class="hint">${t('passkeys.import_intro')}</p>
      <label class="file-button">
        ${icon(mdiImport)} ${t('passkeys.choose_files')}
        <input
          type="file"
          id="passkey-import-file"
          multiple
          accept=".passkey,.zip,application/json,application/zip"
          @change=${(e: Event) => void this.#pick(e)}
        />
      </label>
      ${
        this.reads.length > 0
          ? html`<ul class="files" id="passkey-import-list" aria-label=${t('passkeys.files')}>
              ${this.reads.map(
                (read) =>
                  html`<li data-ok=${read.result.ok ? 'true' : 'false'}>
                    ${icon(mdiAccountKeyOutline)}
                    <span>
                      ${
                        read.result.ok
                          ? html`<strong>${read.result.file.relyingParty}</strong> ·
                              ${read.result.file.username}`
                          : html`<span class="error">${passkeyFileError(t, read.result)}</span>`
                      }
                      <br /><span class="name">${read.name}</span>
                    </span>
                  </li>`,
              )}
            </ul>`
          : nothing
      }
      <label class="field">
        ${t('passkeys.target_group')}
        <select
          id="passkey-import-group"
          @change=${(e: Event) => {
            this.groupId = (e.target as HTMLSelectElement).value;
            this.entryId = '';
          }}
        >
          <option value="" ?selected=${this.groupId === ''}>${t('passkeys.default_group')}</option>
          ${groups.map(
            (group) =>
              html`<option value=${group.id} ?selected=${this.groupId === group.id}>
                ${group.isRoot ? t('groups.root') : group.path.join(' / ')}
              </option>`,
          )}
        </select>
      </label>
      ${
        valid.length === 1
          ? html`<label class="field">
              ${t('passkeys.target_entry')}
              <select
                id="passkey-import-entry"
                @change=${(e: Event) => (this.entryId = (e.target as HTMLSelectElement).value)}
              >
                <option value="" ?selected=${this.entryId === ''}>
                  ${t('passkeys.new_entry')}
                </option>
                ${entries.map(
                  (entry) =>
                    html`<option value=${entry.id} ?selected=${this.entryId === entry.id}>
                      ${entry.title || entry.url || entry.id}
                    </option>`,
                )}
              </select>
              <span class="hint">${t('passkeys.target_entry_hint')}</span>
            </label>`
          : nothing
      }
      ${
        this.result !== null
          ? html`<p class="info" role="status" id="passkey-import-result">
              ${t('passkeys.imported', { count: this.result })}
            </p>`
          : nothing
      }
      <div class="actions">
        <button type="button" @click=${() => this.#close()}>${t('common.close')}</button>
        <button
          type="button"
          class="primary"
          id="run-passkey-import"
          ?disabled=${valid.length === 0 || this.busy}
          @click=${() => this.#import()}
        >
          ${icon(mdiImport)} ${t('passkeys.import_run', { count: valid.length })}
        </button>
      </div>
    </dialog>`;
  }
}

customElements.define('haskp-passkey-import', PasskeyImportDialog);
