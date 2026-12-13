/**
 * Entry editor (KeePassXC EditEntryWidget): Entry, Advanced (attributes,
 * attachments, colours), Browser, Icon, TOTP, Passkey, History and
 * Properties. Nothing is written until Save; the previous state then goes
 * into the entry history. The Passkey tab (M8) works on the same unsaved
 * attributes as the Advanced tab, so the two never disagree.
 *
 * Item types (M10): a card, identity or Wi-Fi network edits its typed fields
 * on the Entry tab; they are ordinary attributes (or UserName, Password and
 * URL for Wi-Fi), hidden from the Advanced tab's list while the type shows
 * them. Changing the type keeps every value; standard fields the new type
 * does not use stay visible under "Other fields" until they are cleared.
 *
 * Every vault string is rendered through Lit text or property bindings (I9).
 * Attachment previews use blob: URLs for images and plain text for text.
 */
import { css, html, LitElement, nothing, type PropertyValues } from 'lit';
import {
  mdiContentCopy,
  mdiDelete,
  mdiDice5,
  mdiDownload,
  mdiExport,
  mdiEye,
  mdiEyeOff,
  mdiImport,
  mdiPaperclip,
  mdiPlus,
  mdiQrcode,
  mdiRestore,
} from '@mdi/js';
import type { GeneratorPrefs } from '@haskp/core/frame-protocol';
import {
  credentialIdOf,
  isPasskeyAttribute,
  KPEX_PASSKEY_FLAG_BE,
  KPEX_PASSKEY_FLAG_BS,
  KPEX_PASSKEY_PRIVATE_KEY_PEM,
  KPEX_PASSKEY_RELYING_PARTY,
  KPEX_PASSKEY_USER_HANDLE,
  PASSKEY_TAG,
  passkeyAttributes,
  passkeyFileFromAttributes,
  passkeyFileName,
  passkeyFromAttributes,
  passkeyUsernameOf,
  readPasskeyFiles,
  serializePasskeyFile,
  storedPasskeyFromFile,
} from '@haskp/core/passkeys';
import { ALG_EDDSA, ALG_ES256, importCredentialKey } from '@haskp/core/passkeys/keys';
import {
  defaultTotp,
  generateTotp,
  otpauthUri,
  readTotp,
  secondsRemaining,
  totpAttributes,
  validateTotp,
  type TotpSettings,
} from '@haskp/core/totp';
import { qrMatrix, qrMatrixText, qrPath } from '@haskp/core/totp/qr';
import {
  cardBrand,
  cardDigits,
  ITEM_TYPES,
  luhnValid,
  normalizeMonth,
  normalizeYear,
  TYPE_ICONS,
  typedAttributeNames,
  typeFields,
  usesStandardField,
  wifiQrText,
  withCardExpiry,
  type EntryBrowserOptions,
  type EntryData,
  type EntryEdit,
  type HistoryItem,
  type ItemType,
  type TypedField,
} from '@haskp/core/vault';
import type { FrameController, FrameState } from '../controller';
import { siteTitle } from '@haskp/core/theme/avatar';
import { generateFromPrefs } from './generator';
import './generator';
import { iconGrid, itemIcon } from './icons';
import { defaultTitle, familyNameFirst, fieldLabel, typeLabel } from './item-types-ui';
import { passkeyFileError } from './passkey-import';
import {
  baseStyles,
  formatDateTime,
  icon,
  onEnter,
  readFile,
  svgPath,
  tabList,
  tabPanel,
  type T,
} from './shared';

type Tab =
  'entry' | 'advanced' | 'browser' | 'icon' | 'totp' | 'passkey' | 'history' | 'properties';

/** What the Passkey tab says about the stored private key. */
type KeyKind = 'ES256' | 'EdDSA' | 'RS256' | 'unreadable';

interface NewAttachment {
  name: string;
  data: ArrayBuffer;
}

interface Preview {
  name: string;
  kind: 'image' | 'text' | 'none';
  url?: string;
  text?: string;
}

const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
};
const TEXT_EXTENSIONS = new Set([
  'txt',
  'log',
  'md',
  'csv',
  'json',
  'xml',
  'ini',
  'conf',
  'pem',
  'pub',
  'key',
  'yaml',
  'yml',
]);
const MAX_TEXT_PREVIEW = 256 * 1024;

const EXPIRY_PRESETS: [string, number][] = [
  ['week', 7],
  ['weeks2', 14],
  ['month', 30],
  ['months3', 91],
  ['months6', 182],
  ['year', 365],
];

/** How each type's fields sit on the Entry tab: one row per array (M10). */
function typedRows(type: ItemType, language: string): string[][] {
  switch (type) {
    case 'card':
      return [
        ['card_cardholderName'],
        ['card_number'],
        ['card_expMonth', 'card_expYear'],
        ['card_code', 'card_pin'],
        ['card_brand'],
      ];
    case 'identity':
      return [
        ['identity_title'],
        familyNameFirst(language)
          ? ['identity_lastName', 'identity_firstName', 'identity_middleName']
          : ['identity_firstName', 'identity_middleName', 'identity_lastName'],
        ['identity_company'],
        ['identity_email', 'identity_phone'],
        ['identity_address1'],
        ['identity_address2'],
        ['identity_address3'],
        ['identity_city', 'identity_state'],
        ['identity_postalCode', 'identity_country'],
        ['identity_birthDate'],
        ['identity_ssn'],
        ['identity_passportNumber', 'identity_licenseNumber'],
      ];
    case 'wifi':
      return [['UserName'], ['Password'], ['wifi_security', 'wifi_hidden'], ['URL']];
    default:
      return [];
  }
}

const MONTHS = Array.from({ length: 12 }, (_v, i) => String(i + 1).padStart(2, '0'));
const NUMERIC_FIELDS = new Set(['card_number', 'card_code', 'card_pin']);

function extension(name: string): string {
  return name.split('.').pop()?.toLowerCase() ?? '';
}

