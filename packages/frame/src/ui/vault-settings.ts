/**
 * Vault settings (KeePassXC DatabaseSettingsDialog): General, public metadata
 * on the server and statistics publishing (M6), Security (cipher, KDF,
 * format), Master key with the emergency kit, panel quick unlock with
 * passkeys (M5), the server's backup ring (list, download, restore) and
 * Maintenance (custom icons, M6). M9: Sharing; a shared vault opens with
 * sharing keys, so it has no master key, emergency kit or quick unlock of
 * its own, and only its owner changes the public details or restores.
 */
import { css, html, LitElement, nothing } from 'lit';
import {
  mdiBackupRestore,
  mdiBroom,
  mdiDelete,
  mdiDownload,
  mdiFileDownloadOutline,
  mdiFingerprint,
  mdiKeyChange,
  mdiPrinterOutline,
} from '@mdi/js';
import {
  generateKeyFile,
  vaultUrl,
  type GeneralSettings,
  type IconUsage,
  type SecurityInfo,
  type SecuritySettings,
} from '@haskp/core/vault';
import type { FrameController, FrameState } from '../controller';
import { formatSize } from './entry-editor';
import { downloadKit, kitSheet, printKit } from './kit';
import './sharing-panel';
import { baseStyles, formatDateTime, icon, readFile, tabList, tabPanel, type T } from './shared';

type Tab =
  'general' | 'public' | 'security' | 'master' | 'quick' | 'sharing' | 'backups' | 'maintenance';

const ICON_CHOICES = [
  'mdi:shield-key-outline',
  'mdi:safe-square-outline',
  'mdi:account-lock-outline',
  'mdi:home-lock',
  'mdi:briefcase-outline',
  'mdi:account-group-outline',
];

