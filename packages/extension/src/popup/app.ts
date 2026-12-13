/**
 * Toolbar popup (PLAN.md §4.8, R4, R5): unlock, the current site's logins →
 * fill, search, details and copy, add or update a login ("Get from this
 * page"), password generator, lock. M10: cards and identities for the
 * page's forms → fill (other sites' frames only after the user allows
 * them), a type filter for the search, typed items' details.
 *
 * The popup asks the service worker for everything; it holds plaintext only
 * for what is on screen (a revealed password, the add/edit form).
 */
import { css, html, LitElement, nothing, type TemplateResult } from 'lit';
import { styleMap } from 'lit/directives/style-map.js';
import { siteAvatar } from '@haskp/core/theme/avatar';
import {
  mdiAccountOutline,
  mdiAlertOutline,
  mdiArrowLeft,
  mdiCardAccountDetailsOutline,
  mdiClose,
  mdiCreditCardOutline,
  mdiCogOutline,
  mdiContentCopy,
  mdiDeleteOutline,
  mdiFormTextboxPassword as mdiChooseFields,
  mdiTimerOutline,
  mdiDiceMultipleOutline,
  mdiEyeOffOutline,
  mdiEyeOutline,
  mdiFileKeyOutline,
  mdiFingerprint,
  mdiFormTextboxPassword,
  mdiKeyOutline,
  mdiLockOutline,
  mdiMagnify,
  mdiNoteTextOutline,
  mdiOpenInNew,
  mdiPencilOutline,
  mdiPlus,
  mdiSync,
  mdiTrayArrowDown,
  mdiWifi,
} from '@mdi/js';
import {
  DEFAULT_GENERATOR,
  generatePassword,
  MAX_LENGTH,
  type GeneratorOptions,
} from '@haskp/core/generator';
import { ITEM_TYPES, isFillableType, type ItemType } from '@haskp/core/vault/item-types';
import { applyAppearance } from '../shared/appearance';
import { applyLanguage, t, translator } from '../shared/i18n';
import {
  askBackground,
  bytesToBase64,
  errorCode,
  ENTRY_LIMITS,
  KEY_FILE_MAX_BYTES,
  parseEntryRef,
  type EngineStatus,
  type EntryInput,
  type GroupChoice,
  type ItemFillReply,
  type LoginDetail,
  type LoginSummary,
  type Notice,
  type PageForm,
  type TabLogins,
  type TotpCode,
  type UiState,
  type VaultSummary,
} from '../shared/messages';
import { oneAtATime } from '../shared/one-at-a-time';
import { baseStyles, hostOf, icon, onEnter } from '../shared/ui';

type View = 'main' | 'detail' | 'edit' | 'generator';

/** Item type pictures, as in the panel (M10). */
const TYPE_PICTURES: Readonly<Record<ItemType, string>> = {
  login: mdiKeyOutline,
  card: mdiCreditCardOutline,
  identity: mdiCardAccountDetailsOutline,
  note: mdiNoteTextOutline,
  wifi: mdiWifi,
};

/** The field a typed item's row copies: the card number, the Wi-Fi password. */
const ROW_COPY: Partial<Record<ItemType, { field: string; label: string }>> = {
  card: { field: 'card_number', label: 'card_number' },
  wifi: { field: 'Password', label: 'wifi_password' },
};

interface Editing {
  entryId: string | null;
  fields: EntryInput;
}