function toLocalInput(epochMs: number | null): string {
  if (epochMs === null) return '';
  const date = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export class EntryEditor extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
    language: { attribute: false },
    entryId: { attribute: false },
    groupId: { attribute: false },
    itemType: { attribute: false },
    tab: { state: true },
    edit: { state: true },
    data: { state: true },
    removed: { state: true },
    added: { state: true },
    showPassword: { state: true },
    revealed: { state: true },
    error: { state: true },
    generatorOpen: { state: true },
    totp: { state: true },
    totpCode: { state: true },
    history: { state: true },
    viewing: { state: true },
    preview: { state: true },
    saving: { state: true },
    keyKind: { state: true },
    passkeyNotice: { state: true },
    wifiQr: { state: true },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;
  declare language: string;
  /** null = new entry. */
  declare entryId: string | null;
  declare groupId: string | null;
  /** The type of a new entry (M10); an existing one keeps its own. */
  declare itemType: ItemType;
  declare tab: Tab;
  declare edit: EntryEdit;
  declare data: EntryData | null;
  declare removed: string[];
  declare added: NewAttachment[];
  declare showPassword: boolean;
  declare revealed: Set<string>;
  declare error: string | null;
  declare generatorOpen: boolean;
  declare totp: TotpSettings;
  declare totpCode: string;
  declare history: HistoryItem[];
  declare viewing: { index: number; data: EntryData } | null;
  declare preview: Preview | null;
  declare saving: boolean;
  /** null while the key is read, or when there is none. */
  declare keyKind: KeyKind | null;
  declare passkeyNotice: { text: string; tone: 'info' | 'error' } | null;
  /** The Wi-Fi QR code is shown (after a click). */
  declare wifiQr: boolean;
  /** What a new login starts with: kept for switching back to a login. */
  #autoUserName = '';
  #autoPassword = '';
  #totpTimer: ReturnType<typeof setInterval> | undefined;
  #previewUrl: string | undefined;
  /** The private key `keyKind` describes. */
  #keyPem: string | undefined;

  constructor() {
    super();
    this.entryId = null;
    this.groupId = null;
    this.itemType = 'login';
    this.tab = 'entry';
    this.removed = [];
    this.added = [];
    this.showPassword = false;
    this.revealed = new Set();
    this.error = null;
    this.generatorOpen = false;
    this.totp = defaultTotp();
    this.totpCode = '';
    this.history = [];
    this.viewing = null;
    this.preview = null;
    this.saving = false;
    this.data = null;
    this.keyKind = null;
    this.passkeyNotice = null;
    this.wifiQr = false;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        display: contents;
      }
      dialog {
        width: min(760px, calc(100vw - 24px));
      }
      .tabs {
        display: flex;
        flex-wrap: wrap;
        gap: 2px;
        border-bottom: 1px solid var(--divider);
        margin: 8px 0 4px;
      }
      .tabs button[aria-selected='true'] {
        border-bottom: 2px solid var(--primary);
        border-radius: 0;
        color: var(--text);
      }
      .grid2 {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 0 12px;
      }
      .grid3 {
        display: grid;
        grid-template-columns: 1fr 1fr 1fr;
        gap: 0 12px;
      }
      @media (max-width: 560px) {
        .grid2,
        .grid3 {
          grid-template-columns: 1fr;
        }
      }
      .warning {
        color: var(--warning);
      }
      fieldset.other-fields {
        border: 1px solid var(--divider);
        border-radius: var(--radius-sm);
        margin: 12px 0 0;
        padding: 4px 12px 8px;
      }
      fieldset.other-fields legend {
        color: var(--muted);
        padding: 0 4px;
      }
      .list {
        list-style: none;
        margin: 8px 0;
        padding: 0;
        display: grid;
        gap: 6px;
      }
      .list li {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .list li > .grow {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .attr input[name='attr-name'] {
        flex: 0 1 30%;
      }
      .attr input[name='attr-value'],
      .attr textarea {
        flex: 1;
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
      .presets {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .presets button {
        min-height: 28px;
        padding: 0 8px;
        font-size: 0.85rem;
      }
      .icon-grid {
        display: grid;
        grid-template-columns: repeat(auto-fill, 40px);
        gap: 4px;
        margin: 8px 0;
      }
      .icon-choice[aria-selected='true'] {
        outline: 2px solid var(--primary);
        color: var(--primary);
      }
      .custom-icon {
        width: 20px;
        height: 20px;
        object-fit: contain;
      }
      .code {
        font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
        font-size: 1.8rem;
        letter-spacing: 0.15em;
      }
      .qr {
        width: 180px;
        height: 180px;
        background: #ffffff;
        padding: 8px;
        border-radius: var(--radius-sm);
      }
      .qr path {
        fill: #000000;
      }
      .preview img {
        max-width: 100%;
        max-height: 320px;
      }
      .preview pre {
        max-height: 320px;
        overflow: auto;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        background: var(--bg);
        padding: 8px;
        border-radius: var(--radius-sm);
      }
      dl.props {
        display: grid;
        grid-template-columns: max-content 1fr;
        gap: 4px 12px;
      }
      dl.props dt {
        color: var(--muted);
      }
      dl.props dd {
        margin: 0;
        overflow-wrap: anywhere;
      }
      .mono {
        font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
      }
      .swatch {
        width: 48px;
        padding: 2px;
      }
      .actions.start {
        justify-content: flex-start;
        margin-top: 8px;
      }
      .info {
        color: var(--success);
      }
    `,
  ];

  // ----------------------------------------------------------- lifecycle

  override connectedCallback(): void {
    super.connectedCallback();
    this.#load();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    clearInterval(this.#totpTimer);
    this.#clearPreview();
  }

  override firstUpdated(): void {
    this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.showModal();
    this.renderRoot.querySelector<HTMLInputElement>('input[name="title"]')?.focus();
  }

  override updated(changed: PropertyValues<this>): void {
    if (changed.has('tab') && this.tab === 'totp') void this.#tickTotp();
    if (this.tab === 'passkey') this.#readKeyKind();
  }

  #load(): void {
    const prefs = this.state.prefs;
    if (this.entryId) {
      const data = this.controller.readEntry(this.entryId);
      this.data = data;
      if (data) {
        const { attachments: _a, ...rest } = data;
        this.edit = {
          title: rest.title,
          userName: rest.userName,
          password: rest.password,
          url: rest.url,
          notes: rest.notes,
          tags: [...rest.tags],
          expires: rest.expires,
          expiryTime: rest.expiryTime,
          icon: rest.icon,
          customIconId: rest.customIconId,
          fgColor: rest.fgColor,
          bgColor: rest.bgColor,
          attributes: rest.attributes.map((attribute) => ({ ...attribute })),
          ...(rest.browser ? { browser: { ...rest.browser } } : {}),
          excludeFromReports: rest.excludeFromReports ?? false,
          type: rest.type ?? 'login',
        };
        this.history = this.controller.history(this.entryId);
      }
    }
    if (!this.entryId || !this.data) {
      const type = ITEM_TYPES.includes(this.itemType) ? this.itemType : 'login';
      this.#autoUserName = this.#defaultUserName();
      this.#autoPassword = prefs.autogenerate_password ? generateFromPrefs(prefs.generator) : '';
      this.edit = {
        title: '',
        userName: type === 'login' ? this.#autoUserName : '',
        password: type === 'login' ? this.#autoPassword : '',
        url: '',
        notes: '',
        tags: [],
        expires: false,
        expiryTime: null,
        icon: TYPE_ICONS[type],
        customIconId: null,
        fgColor: '',
        bgColor: '',
        attributes: [],
        type,
      };
    }
    this.#syncTotpFromAttributes();
    this.#totpTimer = setInterval(() => void this.#tickTotp(), 1000);
  }

  #defaultUserName(): string {
    try {
      return this.controller.generalSettings().defaultUserName;
    } catch {
      return '';
    }
  }

  #close(): void {
    this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.close();
  }

  #patch(patch: Partial<EntryEdit>): void {
    this.edit = { ...this.edit, ...patch };
    this.error = null;
  }

  // ----------------------------------------------------------- item types (M10)

  #type(): ItemType {
    return this.edit.type ?? 'login';
  }

  /** A standard field's or attribute's current, unsaved value. */
  #value(name: string): string {
    switch (name) {
      case 'UserName':
        return this.edit.userName;
      case 'Password':
        return this.edit.password;
      case 'URL':
        return this.edit.url;
      default:
        return this.#attribute(name) ?? '';
    }
  }

  /**
   * Sets a typed field: a standard field, or an attribute that is added,
   * changed, or removed when emptied. Concealed fields are stored protected.
   * A card's expiry month and year set the item's expiry (end of the month).
   */
  #setTyped(field: TypedField, value: string): void {
    if (field.name === 'UserName') return this.#patch({ userName: value });
    if (field.name === 'Password') return this.#patch({ password: value });
    if (field.name === 'URL') return this.#patch({ url: value });
    const current = this.edit.attributes;
    const index = current.findIndex((attribute) => attribute.name === field.name);
    const attributes =
      value === ''
        ? current.filter((_attribute, i) => i !== index)
        : index >= 0
          ? current.map((attribute, i) =>
              i === index
                ? { ...attribute, value, protected: attribute.protected || Boolean(field.protect) }
                : attribute,
            )
          : [...current, { name: field.name, value, protected: Boolean(field.protect) }];
    let edit: EntryEdit = { ...this.edit, attributes };
    if (field.name === 'card_expMonth' || field.name === 'card_expYear')
      edit = withCardExpiry(edit);
    this.edit = edit;
    this.error = null;
  }

  /**
   * Changes the item type. Every value stays; an icon still on the old type's
   * default follows the new type, and a new item keeps the generated password
   * and default username only while it is a login.
   */
  #setType(type: ItemType): void {
    const previous = this.#type();
    if (type === previous) return;
    const patch: Partial<EntryEdit> = { type };
    if (!this.edit.customIconId && this.edit.icon === TYPE_ICONS[previous]) {
      patch.icon = TYPE_ICONS[type];
    }
    if (!this.entryId) {
      if (type === 'login') {
        if (!this.edit.password) patch.password = this.#autoPassword;
        if (!this.edit.userName) patch.userName = this.#autoUserName;
      } else {
        if (this.edit.password === this.#autoPassword) patch.password = '';
        if (this.edit.userName === this.#autoUserName) patch.userName = '';
      }
    }
    this.wifiQr = false;
    this.#patch(patch);
  }

  // ----------------------------------------------------------- saving

  readonly #save = async (): Promise<void> => {
    const type = this.#type();
    if (type !== 'login' && !this.edit.title.trim()) {
      this.edit = { ...this.edit, title: defaultTitle(this.t, type, (name) => this.#value(name)) };
    }
    const error = this.controller.validateEdit(this.edit);
    if (error) {
      this.error = error;
      this.tab =
        error.startsWith('entry.attribute') || error === 'entry.invalid_color'
          ? 'advanced'
          : 'entry';
      return;
    }
    this.saving = true;
    const id = await this.controller.saveFullEntry(this.entryId, this.groupId, this.edit, {
      remove: this.removed,
      add: this.added,
    });
    this.saving = false;
    if (!id) {
      this.error = 'errors.generic';
      return;
    }
    this.dispatchEvent(new CustomEvent('saved', { detail: id }));
    this.#close();
  };

  // ----------------------------------------------------------- attributes

  #setAttribute(
    index: number,
    patch: Partial<{ name: string; value: string; protected: boolean }>,
  ): void {
    const attributes = this.edit.attributes.map((attribute, i) =>
      i === index ? { ...attribute, ...patch } : attribute,
    );
    this.#patch({ attributes });
    if (patch.name !== undefined || patch.value !== undefined) this.#syncTotpFromAttributes();
  }

  #addAttribute(): void {
    let n = 1;
    const names = new Set(this.edit.attributes.map((a) => a.name));
    while (names.has(`${this.t('entry.attribute_default')} ${n}`)) n++;
    this.#patch({
      attributes: [
        ...this.edit.attributes,
        { name: `${this.t('entry.attribute_default')} ${n}`, value: '', protected: false },
      ],
    });
  }

  #removeAttribute(index: number): void {
    this.#patch({ attributes: this.edit.attributes.filter((_a, i) => i !== index) });
    this.#syncTotpFromAttributes();
  }

  // ------------------------------------------------- browser integration

  #browserOptions(): EntryBrowserOptions {
    return (
      this.edit.browser ?? {
        hide: false,
        skipAutoSubmit: false,
        onlyHttpAuth: false,
        notHttpAuth: false,
      }
    );
  }

  /** Additional URLs are KP2A_URL, KP2A_URL_1, … attributes (KeePassXC, Keepass2Android). */
  #addUrl(): void {
    const names = new Set(this.edit.attributes.map((a) => a.name));
    let name = 'KP2A_URL';
    for (let n = 1; names.has(name); n++) name = `KP2A_URL_${n}`;
    this.#patch({
      attributes: [...this.edit.attributes, { name, value: '', protected: false }],
    });
  }

  #setUrl(name: string, value: string): void {
    this.#patch({
      attributes: this.edit.attributes.map((a) => (a.name === name ? { ...a, value } : a)),
    });
  }

  #removeUrl(name: string): void {
    this.#patch({ attributes: this.edit.attributes.filter((a) => a.name !== name) });
  }

  #browserTab() {
    const { t, edit } = this;
    const options = this.#browserOptions();
    const option = (key: keyof EntryBrowserOptions, label: string) =>
      html`<label class="inline">
        <input
          type="checkbox"
          name=${`browser-${key}`}
          .checked=${options[key]}
          @change=${(e: Event) =>
            this.#patch({
              browser: { ...options, [key]: (e.target as HTMLInputElement).checked },
            })}
        />
        ${label}
      </label>`;
    const urls = edit.attributes.filter((a) => a.name.startsWith('KP2A_URL'));
    return html`
      <p class="hint">${t('entry.browser_hint')}</p>
      ${option('hide', t('entry.browser_hide'))}
      ${option('skipAutoSubmit', t('entry.browser_skip_submit'))}
      ${option('onlyHttpAuth', t('entry.browser_only_http'))}
      ${option('notHttpAuth', t('entry.browser_not_http'))}
      <h3>${t('entry.browser_urls')}</h3>
      <p class="hint">${t('entry.browser_urls_hint')}</p>
      <ul class="list" id="browser-urls">
        ${urls.map(
          (attribute) =>
            html`<li class="attr">
              <input
                name="browser-url"
                aria-label=${t('entry.browser_urls')}
                placeholder="https://*.example.com"
                .value=${attribute.value}
                @input=${(e: Event) =>
                  this.#setUrl(attribute.name, (e.target as HTMLInputElement).value)}
              />
              <button
                type="button"
                class="icon-button"
                aria-label=${t('entry.browser_url_remove')}
                @click=${() => this.#removeUrl(attribute.name)}
              >
                ${icon(mdiDelete)}
              </button>
            </li>`,
        )}
      </ul>
      <div>
        <button type="button" class="outlined" id="add-url" @click=${() => this.#addUrl()}>
          ${t('entry.browser_url_add')}
        </button>
      </div>
    `;
  }

  // ----------------------------------------------------------- attachments

  async #addFiles(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    const added = [...this.added];
    for (const file of files) added.push({ name: file.name, data: await readFile(file) });
    this.added = added;
    input.value = '';
  }

  #attachmentBytes(name: string): Uint8Array | null {
    const pending = this.added.find((file) => file.name === name);
    if (pending) return new Uint8Array(pending.data);
    return this.entryId ? this.controller.attachment(this.entryId, name) : null;
  }

  #clearPreview(): void {
    if (this.#previewUrl) URL.revokeObjectURL(this.#previewUrl);
    this.#previewUrl = undefined;
    this.preview = null;
  }

  #showPreview(name: string): void {
    this.#clearPreview();
    const bytes = this.#attachmentBytes(name);
    if (!bytes) return;
    const ext = extension(name);
    const type = IMAGE_TYPES[ext];
    if (type) {
      this.#previewUrl = URL.createObjectURL(
        new Blob([bytes as Uint8Array<ArrayBuffer>], { type }),
      );
      this.preview = { name, kind: 'image', url: this.#previewUrl };
    } else if (TEXT_EXTENSIONS.has(ext) && bytes.length <= MAX_TEXT_PREVIEW) {
      this.preview = { name, kind: 'text', text: new TextDecoder().decode(bytes) };
    } else {
      this.preview = { name, kind: 'none' };
    }
  }

  #saveAttachment(name: string): void {
    const bytes = this.#attachmentBytes(name);
    if (bytes) this.controller.saveFile(name, bytes);
  }

  // ----------------------------------------------------------- icon

  async #uploadIcon(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const png = await toPngIcon(file);
      const id = this.controller.addCustomIcon(png);
      this.#patch({ customIconId: id });
    } catch {
      this.error = 'entry.icon_unreadable';
    }
  }

  // ----------------------------------------------------------- TOTP

  #syncTotpFromAttributes(): void {
    const settings = readTotp((name) => this.edit.attributes.find((a) => a.name === name)?.value);
    this.totp = settings ?? defaultTotp();
  }

  #hasTotp(): boolean {
    return readTotp((name) => this.edit.attributes.find((a) => a.name === name)?.value) !== null;
  }

  async #tickTotp(): Promise<void> {
    if (this.tab !== 'totp' || !this.#hasTotp() || validateTotp(this.totp)) {
      this.totpCode = '';
      return;
    }
    try {
      this.totpCode = await generateTotp(this.totp);
    } catch {
      this.totpCode = '';
    }
  }

  #applyTotp(settings: TotpSettings | null): void {
    if (settings) {
      const error = validateTotp(settings);
      if (error) {
        this.error = `entry.${error}`;
        return;
      }
    }
    const change = totpAttributes(settings, this.edit.title, this.edit.userName);
    const kept = this.edit.attributes.filter((a) => !change.remove.includes(a.name));
    this.#patch({ attributes: [...kept, ...change.set] });
    this.#syncTotpFromAttributes();
    void this.#tickTotp();
  }

  // ----------------------------------------------------------- passkey (M8)

  #attribute(name: string): string | undefined {
    return this.edit.attributes.find((attribute) => attribute.name === name)?.value;
  }

  #hasPasskey(): boolean {
    return this.edit.attributes.some((attribute) => isPasskeyAttribute(attribute.name));
  }

  /** Which algorithm the stored key is for (read again when it changes). */
  #readKeyKind(): void {
    const pem = this.#attribute(KPEX_PASSKEY_PRIVATE_KEY_PEM) ?? '';
    if (pem === this.#keyPem) return;
    this.#keyPem = pem;
    this.keyKind = null;
    if (!pem) return;
    void importCredentialKey(pem).then(
      ({ alg }) => {
        if (this.#keyPem !== pem) return;
        this.keyKind = alg === ALG_ES256 ? 'ES256' : alg === ALG_EDDSA ? 'EdDSA' : 'RS256';
      },
      () => {
        if (this.#keyPem === pem) this.keyKind = 'unreadable';
      },
    );
  }

  /** Puts a `.passkey` file on this entry (BrowserService::addPasskeyToEntry), unsaved. */
  async #importPasskey(event: Event): Promise<void> {
    const { t } = this;
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const reads = readPasskeyFiles([
      { name: file.name, bytes: new Uint8Array(await readFile(file)) },
    ]);
    const result = reads.length === 1 ? reads[0]!.result : null;
    if (!result || !result.ok) {
      this.passkeyNotice = {
        text: result ? passkeyFileError(t, result) : t('passkeys.error_one_file'),
        tone: 'error',
      };
      return;
    }
    if (
      this.#hasPasskey() &&
      !confirm(
        t('passkeys.replace_confirm', {
          title: this.edit.title,
          username: passkeyUsernameOf((name) => this.#attribute(name)),
        }),
      )
    ) {
      return;
    }
    this.#patch({
      attributes: [
        ...this.edit.attributes.filter((attribute) => !isPasskeyAttribute(attribute.name)),
        ...passkeyAttributes(storedPasskeyFromFile(result.file)),
      ],
      tags: this.edit.tags.includes(PASSKEY_TAG)
        ? this.edit.tags
        : [...this.edit.tags, PASSKEY_TAG],
    });
    this.passkeyNotice = { text: t('passkeys.imported_entry'), tone: 'info' };
  }

  /** Entry::removePasskey on the unsaved entry: the attributes and the tag. */
  #removePasskey(): void {
    const { t } = this;
    if (!confirm(t('passkeys.remove_confirm'))) return;
    // A Bitwarden import here tagged passkeys in the language of the moment.
    const tags = new Set([PASSKEY_TAG, t('import.tag_passkey')]);
    this.#patch({
      attributes: this.edit.attributes.filter((attribute) => !isPasskeyAttribute(attribute.name)),
      tags: this.edit.tags.filter((tag) => !tags.has(tag)),
    });
    this.passkeyNotice = { text: t('passkeys.removed_entry'), tone: 'info' };
  }

  /** The passkey as shown (unsaved changes included) as a KeePassXC `.passkey` file. */
  #exportPasskey(): void {
    const file = passkeyFileFromAttributes((name) => this.#attribute(name), this.edit.url);
    if (!file || !confirm(this.t('passkeys.export_confirm'))) return;
    this.controller.saveFile(
      passkeyFileName(this.edit.title),
      new TextEncoder().encode(serializePasskeyFile(file)),
    );
  }

  // ----------------------------------------------------------- history

  #restoreHistory(index: number): void {
    if (!this.entryId) return;
    if (!confirm(this.t('history.restore_confirm'))) return;
    this.controller.restoreHistory(this.entryId, index);
    this.dispatchEvent(new CustomEvent('saved', { detail: this.entryId }));
    this.#close();
  }

  #deleteHistory(index: number | 'all'): void {
    if (!this.entryId) return;
    if (!confirm(this.t(index === 'all' ? 'history.delete_all_confirm' : 'history.delete_confirm')))
      return;
    if (index === 'all') this.controller.clearHistory(this.entryId);
    else this.controller.deleteHistory(this.entryId, index);
    this.history = this.controller.history(this.entryId);
    this.viewing = null;
  }

  // ----------------------------------------------------------- render

  #typeSelect() {
    const { t } = this;
    return html`<label class="field">
      ${t('types.label')}
      <select
        name="item-type"
        .value=${this.#type()}
        @change=${(e: Event) => this.#setType((e.target as HTMLSelectElement).value as ItemType)}
      >
        ${ITEM_TYPES.map(
          (type) =>
            html`<option value=${type} ?selected=${type === this.#type()}>
              ${typeLabel(t, type)}
            </option>`,
        )}
      </select>
    </label>`;
  }

  #titleField() {
    const { t, edit } = this;
    const type = this.#type();
    return html`<label class="field">
      ${type === 'login' ? t('entry.title_label') : t('types.name_label')}
      <input
        name="title"
        autocomplete="off"
        placeholder=${type === 'login' ? '' : defaultTitle(t, type, (name) => this.#value(name))}
        .value=${edit.title}
        @input=${(e: Event) => this.#patch({ title: (e.target as HTMLInputElement).value })}
      />
    </label>`;
  }

  /** The username input; a login also offers the vault's common usernames. */
  #usernameField(label: string, suggest: boolean) {
    const { edit } = this;
    const prefs = this.state.prefs;
    const list = suggest && prefs.autocomplete_usernames;
    return html`<label class="field">
      ${label}
      <input
        name="username"
        autocomplete="off"
        list=${list ? 'usernames' : ''}
        data-lpignore="true"
        data-1p-ignore
        .value=${edit.userName}
        @input=${(e: Event) => this.#patch({ userName: (e.target as HTMLInputElement).value })}
      />
      ${
        list
          ? html`<datalist id="usernames">
              ${this.state.commonUserNames.map((name) => html`<option .value=${name}></option>`)}
            </datalist>`
          : nothing
      }
    </label>`;
  }

  #passwordField(label: string) {
    const { t, edit } = this;
    const prefs = this.state.prefs;
    return html`<label class="field">
        ${label}
        <span class="row">
          <input
            name="password"
            type=${this.showPassword ? 'text' : 'password'}
            autocomplete="new-password"
            data-lpignore="true"
            data-1p-ignore
            .value=${edit.password}
            @input=${(e: Event) => this.#patch({ password: (e.target as HTMLInputElement).value })}
          />
          <button
            type="button"
            class="icon-button"
            aria-label=${this.showPassword ? t('entry.hide_password') : t('entry.show_password')}
            title=${this.showPassword ? t('entry.hide_password') : t('entry.show_password')}
            @click=${() => (this.showPassword = !this.showPassword)}
          >
            ${icon(this.showPassword ? mdiEyeOff : mdiEye)}
          </button>
          <button
            type="button"
            class="icon-button"
            id="open-generator"
            aria-label=${t('entry.generate')}
            title=${t('entry.generate')}
            aria-expanded=${this.generatorOpen ? 'true' : 'false'}
            @click=${() => (this.generatorOpen = !this.generatorOpen)}
          >
            ${icon(mdiDice5)}
          </button>
        </span>
      </label>
      ${
        this.generatorOpen
          ? html`<haskp-generator
              .t=${t}
              .settings=${prefs.generator}
              .applyLabel=${t('generator.apply')}
              @settings-changed=${(e: CustomEvent<GeneratorPrefs>) =>
                void this.controller.savePrefs({ generator: e.detail }, true)}
              @copy=${(e: CustomEvent<string>) => void this.controller.copyText(e.detail, true)}
              @apply=${(e: CustomEvent<string>) => {
                this.#patch({ password: e.detail });
                this.showPassword = true;
                this.generatorOpen = false;
              }}
            ></haskp-generator>`
          : nothing
      }`;
  }

  #urlField(label: string) {
    const { edit } = this;
    return html`<label class="field">
      ${label}
      <input
        name="url"
        type="url"
        inputmode="url"
        autocomplete="off"
        placeholder="https://"
        .value=${edit.url}
        @input=${(e: Event) => this.#patch({ url: (e.target as HTMLInputElement).value })}
        @change=${() => this.#nameFromUrl()}
        @paste=${() => setTimeout(() => this.#nameFromUrl())}
      />
    </label>`;
  }

  /**
   * M11 quick add: a login without a name takes the site's name from its
   * address (`https://shop.example.com/login` → "Example").
   */
  #nameFromUrl(): void {
    if (this.#type() !== 'login' || this.edit.title.trim()) return;
    const title = siteTitle(this.edit.url);
    if (title) this.#patch({ title });
  }

  #tagsField() {
    const { t, edit } = this;
    return html`<label class="field">
      ${t('entry.tags_label')}
      <input
        name="tags"
        list="all-tags"
        autocomplete="off"
        placeholder=${t('entry.tags_hint')}
        .value=${edit.tags.join(', ')}
        @change=${(e: Event) =>
          this.#patch({
            tags: (e.target as HTMLInputElement).value
              .split(/[,;]/)
              .map((x) => x.trim())
              .filter(Boolean),
          })}
      />
      <datalist id="all-tags">
        ${this.state.tags.map((tag) => html`<option .value=${tag}></option>`)}
      </datalist>
    </label>`;
  }

  #expiryField() {
    const { t, edit } = this;
    return html`<div class="field">
      <label class="inline">
        <input
          type="checkbox"
          name="expires"
          .checked=${edit.expires}
          @change=${(e: Event) => {
            const expires = (e.target as HTMLInputElement).checked;
            this.#patch({
              expires,
              expiryTime:
                expires && edit.expiryTime === null
                  ? Date.now() + 365 * 86_400_000
                  : edit.expiryTime,
            });
          }}
        />
        ${t('entry.expires')}
      </label>
      ${
        edit.expires
          ? html`<input
                type="datetime-local"
                name="expiry"
                aria-label=${t('entry.expiry_date')}
                .value=${toLocalInput(edit.expiryTime)}
                @change=${(e: Event) => {
                  const value = (e.target as HTMLInputElement).value;
                  this.#patch({ expiryTime: value ? new Date(value).getTime() : null });
                }}
              />
              <div class="presets">
                ${EXPIRY_PRESETS.map(
                  ([key, days]) =>
                    html`<button
                      type="button"
                      class="outlined"
                      @click=${() => this.#patch({ expiryTime: Date.now() + days * 86_400_000 })}
                    >
                      ${t(`entry.expiry_${key}`)}
                    </button>`,
                )}
              </div>`
          : nothing
      }
    </div>`;
  }

  #notesField() {
    const { t, edit } = this;
    return html`<label class="field">
      ${t('entry.notes_label')}
      <textarea
        name="notes"
        rows=${this.#type() === 'note' ? 12 : nothing}
        .value=${edit.notes}
        @input=${(e: Event) => this.#patch({ notes: (e.target as HTMLTextAreaElement).value })}
      ></textarea>
    </label>`;
  }

  /** Below a card number: the detected network and a checksum warning. */
  #cardNumberHint(value: string) {
    const { t } = this;
    const digits = cardDigits(value);
    if (digits.length < 12) return nothing;
    const brand = cardBrand(digits);
    return html`${brand ? html`<span class="hint">${t('types.brand_detected', { brand })}</span>` : nothing}
    ${
      !luhnValid(digits)
        ? html`<span class="hint warning" role="status">${t('types.luhn_invalid')}</span>`
        : nothing
    }`;
  }

  /** One typed field's control (M10); vault values only through property bindings (I9). */
  #typedField(field: TypedField) {
    const { t } = this;
    const label = fieldLabel(t, field);
    if (field.name === 'UserName') return this.#usernameField(label, false);
    if (field.name === 'Password') return this.#passwordField(label);
    if (field.name === 'URL') return this.#urlField(label);
    const value = this.#value(field.name);
    const set = (next: string) => this.#setTyped(field, next);
    const onInput = (e: Event) => set((e.target as HTMLInputElement).value);
    switch (field.kind) {
      case 'concealed': {
        const shown = this.revealed.has(field.name);
        return html`<label class="field">
          ${label}
          <span class="row">
            <input
              name=${field.name}
              type=${shown ? 'text' : 'password'}
              autocomplete="off"
              inputmode=${NUMERIC_FIELDS.has(field.name) ? 'numeric' : nothing}
              data-lpignore="true"
              data-1p-ignore
              .value=${value}
              @input=${onInput}
            />
            <button
              type="button"
              class="icon-button"
              aria-label=${shown ? t('types.hide_field', { field: label }) : t('types.show_field', { field: label })}
              title=${shown ? t('types.hide_field', { field: label }) : t('types.show_field', { field: label })}
              aria-pressed=${shown ? 'true' : 'false'}
              @click=${() => {
                const next = new Set(this.revealed);
                if (shown) next.delete(field.name);
                else next.add(field.name);
                this.revealed = next;
              }}
            >
              ${icon(shown ? mdiEyeOff : mdiEye)}
            </button>
          </span>
          ${field.name === 'card_number' ? this.#cardNumberHint(value) : nothing}
        </label>`;
      }
      case 'month': {
        const month = normalizeMonth(value);
        const options = value && !MONTHS.includes(month) ? [value, ...MONTHS] : MONTHS;
        return html`<label class="field">
          ${label}
          <select
            name=${field.name}
            @change=${(e: Event) => set((e.target as HTMLSelectElement).value)}
          >
            <option value="" ?selected=${!value}>—</option>
            ${options.map(
              (option) =>
                html`<option .value=${option} ?selected=${option === month || option === value}>
                  ${option}
                </option>`,
            )}
          </select>
        </label>`;
      }
      case 'year':
        return html`<label class="field">
          ${label}
          <input
            name=${field.name}
            inputmode="numeric"
            autocomplete="off"
            maxlength="4"
            placeholder="YYYY"
            .value=${value}
            @input=${onInput}
            @change=${(e: Event) => {
              const year = normalizeYear((e.target as HTMLInputElement).value);
              if (year && year !== value) set(year);
            }}
          />
        </label>`;
      case 'date': {
        // A date picker only for ISO dates; an imported "05/12/1990" stays editable text.
        const iso = value === '' || /^\d{4}-\d{2}-\d{2}$/.test(value);
        return html`<label class="field">
          ${label}
          <input
            name=${field.name}
            type=${iso ? 'date' : 'text'}
            autocomplete="off"
            .value=${value}
            @input=${onInput}
          />
        </label>`;
      }
      case 'choice': {
        const choices: readonly string[] = field.choices ?? [];
        const options = value && !choices.includes(value) ? [value, ...choices] : choices;
        const detected = field.name === 'card_brand' ? cardBrand(this.#value('card_number')) : null;
        const empty =
          field.name === 'card_brand'
            ? detected
              ? t('types.brand_auto', { brand: detected })
              : t('types.brand_auto_none')
            : '—';
        return html`<label class="field">
          ${label}
          <select
            name=${field.name}
            @change=${(e: Event) => set((e.target as HTMLSelectElement).value)}
          >
            <option value="" ?selected=${!value}>${empty}</option>
            ${options.map(
              (option) =>
                html`<option .value=${option} ?selected=${option === value}>${option}</option>`,
            )}
          </select>
        </label>`;
      }
      case 'flag':
        return html`<div class="field">
          <label class="inline">
            <input
              type="checkbox"
              name=${field.name}
              .checked=${value === 'true'}
              @change=${(e: Event) => set((e.target as HTMLInputElement).checked ? 'true' : '')}
            />
            ${label}
          </label>
        </div>`;
      default:
        return html`<label class="field">
          ${label}
          <input
            name=${field.name}
            type=${field.kind === 'email' ? 'email' : field.kind === 'tel' ? 'tel' : 'text'}
            inputmode=${field.kind === 'tel' ? 'tel' : field.kind === 'email' ? 'email' : nothing}
            autocomplete="off"
            .value=${value}
            @input=${onInput}
          />
        </label>`;
    }
  }

  /** A card's expiry month and year as a sentence about the item's expiry. */
  #expiryHint() {
    const month = normalizeMonth(this.#value('card_expMonth'));
    const year = normalizeYear(this.#value('card_expYear'));
    if (!month || !year) return nothing;
    return html`<p class="hint" id="card-expiry-hint">
      ${this.t('types.expiry_hint', { month, year })}
    </p>`;
  }

  #wifiQrSection() {
    const { t, edit } = this;
    if (!edit.userName) return nothing;
    let qr: unknown = nothing;
    if (this.wifiQr) {
      try {
        const matrix = qrMatrixText(
          wifiQrText(
            edit.userName,
            edit.password,
            this.#value('wifi_security'),
            this.#value('wifi_hidden') === 'true',
          ),
        );
        qr = svgPath(qrPath(matrix), matrix.size, 'qr', t('types.wifi_qr'));
      } catch {
        qr = nothing;
      }
    }
    return html`<div class="field">
      <button
        type="button"
        class="outlined"
        id="wifi-qr"
        aria-expanded=${this.wifiQr ? 'true' : 'false'}
        @click=${() => (this.wifiQr = !this.wifiQr)}
      >
        ${icon(mdiQrcode)} ${this.wifiQr ? t('types.wifi_qr_hide') : t('types.wifi_qr_show')}
      </button>
      ${
        this.wifiQr
          ? html`${qr}
              <p class="hint">${t('types.wifi_qr_hint')}</p>`
          : nothing
      }
    </div>`;
  }

  /** The typed fields of a card, identity or Wi-Fi network, row by row. */
  #typedFields(type: ItemType) {
    const fields = new Map(typeFields(type).map((field) => [field.name, field]));
    return html`${typedRows(type, this.language).map((row) => {
      const cells = row.map((name) => this.#typedField(fields.get(name)!));
      const line =
        row.length === 1
          ? cells[0]
          : html`<div class=${row.length === 3 ? 'grid3' : 'grid2'}>${cells}</div>`;
      return row.includes('card_expYear') ? html`${line}${this.#expiryHint()}` : line;
    })}
    ${type === 'wifi' ? this.#wifiQrSection() : nothing}`;
  }

  /**
   * Username, password and address of an item whose type does not use them,
   * while they hold (or held) a value, so a type change never hides data.
   */
  #otherFields(type: ItemType) {
    const { t } = this;
    const before: Record<string, string> = {
      UserName: this.data?.userName ?? '',
      Password: this.data?.password ?? '',
      URL: this.data?.url ?? '',
    };
    const names = (['UserName', 'Password', 'URL'] as const).filter(
      (name) => !usesStandardField(type, name) && (this.#value(name) !== '' || before[name] !== ''),
    );
    if (names.length === 0) return nothing;
    return html`<fieldset class="other-fields">
      <legend>${t('types.other_fields')}</legend>
      <p class="hint">${t('types.other_fields_hint')}</p>
      ${names.map((name) =>
        name === 'UserName'
          ? this.#usernameField(t('entry.username_label'), false)
          : name === 'Password'
            ? this.#passwordField(t('entry.password_label'))
            : this.#urlField(t('entry.url_label')),
      )}
    </fieldset>`;
  }

  #entryTab() {
    const { t } = this;
    const type = this.#type();
    return html`
      ${this.#typeSelect()} ${this.#titleField()}
      ${
        type === 'login'
          ? html`${this.#usernameField(t('entry.username_label'), true)}
            ${this.#passwordField(t('entry.password_label'))}
            ${this.#urlField(t('entry.url_label'))}`
          : this.#typedFields(type)
      }
      ${this.#tagsField()} ${this.#expiryField()} ${this.#notesField()}
      ${type === 'login' ? nothing : this.#otherFields(type)}
    `;
  }

  #advancedTab() {
    const { t, edit } = this;
    // The Entry tab edits a typed item's fields (M10); the rest are listed here.
    const typed = typedAttributeNames(this.#type());
    const existing = (this.data?.attachments ?? []).filter((a) => !this.removed.includes(a.name));
    const attachments = [
      ...existing,
      ...this.added.map((file) => ({ name: file.name, size: file.data.byteLength })),
    ];
    return html`
      <h3>${t('entry.attributes')}</h3>
      <ul class="list" id="attributes">
        ${edit.attributes.map((attribute, index) =>
          typed.has(attribute.name)
            ? nothing
            : html`<li class="attr">
                <input
                  name="attr-name"
                  aria-label=${t('entry.attribute_name')}
                  .value=${attribute.name}
                  @change=${(e: Event) => this.#setAttribute(index, { name: (e.target as HTMLInputElement).value })}
                />
                <input
                  name="attr-value"
                  aria-label=${t('entry.attribute_value')}
                  type=${attribute.protected && !this.revealed.has(attribute.name) ? 'password' : 'text'}
                  autocomplete="off"
                  .value=${attribute.value}
                  @input=${(e: Event) => this.#setAttribute(index, { value: (e.target as HTMLInputElement).value })}
                />
                <label class="inline" title=${t('entry.attribute_protected')}>
                  <input
                    type="checkbox"
                    .checked=${attribute.protected}
                    @change=${(e: Event) => this.#setAttribute(index, { protected: (e.target as HTMLInputElement).checked })}
                  />
                  <span class="visually-hidden">${t('entry.attribute_protected')}</span>
                  ${icon(mdiEyeOff)}
                </label>
                ${
                  attribute.protected
                    ? html`<button
                        type="button"
                        class="icon-button"
                        aria-label=${t('entry.show_password')}
                        @click=${() => {
                          const next = new Set(this.revealed);
                          if (next.has(attribute.name)) next.delete(attribute.name);
                          else next.add(attribute.name);
                          this.revealed = next;
                        }}
                      >
                        ${icon(this.revealed.has(attribute.name) ? mdiEyeOff : mdiEye)}
                      </button>`
                    : nothing
                }
                <button
                  type="button"
                  class="icon-button danger"
                  aria-label=${t('common.delete')}
                  title=${t('common.delete')}
                  @click=${() => this.#removeAttribute(index)}
                >
                  ${icon(mdiDelete)}
                </button>
              </li>`,
        )}
      </ul>
      <button
        type="button"
        class="outlined"
        id="add-attribute"
        @click=${() => this.#addAttribute()}
      >
        ${icon(mdiPlus)} ${t('entry.attribute_add')}
      </button>

      <h3>${t('entry.attachments')}</h3>
      <ul class="list" id="attachments">
        ${attachments.length === 0 ? html`<li class="hint">${t('entry.attachments_empty')}</li>` : nothing}
        ${attachments.map(
          (attachment) =>
            html`<li>
              ${icon(mdiPaperclip)}
              <span class="grow"
                >${attachment.name} <span class="hint">(${formatSize(attachment.size)})</span></span
              >
              <button
                type="button"
                class="icon-button"
                aria-label=${t('entry.attachment_preview')}
                title=${t('entry.attachment_preview')}
                @click=${() => this.#showPreview(attachment.name)}
              >
                ${icon(mdiEye)}
              </button>
              <button
                type="button"
                class="icon-button"
                aria-label=${t('entry.attachment_save')}
                title=${t('entry.attachment_save')}
                @click=${() => this.#saveAttachment(attachment.name)}
              >
                ${icon(mdiDownload)}
              </button>
              <button
                type="button"
                class="icon-button danger"
                aria-label=${t('common.delete')}
                title=${t('common.delete')}
                @click=${() => {
                  if (this.added.some((file) => file.name === attachment.name)) {
                    this.added = this.added.filter((file) => file.name !== attachment.name);
                  } else {
                    this.removed = [...this.removed, attachment.name];
                  }
                  if (this.preview?.name === attachment.name) this.#clearPreview();
                }}
              >
                ${icon(mdiDelete)}
              </button>
            </li>`,
        )}
      </ul>
      <label class="outlined file-button">
        ${icon(mdiPlus)} ${t('entry.attachment_add')}
        <input
          type="file"
          multiple
          id="attachment-input"
          @change=${(e: Event) => void this.#addFiles(e)}
        />
      </label>
      ${
        this.preview
          ? html`<div class="preview" role="region" aria-label=${t('entry.attachment_preview')}>
              <p class="hint">${this.preview.name}</p>
              ${
                this.preview.kind === 'image'
                  ? html`<img src=${this.preview.url ?? ''} alt=${this.preview.name} />`
                  : this.preview.kind === 'text'
                    ? html`<pre>${this.preview.text}</pre>`
                    : html`<p class="hint">${t('entry.attachment_no_preview')}</p>`
              }
            </div>`
          : nothing
      }

      <label class="inline" title=${t('entry.exclude_reports_hint')}>
        <input
          type="checkbox"
          name="exclude-reports"
          .checked=${Boolean(edit.excludeFromReports)}
          @change=${(e: Event) =>
            this.#patch({ excludeFromReports: (e.target as HTMLInputElement).checked })}
        />
        ${t('entry.exclude_reports')}
      </label>

      <h3>${t('entry.colors')}</h3>
      <div class="grid2">
        ${(['fgColor', 'bgColor'] as const).map(
          (key) =>
            html`<div class="field">
              <label class="inline">
                <input
                  type="checkbox"
                  .checked=${Boolean(edit[key])}
                  @change=${(e: Event) =>
                    this.#patch({
                      [key]: (e.target as HTMLInputElement).checked
                        ? key === 'fgColor'
                          ? '#000000'
                          : '#ffff00'
                        : '',
                    })}
                />
                ${t(`entry.${key === 'fgColor' ? 'fg_color' : 'bg_color'}`)}
              </label>
              ${
                edit[key]
                  ? html`<input
                      type="color"
                      class="swatch"
                      aria-label=${t(`entry.${key === 'fgColor' ? 'fg_color' : 'bg_color'}`)}
                      .value=${edit[key]}
                      @input=${(e: Event) => this.#patch({ [key]: (e.target as HTMLInputElement).value })}
                    />`
                  : nothing
              }
            </div>`,
        )}
      </div>
    `;
  }

  #iconTab() {
    const { t, edit } = this;
    const customs = Object.entries(this.state.iconUrls);
    return html`
      <p class="hint">
        ${t('entry.icon_current')} ${itemIcon(edit.icon, edit.customIconId, this.state.iconUrls)}
      </p>
      <h3>${t('entry.icon_standard')}</h3>
      ${iconGrid(
        edit.customIconId ? null : edit.icon,
        (id) => t('entry.icon_number', { number: id }),
        (id) => this.#patch({ icon: id, customIconId: null }),
      )}
      <h3>${t('entry.icon_custom')}</h3>
      <div class="icon-grid">
        ${customs.map(
          ([id, url]) =>
            html`<button
              type="button"
              class="icon-button icon-choice"
              aria-selected=${edit.customIconId === id ? 'true' : 'false'}
              aria-label=${t('entry.icon_custom')}
              @click=${() => this.#patch({ customIconId: id })}
            >
              <img class="custom-icon" src=${url} alt="" />
            </button>`,
        )}
      </div>
      <label class="outlined file-button">
        ${icon(mdiPlus)} ${t('entry.icon_upload')}
        <input type="file" accept="image/*" @change=${(e: Event) => void this.#uploadIcon(e)} />
      </label>
      <p class="hint">${t('entry.icon_favicon_hint')}</p>
    `;
  }

  #totpTab() {
    const { t } = this;
    const has = this.#hasTotp();
    const s = this.totp;
    const uri = has && !validateTotp(s) ? otpauthUri(s, this.edit.title, this.edit.userName) : '';
    let qr = '';
    let size = 0;
    if (uri) {
      try {
        const matrix = qrMatrix(uri);
        qr = qrPath(matrix);
        size = matrix.size;
      } catch {
        qr = '';
      }
    }
    return html`
      ${
        has
          ? html`<p class="code" id="totp-code" aria-live="polite">${this.totpCode}</p>
              <p class="hint">${t('totp.remaining', { seconds: secondsRemaining(s.period) })}</p>`
          : html`<p class="hint">${t('totp.none')}</p>`
      }
      <div class="grid2">
        <label class="field">
          ${t('totp.secret')}
          <input
            name="totp-secret"
            autocomplete="off"
            spellcheck="false"
            .value=${s.secret}
            @input=${(e: Event) => (this.totp = { ...this.totp, secret: (e.target as HTMLInputElement).value })}
          />
        </label>
        <label class="field">
          ${t('totp.algorithm')}
          <select
            @change=${(e: Event) => (this.totp = { ...this.totp, algorithm: (e.target as HTMLSelectElement).value as TotpSettings['algorithm'] })}
          >
            ${(['SHA1', 'SHA256', 'SHA512'] as const).map((a) => html`<option value=${a} ?selected=${s.algorithm === a}>${a}</option>`)}
          </select>
        </label>
        <label class="field">
          ${t('totp.period')}
          <input
            type="number"
            min="1"
            max="86400"
            .value=${String(s.period)}
            @change=${(e: Event) => (this.totp = { ...this.totp, period: Number((e.target as HTMLInputElement).value) })}
          />
        </label>
        <label class="field">
          ${t('totp.digits')}
          <input
            type="number"
            min="1"
            max="10"
            ?disabled=${s.encoder === 'steam'}
            .value=${String(s.digits)}
            @change=${(e: Event) => (this.totp = { ...this.totp, digits: Number((e.target as HTMLInputElement).value) })}
          />
        </label>
        <label class="field">
          ${t('totp.encoder')}
          <select
            @change=${(e: Event) => {
              const steam = (e.target as HTMLSelectElement).value === 'steam';
              this.totp = {
                ...this.totp,
                encoder: steam ? 'steam' : 'default',
                digits: steam ? 5 : 6,
              };
            }}
          >
            <option value="default" ?selected=${s.encoder === 'default'}>
              ${t('totp.encoder_default')}
            </option>
            <option value="steam" ?selected=${s.encoder === 'steam'}>Steam</option>
          </select>
        </label>
      </div>
      <div class="actions">
        ${
          has
            ? html`<button type="button" class="danger" @click=${() => this.#applyTotp(null)}>
                  ${t('totp.remove')}
                </button>
                <button
                  type="button"
                  @click=${() => void (this.totpCode && this.controller.copyText(this.totpCode, true))}
                >
                  ${icon(mdiContentCopy)} ${t('totp.copy')}
                </button>`
            : nothing
        }
        <button
          type="button"
          class="primary"
          id="apply-totp"
          @click=${() => this.#applyTotp({ ...this.totp, format: has ? this.totp.format : 'otpauth' })}
        >
          ${t('totp.apply')}
        </button>
      </div>
      ${
        qr
          ? html`<h3>${t('totp.qr')}</h3>
              <p class="hint">${t('totp.qr_hint')}</p>
              ${svgPath(qr, size, 'qr', t('totp.qr'))}`
          : nothing
      }
    `;
  }

  #passkeyTab() {
    const { t } = this;
    const get = (name: string) => this.#attribute(name);
    const has = this.#hasPasskey();
    const complete = passkeyFromAttributes(get) !== null;
    const yesNo = (name: string) => {
      const value = get(name);
      return value === undefined || value === '1' || value === 'true'
        ? t('passkeys.yes')
        : t('passkeys.no');
    };
    const keyText =
      this.keyKind === null
        ? get(KPEX_PASSKEY_PRIVATE_KEY_PEM)
          ? '…'
          : t('passkeys.key_missing')
        : this.keyKind === 'unreadable'
          ? t('passkeys.key_unreadable')
          : this.keyKind;
    return html`
      <p class="hint">${t('passkeys.tab_hint')}</p>
      ${
        has
          ? html`<dl class="props" id="passkey-info">
                <dt>${t('passkeys.relying_party')}</dt>
                <dd>${get(KPEX_PASSKEY_RELYING_PARTY) ?? ''}</dd>
                <dt>${t('passkeys.username')}</dt>
                <dd>${passkeyUsernameOf(get)}</dd>
                <dt>${t('passkeys.credential_id')}</dt>
                <dd class="mono">${credentialIdOf(get)}</dd>
                <dt>${t('passkeys.algorithm')}</dt>
                <dd id="passkey-algorithm">${keyText}</dd>
                <dt>${t('passkeys.discoverable')}</dt>
                <dd>${get(KPEX_PASSKEY_USER_HANDLE) ? t('passkeys.yes') : t('passkeys.no')}</dd>
                <dt>${t('passkeys.backup_eligible')}</dt>
                <dd>${yesNo(KPEX_PASSKEY_FLAG_BE)}</dd>
                <dt>${t('passkeys.backed_up')}</dt>
                <dd>${yesNo(KPEX_PASSKEY_FLAG_BS)}</dd>
              </dl>
              ${
                complete
                  ? nothing
                  : html`<p class="error" id="passkey-incomplete">${t('passkeys.incomplete')}</p>`
              }`
          : html`<p class="hint" id="passkey-none">${t('passkeys.none')}</p>`
      }
      ${
        this.passkeyNotice
          ? html`<p
              class=${this.passkeyNotice.tone === 'error' ? 'error' : 'info'}
              role=${this.passkeyNotice.tone === 'error' ? 'alert' : 'status'}
              id="passkey-notice"
            >
              ${this.passkeyNotice.text}
            </p>`
          : nothing
      }
      <div class="actions start">
        <label class="outlined file-button">
          ${icon(mdiImport)} ${has ? t('passkeys.replace') : t('passkeys.import_entry')}
          <input
            type="file"
            id="passkey-file"
            accept=".passkey,application/json"
            @change=${(e: Event) => void this.#importPasskey(e)}
          />
        </label>
        ${
          get(KPEX_PASSKEY_PRIVATE_KEY_PEM)
            ? html`<button
                type="button"
                class="outlined"
                id="passkey-export"
                @click=${() => this.#exportPasskey()}
              >
                ${icon(mdiExport)} ${t('passkeys.export')}
              </button>`
            : nothing
        }
        ${
          has
            ? html`<button
                type="button"
                class="outlined danger"
                id="passkey-remove"
                @click=${() => this.#removePasskey()}
              >
                ${icon(mdiDelete)} ${t('passkeys.remove')}
              </button>`
            : nothing
        }
      </div>
    `;
  }

  #historyTab() {
    const { t } = this;
    const viewing = this.viewing;
    return html`
      ${this.history.length === 0 ? html`<p class="hint">${t('history.empty')}</p>` : nothing}
      <ul class="list" id="history">
        ${this.history.map(
          (item) =>
            html`<li>
              <span class="grow">
                <strong>${formatDateTime(item.modified, this.language)}</strong>
                <span class="hint">${item.title} · ${item.userName}</span>
              </span>
              <button
                type="button"
                class="icon-button"
                aria-label=${t('history.view')}
                title=${t('history.view')}
                @click=${() => {
                  const data = this.entryId
                    ? this.controller.historyItem(this.entryId, item.index)
                    : null;
                  this.viewing = data ? { index: item.index, data } : null;
                }}
              >
                ${icon(mdiEye)}
              </button>
              <button
                type="button"
                class="icon-button"
                aria-label=${t('history.restore')}
                title=${t('history.restore')}
                @click=${() => this.#restoreHistory(item.index)}
              >
                ${icon(mdiRestore)}
              </button>
              <button
                type="button"
                class="icon-button danger"
                aria-label=${t('common.delete')}
                title=${t('common.delete')}
                @click=${() => this.#deleteHistory(item.index)}
              >
                ${icon(mdiDelete)}
              </button>
            </li>`,
        )}
      </ul>
      ${
        this.history.length > 0
          ? html`<button type="button" class="danger" @click=${() => this.#deleteHistory('all')}>
              ${t('history.delete_all')}
            </button>`
          : nothing
      }
      ${
        viewing
          ? html`<dl class="props" id="history-view">
              <dt>${t('entry.title_label')}</dt>
              <dd>${viewing.data.title}</dd>
              <dt>${t('entry.username_label')}</dt>
              <dd>${viewing.data.userName}</dd>
              <dt>${t('entry.password_label')}</dt>
              <dd class="mono">${viewing.data.password}</dd>
              <dt>${t('entry.url_label')}</dt>
              <dd>${viewing.data.url}</dd>
              <dt>${t('entry.notes_label')}</dt>
              <dd>${viewing.data.notes}</dd>
              ${viewing.data.attributes.map(
                (a) =>
                  html`<dt>${a.name}</dt>
                    <dd>${a.protected ? '••••••' : a.value}</dd>`,
              )}
            </dl>`
          : nothing
      }
    `;
  }

  #propertiesTab() {
    const { t } = this;
    const data = this.data;
    if (!data) return html`<p class="hint">${t('properties.new_entry')}</p>`;
    const date = (value: number) => (value ? formatDateTime(value, this.language) : '');
    return html`<dl class="props" id="properties">
      <dt>${t('properties.uuid')}</dt>
      <dd class="mono">${data.uuidHex}</dd>
      <dt>${t('properties.created')}</dt>
      <dd>${date(data.created)}</dd>
      <dt>${t('properties.modified')}</dt>
      <dd>${date(data.modified)}</dd>
      <dt>${t('properties.accessed')}</dt>
      <dd>${date(data.accessed)}</dd>
      <dt>${t('properties.location_changed')}</dt>
      <dd>${date(data.locationChanged)}</dd>
      <dt>${t('properties.usage_count')}</dt>
      <dd>${data.usageCount}</dd>
      <dt>${t('properties.history_count')}</dt>
      <dd>${data.historyCount}</dd>
    </dl>`;
  }

  override render() {
    const { t } = this;
    if (!this.edit) return nothing;
    const isNew = !this.entryId;
    const type = this.#type();
    // Browser options, TOTP and passkeys are for logins; another type shows
    // those tabs only while it carries such data (M10).
    const browserData =
      Boolean(this.edit.browser) ||
      this.edit.attributes.some((attribute) => attribute.name.startsWith('KP2A_URL'));
    const title =
      type === 'login'
        ? t(isNew ? 'entry.add_title' : 'entry.edit_title')
        : t(`types.${isNew ? 'add' : 'edit'}_${type}`);
    let body;
    switch (this.tab) {
      case 'advanced':
        body = this.#advancedTab();
        break;
      case 'browser':
        body = this.#browserTab();
        break;
      case 'icon':
        body = this.#iconTab();
        break;
      case 'totp':
        body = this.#totpTab();
        break;
      case 'passkey':
        body = this.#passkeyTab();
        break;
      case 'history':
        body = this.#historyTab();
        break;
      case 'properties':
        body = this.#propertiesTab();
        break;
      default:
        body = this.#entryTab();
    }
    return html`<dialog
      id="entry-dialog"
      aria-labelledby="entry-dialog-title"
      @close=${() => this.dispatchEvent(new CustomEvent('closed'))}
    >
      <form @keydown=${onEnter(() => void this.#save())} novalidate>
        <h2 id="entry-dialog-title">${title}</h2>
        ${tabList({
          idPrefix: 'tab',
          labelledBy: 'entry-dialog-title',
          selected: this.tab,
          select: (tab) => (this.tab = tab),
          tabs: [
            ['entry', t('entry.tab_entry')],
            ['advanced', t('entry.tab_advanced')],
            ...(type === 'login' || browserData
              ? ([['browser', t('entry.tab_browser')]] as const)
              : []),
            ['icon', t('entry.tab_icon')],
            ...(type === 'login' || this.#hasTotp()
              ? ([['totp', t('entry.tab_totp')]] as const)
              : []),
            ...(type === 'login' || this.#hasPasskey()
              ? ([['passkey', t('entry.tab_passkey')]] as const)
              : []),
            ...(isNew
              ? []
              : ([
                  ['history', t('entry.tab_history')],
                  ['properties', t('entry.tab_properties')],
                ] as const)),
          ],
        })}
        ${tabPanel('tab', this.tab, body)}
        ${this.error ? html`<p class="error" role="alert">${t(this.error)}</p>` : nothing}
        <div class="actions">
          <button type="button" @click=${() => this.#close()}>${t('common.cancel')}</button>
          <button
            class="primary"
            type="button"
            id="save-entry"
            ?disabled=${this.saving}
            @click=${() => void this.#save()}
          >
            ${t('common.save')}
          </button>
        </div>
      </form>
    </dialog>`;
  }
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Scales an image file to a 64×64 PNG for a custom icon. */
async function toPngIcon(file: File): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  const size = 64;
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('no canvas');
  const scale = Math.min(size / bitmap.width, size / bitmap.height, 1);
  const width = bitmap.width * scale;
  const height = bitmap.height * scale;
  context.drawImage(bitmap, (size - width) / 2, (size - height) / 2, width, height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('no png');
  return new Uint8Array(await blob.arrayBuffer());
}

customElements.define('haskp-entry-editor', EntryEditor);