export class VaultSettingsDialog extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
    language: { attribute: false },
    tab: { state: true },
    general: { state: true },
    security: { state: true },
    message: { state: true },
    busy: { state: true },
    keyFile: { state: true },
    currentKeyFile: { state: true },
    newKeyFile: { state: true },
    label: { state: true },
    color: { state: true },
    vaultIcon: { state: true },
    publishStats: { state: true },
    passkeyLabel: { state: true },
    icons: { state: true },
    iconSelection: { state: true },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;
  declare language: string;
  declare tab: Tab;
  declare general: GeneralSettings;
  declare security: SecurityInfo;
  declare message: {
    key: string;
    tone: 'error' | 'info';
    params?: Record<string, string | number>;
  } | null;
  declare busy: boolean;
  declare currentKeyFile: { name: string; data: ArrayBuffer } | null;
  declare newKeyFile: { name: string; data: ArrayBuffer; generated: boolean } | null;
  declare label: string;
  declare color: string;
  declare vaultIcon: string;
  declare publishStats: boolean;
  declare passkeyLabel: string;
  declare icons: IconUsage[];
  declare iconSelection: Set<string>;

  constructor() {
    super();
    this.tab = 'general';
    this.message = null;
    this.busy = false;
    this.currentKeyFile = null;
    this.newKeyFile = null;
    this.label = '';
    this.color = '';
    this.vaultIcon = '';
    this.publishStats = false;
    this.passkeyLabel = '';
    this.icons = [];
    this.iconSelection = new Set();
  }

  static override styles = [
    baseStyles,
    css`
      dialog {
        width: min(680px, calc(100vw - 24px));
      }
      .inline {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .inline input[type='checkbox'] {
        width: auto;
        min-height: 0;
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
      .list {
        list-style: none;
        margin: 8px 0;
        padding: 0;
        display: grid;
        gap: 6px;
        max-height: 320px;
        overflow-y: auto;
      }
      .list li {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .list li .grow {
        flex: 1;
      }
      .info {
        color: var(--success);
      }
      .list li img.custom-icon {
        width: 24px;
        height: 24px;
        image-rendering: pixelated;
      }
      .list li input[type='checkbox'] {
        width: auto;
        min-height: 0;
      }
      .mono {
        font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
      }
      .warning-box {
        border-inline-start: 4px solid var(--warning);
        padding: 8px 12px;
        margin: 8px 0 12px;
        background: color-mix(in srgb, var(--tint-warning) 10%, transparent);
        border-radius: 4px;
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    this.general = this.controller.generalSettings();
    this.security = this.controller.securitySettings();
    const meta = this.#meta();
    this.label = meta?.label ?? '';
    this.color = meta?.color ?? '';
    this.vaultIcon = meta?.icon ?? '';
    this.publishStats = meta?.publish_stats ?? false;
  }

  override firstUpdated(): void {
    this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.showModal();
  }

  #meta() {
    return this.state.vaults.find((vault) => vault.vault_id === this.state.selectedVaultId);
  }

  #close(): void {
    this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.close();
  }

  #select(tab: Tab): void {
    this.tab = tab;
    this.message = null;
    if (tab === 'backups') void this.controller.loadBackups();
    if (tab === 'maintenance') {
      this.icons = this.controller.customIconUsage();
      this.iconSelection = new Set();
    }
    if (tab === 'quick') {
      if (!this.passkeyLabel) this.passkeyLabel = this.t('quick.default_label');
      void this.controller.loadPasskeys();
    }
  }

  // ------------------------------------------------------------- general

  #generalTab() {
    const { t } = this;
    const g = this.general;
    const set = (patch: Partial<GeneralSettings>) => (this.general = { ...this.general, ...patch });
    return html`
      <label class="field">
        ${t('vault_settings.name')}
        <input
          name="db-name"
          .value=${g.name}
          @input=${(e: Event) => set({ name: (e.target as HTMLInputElement).value })}
        />
      </label>
      <label class="field">
        ${t('vault_settings.description')}
        <textarea
          .value=${g.description}
          @input=${(e: Event) => set({ description: (e.target as HTMLTextAreaElement).value })}
        ></textarea>
      </label>
      <label class="field">
        ${t('vault_settings.default_username')}
        <input
          .value=${g.defaultUserName}
          @input=${(e: Event) => set({ defaultUserName: (e.target as HTMLInputElement).value })}
        />
      </label>
      <label class="inline">
        <input
          type="checkbox"
          name="recycle-bin"
          .checked=${g.recycleBinEnabled}
          @change=${(e: Event) => set({ recycleBinEnabled: (e.target as HTMLInputElement).checked })}
        />
        ${t('vault_settings.recycle_bin')}
      </label>
      <div class="grid2">
        <label class="field">
          ${t('vault_settings.history_items')}
          <input
            type="number"
            min="-1"
            .value=${String(g.historyMaxItems)}
            @change=${(e: Event) => set({ historyMaxItems: Number((e.target as HTMLInputElement).value) })}
          />
          <span class="hint">${t('vault_settings.unlimited_hint')}</span>
        </label>
        <label class="field">
          ${t('vault_settings.history_size')}
          <input
            type="number"
            min="-1"
            .value=${String(g.historyMaxSize < 0 ? -1 : Math.round(g.historyMaxSize / 1024 / 1024))}
            @change=${(e: Event) => {
              const mib = Number((e.target as HTMLInputElement).value);
              set({ historyMaxSize: mib < 0 ? -1 : Math.round(mib * 1024 * 1024) });
            }}
          />
          <span class="hint">MiB · ${t('vault_settings.unlimited_hint')}</span>
        </label>
      </div>
      <div class="actions">
        <button
          type="button"
          class="primary"
          id="save-general"
          @click=${() => this.controller.applyGeneralSettings(this.general)}
        >
          ${t('common.save')}
        </button>
      </div>
      ${this.#vaultLink()}
    `;
  }

  /** `haskp://vault/<id>` (M9): the URL an AutoOpen entry in another vault uses for this one. */
  #vaultLink() {
    const meta = this.#meta();
    if (!meta) return nothing;
    const { t } = this;
    return html`<label class="field">
      ${t('vault_settings.link_title')}
      <input
        id="vault-link"
        class="mono"
        readonly
        .value=${vaultUrl(meta.vault_id)}
        @focus=${(e: Event) => (e.target as HTMLInputElement).select()}
      />
      <span class="hint">${t('vault_settings.link_hint')}</span>
    </label>`;
  }

  // ------------------------------------------------------------- public

  #publicTab() {
    const { t } = this;
    return html`
      <p class="hint">${t('vault_settings.public_hint')}</p>
      <label class="field">
        ${t('create.name_label')}
        <input
          maxlength="100"
          .value=${this.label}
          @input=${(e: Event) => (this.label = (e.target as HTMLInputElement).value)}
        />
      </label>
      <div class="grid2">
        <div class="field">
          <label class="inline">
            <input
              type="checkbox"
              .checked=${Boolean(this.color)}
              @change=${(e: Event) => (this.color = (e.target as HTMLInputElement).checked ? '#03a9f4' : '')}
            />
            ${t('vault_settings.color')}
          </label>
          ${
            this.color
              ? html`<input
                  type="color"
                  aria-label=${t('vault_settings.color')}
                  .value=${this.color}
                  @input=${(e: Event) => (this.color = (e.target as HTMLInputElement).value)}
                />`
              : nothing
          }
        </div>
        <label class="field">
          ${t('vault_settings.icon')}
          <select @change=${(e: Event) => (this.vaultIcon = (e.target as HTMLSelectElement).value)}>
            <option value="" ?selected=${!this.vaultIcon}>
              ${t('vault_settings.icon_default')}
            </option>
            ${ICON_CHOICES.map((name) => html`<option value=${name} ?selected=${this.vaultIcon === name}>${name}</option>`)}
          </select>
        </label>
      </div>
      <label class="inline">
        <input
          type="checkbox"
          id="publish-stats"
          .checked=${this.publishStats}
          @change=${(e: Event) => (this.publishStats = (e.target as HTMLInputElement).checked)}
        />
        ${t('vault_settings.publish_stats')}
      </label>
      <p class="hint">${t('vault_settings.publish_stats_hint')}</p>
      <div class="actions">
        <button
          type="button"
          class="primary"
          id="save-public"
          ?disabled=${!this.label.trim()}
          @click=${() =>
            void this.controller.updateVaultMeta({
              label: this.label.trim(),
              color: this.color || null,
              icon: this.vaultIcon || null,
              publish_stats: this.publishStats,
            })}
        >
          ${t('common.save')}
        </button>
      </div>
    `;
  }

  // ------------------------------------------------------------- security

  #securityTab() {
    const { t } = this;
    const s = this.security;
    const set = (patch: Partial<SecurityInfo>) => (this.security = { ...this.security, ...patch });
    const argon = s.kdf !== 'aes-kdf';
    const legacy = s.versionMajor < 4;
    const settings = (): SecuritySettings => ({
      cipher: s.cipher,
      kdf: s.kdf,
      memoryKiB: s.memoryKiB,
      iterations: s.iterations,
      parallelism: s.parallelism,
      compression: s.compression,
    });
    return html`
      <p class="hint">
        ${t('vault_settings.format', { version: `${s.versionMajor}.${s.versionMinor}` })}
      </p>
      ${legacy ? html`<p class="hint" role="status">${t('vault_settings.legacy_hint')}</p>` : nothing}
      <div class="grid2">
        <label class="field">
          ${t('vault_settings.cipher')}
          <select
            name="cipher"
            @change=${(e: Event) => set({ cipher: (e.target as HTMLSelectElement).value as SecurityInfo['cipher'] })}
          >
            <option value="chacha20" ?selected=${s.cipher === 'chacha20'}>ChaCha20 256-bit</option>
            <option value="aes256" ?selected=${s.cipher === 'aes256'}>AES 256-bit</option>
          </select>
        </label>
        <label class="field">
          ${t('vault_settings.kdf')}
          <select
            name="kdf"
            @change=${(e: Event) => {
              const kdf = (e.target as HTMLSelectElement).value as SecurityInfo['kdf'];
              if (kdf === 'aes-kdf') set({ kdf, iterations: Math.max(s.iterations, 100_000) });
              else
                set({
                  kdf,
                  iterations: s.kdf === 'aes-kdf' ? 3 : s.iterations,
                  memoryKiB: s.memoryKiB || 65536,
                  parallelism: s.parallelism || 2,
                });
            }}
          >
            <option value="argon2id" ?selected=${s.kdf === 'argon2id'}>Argon2id</option>
            <option value="argon2d" ?selected=${s.kdf === 'argon2d'}>Argon2d</option>
            <option value="aes-kdf" ?selected=${s.kdf === 'aes-kdf'}>AES-KDF</option>
          </select>
        </label>
        <label class="field">
          ${argon ? t('vault_settings.iterations') : t('vault_settings.rounds')}
          <input
            type="number"
            min="1"
            .value=${String(s.iterations)}
            @change=${(e: Event) => set({ iterations: Number((e.target as HTMLInputElement).value) })}
          />
        </label>
        ${
          argon
            ? html`<label class="field">
                  ${t('vault_settings.memory')}
                  <input
                    type="number"
                    min="1"
                    .value=${String(Math.round(s.memoryKiB / 1024))}
                    @change=${(e: Event) => set({ memoryKiB: Number((e.target as HTMLInputElement).value) * 1024 })}
                  />
                </label>
                <label class="field">
                  ${t('vault_settings.parallelism')}
                  <input
                    type="number"
                    min="1"
                    max="16"
                    .value=${String(s.parallelism)}
                    @change=${(e: Event) => set({ parallelism: Number((e.target as HTMLInputElement).value) })}
                  />
                </label>`
            : nothing
        }
      </div>
      <label class="inline">
        <input
          type="checkbox"
          .checked=${s.compression}
          @change=${(e: Event) => set({ compression: (e.target as HTMLInputElement).checked })}
        />
        ${t('vault_settings.compression')}
      </label>
      <p class="hint">${t('vault_settings.security_hint')}</p>
      <div class="actions">
        ${
          argon
            ? html`<button
                type="button"
                class="outlined"
                ?disabled=${this.busy}
                @click=${async () => {
                  this.busy = true;
                  const kdf = await this.controller.benchmark();
                  this.busy = false;
                  set({
                    iterations: kdf.iterations,
                    memoryKiB: kdf.memoryKiB,
                    parallelism: kdf.parallelism,
                  });
                  this.message = { key: 'vault_settings.benchmarked', tone: 'info' };
                }}
              >
                ${t('vault_settings.benchmark')}
              </button>`
            : nothing
        }
        ${
          legacy
            ? html`<button
                type="button"
                class="primary"
                @click=${() => {
                  const target = {
                    ...settings(),
                    kdf: s.kdf === 'aes-kdf' ? ('argon2id' as const) : s.kdf,
                    iterations: s.kdf === 'aes-kdf' ? 3 : s.iterations,
                    memoryKiB: s.memoryKiB || 65536,
                    parallelism: s.parallelism || 2,
                  };
                  const error = this.controller.upgradeFormat(target);
                  if (error) this.message = { key: error, tone: 'error' };
                  else this.security = this.controller.securitySettings();
                }}
              >
                ${t('vault_settings.upgrade')}
              </button>`
            : nothing
        }
        <button
          type="button"
          class="primary"
          id="save-security"
          @click=${() => {
            const error = this.controller.applySecurity(settings());
            if (error) this.message = { key: error, tone: 'error' };
            else this.security = this.controller.securitySettings();
          }}
        >
          ${t('common.save')}
        </button>
      </div>
    `;
  }

  // ------------------------------------------------------------- master key

  async #pickFile(event: Event, target: 'current' | 'new'): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const data = await readFile(file);
    if (target === 'current') this.currentKeyFile = { name: file.name, data };
    else this.newKeyFile = { name: file.name, data, generated: false };
  }

  async #generateKeyFile(): Promise<void> {
    const bytes = await generateKeyFile();
    const data = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    const name = `${this.#meta()?.label ?? 'vault'}.keyx`.replace(/[\\/:*?"<>|]+/g, '_');
    this.newKeyFile = { name, data, generated: true };
    // The key file only exists here: save it before it is used.
    this.controller.saveFile(name, new Uint8Array(data));
  }

  async #changeKey(): Promise<void> {
    const form = this.renderRoot.querySelector<HTMLElement>('#master-form');
    const value = (name: string) =>
      form?.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value ?? '';
    this.busy = true;
    const error = await this.controller.changeMasterKey(
      {
        password: value('current-password'),
        ...(this.currentKeyFile ? { keyFile: this.currentKeyFile.data } : {}),
      },
      {
        password: value('new-password'),
        confirm: value('confirm-password'),
        keyFile: this.newKeyFile?.data ?? null,
      },
    );
    this.busy = false;
    if (error) {
      this.message = { key: error, tone: 'error' };
      return;
    }
    this.message = { key: 'master_key.changed', tone: 'info' };
    form?.querySelectorAll('input').forEach((input) => (input.value = ''));
    this.currentKeyFile = null;
    this.newKeyFile = null;
  }

  #kitSection() {
    const { t } = this;
    const sheet = () => kitSheet(this.controller, t, this.language);
    return html`<section id="kit-section">
      <h3>${t('kit.section_title')}</h3>
      <p class="hint">${t('kit.section_hint')}</p>
      <div class="actions">
        <button
          type="button"
          class="outlined"
          id="kit-download-settings"
          @click=${() => downloadKit(this.controller, sheet())}
        >
          ${icon(mdiFileDownloadOutline)} ${t('kit.download')}
        </button>
        <button type="button" id="kit-print-settings" @click=${() => printKit(sheet())}>
          ${icon(mdiPrinterOutline)} ${t('kit.print')}
        </button>
      </div>
    </section>`;
  }

  #masterTab() {
    const { t } = this;
    return html`${this.#kitSection()}
      <div id="master-form">
        <p class="hint">${t('master_key.hint')}</p>
        <h3>${t('master_key.current')}</h3>
        <label class="field">
          ${t('master_key.current_password')}
          <input name="current-password" type="password" autocomplete="current-password" />
        </label>
        <label class="file-button">
          ${t('master_key.current_key_file')}
          <input
            type="file"
            id="current-key-file"
            @change=${(e: Event) => void this.#pickFile(e, 'current')}
          />
        </label>
        ${this.currentKeyFile ? html`<span class="hint">${this.currentKeyFile.name}</span>` : nothing}
        <h3>${t('master_key.new')}</h3>
        <label class="field">
          ${t('master_key.new_password')}
          <input name="new-password" type="password" autocomplete="new-password" />
        </label>
        <label class="field">
          ${t('create.confirm_label')}
          <input name="confirm-password" type="password" autocomplete="new-password" />
        </label>
        <div class="actions">
          <label class="file-button">
            ${t('master_key.choose_key_file')}
            <input
              type="file"
              id="new-key-file"
              @change=${(e: Event) => void this.#pickFile(e, 'new')}
            />
          </label>
          <button type="button" class="outlined" @click=${() => void this.#generateKeyFile()}>
            ${t('master_key.generate_key_file')}
          </button>
          ${
            this.newKeyFile
              ? html`<button type="button" @click=${() => (this.newKeyFile = null)}>
                  ${t('master_key.no_key_file')}
                </button>`
              : nothing
          }
        </div>
        ${
          this.newKeyFile
            ? html`<p class="hint">
                ${t(this.newKeyFile.generated ? 'master_key.key_file_generated' : 'master_key.key_file_chosen', { name: this.newKeyFile.name })}
              </p>`
            : nothing
        }
        <p class="hint">${t('master_key.warning')}</p>
        <div class="actions">
          <button
            type="button"
            class="primary"
            id="change-master-key"
            ?disabled=${this.busy}
            @click=${() => void this.#changeKey()}
          >
            ${icon(mdiKeyChange)} ${t('master_key.change')}
          </button>
        </div>
      </div>`;
  }

  // ------------------------------------------------------------- quick unlock

  async #addPasskey(): Promise<void> {
    this.busy = true;
    this.message = null;
    const error = await this.controller.registerPasskey(this.passkeyLabel);
    this.busy = false;
    this.message = error
      ? { key: error, tone: 'error' }
      : { key: 'quick.registered', tone: 'info' };
  }

  async #removePasskey(credentialId: string, label: string): Promise<void> {
    if (!confirm(this.t('quick.remove_confirm', { label }))) return;
    const vaultId = this.state.selectedVaultId;
    if (vaultId) await this.controller.removePasskey(vaultId, credentialId);
  }

  #quickTab() {
    const { t } = this;
    const passkeys = this.controller.passkeysFor(this.state.selectedVaultId);
    return html`
      <p class="hint">${t('quick.hint')}</p>
      <p class="warning-box" role="note" id="quick-warning">${t('quick.panel_warning')}</p>
      <h3>${t('quick.list_title')}</h3>
      ${
        this.state.passkeysError
          ? html`<p class="error" role="alert">${t('quick.load_failed')}</p>`
          : this.state.passkeys === null
            ? html`<p class="hint">${t('common.loading')}</p>`
            : passkeys.length === 0
              ? html`<p class="hint" id="passkeys-empty">${t('quick.empty')}</p>`
              : html`<ul class="list" id="passkey-list">
                  ${passkeys.map(
                    (passkey) =>
                      html`<li data-credential=${passkey.credential_id}>
                        ${icon(mdiFingerprint)}
                        <span class="grow">
                          ${passkey.label}
                          <span class="hint"
                            >${t('quick.added', {
                              date: formatDateTime(Date.parse(passkey.created_at), this.language),
                            })}</span
                          >
                        </span>
                        <button
                          type="button"
                          class="icon-button remove-passkey"
                          aria-label=${t('quick.remove')}
                          title=${t('quick.remove')}
                          @click=${() =>
                            void this.#removePasskey(passkey.credential_id, passkey.label)}
                        >
                          ${icon(mdiDelete)}
                        </button>
                      </li>`,
                  )}
                </ul>`
      }
      <label class="field">
        ${t('quick.label')}
        <input
          id="passkey-label"
          maxlength="64"
          .value=${this.passkeyLabel}
          @input=${(e: Event) => (this.passkeyLabel = (e.target as HTMLInputElement).value)}
        />
      </label>
      <div class="actions">
        <button
          type="button"
          class="primary"
          id="add-passkey"
          ?disabled=${this.busy || !this.passkeyLabel.trim()}
          @click=${() => void this.#addPasskey()}
        >
          ${icon(mdiFingerprint)} ${t('quick.add')}
        </button>
      </div>
    `;
  }

  // ------------------------------------------------------------- backups

  async #restore(revision: number): Promise<void> {
    const { t } = this;
    this.busy = true;
    let sameKey: boolean | null = null;
    try {
      sameKey = await this.controller.backupUsesCurrentKey(revision);
    } catch {
      sameKey = null;
    }
    this.busy = false;
    const question =
      sameKey === false
        ? t('backups.restore_other_key', { revision })
        : t('backups.restore_confirm', { revision });
    if (!confirm(question)) return;
    this.busy = true;
    await this.controller.restoreBackup(revision);
    this.busy = false;
  }

  #backupsTab() {
    const { t } = this;
    const backups = this.state.backups;
    return html`
      <p class="hint">${t('backups.hint')}</p>
      ${
        this.state.backupsError
          ? html`<p class="error" role="alert">${t('backups.load_failed')}</p>`
          : backups === null
            ? html`<p class="hint">${t('common.loading')}</p>`
            : backups.length === 0
              ? html`<p class="hint" id="backups-empty">${t('backups.empty')}</p>`
              : html`<ul class="list" id="backup-list">
                  ${backups.map(
                    (backup) =>
                      html`<li data-revision=${backup.revision}>
                        <span class="grow">
                          ${t('backups.revision', { revision: backup.revision })}
                          <span class="hint"
                            >${formatDateTime(Date.parse(backup.created_at), this.language)} ·
                            ${formatSize(backup.size)}</span
                          >
                        </span>
                        <button
                          type="button"
                          class="icon-button"
                          aria-label=${t('backups.download')}
                          title=${t('backups.download')}
                          @click=${() => void this.controller.downloadBackup(backup.revision)}
                        >
                          ${icon(mdiDownload)}
                        </button>
                        ${
                          this.controller.ownsVault(this.state.selectedVaultId)
                            ? html`<button
                                type="button"
                                class="outlined restore"
                                ?disabled=${this.busy}
                                @click=${() => void this.#restore(backup.revision)}
                              >
                                ${icon(mdiBackupRestore)} ${t('backups.restore')}
                              </button>`
                            : nothing
                        }
                      </li>`,
                  )}
                </ul>`
      }
    `;
  }

  // ------------------------------------------------------------- maintenance

  #deleteIcons(): void {
    const ids = [...this.iconSelection];
    if (ids.length === 0) return;
    if (!confirm(this.t('maintenance.delete_confirm', { count: ids.length }))) return;
    const count = this.controller.removeCustomIcons(ids);
    this.icons = this.controller.customIconUsage();
    this.iconSelection = new Set();
    this.message = { key: 'maintenance.deleted', tone: 'info', params: { count } };
  }

  #purgeIcons(): void {
    const count = this.controller.purgeUnusedIcons();
    this.icons = this.controller.customIconUsage();
    this.iconSelection = new Set();
    this.message =
      count > 0
        ? { key: 'maintenance.deleted', tone: 'info', params: { count } }
        : { key: 'maintenance.none_unused', tone: 'info' };
  }

  #maintenanceTab() {
    const { t } = this;
    const icons = this.icons;
    const anyUnused = icons.some((usage) => usage.entries === 0 && usage.groups === 0);
    return html`
      <h3>${t('maintenance.icons')}</h3>
      <p class="hint">${t('maintenance.icons_hint')}</p>
      ${
        icons.length === 0
          ? html`<p class="hint" id="icons-empty">${t('maintenance.icons_empty')}</p>`
          : html`<ul class="list" id="icon-list">
              ${icons.map(
                (usage, index) =>
                  html`<li data-icon=${usage.id}>
                    <input
                      type="checkbox"
                      aria-label=${t('maintenance.icon_select', { number: index + 1 })}
                      .checked=${this.iconSelection.has(usage.id)}
                      @change=${(e: Event) => {
                        const next = new Set(this.iconSelection);
                        if ((e.target as HTMLInputElement).checked) next.add(usage.id);
                        else next.delete(usage.id);
                        this.iconSelection = next;
                      }}
                    />
                    ${
                      this.state.iconUrls[usage.id]
                        ? html`<img
                            class="custom-icon"
                            alt=""
                            src=${this.state.iconUrls[usage.id]!}
                          />`
                        : nothing
                    }
                    <span class="grow">
                      ${t('maintenance.icon_uses', {
                        entries: usage.entries,
                        groups: usage.groups,
                        history: usage.history,
                      })}
                    </span>
                  </li>`,
              )}
            </ul>`
      }
      <div class="actions">
        <button
          type="button"
          class="outlined"
          id="purge-icons"
          ?disabled=${!anyUnused}
          @click=${() => this.#purgeIcons()}
        >
          ${icon(mdiBroom)} ${t('maintenance.purge')}
        </button>
        <button
          type="button"
          class="outlined danger"
          id="delete-icons"
          ?disabled=${this.iconSelection.size === 0}
          @click=${() => this.#deleteIcons()}
        >
          ${icon(mdiDelete)} ${t('maintenance.delete_selected')}
        </button>
      </div>
    `;
  }

  override render() {
    const { t } = this;
    if (!this.general) return nothing;
    const vaultId = this.state.selectedVaultId;
    const shared = this.controller.isShared(vaultId);
    const owner = this.controller.ownsVault(vaultId);
    const all: [Tab, string, boolean][] = [
      ['general', t('vault_settings.tab_general'), true],
      ['public', t('vault_settings.tab_public'), owner],
      ['security', t('vault_settings.tab_security'), true],
      ['master', t('vault_settings.tab_master'), !shared],
      ['quick', t('vault_settings.tab_quick'), !shared],
      ['sharing', t('vault_settings.tab_sharing'), true],
      ['backups', t('vault_settings.tab_backups'), true],
      ['maintenance', t('vault_settings.tab_maintenance'), true],
    ];
    const tabs = all
      .filter(([, , shown]) => shown)
      .map(([tab, text]) => [tab, text] as [Tab, string]);
    // A tab that went away (the vault was just shared) falls back to General.
    const selected = tabs.some(([tab]) => tab === this.tab) ? this.tab : 'general';
    let body;
    switch (selected) {
      case 'public':
        body = this.#publicTab();
        break;
      case 'security':
        body = this.#securityTab();
        break;
      case 'master':
        body = this.#masterTab();
        break;
      case 'quick':
        body = this.#quickTab();
        break;
      case 'sharing':
        body = html`<haskp-sharing
          .controller=${this.controller}
          .state=${this.state}
          .t=${t}
        ></haskp-sharing>`;
        break;
      case 'backups':
        body = this.#backupsTab();
        break;
      case 'maintenance':
        body = this.#maintenanceTab();
        break;
      default:
        body = this.#generalTab();
    }
    return html`<dialog
      id="vault-settings"
      aria-labelledby="vault-settings-title"
      @close=${() => this.dispatchEvent(new CustomEvent('closed'))}
    >
      <h2 id="vault-settings-title">${t('vault_settings.title')}</h2>
      ${tabList({
        idPrefix: 'vs',
        labelledBy: 'vault-settings-title',
        tabs,
        selected,
        select: (tab) => this.#select(tab),
      })}
      ${tabPanel('vs', selected, body)}
      ${
        this.message
          ? html`<p class=${this.message.tone === 'error' ? 'error' : 'info'} role="status">
              ${t(this.message.key, this.message.params)}
            </p>`
          : nothing
      }
      <div class="actions">
        <button type="button" @click=${() => this.#close()}>${t('common.close')}</button>
      </div>
    </dialog>`;
  }
}

customElements.define('haskp-vault-settings', VaultSettingsDialog);