/** Test builds may name the target tab (`?tab=<id>`); release builds always use the active tab. */
function testTabId(): number | undefined {
  if (!__HASKP_TEST_BUILD__) return undefined;
  const value = Number(new URLSearchParams(location.search).get('tab'));
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

const EMPTY_ENTRY: EntryInput = { title: '', url: '', userName: '', password: '', notes: '' };

/** i18n key for an error code from the service worker or engine. */
function errorKey(code: string): string {
  const direct: Record<string, string> = {
    wrong_password: 'unlock.wrong_password',
    corrupt: 'unlock.corrupt',
    need_title_or_url: 'entry.need_title_or_url',
    too_large: 'errors.too_large',
    rate_limited: 'errors.rate_limited',
    generic: 'errors.generic',
  };
  if (direct[code]) return direct[code];
  return translator.has(`ext.errors.${code}`) ? `ext.errors.${code}` : 'errors.generic';
}

export class PopupApp extends LitElement {
  static override properties = {
    state: { state: true },
    view: { state: true },
    tabInfo: { state: true },
    query: { state: true },
    results: { state: true },
    detail: { state: true },
    revealed: { state: true },
    editing: { state: true },
    sameLogin: { state: true },
    generator: { state: true },
    generated: { state: true },
    toast: { state: true },
    error: { state: true },
    busy: { state: true },
    vaults: { state: true },
    selectedVault: { state: true },
    keyFiles: { state: true },
    keyFile: { state: true },
    rememberKeyFile: { state: true },
    usePassword: { state: true },
    totp: { state: true },
    groups: { state: true },
    groupId: { state: true },
    typeFilter: { state: true },
    siteItems: { state: true },
    fillConfirm: { state: true },
    fieldValues: { state: true },
  };

  declare state: UiState | null;
  declare view: View;
  declare tabInfo: TabLogins | null;
  declare query: string;
  declare results: LoginSummary[];
  declare detail: LoginDetail | null;
  declare revealed: string | null;
  declare editing: Editing | null;
  declare sameLogin: { entryId: string; userName: string } | null;
  declare generator: GeneratorOptions;
  declare generated: string;
  declare toast: string | null;
  declare error: string | null;
  declare busy: boolean;
  declare vaults: VaultSummary[];
  declare selectedVault: string | null;
  /** Vaults whose key file this browser remembers. */
  declare keyFiles: string[];
  /** Key file chosen for the next unlock (base64). */
  declare keyFile: { name: string; data: string } | null;
  declare rememberKeyFile: boolean;
  /** Show the master password even though a session PIN exists (M5). */
  declare usePassword: boolean;
  /** Current code of the login shown in the details (M4). */
  declare totp: TotpCode | null;
  /** Groups for a new login (M4), null until loaded or when locked. */
  declare groups: GroupChoice[] | null;
  declare groupId: string | null;
  /** The search's type filter (M10); null for every type. */
  declare typeFilter: ItemType | null;
  /** Cards and identities for the forms the page shows (M10). */
  declare siteItems: LoginSummary[];
  /** A fill waiting for the user to allow other sites' frames (M10). */
  declare fillConfirm: { item: LoginSummary; origins: string[] } | null;
  /** Concealed fields of the typed item in the details, revealed on request. */
  declare fieldValues: Record<string, string>;
  #totpTimer: ReturnType<typeof setInterval> | undefined;
  #toastTimer: ReturnType<typeof setTimeout> | undefined;
  #searchTimer: ReturnType<typeof setTimeout> | undefined;
  #returnTo: View = 'main';
  /** The popup just opened: the next load is its first. */
  #opening = false;
  readonly #loads = oneAtATime(() => this.#load());

  readonly #onMessage = (message: unknown): boolean => {
    // Status broadcasts from the engine; never answered here.
    if ((message as { kind?: unknown } | null)?.kind === 'engine.changed') void this.#refresh();
    return false;
  };
  readonly #onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area === 'local' && ('settings' in changes || 'auth' in changes)) void this.#refresh();
  };

  constructor() {
    super();
    this.state = null;
    this.view = 'main';
    this.tabInfo = null;
    this.query = '';
    this.results = [];
    this.detail = null;
    this.revealed = null;
    this.editing = null;
    this.sameLogin = null;
    this.generator = { ...DEFAULT_GENERATOR };
    this.generated = '';
    this.toast = null;
    this.error = null;
    this.busy = false;
    this.vaults = [];
    this.selectedVault = null;
    this.keyFiles = [];
    this.keyFile = null;
    this.usePassword = false;
    this.rememberKeyFile = true;
    this.totp = null;
    this.groups = null;
    this.groupId = null;
    this.typeFilter = null;
    this.siteItems = [];
    this.fillConfirm = null;
    this.fieldValues = {};
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        width: 380px;
        min-height: 220px;
        max-height: 590px;
        overflow-y: auto;
      }
      /* M11: the panel's header band (theme colours, checked for contrast). */
      header {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 12px 10px 12px 14px;
        position: sticky;
        top: 0;
        background: linear-gradient(120deg, var(--hero-from), var(--hero-to));
        color: var(--on-hero);
        z-index: 1;
      }
      header .muted {
        color: inherit;
      }
      header .icon-button {
        color: inherit;
      }
      header .icon-button:hover {
        background: transparent;
        box-shadow: inset 0 0 0 1px var(--on-hero);
      }
      header :focus-visible {
        outline-color: var(--on-hero);
      }
      .avatar {
        flex: none;
        display: inline-grid;
        place-items: center;
        width: 28px;
        height: 28px;
        border-radius: 8px;
        font-size: 13px;
        font-weight: 600;
      }
      header .site {
        flex: 1;
        min-width: 0;
      }
      main {
        padding: 12px 14px 14px;
        display: grid;
        gap: 12px;
      }
      ul.logins {
        list-style: none;
        margin: 0;
        padding: 0;
        display: grid;
        gap: 2px;
      }
      ul.logins li {
        display: flex;
        align-items: center;
        gap: 4px;
        border-radius: 8px;
        padding: 2px 2px 2px 4px;
      }
      ul.logins li:hover {
        background: var(--surface);
      }
      .login-main {
        flex: 1;
        min-width: 0;
        justify-content: flex-start;
        text-align: start;
        color: var(--text);
        padding: 4px 6px;
        min-height: 40px;
        display: grid;
        gap: 0;
      }
      .login-main:hover {
        background: transparent;
      }
      .login-title {
        font-weight: 500;
      }
      .tag {
        font-size: 11px;
        color: var(--warning);
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .field {
        display: grid;
        gap: 2px;
        padding: 6px 0;
        border-bottom: 1px solid var(--divider);
      }
      .field .value {
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .toast {
        position: sticky;
        bottom: 8px;
        margin: 0 14px 10px;
        background: #323232;
        color: #fff;
        padding: 8px 12px;
        border-radius: 8px;
      }
      footer {
        padding: 0 14px 12px;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .generated {
        font-size: 16px;
        padding: 10px;
        border-radius: 8px;
        background: var(--surface);
        min-height: 44px;
      }
      .dialog {
        border: 1px solid var(--divider);
        border-radius: var(--radius);
        padding: 10px;
        display: grid;
        gap: 8px;
        background: var(--surface);
      }
      .type-icon {
        display: inline-flex;
        color: var(--muted);
        padding-inline-start: 4px;
      }
      .types {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .types button {
        min-height: 28px;
        padding: 2px 8px;
        border: 1px solid var(--divider);
        border-radius: 14px;
        font-size: 12px;
        color: var(--text);
        gap: 4px;
      }
      .types button[aria-pressed='true'] {
        background: var(--primary);
        border-color: var(--primary);
        color: var(--on-primary);
      }
      .types button svg {
        width: 16px;
        height: 16px;
      }
      ul.origins {
        margin: 0;
        padding-inline-start: 18px;
      }
    `,
  ];

  override connectedCallback(): void {
    super.connectedCallback();
    chrome.runtime.onMessage.addListener(this.#onMessage);
    chrome.storage.onChanged.addListener(this.#onStorage);
    translator.onChange(() => this.requestUpdate());
    void this.#refresh(true);
  }

  override updated(): void {
    // Dynamically inserted inputs ignore `autofocus`; focus the master password once.
    const first =
      this.renderRoot.querySelector<HTMLInputElement>('#pin') ??
      this.renderRoot.querySelector<HTMLInputElement>('#master');
    if (first && !first.dataset.focused) {
      first.dataset.focused = '1';
      first.focus();
    }
  }

  override disconnectedCallback(): void {
    clearInterval(this.#totpTimer);
    chrome.runtime.onMessage.removeListener(this.#onMessage);
    chrome.storage.onChanged.removeListener(this.#onStorage);
    super.disconnectedCallback();
  }

  // ------------------------------------------------------------ data

  /**
   * Reloads what the popup shows; `first` when it opens. Loads overlapped and
   * an older one could finish last, showing a vault that had just been
   * unlocked as locked again; now they run one at a time and the last one
   * starts after the last change.
   */
  #refresh(first = false): Promise<void> {
    if (first) this.#opening = true;
    return this.#loads();
  }

  async #load(): Promise<void> {
    const first = this.#opening;
    this.#opening = false;
    try {
      const state = await askBackground<UiState>({ kind: 'state' });
      applyLanguage(state.settings.language);
      applyAppearance(state.settings);
      const wasReady = this.state?.status === 'ready';
      this.state = state;
      if (state.vaults?.length) this.vaults = state.vaults;
      if (!this.#canUnlock(this.selectedVault)) this.selectedVault = this.#defaultVault();
      if (state.status === 'locked' && (first || this.vaults.length === 0)) void this.#loadVaults();
      if (state.status === 'ready') {
        // Remote changes and unlocks both arrive here: refresh what is on screen.
        void this.#loadTab();
        if (!wasReady || first) this.results = [];
        else if (this.query.trim()) this.#search(this.query);
      }
      if (state.status !== 'ready') {
        this.view = 'main';
        this.tabInfo = null;
        this.detail = null;
        this.revealed = null;
        this.siteItems = [];
        this.fillConfirm = null;
        this.fieldValues = {};
      }
    } catch (error) {
      this.error = errorKey(errorCode(error));
    }
  }

  async #loadVaults(): Promise<void> {
    try {
      this.vaults = (await askBackground<VaultSummary[] | null>({ kind: 'vault.list' })) ?? [];
      if (!this.#canUnlock(this.selectedVault)) this.selectedVault = this.#defaultVault();
    } catch {
      // Offline: the cached list (from `state`) stays.
    }
    await this.#loadKeyFiles();
  }

  /**
   * Vaults the unlock screen offers: the user's own. A shared vault opens
   * with the sharing key, after the vault keeping it (M9).
   */
  #ownVaults(): VaultSummary[] {
    return this.vaults.filter((vault) => !vault.share);
  }

  /** Whether `vaultId` may stay chosen (any id while no list is known yet). */
  #canUnlock(vaultId: string | null): boolean {
    if (vaultId === null) return false;
    return (
      this.vaults.length === 0 || this.#ownVaults().some((vault) => vault.vault_id === vaultId)
    );
  }

  /** The vault set for this browser if it is one of the user's own, else the first of those. */
  #defaultVault(): string | null {
    const chosen = this.state?.settings.vaultId ?? null;
    if (this.vaults.length === 0) return chosen;
    return this.#canUnlock(chosen) ? chosen : (this.#ownVaults()[0]?.vault_id ?? null);
  }

  #vaultLabel(vaultId: string): string {
    const vault = this.vaults.find((item) => item.vault_id === vaultId);
    if (!vault) return vaultId.slice(0, 8);
    return vault.share ? `${vault.label} ${t('vaults.shared')}` : vault.label;
  }

  /** The vault of an entry when it is not the one unlocked (several vaults open, M9). */
  #otherVault(ref: string): string | null {
    const engine = this.state?.engine;
    if (!engine || engine.openVaultIds.length < 2) return null;
    const { vaultId } = parseEntryRef(ref);
    return vaultId !== null && vaultId !== engine.vaultId ? this.#vaultLabel(vaultId) : null;
  }

  async #loadKeyFiles(): Promise<void> {
    try {
      this.keyFiles = await askBackground<string[]>({ kind: 'vault.key_files' });
    } catch {
      this.keyFiles = [];
    }
  }

  async #pickKeyFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > KEY_FILE_MAX_BYTES) {
      this.error = 'ext.errors.key_file_too_large';
      return;
    }
    this.error = null;
    this.keyFile = { name: file.name, data: bytesToBase64(await file.arrayBuffer()) };
  }

  async #forgetKeyFile(vaultId: string): Promise<void> {
    const left = await this.#run(() =>
      askBackground<string[]>({ kind: 'vault.key_file_forget', vaultId }),
    );
    if (left) {
      this.keyFiles = left;
      this.#showToast('ext.popup.key_file_forgotten');
    }
  }

  async #loadTab(): Promise<void> {
    try {
      const tabId = testTabId();
      this.tabInfo = await askBackground<TabLogins>(
        tabId === undefined ? { kind: 'tab.logins' } : { kind: 'tab.logins', tabId },
      );
      await this.#loadSiteItems();
    } catch (error) {
      this.tabInfo = null;
      this.error = errorKey(errorCode(error));
    }
  }

  /** M10: the user's cards and identities when the page shows card or address fields. */
  async #loadSiteItems(): Promise<void> {
    const forms = this.tabInfo?.forms;
    const kinds = (['card', 'identity'] as const).filter((kind) => forms?.[kind]);
    const lists = await Promise.all(
      kinds.map((type) =>
        askBackground<LoginSummary[]>({ kind: 'entry.search', query: '', type }).catch(
          () => [] as LoginSummary[],
        ),
      ),
    );
    this.siteItems = lists.flat();
  }

  #showToast(key: string, params?: Record<string, string | number>): void {
    this.toast = t(key, params);
    clearTimeout(this.#toastTimer);
    this.#toastTimer = setTimeout(() => (this.toast = null), 3500);
  }

  async #run<T>(task: () => Promise<T>): Promise<T | undefined> {
    this.busy = true;
    this.error = null;
    try {
      return await task();
    } catch (error) {
      this.error = errorKey(errorCode(error));
      return undefined;
    } finally {
      this.busy = false;
    }
  }

  // --------------------------------------------------------- actions

  async #unlock(): Promise<void> {
    const input = this.renderRoot.querySelector<HTMLInputElement>('#master');
    const password = input?.value ?? '';
    const vaultId = this.selectedVault;
    if (!vaultId || !password) return;
    const keyFile = this.keyFile;
    const remember = keyFile !== null && this.rememberKeyFile;
    const status = await this.#run(() =>
      askBackground<EngineStatus>(
        keyFile
          ? {
              kind: 'vault.unlock',
              vaultId,
              password,
              keyFile: keyFile.data,
              rememberKeyFile: remember,
            }
          : { kind: 'vault.unlock', vaultId, password },
      ),
    );
    if (input) input.value = '';
    if (status) {
      this.keyFile = null;
      if (remember) await this.#loadKeyFiles();
      await this.#refresh();
    } else if (
      this.error === 'unlock.wrong_password' &&
      (keyFile !== null || this.keyFiles.includes(vaultId))
    ) {
      this.error = 'ext.popup.wrong_password_key_file';
    }
  }

  /** Session PIN (M5): five tries, then the master password again. */
  async #pinUnlock(): Promise<void> {
    const input = this.renderRoot.querySelector<HTMLInputElement>('#pin');
    const pin = input?.value ?? '';
    const vaultId = this.selectedVault;
    if (!vaultId || !pin) return;
    await this.#run(() => askBackground<EngineStatus>({ kind: 'pin.unlock', vaultId, pin }));
    if (input) input.value = '';
    const error = this.error;
    await this.#refresh();
    this.error = error;
  }

  /**
   * Passkey quick unlock (M5) runs in its own small window: the toolbar
   * popup closes as soon as Windows Hello or a security key dialog opens.
   */
  async #passkeyUnlock(): Promise<void> {
    const vaultId = this.selectedVault;
    if (!vaultId) return;
    const url = chrome.runtime.getURL(`quick-unlock.html?vault=${vaultId}`);
    await this.#run(() =>
      chrome.windows.create({ url, type: 'popup', width: 420, height: 440, focused: true }),
    );
  }

  async #lock(): Promise<void> {
    await this.#run(() => askBackground({ kind: 'vault.lock' }));
    await this.#refresh();
  }

  async #fill(login: LoginSummary): Promise<void> {
    const tabId = this.tabInfo?.tabId;
    if (tabId === undefined) return;
    const done = await this.#run(() =>
      askBackground({ kind: 'tab.fill', tabId, entryId: login.id }),
    );
    if (done) {
      this.#showToast('ext.popup.filled');
      // Like KeePassXC-Browser: the popup closes after filling (test builds keep it open).
      if (!__HASKP_TEST_BUILD__) setTimeout(() => window.close(), 400);
    }
  }

  /** The page shows fields this card or identity can fill (M10). */
  #canFillItem(item: LoginSummary): boolean {
    const forms = this.tabInfo?.forms;
    return isFillableType(item.type) && forms !== undefined && forms[item.type];
  }

  /**
   * M10: a card or identity into the page. When some fields are in other
   * sites' frames the service worker names those sites first; the user
   * allows them in the popup and the fill runs again with that list.
   */
  async #fillItem(item: LoginSummary, allow?: string[]): Promise<void> {
    const tabId = this.tabInfo?.tabId;
    if (tabId === undefined) return;
    this.fillConfirm = null;
    const reply = await this.#run(() =>
      askBackground<ItemFillReply>(
        allow
          ? { kind: 'tab.fill_item', tabId, entryId: item.id, allow }
          : { kind: 'tab.fill_item', tabId, entryId: item.id },
      ),
    );
    if (!reply) return;
    if ('confirm' in reply) {
      this.fillConfirm = { item, origins: reply.confirm };
      return;
    }
    this.#showToast('ext.popup.filled');
    if (!__HASKP_TEST_BUILD__) setTimeout(() => window.close(), 400);
  }

  /** M10: one field of a typed item to the clipboard; concealed ones are cleared later. */
  async #copyField(entryId: string, field: string, concealed: boolean): Promise<void> {
    const result = await this.#run(() =>
      askBackground<{ copied: boolean }>({ kind: 'entry.copy_field', entryId, field }),
    );
    if (!result) return;
    if (!result.copied) this.#showToast('clipboard.failed');
    else if (!concealed) this.#showToast('clipboard.copied_no_clear');
    else {
      const seconds = this.state?.settings.clipboardClearSeconds ?? 0;
      this.#showToast(seconds > 0 ? 'clipboard.copied' : 'clipboard.copied_no_clear', { seconds });
    }
  }

  /** M10: shows or hides one concealed field of the typed item in the details. */
  async #toggleField(entryId: string, field: string): Promise<void> {
    if (field in this.fieldValues) {
      const { [field]: _hidden, ...rest } = this.fieldValues;
      this.fieldValues = rest;
      return;
    }
    const result = await this.#run(() =>
      askBackground<{ value: string }>({ kind: 'entry.reveal_field', entryId, field }),
    );
    if (result) this.fieldValues = { ...this.fieldValues, [field]: result.value };
  }

  /** M10: the search's type filter; picking the selected type again shows every type. */
  #setTypeFilter(type: ItemType): void {
    this.typeFilter = this.typeFilter === type ? null : type;
    // Until the search answers, the list keeps only rows of the new type (never another type's).
    const filter = this.typeFilter;
    if (filter !== null) this.results = this.results.filter((item) => item.type === filter);
    this.#search(this.query);
  }

  async #copy(entryId: string, field: 'UserName' | 'Password'): Promise<void> {
    const result = await this.#run(() =>
      askBackground<{ copied: boolean }>({ kind: 'entry.copy', entryId, field }),
    );
    if (!result) return;
    if (!result.copied) this.#showToast('clipboard.failed');
    else if (field === 'UserName') this.#showToast('ext.popup.copied_username');
    else {
      const seconds = this.state?.settings.clipboardClearSeconds ?? 0;
      this.#showToast(seconds > 0 ? 'clipboard.copied' : 'clipboard.copied_no_clear', { seconds });
    }
  }

  async #openDetail(login: LoginSummary): Promise<void> {
    const detail = await this.#run(() =>
      askBackground<LoginDetail>({ kind: 'entry.detail', entryId: login.id }),
    );
    if (!detail) return;
    this.detail = detail;
    this.revealed = null;
    this.fieldValues = {};
    this.view = 'detail';
    this.#watchTotp(detail);
  }

  /** Shows the details' TOTP code and keeps it current while the details are open. */
  #watchTotp(detail: LoginDetail): void {
    clearInterval(this.#totpTimer);
    this.totp = null;
    if (!detail.hasTotp) return;
    const load = async () => {
      if (this.view !== 'detail' || this.detail?.id !== detail.id) {
        clearInterval(this.#totpTimer);
        return;
      }
      this.totp = await askBackground<TotpCode>({ kind: 'entry.totp', entryId: detail.id }).catch(
        () => null,
      );
    };
    void load();
    this.#totpTimer = setInterval(() => {
      if (!this.totp) return;
      if (this.totp.remaining <= 1) void load();
      else this.totp = { ...this.totp, remaining: this.totp.remaining - 1 };
    }, 1000);
  }

  async #copyTotp(entryId: string): Promise<void> {
    const result = await this.#run(() =>
      askBackground<{ copied: boolean }>({ kind: 'entry.copy_totp', entryId }),
    );
    if (result) this.#showToast(result.copied ? 'ext.popup.copied_totp' : 'clipboard.failed');
  }

  async #fillTotp(entryId: string): Promise<void> {
    const tabId = this.tabInfo?.tabId;
    if (tabId === undefined) return;
    const done = await this.#run(() => askBackground({ kind: 'tab.fill_totp', tabId, entryId }));
    if (done) {
      this.#showToast('ext.popup.filled');
      if (!__HASKP_TEST_BUILD__) setTimeout(() => window.close(), 400);
    }
  }

  async #delete(): Promise<void> {
    const detail = this.detail;
    if (!detail) return;
    if (!confirm(t('ext.popup.delete_confirm', { title: detail.title || detail.url }))) return;
    const done = await this.#run(() => askBackground({ kind: 'entry.delete', entryId: detail.id }));
    if (!done) return;
    this.detail = null;
    this.view = 'main';
    this.#showToast('ext.popup.deleted');
    void this.#loadTab();
    if (this.query) this.#search(this.query);
  }

  async #chooseFields(): Promise<void> {
    const tabId = this.tabInfo?.tabId;
    if (tabId === undefined) return;
    // The page shows the chooser; close the popup so the user can click there.
    const started = askBackground({ kind: 'tab.choose_fields', tabId });
    if (!__HASKP_TEST_BUILD__) setTimeout(() => window.close(), 100);
    await this.#run(() => started);
  }

  async #toggleReveal(): Promise<void> {
    if (this.revealed !== null) {
      this.revealed = null;
      return;
    }
    const detail = this.detail;
    if (!detail) return;
    const result = await this.#run(() =>
      askBackground<{ password: string }>({ kind: 'entry.reveal', entryId: detail.id }),
    );
    if (result) this.revealed = result.password;
  }

  #search(query: string): void {
    this.query = query;
    clearTimeout(this.#searchTimer);
    const type = this.typeFilter;
    // With a type filter an empty query lists that type (M10).
    if (!query.trim() && type === null) {
      this.results = [];
      return;
    }
    this.#searchTimer = setTimeout(async () => {
      const results = await this.#run(() =>
        askBackground<LoginSummary[]>(
          type === null
            ? { kind: 'entry.search', query: query.trim() }
            : { kind: 'entry.search', query: query.trim(), type },
        ),
      );
      if (results && this.query === query && this.typeFilter === type) this.results = results;
    }, 150);
  }

  #startAdd(): void {
    const origin = this.tabInfo?.origin ?? '';
    this.editing = {
      entryId: null,
      fields: { ...EMPTY_ENTRY, url: origin, title: hostOf(origin) },
    };
    this.sameLogin = null;
    this.#returnTo = 'main';
    this.view = 'edit';
    this.groupId = this.state?.settings.defaultGroup ?? null;
    void askBackground<GroupChoice[]>({ kind: 'vault.groups' })
      .then((groups) => (this.groups = groups))
      .catch(() => (this.groups = null));
  }

  async #startEdit(): Promise<void> {
    const detail = this.detail;
    if (!detail) return;
    const password =
      this.revealed ??
      (
        await this.#run(() =>
          askBackground<{ password: string }>({ kind: 'entry.reveal', entryId: detail.id }),
        )
      )?.password;
    if (password === undefined) return;
    this.editing = {
      entryId: detail.id,
      fields: {
        title: detail.title,
        url: detail.url,
        userName: detail.userName,
        password,
        notes: detail.notes,
      },
    };
    this.sameLogin = null;
    this.#returnTo = 'detail';
    this.view = 'edit';
  }

  #readForm(): EntryInput {
    const value = (name: string): string =>
      this.renderRoot.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)
        ?.value ?? '';
    return {
      title: value('title'),
      url: value('url'),
      userName: value('userName'),
      password: value('password'),
      notes: value('notes'),
    };
  }

  async #getFromPage(): Promise<void> {
    const tabId = this.tabInfo?.tabId;
    if (tabId === undefined || !this.editing) return;
    const form = await this.#run(() => askBackground<PageForm>({ kind: 'tab.read', tabId }));
    if (!form) return;
    const current = this.#readForm();
    if (!form.userName && !form.password) {
      this.#showToast('ext.popup.nothing_on_page');
      return;
    }
    this.editing = {
      ...this.editing,
      fields: {
        ...current,
        url: form.url,
        title: current.title || form.title,
        userName: form.userName || current.userName,
        password: form.password || current.password,
      },
    };
    this.#showToast('ext.popup.got_from_page');
  }

  async #save(forceNew = false): Promise<void> {
    const editing = this.editing;
    if (!editing) return;
    const fields = this.#readForm();
    if (!fields.title.trim() && !fields.url.trim()) {
      this.error = 'entry.need_title_or_url';
      return;
    }
    if (editing.entryId === null && !forceNew && fields.userName) {
      const same = await this.#run(() =>
        askBackground<{ entryId: string | null }>({
          kind: 'entry.same',
          url: fields.url,
          userName: fields.userName,
        }),
      );
      if (same?.entryId) {
        this.editing = { ...editing, fields };
        this.sameLogin = { entryId: same.entryId, userName: fields.userName };
        return;
      }
    }
    const saved = await this.#run(() =>
      editing.entryId === null
        ? askBackground<{ entryId: string }>({ kind: 'entry.add', fields, groupId: this.groupId })
        : askBackground<{ entryId: string }>({
            kind: 'entry.update',
            entryId: editing.entryId,
            fields,
          }),
    );
    if (!saved) return;
    this.#afterSave();
  }

  async #updateSame(): Promise<void> {
    const same = this.sameLogin;
    const editing = this.editing;
    if (!same || !editing) return;
    const { password, notes } = editing.fields;
    const fields: Partial<EntryInput> = notes ? { password, notes } : { password };
    const saved = await this.#run(() =>
      askBackground<{ entryId: string }>({ kind: 'entry.update', entryId: same.entryId, fields }),
    );
    if (saved) this.#afterSave();
  }

  #afterSave(): void {
    this.editing = null;
    this.sameLogin = null;
    this.detail = null;
    this.revealed = null;
    this.view = 'main';
    this.#showToast('ext.popup.saved');
    void this.#loadTab();
    if (this.query) this.#search(this.query);
  }

  #regenerate(): void {
    try {
      this.generated = generatePassword(this.generator);
    } catch {
      this.generated = '';
    }
  }

  #openGenerator(returnTo: View): void {
    if (this.view === 'edit' && this.editing)
      this.editing = { ...this.editing, fields: this.#readForm() };
    this.#returnTo = returnTo;
    this.view = 'generator';
    this.#regenerate();
  }

  #useGenerated(): void {
    const password = this.generated;
    if (!password) return;
    const base = this.editing ?? {
      entryId: null,
      fields: {
        ...EMPTY_ENTRY,
        url: this.tabInfo?.origin ?? '',
        title: hostOf(this.tabInfo?.origin ?? null),
      },
    };
    this.editing = { ...base, fields: { ...base.fields, password } };
    this.view = 'edit';
  }

  async #copyGenerated(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.generated);
      this.#showToast('clipboard.copied_no_clear');
    } catch {
      this.#showToast('clipboard.failed');
    }
  }

  #openOptions(): void {
    void chrome.runtime.openOptionsPage();
  }

  #openPanel(): void {
    const server = this.state?.settings.servers[0];
    if (server) void chrome.tabs.create({ url: `${server}/secure-keypass` });
  }

  async #exportPending(vaultId?: string): Promise<void> {
    const file = await this.#run(() =>
      askBackground<{ name: string; base64: string } | null>({
        kind: 'vault.export_pending',
        ...(vaultId ? { vaultId } : {}),
      }),
    );
    if (!file) return;
    const bytes = Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  async #discardPending(vaultId?: string): Promise<void> {
    if (!confirm(t('unlock.discard_pending_confirm'))) return;
    await this.#run(() =>
      askBackground({ kind: 'vault.discard_pending', ...(vaultId ? { vaultId } : {}) }),
    );
    await this.#refresh();
  }

  // ---------------------------------------------------------- render

  override render(): TemplateResult {
    const state = this.state;
    return html`
      ${this.#header()}
      <main aria-busy=${this.busy ? 'true' : 'false'}>
        ${state === null ? html`<p class="muted">${t('common.loading')}</p>` : this.#body(state)}
        ${this.error ? html`<p class="error" role="alert">${t(this.error)}</p>` : nothing}
      </main>
      ${state?.status === 'ready' ? this.#footer(state.engine) : nothing}
      ${this.toast ? html`<div class="toast" role="status">${this.toast}</div>` : nothing}
    `;
  }

  #header(): TemplateResult {
    const ready = this.state?.status === 'ready';
    const origin = this.tabInfo?.origin ?? null;
    return html`<header>
      ${
        this.view !== 'main'
          ? html`<button
              class="icon-button"
              aria-label=${t('ext.popup.back')}
              title=${t('ext.popup.back')}
              @click=${() => (this.view = this.view === 'edit' || this.view === 'generator' ? this.#returnTo : 'main')}
            >
              ${icon(mdiArrowLeft)}
            </button>`
          : html`${icon(mdiKeyOutline)}`
      }
      <div class="site">
        <h1 class="ellipsis">${t('common.app_name')}</h1>
        ${ready && origin ? html`<div class="small muted ellipsis" id="site-host">${hostOf(origin)}</div>` : nothing}
      </div>
      ${
        ready
          ? html`<button
              class="icon-button"
              id="lock"
              aria-label=${t('common.lock')}
              title=${t('common.lock')}
              @click=${() => void this.#lock()}
            >
              ${icon(mdiLockOutline)}
            </button>`
          : nothing
      }
      <button
        class="icon-button"
        aria-label=${t('common.settings')}
        title=${t('common.settings')}
        @click=${() => this.#openOptions()}
      >
        ${icon(mdiCogOutline)}
      </button>
    </header>`;
  }

  #body(state: UiState): TemplateResult {
    switch (state.status) {
      case 'not_configured':
        return this.#callToAction('ext.popup.setup_title', 'ext.popup.setup_body');
      case 'login_needed':
        return this.#callToAction('ext.popup.login_title', 'ext.popup.login_body');
      case 'locked':
        return this.#lockedView(state);
      case 'ready':
        switch (this.view) {
          case 'detail':
            return this.#detailView();
          case 'edit':
            return this.#editView();
          case 'generator':
            return this.#generatorView();
          default:
            return this.#mainView(state);
        }
    }
  }

  #callToAction(title: string, body: string): TemplateResult {
    return html`<section class="stack">
      <h2>${t(title)}</h2>
      <p class="muted">${t(body)}</p>
      <div>
        <button class="primary" @click=${() => this.#openOptions()}>
          ${t('ext.popup.open_settings')}
        </button>
      </div>
    </section>`;
  }

  #lockedView(state: UiState): TemplateResult {
    const engine = state.engine;
    const own = this.#ownVaults();
    if (own.length === 0) {
      // Only shared vaults: they open with the sharing key kept in one of the user's own.
      return html`<section class="stack">
        <h2>${t('unlock.title')}</h2>
        <p class="muted">
          ${this.vaults.length === 0 ? t('ext.popup.no_vaults') : t('sharing.needs_key')}
        </p>
        <div class="actions">
          <button class="outlined" @click=${() => this.#openPanel()}>
            ${t('ext.popup.open_panel')}
          </button>
          <button @click=${() => void this.#loadVaults()}>
            ${icon(mdiSync)} ${t('ext.options.refresh')}
          </button>
        </div>
      </section>`;
    }
    return html`<section class="stack">
      <h2>${t('unlock.title')}</h2>
      ${this.#notices(engine?.notices ?? [])}
      ${engine?.pending ? html`<p class="notice warning small">${t('unlock.pending_notice')}</p>` : nothing}
      ${
        own.length > 1
          ? html`<label
              >${t('unlock.vault_label')}
              <select
                id="vault"
                @change=${(event: Event) => {
                  this.selectedVault = (event.target as HTMLSelectElement).value;
                  this.keyFile = null;
                }}
              >
                ${own.map(
                  (vault) =>
                    html`<option
                      value=${vault.vault_id}
                      ?selected=${vault.vault_id === this.selectedVault}
                    >
                      ${vault.label}
                    </option>`,
                )}
              </select>
            </label>`
          : html`<p class="muted ellipsis">${own[0]?.label}</p>`
      }
      ${this.#quickUnlock(state)}
      ${
        this.#pinFor(state)
          ? nothing
          : html`<label
                >${t('unlock.password_label')}
                <input
                  id="master"
                  type="password"
                  autocomplete="current-password"
                  @keydown=${onEnter(() => void this.#unlock())}
                />
              </label>
              ${this.#keyFileField()}
              <div>
                <button
                  class="primary"
                  id="unlock"
                  ?disabled=${this.busy}
                  @click=${() => void this.#unlock()}
                >
                  ${this.busy ? t('unlock.unlocking') : t('unlock.submit')}
                </button>
              </div>`
      }
    </section>`;
  }

  /** The session PIN of the selected vault, unless the user asked for the password. */
  #pinFor(state: UiState): { attemptsLeft: number } | null {
    const pin = state.quick?.pin;
    if (!pin || this.usePassword || pin.vaultId !== this.selectedVault) return null;
    return pin;
  }

  /** PIN field and passkey button when this browser has them for the vault (M5). */
  #quickUnlock(state: UiState): TemplateResult | typeof nothing {
    const pin = this.#pinFor(state);
    const passkey =
      this.selectedVault !== null &&
      (state.quick?.passkeyVaults ?? []).includes(this.selectedVault);
    if (!pin && !passkey) return nothing;
    return html`${
      pin
        ? html`<label
              >${t('ext.quick.pin_label')}
              <input
                id="pin"
                type="password"
                inputmode="numeric"
                autocomplete="off"
                @keydown=${onEnter(() => void this.#pinUnlock())}
              />
            </label>
            <p class="muted small" id="pin-attempts">
              ${t('ext.quick.pin_attempts', { count: pin.attemptsLeft })}
            </p>
            <div class="actions">
              <button
                class="primary"
                id="pin-unlock"
                ?disabled=${this.busy}
                @click=${() => void this.#pinUnlock()}
              >
                ${this.busy ? t('unlock.unlocking') : t('ext.quick.pin_submit')}
              </button>
              <button id="use-password" @click=${() => (this.usePassword = true)}>
                ${t('ext.quick.use_password')}
              </button>
            </div>`
        : nothing
    }
    ${
      passkey
        ? html`<div>
            <button
              class="outlined"
              id="passkey-unlock"
              ?disabled=${this.busy}
              @click=${() => void this.#passkeyUnlock()}
            >
              ${icon(mdiFingerprint)} ${t('ext.quick.passkey_submit')}
            </button>
          </div>`
        : nothing
    }`;
  }

  /**
   * Key file for the unlock (PARITY A): the one this browser remembers, or a
   * file chosen now, kept in this browser only when asked to.
   */
  #keyFileField(): TemplateResult {
    const vaultId = this.selectedVault;
    if (vaultId && this.keyFiles.includes(vaultId)) {
      return html`<div class="row small" id="key-file-remembered">
        ${icon(mdiFileKeyOutline)}
        <span class="grow">${t('ext.popup.key_file_remembered')}</span>
        <button id="key-file-forget" @click=${() => void this.#forgetKeyFile(vaultId)}>
          ${t('ext.popup.key_file_forget')}
        </button>
      </div>`;
    }
    if (this.keyFile) {
      return html`<div class="stack">
        <div class="row small">
          ${icon(mdiFileKeyOutline)}
          <span class="grow ellipsis" id="key-file-name">${this.keyFile.name}</span>
          <button
            class="icon-button"
            aria-label=${t('unlock.key_file_clear')}
            title=${t('unlock.key_file_clear')}
            @click=${() => (this.keyFile = null)}
          >
            ${icon(mdiClose)}
          </button>
        </div>
        <label class="check small">
          <input
            type="checkbox"
            id="remember-key-file"
            .checked=${this.rememberKeyFile}
            @change=${(event: Event) =>
              (this.rememberKeyFile = (event.target as HTMLInputElement).checked)}
          />
          ${t('ext.popup.key_file_remember')}
        </label>
      </div>`;
    }
    return html`<label class="file-button small">
      ${icon(mdiFileKeyOutline)} ${t('unlock.key_file')}
      <input type="file" id="key-file" @change=${(event: Event) => void this.#pickKeyFile(event)} />
    </label>`;
  }

  #notices(notices: Notice[]): TemplateResult | typeof nothing {
    if (notices.length === 0) return nothing;
    return html`${notices.map((notice) => {
      const text = t(notice.key, notice.params);
      // A notice about a vault other than the unlocked one names it (M9).
      const vault = notice.vaultId ? String(notice.params?.vault ?? '') : '';
      const scope = notice.vaultId ? { vaultId: notice.vaultId } : {};
      return html`<div
        class="notice ${notice.tone}"
        role="status"
        data-vault=${notice.vaultId ?? ''}
      >
        ${icon(mdiAlertOutline)}
        <div class="grow stack">
          ${vault && !text.includes(vault) ? html`<p class="small ellipsis"><strong>${vault}</strong></p>` : nothing}
          <p>${text}</p>
          ${
            notice.key === 'sync.rolled_back'
              ? html`<div class="actions">
                  <button
                    class="outlined"
                    @click=${() =>
                      void this.#run(() =>
                        askBackground({ kind: 'vault.rollback', choice: 'keep_mine', ...scope }),
                      )}
                  >
                    ${t('sync.keep_mine')}
                  </button>
                  <button
                    class="outlined"
                    @click=${() =>
                      void this.#run(() =>
                        askBackground({ kind: 'vault.rollback', choice: 'use_server', ...scope }),
                      )}
                  >
                    ${t('sync.use_server')}
                  </button>
                </div>`
              : nothing
          }
          ${
            notice.key === 'unlock.pending_unreadable'
              ? html`<div class="actions">
                  <button class="outlined" @click=${() => void this.#exportPending(notice.vaultId)}>
                    ${icon(mdiTrayArrowDown)} ${t('unlock.download_pending')}
                  </button>
                  <button class="danger" @click=${() => void this.#discardPending(notice.vaultId)}>
                    ${t('unlock.discard_pending')}
                  </button>
                </div>`
              : nothing
          }
        </div>
        <button
          class="icon-button"
          aria-label=${t('common.close')}
          @click=${() =>
            void this.#run(() =>
              askBackground({ kind: 'notice.dismiss', key: notice.key, ...scope }),
            )}
        >
          ${icon(mdiClose)}
        </button>
      </div>`;
    })}`;
  }

  #loginRow(login: LoginSummary, canFill: boolean): TemplateResult {
    const title = login.title || hostOf(login.url) || t('table.untitled');
    const vault = this.#otherVault(login.id);
    const avatar = siteAvatar(login.url, login.title);
    return html`<li data-entry=${login.id}>
      <span
        class="avatar"
        aria-hidden="true"
        style=${styleMap({ background: avatar.background, color: avatar.foreground })}
        >${avatar.letter || '?'}</span
      >
      <button
        class="login-main"
        title=${canFill ? t('ext.popup.fill_named', { title }) : t('ext.popup.details')}
        @click=${() => (canFill ? void this.#fill(login) : void this.#openDetail(login))}
      >
        <span class="login-title ellipsis">${title}</span>
        <span class="small muted ellipsis"
          >${login.userName || '—'}${login.groupName ? ` · ${login.groupName}` : ''}${
            vault ? ` · ${vault}` : ''
          }</span
        >
        ${login.insecure ? html`<span class="tag">${t('ext.popup.insecure_login')}</span>` : nothing}
      </button>
      ${
        canFill
          ? html`<button class="primary fill" @click=${() => void this.#fill(login)}>
              ${t('ext.popup.fill')}
            </button>`
          : nothing
      }
      <button
        class="icon-button"
        aria-label=${t('table.copy_username')}
        title=${t('table.copy_username')}
        @click=${() => void this.#copy(login.id, 'UserName')}
      >
        ${icon(mdiAccountOutline)}
      </button>
      <button
        class="icon-button"
        aria-label=${t('table.copy_password')}
        title=${t('table.copy_password')}
        @click=${() => void this.#copy(login.id, 'Password')}
      >
        ${icon(mdiContentCopy)}
      </button>
      <button
        class="icon-button"
        aria-label=${t('ext.popup.details')}
        title=${t('ext.popup.details')}
        @click=${() => void this.#openDetail(login)}
      >
        ${icon(mdiFormTextboxPassword)}
      </button>
    </li>`;
  }

  /** A search result: a login row, or a typed item's row (M10). */
  #itemRow(item: LoginSummary, fillableLogins: ReadonlySet<string>): TemplateResult {
    return item.type === 'login'
      ? this.#loginRow(item, fillableLogins.has(item.id))
      : this.#typedRow(item);
  }

  /** M10: a card, identity, note or Wi-Fi network, with its list line and no secrets. */
  #typedRow(item: LoginSummary): TemplateResult {
    const title = item.title || t(`types.${item.type}`);
    const vault = this.#otherVault(item.id);
    const canFill = this.#canFillItem(item);
    const meta = [item.subtitle, item.groupName, vault ?? ''].filter(Boolean).join(' · ');
    const copy = ROW_COPY[item.type];
    const copyLabel = copy ? t('types.copy_field', { field: t(`types.fields.${copy.label}`) }) : '';
    return html`<li data-entry=${item.id} data-type=${item.type}>
      <span class="type-icon" aria-hidden="true">${icon(TYPE_PICTURES[item.type])}</span>
      <button
        class="login-main"
        title=${canFill ? t('ext.popup.fill_named', { title }) : t('ext.popup.details')}
        @click=${() => (canFill ? void this.#fillItem(item) : void this.#openDetail(item))}
      >
        <span class="login-title ellipsis">${title}</span>
        <span class="small muted ellipsis"
          >${t(`types.${item.type}`)}${meta ? ` · ${meta}` : ''}</span
        >
      </button>
      ${
        canFill
          ? html`<button class="primary fill" @click=${() => void this.#fillItem(item)}>
              ${t('ext.popup.fill')}
            </button>`
          : nothing
      }
      ${
        copy
          ? html`<button
              class="icon-button"
              aria-label=${copyLabel}
              title=${copyLabel}
              @click=${() => void this.#copyField(item.id, copy.field, true)}
            >
              ${icon(mdiContentCopy)}
            </button>`
          : nothing
      }
      <button
        class="icon-button"
        aria-label=${t('ext.popup.details')}
        title=${t('ext.popup.details')}
        @click=${() => void this.#openDetail(item)}
      >
        ${icon(mdiFormTextboxPassword)}
      </button>
    </li>`;
  }

  /** M10: asks before a card or identity goes into other sites' frames. */
  #fillConfirmBox(): TemplateResult | typeof nothing {
    const confirm = this.fillConfirm;
    if (!confirm) return nothing;
    return html`<section class="dialog" id="fill-confirm" aria-labelledby="fill-confirm-title">
      <h3 id="fill-confirm-title">${t('ext.popup.fill_confirm_title')}</h3>
      <p class="small">${t('ext.popup.fill_confirm_body')}</p>
      <ul class="origins small" id="fill-confirm-origins">
        ${confirm.origins.map((origin) => html`<li>${hostOf(origin)}</li>`)}
      </ul>
      <div class="actions">
        <button
          class="primary"
          id="fill-confirm-yes"
          @click=${() => void this.#fillItem(confirm.item, confirm.origins)}
        >
          ${t('ext.popup.fill')}
        </button>
        <button class="outlined" id="fill-confirm-no" @click=${() => (this.fillConfirm = null)}>
          ${t('common.cancel')}
        </button>
      </div>
    </section>`;
  }

  /** M10: the search's type filter, as toggle buttons. */
  #typeChips(): TemplateResult {
    return html`<div class="types" role="group" aria-label=${t('types.label')} id="type-filter">
      ${ITEM_TYPES.map(
        (type) =>
          html`<button
            data-type=${type}
            aria-pressed=${this.typeFilter === type ? 'true' : 'false'}
            @click=${() => this.#setTypeFilter(type)}
          >
            ${icon(TYPE_PICTURES[type])} ${t(`types.${type}`)}
          </button>`,
      )}
    </div>`;
  }

  #mainView(state: UiState): TemplateResult {
    const engine = state.engine;
    const tab = this.tabInfo;
    const fillable = new Set(tab?.logins.map((login) => login.id) ?? []);
    return html`
      ${this.#notices(engine?.notices ?? [])}
      ${engine?.offline ? html`<p class="notice warning small">${t('ext.popup.offline')}</p>` : nothing}
      ${
        engine && engine.openVaultIds.length > 1
          ? html`<p class="small muted ellipsis" id="open-vaults">
              ${t('ext.popup.open_vaults', {
                list: engine.openVaultIds.map((id) => this.#vaultLabel(id)).join(' · '),
              })}
            </p>`
          : nothing
      }
      <section class="stack" aria-labelledby="site-heading">
        <h3 id="site-heading">${t('ext.popup.this_site')}</h3>
        ${tab?.insecure ? html`<p class="notice warning small">${t('ext.popup.insecure_page')}</p>` : nothing}
        ${
          !tab
            ? html`<p class="muted small">${t('common.loading')}</p>`
            : !tab.origin
              ? html`<p class="muted small">${t('ext.popup.not_a_website')}</p>`
              : tab.logins.length === 0
                ? html`<p class="muted small" id="no-logins">
                    ${t('ext.popup.no_logins', { host: hostOf(tab.origin) })}
                  </p>`
                : html`<ul class="logins" id="site-logins">
                    ${tab.logins.map((login) => this.#loginRow(login, true))}
                  </ul>`
        }
      </section>
      ${this.#fillConfirmBox()}
      ${
        this.siteItems.length > 0
          ? html`<section class="stack" aria-labelledby="site-items-heading">
              <h3 id="site-items-heading">${t('ext.popup.for_forms')}</h3>
              <ul class="logins" id="site-items">
                ${this.siteItems.map((item) => this.#typedRow(item))}
              </ul>
            </section>`
          : nothing
      }
      <section class="stack">
        <label class="row">
          ${icon(mdiMagnify)}
          <input
            id="search"
            class="grow"
            type="search"
            placeholder=${t('vault.search_placeholder')}
            aria-label=${t('ext.popup.search')}
            .value=${this.query}
            @input=${(event: Event) => this.#search((event.target as HTMLInputElement).value)}
          />
        </label>
        ${this.#typeChips()}
        ${
          this.query.trim() || this.typeFilter !== null
            ? this.results.length === 0
              ? html`<p class="muted small" id="no-results">
                  ${
                    this.query.trim()
                      ? t('vault.no_results', { query: this.query.trim() })
                      : t('ext.popup.no_items')
                  }
                </p>`
              : html`<ul class="logins" id="search-results">
                  ${this.results.map((item) => this.#itemRow(item, fillable))}
                </ul>`
            : nothing
        }
      </section>
      <div class="actions">
        <button class="outlined" id="add" @click=${() => this.#startAdd()}>
          ${icon(mdiPlus)} ${t('vault.add')}
        </button>
        <button class="outlined" id="generator" @click=${() => this.#openGenerator('main')}>
          ${icon(mdiDiceMultipleOutline)} ${t('ext.popup.generator')}
        </button>
        ${
          // Firefox has no page script to choose fields with (M10).
          tab?.origin && !__HASKP_FIREFOX__
            ? html`<button
                class="icon-button"
                id="choose-fields"
                aria-label=${t('ext.popup.choose_fields')}
                title=${t('ext.popup.choose_fields')}
                @click=${() => void this.#chooseFields()}
              >
                ${icon(mdiChooseFields)}
              </button>`
            : nothing
        }
      </div>
    `;
  }

  #detailView(): TemplateResult {
    const detail = this.detail;
    if (!detail) return html``;
    if (detail.type !== 'login') return this.#typedDetail(detail);
    const canFill = this.tabInfo?.logins.some((login) => login.id === detail.id) ?? false;
    return html`<section class="stack" id="detail">
      <h2 class="ellipsis">${detail.title || t('table.untitled')}</h2>
      ${detail.groupName ? html`<p class="small muted">${t('ext.popup.group', { name: detail.groupName })}</p>` : nothing}
      ${
        this.#otherVault(detail.id)
          ? html`<p class="small muted" id="detail-vault">
              ${t('ext.popup.vault_name', { name: this.#otherVault(detail.id)! })}
            </p>`
          : nothing
      }
      <div class="field">
        <span class="small muted">${t('entry.username_label')}</span>
        <div class="value">
          <span class="grow ellipsis" id="detail-username">${detail.userName || '—'}</span>
          <button
            class="icon-button"
            aria-label=${t('table.copy_username')}
            @click=${() => void this.#copy(detail.id, 'UserName')}
          >
            ${icon(mdiContentCopy)}
          </button>
        </div>
      </div>
      <div class="field">
        <span class="small muted">${t('entry.password_label')}</span>
        <div class="value">
          <span class="grow mono" id="detail-password" ?data-revealed=${this.revealed !== null}>
            ${this.revealed ?? (detail.hasPassword ? '••••••••' : '—')}
          </span>
          <button
            class="icon-button"
            aria-label=${this.revealed === null ? t('table.reveal') : t('table.conceal')}
            @click=${() => void this.#toggleReveal()}
          >
            ${icon(this.revealed === null ? mdiEyeOutline : mdiEyeOffOutline)}
          </button>
          <button
            class="icon-button"
            aria-label=${t('table.copy_password')}
            @click=${() => void this.#copy(detail.id, 'Password')}
          >
            ${icon(mdiContentCopy)}
          </button>
        </div>
      </div>
      ${
        detail.hasTotp
          ? html`<div class="field" id="detail-totp">
              <span class="small muted">${t('ext.popup.totp')}</span>
              <div class="value">
                <span class="grow mono" id="detail-totp-code">${this.totp?.code ?? '······'}</span>
                ${
                  this.totp
                    ? html`<span class="small muted"
                        >${t('ext.popup.totp_left', { seconds: this.totp.remaining })}</span
                      >`
                    : nothing
                }
                <button
                  class="icon-button"
                  aria-label=${t('ext.popup.copy_totp')}
                  title=${t('ext.popup.copy_totp')}
                  @click=${() => void this.#copyTotp(detail.id)}
                >
                  ${icon(mdiContentCopy)}
                </button>
                ${
                  canFill
                    ? html`<button
                        class="icon-button"
                        id="fill-totp"
                        aria-label=${t('ext.popup.fill_totp')}
                        title=${t('ext.popup.fill_totp')}
                        @click=${() => void this.#fillTotp(detail.id)}
                      >
                        ${icon(mdiTimerOutline)}
                      </button>`
                    : nothing
                }
              </div>
            </div>`
          : nothing
      }
      <div class="field">
        <span class="small muted">${t('entry.url_label')}</span>
        <span class="ellipsis">${detail.url || '—'}</span>
      </div>
      ${
        detail.notes
          ? html`<div class="field">
              <span class="small muted">${t('entry.notes_label')}</span>
              <span class="notes">${detail.notes}</span>
            </div>`
          : nothing
      }
      <p class="small muted">
        ${t('entry.modified_at', { date: translator.formatDateTime(detail.modified) })}
      </p>
      <div class="actions">
        ${
          canFill
            ? html`<button class="primary" @click=${() => void this.#fill(detail)}>
                ${t('ext.popup.fill')}
              </button>`
            : nothing
        }
        <button class="outlined" id="edit" @click=${() => void this.#startEdit()}>
          ${icon(mdiPencilOutline)} ${t('common.edit')}
        </button>
        <button class="danger" id="delete" @click=${() => void this.#delete()}>
          ${icon(mdiDeleteOutline)} ${t('ext.popup.delete')}
        </button>
      </div>
    </section>`;
  }

  /**
   * M10: a typed item's details: its fields (concealed ones on request),
   * notes, fill when the page has its kind of field, and editing in the
   * Home Assistant panel (the popup edits logins only).
   */
  #typedDetail(detail: LoginDetail): TemplateResult {
    const canFill = this.#canFillItem(detail);
    const vault = this.#otherVault(detail.id);
    return html`<section class="stack" id="detail" data-type=${detail.type}>
      <h2 class="ellipsis">${detail.title || t(`types.${detail.type}`)}</h2>
      <p class="small muted" id="detail-type">
        ${t(`types.${detail.type}`)}${detail.groupName ? ` · ${detail.groupName}` : ''}${
          vault ? ` · ${vault}` : ''
        }
      </p>
      ${this.#fillConfirmBox()}
      ${detail.fields.map((field) => {
        const label = t(`types.fields.${field.label}`);
        const concealed = field.kind === 'concealed';
        const shown = concealed ? this.fieldValues[field.name] : field.value;
        const text =
          field.kind === 'flag'
            ? t('types.yes')
            : shown === undefined || shown === null
              ? '••••••••'
              : shown;
        return html`<div class="field" data-field=${field.name}>
          <span class="small muted">${label}</span>
          <div class="value">
            <span class="grow ${concealed ? 'mono' : 'ellipsis'}">${text}</span>
            ${
              concealed
                ? html`<button
                    class="icon-button"
                    aria-label=${
                      shown === undefined
                        ? t('types.show_field', { field: label })
                        : t('types.hide_field', { field: label })
                    }
                    @click=${() => void this.#toggleField(detail.id, field.name)}
                  >
                    ${icon(shown === undefined ? mdiEyeOutline : mdiEyeOffOutline)}
                  </button>`
                : nothing
            }
            ${
              field.kind === 'flag'
                ? nothing
                : html`<button
                    class="icon-button"
                    aria-label=${t('types.copy_field', { field: label })}
                    @click=${() => void this.#copyField(detail.id, field.name, concealed)}
                  >
                    ${icon(mdiContentCopy)}
                  </button>`
            }
          </div>
        </div>`;
      })}
      ${
        detail.notes
          ? html`<div class="field">
              <span class="small muted">${t('entry.notes_label')}</span>
              <span class="notes" id="detail-notes">${detail.notes}</span>
            </div>`
          : nothing
      }
      <p class="small muted">
        ${t('entry.modified_at', { date: translator.formatDateTime(detail.modified) })}
      </p>
      <div class="actions">
        ${
          canFill
            ? html`<button
                class="primary"
                id="fill-item"
                @click=${() => void this.#fillItem(detail)}
              >
                ${t('ext.popup.fill')}
              </button>`
            : nothing
        }
        <button class="outlined" id="edit-in-panel" @click=${() => this.#openPanel()}>
          ${icon(mdiOpenInNew)} ${t('ext.popup.edit_in_panel')}
        </button>
        <button class="danger" id="delete" @click=${() => void this.#delete()}>
          ${icon(mdiDeleteOutline)} ${t('ext.popup.delete')}
        </button>
      </div>
    </section>`;
  }

  #editView(): TemplateResult {
    const editing = this.editing;
    if (!editing) return html``;
    const fields = editing.fields;
    const canRead = Boolean(this.tabInfo?.origin);
    return html`<section class="stack" id="editor">
      <h2>${editing.entryId === null ? t('entry.add_title') : t('entry.edit_title')}</h2>
      ${
        editing.entryId === null && canRead
          ? html`<div>
              <button class="outlined" id="from-page" @click=${() => void this.#getFromPage()}>
                ${icon(mdiTrayArrowDown)} ${t('ext.popup.get_from_page')}
              </button>
            </div>`
          : nothing
      }
      <label
        >${t('entry.title_label')}
        <input name="title" maxlength=${ENTRY_LIMITS.title} .value=${fields.title} />
      </label>
      ${
        editing.entryId === null && this.groups
          ? html`<label
              >${t('ext.popup.group_label')}
              <select
                id="group"
                @change=${(event: Event) =>
                  (this.groupId = (event.target as HTMLSelectElement).value || null)}
              >
                <option value="" ?selected=${this.groupId === null}>
                  ${t('ext.popup.default_group')}
                </option>
                ${this.groups.map(
                  (group) =>
                    html`<option value=${group.id} ?selected=${group.id === this.groupId}>
                      ${group.path || t('groups.root')}
                    </option>`,
                )}
              </select>
            </label>`
          : nothing
      }
      <label
        >${t('entry.url_label')}
        <input name="url" type="url" maxlength=${ENTRY_LIMITS.url} .value=${fields.url} />
      </label>
      <label
        >${t('entry.username_label')}
        <input
          name="userName"
          autocomplete="off"
          maxlength=${ENTRY_LIMITS.userName}
          .value=${fields.userName}
        />
      </label>
      <label
        >${t('entry.password_label')}
        <div class="row">
          <input
            name="password"
            class="grow mono"
            type="password"
            autocomplete="new-password"
            maxlength=${ENTRY_LIMITS.password}
            .value=${fields.password}
          />
          <button
            class="icon-button"
            aria-label=${t('entry.show_password')}
            @click=${(event: Event) => {
              const input = (event.currentTarget as HTMLElement)
                .previousElementSibling as HTMLInputElement;
              input.type = input.type === 'password' ? 'text' : 'password';
            }}
          >
            ${icon(mdiEyeOutline)}
          </button>
          <button
            class="icon-button"
            aria-label=${t('entry.generate')}
            title=${t('entry.generate')}
            @click=${() => this.#openGenerator('edit')}
          >
            ${icon(mdiDiceMultipleOutline)}
          </button>
        </div>
      </label>
      <label
        >${t('entry.notes_label')}
        <textarea name="notes" maxlength=${ENTRY_LIMITS.notes} .value=${fields.notes}></textarea>
      </label>
      ${
        this.sameLogin
          ? html`<div class="dialog" role="alertdialog" aria-labelledby="same-text">
              <p id="same-text">${t('ext.popup.same_login', { user: this.sameLogin.userName })}</p>
              <div class="actions">
                <button class="primary" id="update-same" @click=${() => void this.#updateSame()}>
                  ${t('ext.popup.update_existing')}
                </button>
                <button class="outlined" id="save-new" @click=${() => void this.#save(true)}>
                  ${t('ext.popup.save_new')}
                </button>
              </div>
            </div>`
          : html`<div class="actions">
              <button
                class="primary"
                id="save"
                ?disabled=${this.busy}
                @click=${() => void this.#save()}
              >
                ${t('common.save')}
              </button>
              <button
                @click=${() => ((this.editing = null), (this.view = this.#returnTo === 'detail' ? 'detail' : 'main'))}
              >
                ${t('common.cancel')}
              </button>
            </div>`
      }
    </section>`;
  }

  #generatorView(): TemplateResult {
    const options = this.generator;
    const toggle = (
      key: 'lower' | 'upper' | 'digits' | 'symbols' | 'excludeAmbiguous',
      label: string,
    ) =>
      html`<label class="check">
        <input
          type="checkbox"
          .checked=${options[key]}
          @change=${(event: Event) => {
            this.generator = {
              ...this.generator,
              [key]: (event.target as HTMLInputElement).checked,
            };
            this.#regenerate();
          }}
        />
        ${label}
      </label>`;
    return html`<section class="stack" id="generator-view">
      <h2>${t('ext.popup.generator')}</h2>
      <div class="generated mono" id="generated" aria-live="polite">${this.generated}</div>
      <label>
        ${t('ext.popup.length', { count: options.length })}
        <input
          type="range"
          min="8"
          max=${Math.min(MAX_LENGTH, 64)}
          .value=${String(options.length)}
          @input=${(event: Event) => {
            this.generator = {
              ...this.generator,
              length: Number((event.target as HTMLInputElement).value),
            };
            this.#regenerate();
          }}
        />
      </label>
      <div class="actions">
        ${toggle('lower', t('ext.popup.lowercase'))} ${toggle('upper', t('ext.popup.uppercase'))}
        ${toggle('digits', t('ext.popup.digits'))} ${toggle('symbols', t('ext.popup.symbols'))}
      </div>
      ${toggle('excludeAmbiguous', t('ext.popup.exclude_ambiguous'))}
      <div class="actions">
        <button class="outlined" @click=${() => this.#regenerate()}>
          ${icon(mdiSync)} ${t('entry.generate')}
        </button>
        <button class="outlined" @click=${() => void this.#copyGenerated()}>
          ${icon(mdiContentCopy)} ${t('common.copy')}
        </button>
        <button class="primary" id="use-password" @click=${() => this.#useGenerated()}>
          ${t('ext.popup.use_password')}
        </button>
      </div>
    </section>`;
  }

  #footer(engine: EngineStatus | null): TemplateResult {
    const sync = engine?.sync ?? 'saved';
    const label =
      sync === 'saving'
        ? t('sync.saving')
        : sync === 'pending'
          ? t('ext.popup.pending')
          : sync === 'offline'
            ? t('sync.offline')
            : sync === 'rolled_back'
              ? t('sync.keep_mine')
              : t('sync.saved');
    return html`<footer>
      <span class="small muted grow" role="status" id="sync-status" data-sync=${sync}
        >${label}</span
      >
      ${
        sync === 'pending' || sync === 'offline'
          ? html`<button
              class="small"
              @click=${() => void this.#run(() => askBackground({ kind: 'vault.sync' }))}
            >
              ${icon(mdiSync)} ${t('common.retry')}
            </button>`
          : nothing
      }
    </footer>`;
  }
}

if (!customElements.get('haskp-popup')) customElements.define('haskp-popup', PopupApp);
