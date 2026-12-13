/**
 * Unlocked vault (KeePassXC DatabaseWidget): sidebar (groups, tags, saved
 * searches, recycle bin), toolbar with KeePassXC search, the entry table with
 * selectable columns, the preview pane, and the dialogs for entries, groups,
 * clone, move, TOTP, generator, reports, vault settings, import, export and
 * settings.
 */
import { css, html, LitElement, nothing, type PropertyValues } from 'lit';
import { ref } from 'lit/directives/ref.js';
import {
  mdiAccountKeyOutline,
  mdiAccountMultipleOutline,
  mdiBookmarkPlusOutline,
  mdiChevronDown,
  mdiSortAscending,
  mdiSortDescending,
  mdiClockOutline,
  mdiCloudCheckOutline,
  mdiCloudOffOutline,
  mdiCloudSyncOutline,
  mdiCog,
  mdiContentCopy,
  mdiContentDuplicate,
  mdiDatabaseCogOutline,
  mdiDelete,
  mdiDeleteForever,
  mdiDice5,
  mdiDotsVertical,
  mdiExport,
  mdiEye,
  mdiEyeOff,
  mdiFolderMove,
  mdiFormatLetterCase,
  mdiFormatListGroup,
  mdiImport,
  mdiKeyboardOutline,
  mdiLightningBoltOutline,
  mdiLock,
  mdiMagnify,
  mdiMenu,
  mdiOpenInNew,
  mdiPackageDown,
  mdiPackageUp,
  mdiPaperclip,
  mdiPencil,
  mdiPlus,
  mdiQrcode,
  mdiRestore,
  mdiShieldCheckOutline,
  mdiStar,
  mdiStarOutline,
  mdiTimerOutline,
  mdiViewColumnOutline,
} from '@mdi/js';
import { TABLE_COLUMNS, type GeneratorPrefs, type TableColumn } from '@haskp/core/frame-protocol';
import type { Quality } from '@haskp/core/generator/password';
import { otpauthUri, secondsRemaining, validateTotp } from '@haskp/core/totp';
import { qrMatrix, qrMatrixText, qrPath } from '@haskp/core/totp/qr';
import {
  cardLast4,
  flattenGroups,
  isHttpUrl,
  ITEM_TYPES,
  parseVaultUrl,
  typedAttributeNames,
  typeFields,
  usesStandardField,
  wifiQrText,
  type EntryData,
  type EntrySummary,
  type GroupFields,
  type GroupNode,
  type ItemType,
  type TypedField,
} from '@haskp/core/vault';
import type { FrameController, FrameState } from '../controller';
import { scoreBand } from '@haskp/core/reports';
import { siteAvatar } from '@haskp/core/theme/avatar';
import { groupBySite, hostOf, recentEntries, sortEntries, type SortKey } from '../table-model';
import './app-settings';
import './entry-editor';
import { formatSize } from './entry-editor';
import './generator';
import { iconGrid, itemIcon } from './icons';
import './import-export';
import type { ImportDialog } from './import-export';
import './onboarding';
import { entryIcon, fieldLabel, TYPE_PICTURES } from './item-types-ui';
import './passkey-import';
import './quick-find';
import type { QuickAction } from './quick-find';
import { cssProps } from './css-props';
import './reports';
import {
  baseStyles,
  formatDate,
  formatDateTime,
  icon,
  onEnter,
  readFile,
  svgPath,
  type T,
} from './shared';
import type { SidebarSelection } from './sidebar';
import './sidebar';
import './vault-settings';

const REVEAL_MS = 30_000;
const SEARCH_DEBOUNCE_MS = 150;

type Dialog =
  | null
  | 'generator'
  | 'reports'
  | 'vault-settings'
  | 'import'
  | 'passkey-import'
  | 'export'
  | 'app-settings'
  | 'save-search'
  | 'shortcuts'
  | 'quick-find';

/** Ctrl on Windows and Linux, ⌘ on a Mac (KeePassXC's shortcut note). */
const MOD_KEY = /mac|iphone|ipad/i.test(globalThis.navigator?.platform ?? '') ? '⌘' : 'Ctrl';

/** The shortcut help (KeePassXC `docs/topics/KeyboardShortcuts.adoc`): i18n key → keys. */
const SHORTCUTS: [string, string[]][] = [
  ['shortcuts.quick_find', [`${MOD_KEY}+K`]],
  ['shortcuts.search', [`${MOD_KEY}+F`, 'F3']],
  ['shortcuts.rows', ['↑ ↓ Home End']],
  ['shortcuts.edit_entry', ['Enter', `${MOD_KEY}+E`]],
  ['shortcuts.new_entry', [`${MOD_KEY}+N`, 'Alt+N']],
  ['shortcuts.clone_entry', [`${MOD_KEY}+D`]],
  ['shortcuts.delete_entry', ['Delete']],
  ['shortcuts.copy_username', [`${MOD_KEY}+B`]],
  ['shortcuts.copy_password', [`${MOD_KEY}+C`]],
  ['shortcuts.copy_url', [`${MOD_KEY}+U`]],
  ['shortcuts.open_url', [`${MOD_KEY}+Shift+U`]],
  ['shortcuts.copy_totp', [`${MOD_KEY}+T`, 'Alt+T']],
  ['shortcuts.lock', [`${MOD_KEY}+L`]],
  ['shortcuts.settings', [`${MOD_KEY}+,`]],
  ['shortcuts.vault_settings', [`${MOD_KEY}+Shift+,`]],
  ['shortcuts.help', [`${MOD_KEY}+/`, '?']],
];

interface GroupEditing {
  id: string | null;
  parentId: string | null;
  fields: GroupFields;
  error: string | null;
  /** A KeeShare container picked to merge into the group (M9). */
  containerFile?: { name: string; data: ArrayBuffer } | null;
  /** What the last container export or import did (i18n key). */
  containerMessage?: { key: string; params?: Record<string, number>; error: boolean } | null;
}

const SORTABLE = new Set<TableColumn>([
  'group',
  'title',
  'userName',
  'url',
  'notes',
  'tags',
  'expires',
  'created',
  'modified',
  'accessed',
  'attachments',
  'size',
]);

const COLUMN_LABEL: Record<TableColumn, string> = {
  group: 'table.group',
  title: 'table.title',
  userName: 'table.username',
  password: 'table.password',
  url: 'table.url',
  notes: 'table.notes',
  tags: 'table.tags',
  expires: 'table.expires',
  created: 'table.created',
  modified: 'table.modified',
  accessed: 'table.accessed',
  attachments: 'table.attachments',
  size: 'table.size',
  totp: 'table.totp',
  strength: 'table.strength',
};

function toLocalInput(epochMs: number | null): string {
  if (epochMs === null) return '';
  const date = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export class VaultView extends LitElement {
  static override properties = {
    controller: { attribute: false },
    state: { attribute: false },
    t: { attribute: false },
    language: { attribute: false },
    query: { state: true },
    caseSensitive: { state: true },
    limitToGroup: { state: true },
    selection: { state: true },
    sortKey: { state: true },
    ascending: { state: true },
    revealed: { state: true },
    selectedId: { state: true },
    editing: { state: true },
    wifiQrFor: { state: true },
    deleting: { state: true },
    cloning: { state: true },
    moving: { state: true },
    totpFor: { state: true },
    totpCode: { state: true },
    groupEditing: { state: true },
    dialog: { state: true },
    menu: { state: true },
    grouped: { state: true },
    sidebarOpen: { state: true },
    searchIds: { state: true },
  };

  declare controller: FrameController;
  declare state: FrameState;
  declare t: T;
  declare language: string;
  declare query: string;
  declare caseSensitive: boolean;
  declare limitToGroup: boolean;
  declare selection: SidebarSelection | null;
  declare sortKey: SortKey | TableColumn;
  declare ascending: boolean;
  declare revealed: Map<string, string>;
  declare selectedId: string | null;
  /** The entry being edited; a new one carries its item type (M10). */
  declare editing: { id: string | null; groupId: string | null; type?: ItemType } | null;
  /** Entry whose Wi-Fi QR code the preview shows (M10, after a click). */
  declare wifiQrFor: string | null;
  declare deleting: EntrySummary | null;
  declare cloning: EntrySummary | null;
  declare moving: EntrySummary | null;
  declare totpFor: EntrySummary | null;
  declare totpCode: string;
  declare groupEditing: GroupEditing | null;
  declare dialog: Dialog;
  declare menu: string | null;
  declare grouped: boolean;
  declare sidebarOpen: boolean;
  declare searchIds: Set<string> | null;
  readonly #revealTimers = new Map<string, ReturnType<typeof setTimeout>>();
  #searchTimer: ReturnType<typeof setTimeout> | undefined;
  #clearTimer: ReturnType<typeof setTimeout> | undefined;
  #totpTimer: ReturnType<typeof setInterval> | undefined;
  #previewCache: { id: string; modified: number; data: EntryData | null } | null = null;
  readonly #closeMenu = (event: Event) => {
    if (!this.menu) return;
    const path = event.composedPath();
    if (!path.some((node) => node instanceof HTMLElement && node.classList.contains('menu-wrap'))) {
      this.menu = null;
    }
  };
  readonly #keys = (event: KeyboardEvent) => this.#shortcut(event);

  constructor() {
    super();
    this.query = '';
    this.caseSensitive = false;
    this.limitToGroup = false;
    this.selection = null;
    this.sortKey = 'title';
    this.ascending = true;
    this.revealed = new Map();
    this.selectedId = null;
    this.editing = null;
    this.wifiQrFor = null;
    this.deleting = null;
    this.cloning = null;
    this.moving = null;
    this.totpFor = null;
    this.totpCode = '';
    this.groupEditing = null;
    this.dialog = null;
    this.menu = null;
    this.grouped = false;
    this.sidebarOpen = false;
    this.searchIds = null;
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
        padding: 16px;
        max-width: 1440px;
        margin: 0 auto;
      }
      .layout {
        display: grid;
        grid-template-columns: 240px minmax(0, 1fr);
        gap: 16px;
        align-items: start;
      }
      aside {
        background: var(--glass);
        backdrop-filter: var(--glass-blur);
        border-radius: var(--radius);
        padding: 8px;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
        position: sticky;
        top: 8px;
        max-height: calc(100vh - 16px);
        overflow-y: auto;
      }
      .sidebar-toggle {
        display: none;
      }
      @media (max-width: 860px) {
        .layout {
          grid-template-columns: minmax(0, 1fr);
        }
        aside {
          position: static;
          max-height: none;
        }
        aside[data-open='false'] {
          display: none;
        }
        .sidebar-toggle {
          display: inline-flex;
        }
      }
      .toolbar {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        align-items: center;
        margin-bottom: 12px;
      }
      /*
       * M11: on wide screens the two buttons people look for (quick find,
       * settings) also show their names; more would wrap the toolbar onto a
       * second row. Every icon button keeps its name and tooltip anyway.
       */
      .toolbar .btn-text {
        display: none;
      }
      @media (min-width: 1600px) {
        #open-quick-find,
        #open-settings {
          width: auto;
          padding: 0 10px;
          gap: 6px;
        }
        #open-quick-find .btn-text,
        #open-settings .btn-text {
          display: inline;
        }
      }
      /* M11: the vault's header band (name, security score, quick actions). */
      .hero {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 12px 20px;
        margin-bottom: 14px;
        padding: 16px 20px;
        border-radius: var(--radius);
        background: var(--hero-bg);
        color: var(--on-hero);
        border: var(--haskp-hero-outline, 0);
      }
      .hero h2 {
        margin: 0;
        font-size: 1.25rem;
        line-height: 1.3;
        overflow-wrap: anywhere;
      }
      .hero .hero-name {
        flex: 1 1 200px;
        min-width: 0;
      }
      .hero .hero-meta {
        margin: 2px 0 0;
        opacity: 0.92;
        font-size: 0.9rem;
      }
      .hero .score {
        display: flex;
        align-items: center;
        gap: 10px;
        color: inherit;
        background: transparent;
        border: 1px solid var(--on-hero);
        border-radius: var(--radius);
        padding: 6px 12px 6px 6px;
        min-height: 0;
        text-align: start;
      }
      /* No tinted fills on the band: text stays on the colours the theme
         checks (onHero on heroFrom and heroTo). Hover thickens the border. */
      .hero .score:hover,
      .hero .hero-actions button:hover {
        background: transparent;
        box-shadow: inset 0 0 0 1px var(--on-hero);
      }
      .hero .ring {
        width: 46px;
        height: 46px;
        flex: none;
      }
      .hero .ring .track {
        stroke: var(--on-hero);
        stroke-opacity: 0.3;
      }
      .hero .ring .value {
        stroke: var(--on-hero);
        transition: stroke-dasharray calc(600ms * var(--haskp-motion, 1)) ease-out;
      }
      .hero .ring text {
        fill: var(--on-hero);
        font-size: 13px;
        font-weight: 700;
      }
      .hero .score-text {
        display: grid;
        font-size: 0.85rem;
        line-height: 1.3;
      }
      .hero .score-text strong {
        font-size: 0.95rem;
      }
      .hero .hero-actions {
        display: flex;
        gap: 6px;
      }
      .hero .hero-actions button {
        color: inherit;
        background: transparent;
        border: 1px solid var(--on-hero);
      }
      .hero :focus-visible {
        outline-color: var(--on-hero);
      }
      .vault-tabs {
        display: flex;
        gap: 4px;
        overflow-x: auto;
        border-bottom: 1px solid var(--divider);
        margin-bottom: 12px;
      }
      .vault-tab {
        flex: none;
        max-width: 240px;
        border-radius: var(--radius-sm) var(--radius-sm) 0 0;
        color: var(--text);
      }
      .vault-tab[aria-current='page'] {
        border-bottom: 2px solid var(--primary);
        font-weight: 500;
      }
      .vault-tab.add {
        color: var(--primary);
      }
      .vault-tab-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .unsaved-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--warning);
        flex: none;
      }
      .search {
        flex: 1 1 240px;
        position: relative;
        display: flex;
        align-items: center;
      }
      .search > .icon {
        position: absolute;
        inset-inline-start: 10px;
        color: var(--muted);
      }
      .search input {
        padding-inline-start: 38px;
      }
      .sync {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        color: var(--muted);
        font-size: 0.85rem;
        min-height: 36px;
      }
      .sync[data-status='offline'],
      .sync[data-status='stashed'] {
        color: var(--warning);
      }
      .banner {
        display: flex;
        gap: 8px;
        align-items: center;
        flex-wrap: wrap;
        padding: 8px 12px;
        border-radius: var(--radius-sm);
        margin-bottom: 12px;
        background: color-mix(in srgb, var(--tint-warning) 12%, var(--card));
      }
      .banner p {
        margin: 0;
        flex: 1;
      }
      .table-wrap {
        overflow-x: auto;
        background: var(--glass);
        backdrop-filter: var(--glass-blur);
        border-radius: var(--radius);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
      }
      .menu .menu-key {
        margin-inline-start: auto;
        padding-inline-start: 16px;
        color: var(--muted);
        font-size: 0.8rem;
      }
      .menu button.danger {
        color: var(--danger);
      }
      /*
       * M11: once the table fits (rows are one line from here up), a row's ⋮
       * menu may reach past the table instead of hiding in its scroll box.
       */
      @media (min-width: 1000px) {
        .table-wrap:not(.cards) {
          overflow: visible;
          position: relative;
          z-index: 1;
        }
        .table-wrap:not(.cards) tbody:last-child tr:last-child td:first-child {
          border-end-start-radius: var(--radius);
        }
        .table-wrap:not(.cards) tbody:last-child tr:last-child td:last-child {
          border-end-end-radius: var(--radius);
        }
      }
      table {
        width: 100%;
        border-collapse: collapse;
        min-width: 640px;
      }
      th,
      td {
        text-align: start;
        padding: var(--haskp-cell-pad, 6px 10px);
        border-bottom: 1px solid var(--divider);
        vertical-align: middle;
      }
      th {
        font-weight: 500;
        font-size: 0.85rem;
        color: var(--muted);
        white-space: nowrap;
      }
      th button {
        color: inherit;
        padding: 0 4px;
        font-weight: 500;
      }
      tbody tr:last-child td {
        border-bottom: none;
      }
      tr[data-entry] {
        cursor: default;
      }
      tr[aria-selected='true'] td {
        background: color-mix(in srgb, var(--tint-primary) 10%, transparent);
      }
      tr[aria-selected='true'] td:first-child {
        box-shadow: inset 3px 0 0 var(--primary);
      }
      tr[data-entry]:focus-visible {
        outline: 2px solid var(--primary);
        outline-offset: -2px;
      }
      /*
       * M11 "cards" list: the same grid (keys, selection, actions), laid out
       * as cards. The header stays as a row of sort buttons.
       */
      .sort-bar {
        display: flex;
        align-items: center;
        gap: 6px;
        margin-bottom: 10px;
      }
      .sort-bar label {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        color: var(--muted);
      }
      .sort-bar select {
        width: auto;
      }
      table.cards thead[hidden] {
        display: none;
      }
      .table-wrap.cards {
        background: transparent;
        box-shadow: none;
        overflow: visible;
      }
      table.cards {
        min-width: 0;
        display: block;
      }
      table.cards thead,
      table.cards thead tr {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      table.cards thead th {
        display: inline-flex;
        align-items: center;
        min-height: var(--haskp-control, 36px);
        border: 0;
        padding: 0 4px 4px 0;
      }
      table.cards thead th:last-child {
        display: none;
      }
      table.cards tbody {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(260px, 100%), 1fr));
        gap: 12px;
        margin-bottom: 12px;
      }
      table.cards tbody tr[data-entry] {
        display: flex;
        flex-direction: column;
        background: var(--card);
        border: 1px solid var(--divider);
        border-radius: var(--radius);
        padding: 10px 12px;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
      }
      table.cards tbody tr.site-row {
        display: block;
        grid-column: 1 / -1;
      }
      table.cards td {
        display: block;
        border: 0;
        padding: 2px 0;
      }
      table.cards td:empty {
        display: none;
      }
      table.cards td:last-child {
        margin-top: auto;
        padding-top: 6px;
      }
      table.cards tr[aria-selected='true'] {
        border-color: var(--primary);
        background: color-mix(in srgb, var(--tint-primary) 10%, var(--card));
      }
      table.cards tr[aria-selected='true'] td {
        background: transparent;
      }
      table.cards tr[aria-selected='true'] td:first-child {
        box-shadow: none;
      }
      table.cards td.title {
        order: -1;
        font-size: 1.05rem;
      }
      kbd {
        font: inherit;
        font-size: 0.85rem;
        padding: 1px 6px;
        border: 1px solid var(--divider);
        border-bottom-width: 2px;
        border-radius: 4px;
        white-space: nowrap;
      }
      .shortcuts {
        width: 100%;
        min-width: 0;
      }
      .shortcuts td {
        border-bottom: 1px solid var(--divider);
      }
      td.date {
        white-space: nowrap;
        color: var(--muted);
        font-size: 0.9rem;
      }
      td.title {
        font-weight: 500;
      }
      /*
       * M11: a row is one line. Long names, addresses and usernames end in
       * "…" (the whole value is in the details pane and, except secrets, in
       * the tooltip). max-width: 0 lets these columns share what the fixed
       * ones (date, password, actions) leave instead of widening the table.
       */
      table:not(.cards) td.clip {
        max-width: 0;
        width: 22%;
      }
      table:not(.cards) td.title {
        width: 24%;
      }
      table:not(.cards) td.clip[data-column='userName'] {
        width: 26%;
      }
      /* Without "Saved" (below 1100px) the site name gets the most room. */
      @media (max-width: 1100px) {
        table:not(.cards) td.title {
          width: 32%;
        }
        table:not(.cards) td.clip[data-column='userName'] {
          width: 24%;
        }
        table:not(.cards) td.clip:not(.title, [data-column='userName']) {
          width: 20%;
        }
      }
      table:not(.cards) td.fit {
        width: 1%;
        white-space: nowrap;
      }
      .title-text,
      .link-text,
      .plain-url,
      .group,
      .cell > span:not(.secret, .menu-wrap) {
        min-width: 0;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .plain-url {
        display: block;
      }
      td.notes {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      /* M11: a site's letter avatar (colours set through the CSSOM). */
      .avatar {
        flex: none;
        display: inline-grid;
        place-items: center;
        width: 28px;
        height: 28px;
        border-radius: var(--radius-sm);
        font-size: 0.85rem;
        font-weight: 600;
        line-height: 1;
      }
      button.favorite {
        width: 28px;
        min-width: 28px;
        min-height: 28px;
        color: var(--muted);
        opacity: 0;
      }
      tr:hover button.favorite,
      tr:focus-within button.favorite,
      tr[aria-selected='true'] button.favorite,
      button.favorite[aria-pressed='true'],
      button.favorite:focus-visible {
        opacity: 1;
      }
      button.favorite[aria-pressed='true'] {
        color: var(--warning);
      }
      @media (hover: none) {
        button.favorite {
          opacity: 1;
        }
      }
      .title-line {
        display: flex;
        gap: 6px;
        align-items: center;
        min-width: 0;
      }
      .expired .title-text {
        text-decoration: line-through;
      }
      .group {
        display: block;
        font-weight: 400;
        font-size: 0.8rem;
        color: var(--muted);
      }
      .link {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        max-width: 100%;
        padding: 0;
        min-height: 0;
        text-align: start;
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      .link svg {
        flex: none;
      }
      .plain-url {
        color: var(--muted);
      }
      .cell {
        display: flex;
        align-items: center;
        gap: 2px;
        min-width: 0;
      }
      .cell > span {
        flex: 1 1 auto;
      }
      .cell > span.secret {
        overflow-wrap: anywhere;
      }
      .cell > button {
        flex: none;
      }
      .secret {
        font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
        letter-spacing: 0.04em;
      }
      .masked {
        white-space: nowrap;
        letter-spacing: 0.15em;
        color: var(--muted);
      }
      .chip {
        display: inline-block;
        margin: 1px 4px 1px 0;
        padding: 0 6px;
        border-radius: var(--radius-sm);
        font-size: 0.75rem;
        border: 1px solid var(--divider);
      }
      .quality {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 0.85rem;
      }
      .quality::before {
        content: '';
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--muted);
      }
      .quality[data-q='bad']::before,
      .quality[data-q='poor']::before {
        background: var(--error);
      }
      .quality[data-q='weak']::before {
        background: var(--warning);
      }
      .quality[data-q='good']::before,
      .quality[data-q='excellent']::before {
        background: var(--success);
      }
      .site-row th {
        background: color-mix(in srgb, var(--tint-primary) 8%, transparent);
        color: var(--text);
        font-size: 0.9rem;
      }
      .site-count {
        margin-inline-start: 8px;
        color: var(--muted);
        font-weight: 400;
      }
      .account {
        display: inline-block;
        margin-inline-end: 6px;
        padding: 0 6px;
        border-radius: var(--radius-sm);
        font-size: 0.75rem;
        font-weight: 500;
        color: var(--primary);
        border: 1px solid currentColor;
      }
      button[aria-pressed='true'].icon-button {
        color: var(--primary);
        border-color: var(--primary);
        background: color-mix(in srgb, var(--tint-primary) 10%, transparent);
      }
      .empty {
        padding: 40px 16px;
        text-align: center;
        color: var(--muted);
      }
      .count {
        color: var(--muted);
        font-size: 0.85rem;
        margin: 8px 4px;
      }
      .preview {
        margin-top: 12px;
        background: var(--glass);
        backdrop-filter: var(--glass-blur);
        border-radius: var(--radius);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
        padding: 12px 16px;
      }
      .preview h2 {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .preview dl {
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr);
        gap: 4px 12px;
        margin: 0;
      }
      .preview dt {
        color: var(--muted);
      }
      .preview dt,
      .preview dd {
        min-height: 36px;
        display: flex;
        align-items: center;
      }
      .preview dd {
        margin: 0;
        overflow-wrap: anywhere;
        gap: 4px;
        flex-wrap: wrap;
      }
      .preview dd.notes {
        white-space: pre-wrap;
        display: block;
        padding-top: 8px;
      }
      .preview dd.wifi-qr {
        flex-direction: column;
        align-items: flex-start;
      }
      .bin-actions {
        margin: 0 0 8px;
      }
      .custom-icon {
        width: 20px;
        height: 20px;
        object-fit: contain;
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
      .inline {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .inline input[type='checkbox'] {
        width: auto;
        min-height: 0;
      }
      .code {
        font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
        font-size: 2rem;
        letter-spacing: 0.15em;
        margin: 8px 0;
      }
      .qr {
        width: 200px;
        height: 200px;
        background: #ffffff;
        padding: 8px;
        border-radius: var(--radius-sm);
      }
      .qr path {
        fill: #000000;
      }
      @media (max-width: 720px) {
        .col-optional {
          display: none;
        }
      }
      /* M11: narrower panels (HA's sidebar open) drop "Saved" first. */
      @media (max-width: 1100px) {
        .toolbar {
          flex-wrap: nowrap;
        }
        .toolbar .search {
          flex: 1 1 auto;
          min-width: 0;
        }
        table:not(.cards) .col-created {
          display: none;
        }
      }
      /* M11 mobile: the band carries Lock, the cards make columns moot. */
      @media (max-width: 600px) {
        /* One row: menu, search, Add and ⋮ (the rest is in ⋮). */
        .toolbar #lock,
        .toolbar [data-menu='add-type'] {
          display: none;
        }
        .toolbar {
          flex-wrap: nowrap;
        }
        .toolbar .search {
          flex: 1 1 auto;
          min-width: 0;
        }
        #add .add-text {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip-path: inset(50%);
          white-space: nowrap;
        }
        /* Still read out: only the icon shows. */
        .sync[data-status='saved'] .sync-label {
          position: absolute;
          width: 1px;
          height: 1px;
          overflow: hidden;
          clip-path: inset(50%);
          white-space: nowrap;
        }
        .hero {
          padding: 14px 16px;
        }
        table.cards tbody {
          grid-template-columns: 1fr;
        }
      }
      /* Big touch targets on touch screens. */
      @media (pointer: coarse) {
        button.icon-button {
          width: 44px;
          min-width: 44px;
          min-height: 44px;
        }
        button {
          min-height: 44px;
        }
      }
    `,
  ];

  // ------------------------------------------------------------ lifecycle

  /** M11 mobile layout: below 600px the list is always cards. */
  readonly #narrowQuery = window.matchMedia('(max-width: 600px)');
  /** M11: below 1100px a table row keeps Edit and Delete in its ⋮ menu. */
  readonly #foldQuery = window.matchMedia('(max-width: 1100px)');
  readonly #narrowChanged = () => this.requestUpdate();

  get #narrow(): boolean {
    return this.#narrowQuery.matches;
  }

  /** M11: below 1100px the toolbar is one row; what it drops is in ⋮. */
  get #foldToolbar(): boolean {
    return this.#foldQuery.matches;
  }

  get #foldRowActions(): boolean {
    return this.#foldQuery.matches && !this.#narrow && this.state.prefs.list_style !== 'cards';
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.#narrowQuery.addEventListener('change', this.#narrowChanged);
    this.#foldQuery.addEventListener('change', this.#narrowChanged);
    window.addEventListener('pointerdown', this.#closeMenu, { capture: true });
    window.addEventListener('keydown', this.#keys);
    this.#totpTimer = setInterval(() => void this.#tickTotp(), 1000);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.#narrowQuery.removeEventListener('change', this.#narrowChanged);
    this.#foldQuery.removeEventListener('change', this.#narrowChanged);
    window.removeEventListener('pointerdown', this.#closeMenu, { capture: true });
    window.removeEventListener('keydown', this.#keys);
    clearInterval(this.#totpTimer);
    clearTimeout(this.#searchTimer);
    clearTimeout(this.#clearTimer);
    this.#concealAll();
  }

  override willUpdate(changed: PropertyValues<this>): void {
    if (changed.has('state')) {
      if (!this.selection && this.state.groups)
        this.selection = { kind: 'group', id: this.state.groups.id };
      const previous = changed.get('state') as FrameState | undefined;
      // The vault changed (edit, merge): re-run the search on the new data.
      if (this.query && previous && previous.entries !== this.state.entries) this.#runSearch();
      // The last item of the selected type is gone: the sidebar no longer lists it.
      const selection = this.selection;
      if (
        selection?.kind === 'type' &&
        this.state.groups &&
        !this.state.entries.some((entry) => !entry.inRecycleBin && entry.type === selection.type)
      ) {
        this.selection = { kind: 'group', id: this.state.groups.id };
      }
    }
    if (changed.has('selectedId')) this.wifiQrFor = null;
  }

  override updated(changed: PropertyValues<this>): void {
    // A dialog just closed: keep the keyboard focus inside the view.
    const dialogs: readonly (keyof VaultView)[] = [
      'editing',
      'deleting',
      'cloning',
      'moving',
      'totpFor',
      'groupEditing',
      'dialog',
    ];
    if (dialogs.some((key) => changed.get(key) && !this[key])) this.#keepFocus();
    if (changed.has('menu') && this.menu) {
      const wrap = [...this.renderRoot.querySelectorAll<HTMLElement>('.menu-wrap')].find(
        (element) => element.dataset.menu === this.menu,
      );
      wrap?.querySelector<HTMLElement>('[role="menu"] [role="menuitem"]:not([disabled])')?.focus();
    }
    const open = (selector: string) => {
      const dialog = this.renderRoot.querySelector<HTMLDialogElement>(selector);
      if (dialog && !dialog.open) dialog.showModal();
    };
    if (changed.has('deleting') && this.deleting) open('#delete-dialog');
    if (changed.has('cloning') && this.cloning) open('#clone-dialog');
    if (changed.has('moving') && this.moving) open('#move-dialog');
    if (changed.has('totpFor') && this.totpFor) open('#totp-dialog');
    if (changed.has('groupEditing') && this.groupEditing) open('#group-dialog');
    if (
      changed.has('dialog') &&
      (this.dialog === 'generator' || this.dialog === 'save-search' || this.dialog === 'shortcuts')
    ) {
      open(`#${this.dialog}-dialog`);
    }
  }

  /**
   * After a dialog closes the browser returns focus to whatever opened it.
   * When that is gone (the row of a deleted entry), focus would fall to the
   * page itself; the search box is the start of the view instead.
   */
  #keepFocus(): void {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    if (active && active !== document.body) return;
    this.renderRoot.querySelector<HTMLElement>('#search-input')?.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------ helpers

  get #root(): GroupNode | null {
    return this.state.groups;
  }

  #nodes(): Map<string, GroupNode> {
    const map = new Map<string, GroupNode>();
    if (this.#root) for (const node of flattenGroups(this.#root)) map.set(node.id, node);
    return map;
  }

  /** Ids of a group and every group below it. */
  #subtree(node: GroupNode): Set<string> {
    return new Set(flattenGroups(node).map((n) => n.id));
  }

  #selectedGroup(nodes: Map<string, GroupNode>): GroupNode | null {
    const selection = this.selection;
    if (selection?.kind === 'group') return nodes.get(selection.id) ?? this.#root;
    return null;
  }

  #binSelected(nodes: Map<string, GroupNode>): boolean {
    const group = this.#selectedGroup(nodes);
    return Boolean(group && (group.isRecycleBin || group.inRecycleBin));
  }

  #runSearch(): void {
    if (!this.query.trim()) {
      this.searchIds = null;
      return;
    }
    const nodes = this.#nodes();
    const group = this.#selectedGroup(nodes);
    try {
      this.searchIds = this.controller.search(this.query, {
        caseSensitive: this.caseSensitive,
        groupId: (this.limitToGroup || this.#binSelected(nodes)) && group ? group.id : null,
        forceSearch: this.#binSelected(nodes),
      });
    } catch {
      this.searchIds = new Set();
    }
  }

  #setQuery(query: string, immediate = false): void {
    this.query = query;
    clearTimeout(this.#searchTimer);
    if (immediate) this.#runSearch();
    else this.#searchTimer = setTimeout(() => this.#runSearch(), SEARCH_DEBOUNCE_MS);
    clearTimeout(this.#clearTimer);
    const minutes = this.state.prefs.clear_search_minutes;
    if (query && minutes > 0) {
      this.#clearTimer = setTimeout(() => this.#setQuery('', true), minutes * 60_000);
    }
  }

  #visible(nodes: Map<string, GroupNode>): EntrySummary[] {
    const group = this.#selectedGroup(nodes);
    let rows: EntrySummary[];
    if (group && (group.isRecycleBin || group.inRecycleBin)) {
      const ids = this.#subtree(group);
      rows = this.state.entries.filter((entry) => entry.inRecycleBin && ids.has(entry.groupId));
    } else if (group && !group.isRoot) {
      const ids = this.#subtree(group);
      rows = this.state.entries.filter((entry) => !entry.inRecycleBin && ids.has(entry.groupId));
    } else {
      rows = this.state.entries.filter((entry) => !entry.inRecycleBin);
    }
    const selection = this.selection;
    if (selection?.kind === 'type') rows = rows.filter((entry) => entry.type === selection.type);
    if (selection?.kind === 'favorites') rows = rows.filter((entry) => entry.favorite);
    if (this.searchIds) rows = rows.filter((entry) => this.searchIds!.has(entry.id));
    // M11: the ones used last, newest first (the column sort does not apply).
    if (selection?.kind === 'recent') return recentEntries(rows);
    return this.#sort(rows);
  }

  #sort(rows: EntrySummary[]): EntrySummary[] {
    const key = this.sortKey;
    if (key === 'created' || key === 'title' || key === 'url' || key === 'userName') {
      return sortEntries(rows, key, this.ascending);
    }
    const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
    const value = (entry: EntrySummary): string | number => {
      switch (key) {
        case 'group':
          return entry.groupPath;
        case 'notes':
          return entry.notes;
        case 'tags':
          return entry.tags.join(',');
        case 'expires':
          return entry.expires ? (entry.expiryTime ?? 0) : Number.MAX_SAFE_INTEGER;
        case 'modified':
          return entry.modified;
        case 'accessed':
          return entry.accessed;
        case 'attachments':
          return entry.attachmentCount;
        case 'size':
          return entry.size;
        default:
          return entry.title;
      }
    };
    const sorted = [...rows].sort((a, b) => {
      const x = value(a);
      const y = value(b);
      return typeof x === 'number' && typeof y === 'number'
        ? x - y
        : collator.compare(String(x), String(y));
    });
    return this.ascending ? sorted : sorted.reverse();
  }

  #counts(nodes: Map<string, GroupNode>): Map<string, number> {
    const counts = new Map<string, number>();
    for (const entry of this.state.entries) {
      for (
        let node = nodes.get(entry.groupId);
        node;
        node = node.parentId ? nodes.get(node.parentId) : undefined
      ) {
        if (node.isRoot && entry.inRecycleBin) break;
        counts.set(node.id, (counts.get(node.id) ?? 0) + 1);
      }
    }
    return counts;
  }

  /** Entries per item type outside the recycle bin, for the sidebar (M10). */
  /**
   * The entry's picture: its own icon, or for a login with the standard
   * icon and an address, a letter avatar of the site (M11, no network).
   */
  #picture(entry: EntrySummary) {
    const standard = entry.type === 'login' && !entry.customIconId && entry.icon === 0;
    if (!standard || (!entry.url && !entry.title)) {
      return entryIcon(entry.type, entry.icon, entry.customIconId, this.state.iconUrls);
    }
    const avatar = siteAvatar(entry.url, entry.title);
    return html`<span
      class="avatar"
      aria-hidden="true"
      ${cssProps({ background: avatar.background, color: avatar.foreground })}
      >${avatar.letter}</span
    >`;
  }

  /** Favourites and recently used entries outside the recycle bin (M11 sidebar). */
  #quickCounts(): { favorites: number; recent: number } {
    const live = this.state.entries.filter((entry) => !entry.inRecycleBin);
    return {
      favorites: live.filter((entry) => entry.favorite).length,
      recent: recentEntries(live).length,
    };
  }

  #typeCounts(): Map<ItemType, number> {
    const counts = new Map<ItemType, number>();
    for (const entry of this.state.entries) {
      if (!entry.inRecycleBin) counts.set(entry.type, (counts.get(entry.type) ?? 0) + 1);
    }
    return counts;
  }

  // ------------------------------------------------------------ reveal

  /** Password reveals are keyed by entry id, other fields by id and field name. */
  #revealKey(id: string, field: string): string {
    return field === 'Password' ? id : `${id}\u0000${field}`;
  }

  /** Forgets every value shown for an entry (it was saved or changed). */
  #forgetReveals(id: string): void {
    const next = new Map(this.revealed);
    for (const key of next.keys()) {
      if (key === id || key.startsWith(`${id}\u0000`)) {
        next.delete(key);
        clearTimeout(this.#revealTimers.get(key));
      }
    }
    this.revealed = next;
  }

  /** Shows or hides a password, or a concealed field of a typed item (M10). */
  #toggleReveal(id: string, field = 'Password'): void {
    const key = this.#revealKey(id, field);
    const next = new Map(this.revealed);
    if (next.has(key)) {
      next.delete(key);
      clearTimeout(this.#revealTimers.get(key));
    } else {
      this.controller.markUsed(id);
      next.set(
        key,
        field === 'Password'
          ? this.controller.readField(id, 'Password')
          : this.controller.readAttribute(id, field),
      );
      clearTimeout(this.#revealTimers.get(key));
      this.#revealTimers.set(
        key,
        setTimeout(() => {
          const after = new Map(this.revealed);
          after.delete(key);
          this.revealed = after;
        }, REVEAL_MS),
      );
    }
    this.revealed = next;
  }

  #concealAll(): void {
    this.#revealTimers.forEach((timer) => clearTimeout(timer));
    this.#revealTimers.clear();
    this.revealed = new Map();
  }

  // ------------------------------------------------------------ actions

  /** The type "Add" makes: the item type picked in the sidebar, else a login. */
  #addType(): ItemType {
    return this.selection?.kind === 'type' ? this.selection.type : 'login';
  }

  #addEntry(type: ItemType = this.#addType()): void {
    const nodes = this.#nodes();
    const group = this.#selectedGroup(nodes);
    const groupId =
      group && !group.isRoot && !group.inRecycleBin && !group.isRecycleBin ? group.id : null;
    this.editing = { id: null, groupId, type };
  }

  #addLabel(type: ItemType): string {
    return type === 'login' ? this.t('vault.add') : this.t(`types.add_${type}`);
  }

  #requestDelete(entry: EntrySummary): void {
    const permanent = this.controller.deletesPermanently(entry.id);
    if (!permanent && !this.state.prefs.confirm_recycle) {
      this.controller.deleteEntry(entry.id);
      this.controller.toast('entry.recycled');
      return;
    }
    this.deleting = entry;
  }

  #confirmDelete(): void {
    if (this.deleting) {
      this.controller.deleteEntry(this.deleting.id);
      if (this.selectedId === this.deleting.id) this.selectedId = null;
    }
    this.renderRoot.querySelector<HTMLDialogElement>('#delete-dialog')?.close();
    this.deleting = null;
  }

  #openTotp(entry: EntrySummary): void {
    this.totpFor = entry;
    this.totpCode = '';
    void this.#tickTotp();
  }

  async #tickTotp(): Promise<void> {
    const entry =
      this.totpFor ??
      (this.selectedId ? this.state.entries.find((e) => e.id === this.selectedId) : null);
    if (!entry?.hasTotp || !this.controller.unlocked) {
      if (this.totpCode) this.totpCode = '';
      return;
    }
    const code = (await this.controller.totpCode(entry.id)) ?? '';
    if (code !== this.totpCode) this.totpCode = code;
    else this.requestUpdate(); // the countdown moves every second
  }

  #editGroup(id: string | null, parentId: string | null): void {
    const node = id ? this.#nodes().get(id) : undefined;
    // The browsers a group can be limited to (KeePassXC BrowserRestrictKey, M9).
    if (this.state.devices === null) void this.controller.loadDevices();
    this.groupEditing = {
      id,
      parentId,
      error: null,
      fields: node
        ? {
            name: node.name,
            notes: node.notes,
            icon: node.icon,
            customIconId: node.customIconId,
            expires: node.expires,
            expiryTime: node.expiryTime,
            searching: node.searching,
            ...(node.browser ? { browser: node.browser } : {}),
            restrictKey: node.restrictKey ?? '',
          }
        : {
            name: '',
            notes: '',
            icon: 48,
            customIconId: null,
            expires: false,
            expiryTime: null,
            searching: null,
          },
    };
  }

  #saveGroup(): void {
    const editing = this.groupEditing;
    if (!editing) return;
    if (!editing.fields.name.trim()) {
      this.groupEditing = { ...editing, error: 'groups.name_required' };
      return;
    }
    if (editing.id) this.controller.updateGroup(editing.id, editing.fields);
    else {
      const id = this.controller.createGroup(editing.parentId, editing.fields);
      if (id) this.selection = { kind: 'group', id };
    }
    this.renderRoot.querySelector<HTMLDialogElement>('#group-dialog')?.close();
    this.groupEditing = null;
  }

  /** Saves the group as a KeeShare container with its own password (M9). */
  async #exportContainer(): Promise<void> {
    const editing = this.groupEditing;
    const form = this.renderRoot.querySelector<HTMLElement>('#group-container');
    if (!editing?.id || !form) return;
    const value = (name: string) =>
      form.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value ?? '';
    const error = await this.controller.exportGroupContainer(
      editing.id,
      value('container-password'),
      value('container-confirm'),
    );
    if (!this.groupEditing) return;
    if (!error) {
      form
        .querySelectorAll<HTMLInputElement>(
          '[name="container-password"], [name="container-confirm"]',
        )
        .forEach((input) => (input.value = ''));
    }
    this.groupEditing = {
      ...this.groupEditing,
      containerMessage: error
        ? { key: error, error: true }
        : { key: 'keeshare.exported', error: false },
    };
  }

  /** Merges a KeeShare container into the group (entries matched by UUID, M9). */
  async #importContainer(): Promise<void> {
    const editing = this.groupEditing;
    const form = this.renderRoot.querySelector<HTMLElement>('#group-container');
    const file = editing?.containerFile;
    if (!editing?.id || !form || !file) return;
    const input = form.querySelector<HTMLInputElement>('[name="container-import-password"]');
    const result = await this.controller.importGroupContainer(
      file.data,
      input?.value ?? '',
      editing.id,
    );
    if (!this.groupEditing) return;
    if (typeof result === 'string') {
      this.groupEditing = { ...this.groupEditing, containerMessage: { key: result, error: true } };
      return;
    }
    if (input) input.value = '';
    this.groupEditing = {
      ...this.groupEditing,
      containerFile: null,
      containerMessage: {
        key: 'keeshare.imported',
        params: {
          added: result.added + result.groupsAdded,
          updated: result.updated + result.moved,
          deleted: result.deleted,
        },
        error: false,
      },
    };
  }

  #deleteGroup(): void {
    const editing = this.groupEditing;
    if (!editing?.id) return;
    if (!confirm(this.t('groups.delete_confirm', { name: editing.fields.name }))) return;
    this.controller.deleteGroup(editing.id);
    if (this.selection?.kind === 'group' && this.selection.id === editing.id && this.#root) {
      this.selection = { kind: 'group', id: this.#root.id };
    }
    this.renderRoot.querySelector<HTMLDialogElement>('#group-dialog')?.close();
    this.groupEditing = null;
  }

  #onSidebarSelect(selection: SidebarSelection): void {
    this.selection = selection;
    this.selectedId = null;
    this.sidebarOpen = false;
    if (selection.kind === 'tag')
      this.#setQuery(`tag:"${selection.tag.replace(/"/g, '\\"')}"`, true);
    else if (selection.kind === 'search')
      this.#setQuery(this.state.savedSearches[selection.name] ?? '', true);
    else if (this.query) this.#runSearch();
  }

  /**
   * KeePassXC's shortcuts, inside the frame. A browser tab keeps Ctrl+N and
   * Ctrl+T for itself (they work in an app window), so Alt+N and Alt+T do
   * the same; Alt keys go by `code` because Option types a letter on a Mac.
   */
  #shortcut(event: KeyboardEvent): void {
    if (!this.controller.unlocked || event.isComposing) return;
    const target = event.composedPath()[0];
    const typing =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement;
    const anyDialog =
      this.renderRoot.querySelector('dialog[open]') !== null ||
      this.editing !== null ||
      this.dialog !== null;
    const mod = event.ctrlKey || event.metaKey;
    const shift = event.shiftKey;
    const alt = event.altKey && !mod && !shift;
    const key = event.key.toLowerCase();
    // M11 quick find; also from a text box (but not over another dialog).
    if (mod && !shift && key === 'k' && !anyDialog) {
      event.preventDefault();
      this.dialog = 'quick-find';
      return;
    }
    if ((mod && !shift && key === 'f') || (event.key === 'F3' && !mod && !event.altKey)) {
      event.preventDefault();
      this.renderRoot.querySelector<HTMLInputElement>('#search-input')?.focus();
      return;
    }
    if (typing || anyDialog) return;
    const comma = event.code === 'Comma' || key === ',';
    const open = (dialog: Dialog) => {
      event.preventDefault();
      this.dialog = dialog;
    };
    if (
      (mod && !shift && (key === '/' || event.code === 'Slash')) ||
      (!mod && !event.altKey && event.key === '?')
    ) {
      return open('shortcuts');
    }
    if (mod && comma) return open(shift ? 'vault-settings' : 'app-settings');
    if ((mod && !shift && key === 'n') || (alt && event.code === 'KeyN')) {
      event.preventDefault();
      this.#addEntry();
      return;
    }
    if (mod && !shift && key === 'l') {
      event.preventDefault();
      void this.controller.lock('manual');
      return;
    }
    const selected = this.selectedId
      ? this.state.entries.find((e) => e.id === this.selectedId)
      : undefined;
    if (!selected) return;
    const live = !selected.inRecycleBin;
    if (mod && !shift && key === 'e' && live) {
      event.preventDefault();
      this.editing = { id: selected.id, groupId: selected.groupId };
    } else if (mod && !shift && key === 'd' && live) {
      event.preventDefault();
      this.cloning = selected;
    } else if (mod && !shift && key === 'b') {
      event.preventDefault();
      void this.controller.copyField(selected.id, 'UserName');
    } else if (mod && !shift && key === 'c' && !window.getSelection()?.toString()) {
      event.preventDefault();
      void this.controller.copyField(selected.id, 'Password');
    } else if (mod && key === 'u') {
      event.preventDefault();
      if (shift) this.controller.openUrl(selected.id);
      else void this.controller.copyField(selected.id, 'URL');
    } else if (
      ((mod && !shift && key === 't') || (alt && event.code === 'KeyT')) &&
      selected.hasTotp
    ) {
      event.preventDefault();
      void this.controller.copyTotp(selected.id);
    } else if (key === 'delete' && !mod && !event.altKey) {
      event.preventDefault();
      this.#requestDelete(selected);
    }
  }

  /** Arrow keys, Home and End move between rows; Enter edits (grid pattern). */
  async #rowKey(event: KeyboardEvent, entry: EntrySummary): Promise<void> {
    if (event.target !== event.currentTarget || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const rows = [...this.renderRoot.querySelectorAll<HTMLTableRowElement>('tr[data-entry]')];
    const index = rows.findIndex((row) => row.dataset.entry === entry.id);
    let next: HTMLTableRowElement | undefined;
    switch (event.key) {
      case 'ArrowDown':
        next = rows[index + 1];
        break;
      case 'ArrowUp':
        next = rows[index - 1];
        break;
      case 'Home':
        next = rows[0];
        break;
      case 'End':
        next = rows.at(-1);
        break;
      case 'Enter':
        event.preventDefault();
        if (!entry.inRecycleBin) this.editing = { id: entry.id, groupId: entry.groupId };
        return;
      case ' ':
        event.preventDefault();
        this.selectedId = entry.id;
        return;
      default:
        return;
    }
    event.preventDefault();
    const id = next?.dataset.entry;
    if (!id) return;
    this.selectedId = id;
    await this.updateComplete;
    this.renderRoot.querySelector<HTMLElement>(`tr[data-entry="${CSS.escape(id)}"]`)?.focus();
  }

  // ------------------------------------------------------------ render: toolbar

  #syncBadge() {
    const { t } = this;
    const status = this.state.sync;
    const path =
      status === 'saved'
        ? mdiCloudCheckOutline
        : status === 'saving'
          ? mdiCloudSyncOutline
          : mdiCloudOffOutline;
    return html`<span class="sync" data-status=${status} role="status">
      ${icon(path)} <span class="sync-label">${t(`sync.${status}`)}</span>
      ${
        status === 'offline' || status === 'stashed'
          ? html`<button type="button" @click=${() => void this.controller.retrySync()}>
              ${t('common.retry')}
            </button>`
          : nothing
      }
    </span>`;
  }

  /**
   * Toolbar menus (M7). `menu` is a WAI-ARIA menu button: focus moves into
   * the menu, the arrow keys, Home and End move between items, Escape closes
   * it and returns to the button, Tab leaves it. `panel` is a disclosure
   * holding checkboxes (search options, columns); Escape closes it too.
   */
  #menuButton(
    id: string,
    label: string,
    path: string,
    items: () => unknown,
    kind: 'menu' | 'panel' = 'menu',
    labeled = false,
    panels: Record<string, () => unknown> = {},
  ) {
    // A panel opened from one of this menu's items ("tools:view") shows
    // under the same button.
    const panel = this.menu?.startsWith(`${id}:`)
      ? panels[this.menu.slice(id.length + 1)]
      : undefined;
    const open = this.menu === id || panel !== undefined;
    const listId = `menu-${id}-list`;
    return html`<span
      class="menu-wrap"
      data-menu=${id}
      data-kind=${kind}
      @keydown=${this.#menuKeys}
    >
      <button
        type="button"
        class=${labeled ? 'icon-button labeled' : 'icon-button'}
        id=${`menu-${id}`}
        aria-label=${label}
        title=${label}
        aria-haspopup=${kind === 'menu' ? 'menu' : nothing}
        aria-expanded=${open ? 'true' : 'false'}
        aria-controls=${open ? listId : nothing}
        @click=${() => (this.menu = open ? null : id)}
      >
        ${icon(path)}${labeled ? html`<span class="btn-text" aria-hidden="true">${label}</span>` : nothing}
      </button>
      ${
        !open
          ? nothing
          : panel
            ? html`<div class="menu" role="group" id=${listId} aria-labelledby=${`menu-${id}`}>
                ${panel()}
              </div>`
            : kind === 'menu'
              ? html`<div
                  class="menu"
                  role="menu"
                  id=${listId}
                  aria-labelledby=${`menu-${id}`}
                  @click=${this.#menuChosen}
                >
                  ${items()}
                </div>`
              : html`<div class="menu" role="group" id=${listId} aria-labelledby=${`menu-${id}`}>
                  ${items()}
                </div>`
      }
    </span>`;
  }

  /**
   * A chosen item closes its menu and puts focus back on the menu button
   * before the item acts (capture phase). A dialog the item opens then
   * remembers the button rather than the item, which disappears with the
   * menu, and the browser returns focus to the button when the dialog closes.
   */
  readonly #menuChosen = {
    capture: true,
    handleEvent: (event: Event): void => {
      if (!(event.target as HTMLElement).closest('[role="menuitem"], [role="menuitemcheckbox"]')) {
        return;
      }
      const wrap = (event.currentTarget as HTMLElement).closest<HTMLElement>('.menu-wrap');
      this.menu = null;
      wrap?.querySelector<HTMLButtonElement>(':scope > button')?.focus();
    },
  };

  readonly #menuKeys = (event: KeyboardEvent): void => {
    const wrap = event.currentTarget as HTMLElement;
    const button = wrap.querySelector<HTMLButtonElement>(':scope > button');
    const id = wrap.dataset.menu!;
    const subPanel = this.menu?.startsWith(`${id}:`) ?? false;
    const isMenu = wrap.dataset.kind === 'menu' && !subPanel;
    if (this.menu !== id && !subPanel) {
      if (isMenu && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault();
        this.menu = id;
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.menu = null;
      button?.focus();
      return;
    }
    if (!isMenu) return;
    if (event.key === 'Tab') {
      this.menu = null;
      return;
    }
    const items = [
      ...wrap.querySelectorAll<HTMLElement>(
        '[role="menu"] :is([role="menuitem"], [role="menuitemcheckbox"]):not([disabled])',
      ),
    ];
    if (items.length === 0) return;
    const index = items.indexOf(event.target as HTMLElement);
    const next =
      event.key === 'ArrowDown'
        ? (index + 1) % items.length
        : event.key === 'ArrowUp'
          ? (index <= 0 ? items.length : index) - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? items.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    items[next]!.focus();
  };

  /**
   * M11 narrower layouts: below 1100px the toolbar keeps search, Add, ⋮ and
   * Lock; what it drops comes first in ⋮ (quick find, search options,
   * grouping, columns, settings), on phones also the other item types.
   */
  #narrowMenuItems() {
    const { t } = this;
    const cards = this.state.prefs.list_style === 'cards' || this.#narrow;
    const openPanel = (key: string) => async () => {
      this.menu = `tools:${key}`;
      await this.updateComplete;
      this.renderRoot
        .querySelector<HTMLElement>('#menu-tools-list :is(input, button):not([disabled])')
        ?.focus();
    };
    return html`
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        id="narrow-quick-find"
        aria-keyshortcuts=${MOD_KEY === '⌘' ? 'Meta+K' : 'Control+K'}
        @click=${() => (this.dialog = 'quick-find')}
      >
        ${icon(mdiLightningBoltOutline)} ${t('quick.title')}
        <kbd class="menu-key" aria-hidden="true">${MOD_KEY}+K</kbd>
      </button>
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        id="narrow-search-options"
        aria-haspopup="true"
        @click=${openPanel('search')}
      >
        ${icon(mdiFormatLetterCase)} ${t('search.options')}
      </button>
      ${
        this.#narrow
          ? ITEM_TYPES.filter((type) => type !== this.#addType()).map(
              (type) =>
                html`<button
                  type="button"
                  role="menuitem"
                  tabindex="-1"
                  id=${`narrow-add-${type}`}
                  @click=${() => this.#addEntry(type)}
                >
                  ${icon(TYPE_PICTURES[type])} ${this.#addLabel(type)}
                </button>`,
            )
          : nothing
      }
      <button
        type="button"
        role="menuitemcheckbox"
        tabindex="-1"
        id="narrow-group-by-site"
        aria-checked=${this.grouped ? 'true' : 'false'}
        @click=${() => (this.grouped = !this.grouped)}
      >
        ${icon(mdiFormatListGroup)} ${t('vault.group_by_site')}
      </button>
      ${
        cards
          ? nothing
          : html`<button
              type="button"
              role="menuitem"
              tabindex="-1"
              id="narrow-view"
              aria-haspopup="true"
              @click=${openPanel('view')}
            >
              ${icon(mdiViewColumnOutline)} ${t('view.title')}
            </button>`
      }
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        id="narrow-settings"
        @click=${() => (this.dialog = 'app-settings')}
      >
        ${icon(mdiCog)} ${t('common.settings')}
      </button>
      <hr />
    `;
  }

  #toolbar() {
    const { t } = this;
    const prefs = this.state.prefs;
    const columns = new Set(prefs.table_columns);
    const toggleColumn = (column: TableColumn) => {
      const next = columns.has(column)
        ? prefs.table_columns.filter((c) => c !== column)
        : TABLE_COLUMNS.filter((c) => columns.has(c) || c === column);
      if (next.length > 0) void this.controller.savePrefs({ table_columns: next }, true);
    };
    const fold = this.#foldToolbar;
    const searchItems = () => html`
      <label>
        <input
          type="checkbox"
          .checked=${this.caseSensitive}
          @change=${(e: Event) => {
            this.caseSensitive = (e.target as HTMLInputElement).checked;
            this.#runSearch();
          }}
        />
        ${t('search.case_sensitive')}
      </label>
      <label>
        <input
          type="checkbox"
          .checked=${this.limitToGroup}
          @change=${(e: Event) => {
            this.limitToGroup = (e.target as HTMLInputElement).checked;
            this.#runSearch();
          }}
        />
        ${t('search.limit_group')}
      </label>
      <button
        type="button"
        ?disabled=${!this.query.trim()}
        @click=${() => {
          this.menu = null;
          this.dialog = 'save-search';
        }}
      >
        ${icon(mdiBookmarkPlusOutline)} ${t('search.save')}
      </button>
      <hr />
      <p class="hint">${t('search.help')}</p>
    `;
    const viewItems = () => html`
      ${TABLE_COLUMNS.map(
        (column) =>
          html`<label>
            <input
              type="checkbox"
              .checked=${columns.has(column)}
              @change=${() => toggleColumn(column)}
            />
            ${t(COLUMN_LABEL[column])}
          </label>`,
      )}
      <hr />
      <label>
        <input
          type="checkbox"
          id="toggle-preview"
          .checked=${prefs.show_preview}
          @change=${(e: Event) => void this.controller.savePrefs({ show_preview: (e.target as HTMLInputElement).checked }, true)}
        />
        ${t('view.preview')}
      </label>
    `;
    return html`<div class="toolbar">
      <button
        type="button"
        class="icon-button sidebar-toggle"
        aria-label=${t('groups.title')}
        aria-expanded=${this.sidebarOpen ? 'true' : 'false'}
        @click=${() => (this.sidebarOpen = !this.sidebarOpen)}
      >
        ${icon(mdiMenu)}
      </button>
      <label class="search">
        ${icon(mdiMagnify)}
        <span class="visually-hidden">${t('vault.search_placeholder')}</span>
        <input
          type="search"
          id="search-input"
          placeholder=${fold ? t('common.search') : t('vault.search_placeholder')}
          .value=${this.query}
          @input=${(e: Event) => this.#setQuery((e.target as HTMLInputElement).value)}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Escape') this.#setQuery('', true);
          }}
        />
      </label>
      ${
        fold
          ? nothing
          : this.#menuButton(
              'search',
              t('search.options'),
              mdiFormatLetterCase,
              searchItems,
              'panel',
              true,
            )
      }
      ${
        fold
          ? nothing
          : html`<button
              type="button"
              class="icon-button labeled"
              id="open-quick-find"
              aria-label=${t('quick.title')}
              aria-keyshortcuts=${MOD_KEY === '⌘' ? 'Meta+K' : 'Control+K'}
              title=${`${t('quick.title')} (${MOD_KEY}+K)`}
              @click=${() => (this.dialog = 'quick-find')}
            >
              ${icon(mdiLightningBoltOutline)}<span class="btn-text" aria-hidden="true"
                >${t('quick.title')}</span
              >
            </button>`
      }
      ${this.#syncBadge()}
      <button class="primary" type="button" id="add" @click=${() => this.#addEntry()}>
        ${icon(mdiPlus)} <span class="add-text">${this.#addLabel(this.#addType())}</span>
      </button>
      ${this.#menuButton(
        'add-type',
        t('types.add_menu'),
        mdiChevronDown,
        () => html`
          ${ITEM_TYPES.filter((type) => type !== this.#addType()).map(
            (type) =>
              html`<button
                type="button"
                role="menuitem"
                tabindex="-1"
                id=${`add-${type}`}
                @click=${() => this.#addEntry(type)}
              >
                ${icon(TYPE_PICTURES[type])} ${this.#addLabel(type)}
              </button>`,
          )}
        `,
      )}
      ${
        fold
          ? nothing
          : html`<button
              type="button"
              class="icon-button labeled"
              id="group-by-site"
              aria-label=${t('vault.group_by_site')}
              title=${t('vault.group_by_site')}
              aria-pressed=${this.grouped ? 'true' : 'false'}
              @click=${() => (this.grouped = !this.grouped)}
            >
              ${icon(mdiFormatListGroup)}<span class="btn-text" aria-hidden="true"
                >${t('vault.group_by_site')}</span
              >
            </button>`
      }
      ${
        fold
          ? nothing
          : this.#menuButton(
              'view',
              t('view.title'),
              mdiViewColumnOutline,
              viewItems,
              'panel',
              true,
            )
      }
      ${this.#menuButton(
        'tools',
        t('tools.title'),
        mdiDotsVertical,
        () => html`
          ${fold ? this.#narrowMenuItems() : nothing}
          <button
            type="button"
            role="menuitem"
            tabindex="-1"
            id="open-generator-tool"
            @click=${() => (this.dialog = 'generator')}
          >
            ${icon(mdiDice5)} ${t('generator.title')}
          </button>
          <button
            type="button"
            role="menuitem"
            tabindex="-1"
            id="open-reports"
            @click=${() => (this.dialog = 'reports')}
          >
            ${icon(mdiShieldCheckOutline)} ${t('tools.reports')}
          </button>
          <button
            type="button"
            role="menuitem"
            tabindex="-1"
            id="open-import"
            @click=${() => (this.dialog = 'import')}
          >
            ${icon(mdiImport)} ${t('import.title')}
          </button>
          <button
            type="button"
            role="menuitem"
            tabindex="-1"
            id="open-passkey-import"
            @click=${() => (this.dialog = 'passkey-import')}
          >
            ${icon(mdiAccountKeyOutline)} ${t('passkeys.import_title')}
          </button>
          <button
            type="button"
            role="menuitem"
            tabindex="-1"
            id="open-export"
            @click=${() => (this.dialog = 'export')}
          >
            ${icon(mdiExport)} ${t('export.title')}
          </button>
          <hr />
          <button
            type="button"
            role="menuitem"
            tabindex="-1"
            id="open-vault-settings"
            @click=${() => (this.dialog = 'vault-settings')}
          >
            ${icon(mdiDatabaseCogOutline)} ${t('vault_settings.title')}
          </button>
          <button
            type="button"
            role="menuitem"
            tabindex="-1"
            id="open-shortcuts"
            @click=${() => (this.dialog = 'shortcuts')}
          >
            ${icon(mdiKeyboardOutline)} ${t('shortcuts.title')}
          </button>
        `,
        'menu',
        false,
        { search: searchItems, view: viewItems },
      )}
      ${
        fold
          ? nothing
          : html`<button
              type="button"
              class="icon-button labeled"
              id="open-settings"
              aria-label=${t('common.settings')}
              title=${t('common.settings')}
              @click=${() => (this.dialog = 'app-settings')}
            >
              ${icon(mdiCog)}<span class="btn-text" aria-hidden="true"
                >${t('common.settings')}</span
              >
            </button>`
      }
      <button
        type="button"
        class="outlined"
        id="lock"
        @click=${() => void this.controller.lock('manual')}
      >
        ${icon(mdiLock)} ${t('common.lock')}
      </button>
    </div>`;
  }

  /**
   * M11 header band: the vault's name and item count, its security score
   * (opens the health check) and quick actions. The score is computed in the
   * frame from the health check; it never leaves it here.
   */
  #hero(live: number) {
    const { t, state } = this;
    const meta = state.vaults.find((vault) => vault.vault_id === state.selectedVaultId);
    const security = state.security;
    const score = security?.score ?? null;
    const band = scoreBand(score);
    const circumference = 2 * Math.PI * 19;
    const filled = score === null ? 0 : (score / 100) * circumference;
    const issues = security ? security.weak : 0;
    return html`<header class="hero" id="vault-hero">
      <div class="hero-name">
        <h2>${meta?.label ?? ''}</h2>
        <p class="hero-meta">${t('vault.count', { count: live })}</p>
      </div>
      ${
        security
          ? html`<button
              type="button"
              class="score"
              id="security-score"
              data-band=${band}
              @click=${() => (this.dialog = 'reports')}
            >
              <svg class="ring" viewBox="0 0 46 46" aria-hidden="true">
                <circle class="track" cx="23" cy="23" r="19" fill="none" stroke-width="5"></circle>
                <circle
                  class="value"
                  cx="23"
                  cy="23"
                  r="19"
                  fill="none"
                  stroke-width="5"
                  stroke-linecap="round"
                  transform="rotate(-90 23 23)"
                  stroke-dasharray=${`${filled} ${circumference}`}
                ></circle>
                <text x="23" y="27.5" text-anchor="middle">${score ?? '–'}</text>
              </svg>
              <span class="score-text">
                <strong>${t('score.title')}</strong>
                <span
                  >${
                    score === null
                      ? t('score.none')
                      : issues > 0
                        ? t('score.issues', { count: issues })
                        : t(`score.band_${band}`)
                  }</span
                >
              </span>
            </button>`
          : nothing
      }
      <div class="hero-actions">
        <button
          type="button"
          id="hero-generator"
          aria-label=${t('generator.title')}
          title=${t('generator.title')}
          @click=${() => (this.dialog = 'generator')}
        >
          ${icon(mdiDice5)}
        </button>
        <button
          type="button"
          id="hero-lock"
          aria-label=${t('common.lock')}
          title=${t('common.lock')}
          @click=${() => void this.controller.lock('manual')}
        >
          ${icon(mdiLock)}
        </button>
      </div>
    </header>`;
  }

  /**
   * The open vaults (KeePassXC's database tabs, M9) in the server's order:
   * the shown one is current, unsaved ones are marked, "Open another vault"
   * goes to the unlock screen. Only when there is more than one vault.
   */
  #vaultTabs() {
    const { t, state } = this;
    if (state.vaults.length < 2) return nothing;
    const open = new Set(state.openVaultIds);
    const unsaved = new Set(state.unsavedVaultIds);
    const vaults = state.vaults.filter((vault) => open.has(vault.vault_id));
    const closed = state.vaults.some((vault) => !open.has(vault.vault_id));
    return html`<nav class="vault-tabs" aria-label=${t('vaults.open_list')}>
      ${vaults.map((vault) => {
        const current = vault.vault_id === state.selectedVaultId;
        return html`<button
          type="button"
          class="vault-tab"
          data-vault=${vault.vault_id}
          aria-current=${current ? 'page' : nothing}
          @click=${() => void this.controller.switchVault(vault.vault_id)}
        >
          ${vault.share ? icon(mdiAccountMultipleOutline) : nothing}
          <span class="vault-tab-label">${vault.label}</span>
          ${vault.share ? html`<span class="visually-hidden">${t('vaults.shared')}</span>` : nothing}
          ${
            unsaved.has(vault.vault_id)
              ? html`<span class="unsaved-dot" aria-hidden="true"></span>
                  <span class="visually-hidden">${t('vaults.unsaved')}</span>`
              : nothing
          }
        </button>`;
      })}
      ${
        closed
          ? html`<button
              type="button"
              class="vault-tab add"
              id="open-another-vault"
              @click=${() => this.controller.showUnlock()}
            >
              ${icon(mdiPlus)} ${t('vaults.open_another')}
            </button>`
          : nothing
      }
    </nav>`;
  }

  /** `haskp://vault/<id>` (M9): the vault it names, if this user has it. */
  #linkedVault(url: string) {
    const vaultId = parseVaultUrl(url);
    return vaultId ? this.state.vaults.find((vault) => vault.vault_id === vaultId) : undefined;
  }

  #banners() {
    const { t } = this;
    const version = this.state.vaultVersion;
    return html`
      ${
        this.state.expiringCount > 0
          ? html`<div class="banner" role="status" id="expiring-banner">
              <p>
                ${t('vault.expiring', { count: this.state.expiringCount, days: Math.max(0, this.state.prefs.expiring_days) })}
              </p>
              <button
                type="button"
                @click=${() => {
                  this.selection = this.#root ? { kind: 'group', id: this.#root.id } : null;
                  this.#setQuery(`is:expired-${Math.max(0, this.state.prefs.expiring_days)}`, true);
                  this.controller.dismissExpiring();
                }}
              >
                ${t('common.show')}
              </button>
              <button type="button" @click=${() => this.controller.dismissExpiring()}>
                ${t('common.close')}
              </button>
            </div>`
          : nothing
      }
      ${
        version && version.major < 4
          ? html`<div class="banner" role="status">
              <p>${t('vault.legacy_format', { version: `${version.major}.${version.minor}` })}</p>
              <button type="button" @click=${() => (this.dialog = 'vault-settings')}>
                ${t('vault_settings.title')}
              </button>
            </div>`
          : nothing
      }
    `;
  }

  // ------------------------------------------------------------ render: table

  #sortButton(key: SortKey | TableColumn, label: string) {
    const active = this.sortKey === key;
    return html`<button
      type="button"
      title=${this.t('table.sort_by', { column: label })}
      @click=${() => {
        this.ascending = active ? !this.ascending : true;
        this.sortKey = key;
      }}
    >
      ${label}${active ? (this.ascending ? ' ▲' : ' ▼') : ''}
    </button>`;
  }

  /** M11: cards have no column heads; one "Sort by" choice instead. */
  #sortBar(columns: readonly TableColumn[]) {
    const { t } = this;
    const keys = TABLE_COLUMNS.filter(
      (column) => SORTABLE.has(column) && (columns.includes(column) || column === 'title'),
    );
    return html`<div class="sort-bar">
      <label>
        ${t('table.sort')}
        <select
          id="sort-select"
          @change=${(event: Event) => {
            this.sortKey = (event.target as HTMLSelectElement).value as TableColumn;
          }}
        >
          ${keys.map(
            (key) =>
              html`<option value=${key} ?selected=${this.sortKey === key}>
                ${t(COLUMN_LABEL[key])}
              </option>`,
          )}
        </select>
      </label>
      <button
        type="button"
        class="icon-button"
        id="sort-direction"
        aria-label=${this.ascending ? t('table.ascending') : t('table.descending')}
        title=${this.ascending ? t('table.ascending') : t('table.descending')}
        @click=${() => (this.ascending = !this.ascending)}
      >
        ${icon(this.ascending ? mdiSortAscending : mdiSortDescending)}
      </button>
    </div>`;
  }

  #ariaSort(key: SortKey | TableColumn): 'ascending' | 'descending' | 'none' {
    if (this.sortKey !== key) return 'none';
    return this.ascending ? 'ascending' : 'descending';
  }

  #cell(entry: EntrySummary, column: TableColumn, accountNumber?: number) {
    const { t } = this;
    const prefs = this.state.prefs;
    switch (column) {
      case 'group':
        return html`<td class="col-optional">${entry.groupPath}</td>`;
      case 'title': {
        return html`<td class=${`title clip ${entry.expired ? 'expired' : ''}`}>
          <span
            class="title-line"
            ${cssProps({ color: entry.fgColor || undefined, 'background-color': entry.bgColor || undefined })}
          >
            ${this.#picture(entry)}
            ${
              accountNumber !== undefined
                ? html`<span class="account"
                    >${t('table.account_number', { number: accountNumber })}</span
                  >`
                : nothing
            }
            <span class="title-text" title=${entry.title || t('table.untitled')}
              >${entry.title || t('table.untitled')}</span
            >
            ${
              !entry.inRecycleBin && !this.controller.readOnly
                ? html`<button
                    type="button"
                    class="icon-button favorite"
                    aria-label=${t('favorites.toggle', { title: entry.title || t('table.untitled') })}
                    title=${entry.favorite ? t('favorites.remove') : t('favorites.add')}
                    aria-pressed=${entry.favorite ? 'true' : 'false'}
                    @click=${(event: Event) => {
                      event.stopPropagation();
                      this.controller.setFavorite(entry.id, !entry.favorite);
                    }}
                  >
                    ${icon(entry.favorite ? mdiStar : mdiStarOutline)}
                  </button>`
                : nothing
            }
          </span>
          ${
            entry.groupName && !prefs.table_columns.includes('group')
              ? html`<span class="group" title=${entry.groupName}>${entry.groupName}</span>`
              : nothing
          }
        </td>`;
      }
      case 'url': {
        const linked = entry.url ? this.#linkedVault(entry.url) : undefined;
        return html`<td class="clip">
          ${
            linked
              ? html`<button
                  type="button"
                  class="link vault-link"
                  title=${t('vaults.open_link', { label: linked.label })}
                  @click=${() => this.controller.openUrl(entry.id)}
                >
                  ${icon(mdiAccountMultipleOutline)}
                  <span class="link-text">${linked.label}</span>
                </button>`
              : entry.url && isHttpUrl(entry.url)
                ? html`<button
                    type="button"
                    class="link"
                    title=${t('table.open_url', { url: entry.url })}
                    @click=${() => this.controller.openUrl(entry.id)}
                  >
                    <span class="link-text">${hostOf(entry.url)}</span> ${icon(mdiOpenInNew)}
                  </button>`
                : html`<span class="plain-url" title=${entry.url}>${entry.url}</span>`
          }
        </td>`;
      }
      case 'userName':
        // A card, identity or note shows its summary line (M10); a Wi-Fi
        // network's username is its network name.
        if (entry.type !== 'login' && entry.type !== 'wifi') {
          return html`<td class="clip" data-column="userName">
            <span class="cell">
              ${
                prefs.hide_usernames && entry.type === 'identity' && entry.subtitle
                  ? html`<span class="masked" aria-label=${t('table.username')}>••••••</span>`
                  : html`<span class="subtitle" title=${entry.subtitle}>${entry.subtitle}</span>`
              }
            </span>
          </td>`;
        }
        return html`<td class="clip" data-column="userName">
          <span class="cell">
            ${
              prefs.hide_usernames && entry.userName
                ? html`<span class="masked" aria-label=${t('table.username')}>••••••</span>`
                : html`<span title=${entry.userName}>${entry.userName}</span>`
            }
            ${
              entry.userName
                ? html`<button
                    type="button"
                    class="icon-button"
                    aria-label=${t('table.copy_username')}
                    title=${t('table.copy_username')}
                    @click=${() => void this.controller.copyField(entry.id, 'UserName')}
                  >
                    ${icon(mdiContentCopy)}
                  </button>`
                : nothing
            }
          </span>
        </td>`;
      case 'password': {
        const revealed = this.revealed.get(entry.id);
        return html`<td class="fit" data-column="password">
          ${
            entry.hasPassword
              ? html`<span class="cell">
                  ${
                    revealed !== undefined
                      ? html`<span class="secret" data-revealed>${revealed}</span>`
                      : html`<span class="masked" aria-label=${t('table.password')}>••••••••</span>`
                  }
                  <button
                    type="button"
                    class="icon-button"
                    aria-label=${revealed !== undefined ? t('table.conceal') : t('table.reveal')}
                    title=${revealed !== undefined ? t('table.conceal') : t('table.reveal')}
                    aria-pressed=${revealed !== undefined ? 'true' : 'false'}
                    @click=${() => this.#toggleReveal(entry.id)}
                  >
                    ${icon(revealed !== undefined ? mdiEyeOff : mdiEye)}
                  </button>
                  <button
                    type="button"
                    class="icon-button"
                    aria-label=${t('table.copy_password')}
                    title=${t('table.copy_password')}
                    @click=${() => void this.controller.copyField(entry.id, 'Password')}
                  >
                    ${icon(mdiContentCopy)}
                  </button>
                  ${
                    entry.hasTotp
                      ? html`<button
                          type="button"
                          class="icon-button copy-totp"
                          aria-label=${t('totp.copy')}
                          title=${t('totp.copy')}
                          @click=${() => void this.controller.copyTotp(entry.id)}
                        >
                          ${icon(mdiTimerOutline)}
                        </button>`
                      : nothing
                  }
                </span>`
              : nothing
          }
        </td>`;
      }
      case 'notes':
        return html`<td class="col-optional clip notes">
          ${prefs.hide_notes && entry.notes ? html`<span class="masked">••••••</span>` : entry.notes.split('\n', 1)[0]}
        </td>`;
      case 'tags':
        return html`<td class="col-optional">
          ${entry.tags.map((tag) => html`<span class="chip">${tag}</span>`)}
        </td>`;
      case 'expires':
        return html`<td class="date col-optional">
          ${entry.expires && entry.expiryTime !== null ? formatDate(entry.expiryTime, this.language) : t('common.never')}
        </td>`;
      case 'created':
        return html`<td class="date col-created">
          ${entry.created ? formatDate(entry.created, this.language) : ''}
        </td>`;
      case 'modified':
        return html`<td class="date col-optional">
          ${entry.modified ? formatDate(entry.modified, this.language) : ''}
        </td>`;
      case 'accessed':
        return html`<td class="date col-optional">
          ${entry.accessed ? formatDate(entry.accessed, this.language) : ''}
        </td>`;
      case 'attachments':
        return html`<td class="col-optional">
          ${entry.attachmentCount > 0 ? html`${icon(mdiPaperclip)} ${entry.attachmentCount}` : nothing}
        </td>`;
      case 'size':
        return html`<td class="col-optional date">${formatSize(entry.size)}</td>`;
      case 'totp':
        return html`<td class="col-optional">
          ${
            entry.hasTotp
              ? html`<button
                  type="button"
                  class="icon-button"
                  aria-label=${t('totp.show')}
                  title=${t('totp.show')}
                  @click=${() => this.#openTotp(entry)}
                >
                  ${icon(mdiClockOutline)}
                </button>`
              : nothing
          }
        </td>`;
      case 'strength': {
        const quality: Quality | null = this.controller.passwordQuality(entry.id);
        return html`<td class="col-optional">
          ${quality ? html`<span class="quality" data-q=${quality}>${t(`generator.quality_${quality}`)}</span>` : nothing}
        </td>`;
      }
    }
  }

  #rowMenu(entry: EntrySummary, withEdit = false) {
    const { t } = this;
    const id = `row:${entry.id}`;
    const open = this.menu === id;
    return html`<span class="menu-wrap" data-menu=${id} data-kind="menu" @keydown=${this.#menuKeys}>
      <button
        type="button"
        class="icon-button"
        aria-label=${t('table.more')}
        title=${t('table.more')}
        aria-haspopup="menu"
        aria-expanded=${open ? 'true' : 'false'}
        @click=${() => (this.menu = open ? null : id)}
      >
        ${icon(mdiDotsVertical)}
      </button>
      ${
        open
          ? html`<div
              class="menu"
              role="menu"
              aria-label=${t('table.more')}
              @click=${this.#menuChosen}
            >
              ${
                withEdit
                  ? html`<button
                      type="button"
                      role="menuitem"
                      tabindex="-1"
                      @click=${() => (this.editing = { id: entry.id, groupId: entry.groupId })}
                    >
                      ${icon(mdiPencil)} ${t('common.edit')}
                    </button>`
                  : nothing
              }
              <button
                type="button"
                role="menuitem"
                tabindex="-1"
                @click=${() => (this.cloning = entry)}
              >
                ${icon(mdiContentDuplicate)} ${t('clone.title')}
              </button>
              <button
                type="button"
                role="menuitem"
                tabindex="-1"
                @click=${() => (this.moving = entry)}
              >
                ${icon(mdiFolderMove)} ${t('move.title')}
              </button>
              ${
                entry.hasTotp
                  ? html`<button
                        type="button"
                        role="menuitem"
                        tabindex="-1"
                        @click=${() => this.#openTotp(entry)}
                      >
                        ${icon(mdiQrcode)} ${t('totp.show')}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        tabindex="-1"
                        @click=${() => void this.controller.copyTotp(entry.id)}
                      >
                        ${icon(mdiContentCopy)} ${t('totp.copy')}
                      </button>`
                  : nothing
              }
              ${
                entry.url
                  ? html`<button
                      type="button"
                      role="menuitem"
                      tabindex="-1"
                      @click=${() => void this.controller.copyField(entry.id, 'URL')}
                    >
                      ${icon(mdiContentCopy)} ${t('table.copy_url')}
                    </button>`
                  : nothing
              }
              ${
                withEdit
                  ? html`<button
                      type="button"
                      role="menuitem"
                      tabindex="-1"
                      class="danger"
                      @click=${() => this.#requestDelete(entry)}
                    >
                      ${icon(mdiDelete)} ${t('common.delete')}
                    </button>`
                  : nothing
              }
            </div>`
          : nothing
      }
    </span>`;
  }

  #row(entry: EntrySummary, columns: TableColumn[], tabStop: string, accountNumber?: number) {
    const { t } = this;
    const selected = this.selectedId === entry.id;
    return html`<tr
      data-entry=${entry.id}
      aria-selected=${selected ? 'true' : 'false'}
      tabindex=${entry.id === tabStop ? '0' : '-1'}
      @keydown=${(event: KeyboardEvent) => void this.#rowKey(event, entry)}
      @click=${() => void this.#selectRow(entry.id)}
      @dblclick=${(event: Event) => {
        const cell = (event.target as HTMLElement).closest('td');
        const column = cell?.dataset.column;
        if (
          this.state.prefs.copy_on_double_click &&
          (column === 'userName' || column === 'password')
        ) {
          void this.controller.copyField(entry.id, column === 'userName' ? 'UserName' : 'Password');
        } else if (!entry.inRecycleBin) {
          this.editing = { id: entry.id, groupId: entry.groupId };
        }
      }}
    >
      ${columns.map((column) => this.#cell(entry, column, column === 'title' ? accountNumber : undefined))}
      <td class="fit">
        <span class="cell">
          ${
            entry.inRecycleBin
              ? html`<button
                    type="button"
                    class="icon-button"
                    aria-label=${t('recycle.restore')}
                    title=${t('recycle.restore')}
                    @click=${() => this.controller.restoreFromRecycleBin(entry.id)}
                  >
                    ${icon(mdiRestore)}
                  </button>
                  <button
                    type="button"
                    class="icon-button danger"
                    aria-label=${t('recycle.delete_forever')}
                    title=${t('recycle.delete_forever')}
                    @click=${() => this.#requestDelete(entry)}
                  >
                    ${icon(mdiDeleteForever)}
                  </button>`
              : this.#foldRowActions
                ? this.#rowMenu(entry, true)
                : html`<button
                      type="button"
                      class="icon-button"
                      aria-label=${t('common.edit')}
                      title=${t('common.edit')}
                      @click=${() => (this.editing = { id: entry.id, groupId: entry.groupId })}
                    >
                      ${icon(mdiPencil)}
                    </button>
                    <button
                      type="button"
                      class="icon-button danger"
                      aria-label=${t('common.delete')}
                      title=${t('common.delete')}
                      @click=${() => this.#requestDelete(entry)}
                    >
                      ${icon(mdiDelete)}
                    </button>
                    ${this.#rowMenu(entry)}`
          }
        </span>
      </td>
    </tr>`;
  }

  #table(rows: EntrySummary[]) {
    const { t } = this;
    const columns = this.state.prefs.table_columns;
    const allLive = this.state.entries.filter((entry) => !entry.inRecycleBin).length;
    if (allLive === 0 && rows.length === 0 && !this.query) {
      // M11 first-run guide; the card and a read-only frame keep the plain line.
      return this.controller.readOnly
        ? html`<p class="empty">${t('vault.empty')}</p>`
        : html`<haskp-onboarding
            .controller=${this.controller}
            .state=${this.state}
            .t=${t}
            @add-entry=${() => this.#addEntry()}
            @open-import=${(event: CustomEvent<File | null>) => {
              this.#importFile = event.detail;
              this.dialog = 'import';
            }}
          ></haskp-onboarding>`;
    }
    if (rows.length === 0) {
      return html`<p class="empty">
        ${this.query ? t('vault.no_results', { query: this.query }) : t('vault.group_empty')}
      </p>`;
    }
    const span = columns.length + 1;
    const groups = this.grouped ? groupBySite(rows) : null;
    // One row is in the tab order: the selected one, else the first shown.
    const first = groups ? groups[0]?.[1][0] : rows[0];
    const tabStop = rows.some((entry) => entry.id === this.selectedId)
      ? (this.selectedId as string)
      : (first?.id ?? '');
    const cards = this.state.prefs.list_style === 'cards' || this.#narrow;
    return html`${cards ? this.#sortBar(columns) : nothing}
      <table role="grid" class=${cards ? 'cards' : ''} aria-label=${t('table.label')}>
        <thead ?hidden=${cards}>
          <tr>
            ${columns.map((column) => {
              const label = t(COLUMN_LABEL[column]);
              const cls =
                column === 'created'
                  ? 'col-created'
                  : column === 'title' ||
                      column === 'url' ||
                      column === 'userName' ||
                      column === 'password'
                    ? ''
                    : 'col-optional';
              return html`<th class=${cls} aria-sort=${this.#ariaSort(column)}>
                ${SORTABLE.has(column) ? this.#sortButton(column, label) : label}
              </th>`;
            })}
            <th><span class="visually-hidden">${t('table.actions')}</span></th>
          </tr>
        </thead>
        ${
          groups
            ? groups.map(
                ([site, entries]) =>
                  html`<tbody class="site-group">
                    <tr class="site-row">
                      <th colspan=${span} scope="rowgroup">
                        ${site || t('table.untitled')}
                        <span class="site-count"
                          >${t('vault.count', { count: entries.length })}</span
                        >
                      </th>
                    </tr>
                    ${entries.map((entry, index) => this.#row(entry, columns, tabStop, entries.length > 1 ? index + 1 : undefined))}
                  </tbody>`,
              )
            : html`<tbody>
                ${rows.map((entry) => this.#row(entry, columns, tabStop))}
              </tbody>`
        }
      </table>`;
  }

  // ------------------------------------------------------------ render: preview

  #previewData(id: string): EntryData | null {
    const summary = this.state.entries.find((entry) => entry.id === id);
    if (!summary) return null;
    const cache = this.#previewCache;
    if (cache && cache.id === id && cache.modified === summary.modified) return cache.data;
    const data = this.controller.readEntry(id);
    this.#previewCache = { id, modified: summary.modified, data };
    return data;
  }

  /** A standard or typed field's text in the previewed entry. */
  #previewText(data: EntryData, name: string): string {
    if (name === 'UserName') return data.userName;
    if (name === 'Password') return data.password;
    if (name === 'URL') return data.url;
    return data.attributes.find((attribute) => attribute.name === name)?.value ?? '';
  }

  #previewUrl(data: EntryData, label: string) {
    const { t } = this;
    if (!data.url) return nothing;
    const linked = this.#linkedVault(data.url);
    return html`<dt>${label}</dt>
      <dd>
        ${
          linked
            ? html`<button
                type="button"
                class="link vault-link"
                @click=${() => this.controller.openUrl(data.id)}
              >
                ${icon(mdiAccountMultipleOutline)} ${t('vaults.open_link', { label: linked.label })}
              </button>`
            : isHttpUrl(data.url)
              ? html`<button
                  type="button"
                  class="link"
                  @click=${() => this.controller.openUrl(data.id)}
                >
                  ${data.url} ${icon(mdiOpenInNew)}
                </button>`
              : data.url
        }
      </dd>`;
  }

  /**
   * One field of a card, identity or Wi-Fi network in the preview (M10).
   * Concealed values stay masked until shown, like passwords; a card number
   * shows its last four digits.
   */
  #typedPreviewRow(data: EntryData, field: TypedField, label = fieldLabel(this.t, field)) {
    const { t } = this;
    const prefs = this.state.prefs;
    if (field.name === 'URL') return this.#previewUrl(data, label);
    const value = this.#previewText(data, field.name);
    if (!value) return nothing;
    const standard = field.name === 'UserName' || field.name === 'Password';
    const copy = html`<button
      type="button"
      class="icon-button"
      aria-label=${t('types.copy_field', { field: label })}
      title=${t('types.copy_field', { field: label })}
      @click=${() =>
        void (standard
          ? this.controller.copyField(data.id, field.name as 'UserName' | 'Password')
          : this.controller.copyAttribute(data.id, field.name))}
    >
      ${icon(mdiContentCopy)}
    </button>`;
    if (field.kind === 'concealed') {
      const shown = this.revealed.get(this.#revealKey(data.id, field.name));
      const masked = field.name === 'card_number' ? `•••• ${cardLast4(value)}` : '••••••••';
      return html`<dt>${label}</dt>
        <dd data-field=${field.name}>
          ${
            !prefs.hide_password_preview && shown !== undefined
              ? html`<span class="secret">${shown}</span>`
              : html`<span class="masked">${masked}</span>`
          }
          ${
            prefs.hide_password_preview
              ? nothing
              : html`<button
                  type="button"
                  class="icon-button"
                  aria-label=${
                    shown !== undefined
                      ? t('types.hide_field', { field: label })
                      : t('types.show_field', { field: label })
                  }
                  aria-pressed=${shown !== undefined ? 'true' : 'false'}
                  @click=${() => this.#toggleReveal(data.id, field.name)}
                >
                  ${icon(shown !== undefined ? mdiEyeOff : mdiEye)}
                </button>`
          }
          ${copy}
        </dd>`;
    }
    if (field.kind === 'flag') {
      return html`<dt>${label}</dt>
        <dd data-field=${field.name}>${value === 'true' ? t('types.yes') : value}</dd>`;
    }
    const hidden = field.name === 'UserName' && prefs.hide_usernames;
    return html`<dt>${label}</dt>
      <dd data-field=${field.name}>${hidden ? '••••••' : value} ${copy}</dd>`;
  }

  /** The "join this network" QR code of a Wi-Fi item, drawn in the frame (M10). */
  #wifiQr(data: EntryData) {
    try {
      const matrix = qrMatrixText(
        wifiQrText(
          this.controller.resolvedField(data.id, 'UserName'),
          this.controller.resolvedField(data.id, 'Password'),
          this.#previewText(data, 'wifi_security'),
          this.#previewText(data, 'wifi_hidden') === 'true',
        ),
      );
      return svgPath(qrPath(matrix), matrix.size, 'qr', this.t('types.wifi_qr'));
    } catch {
      return nothing;
    }
  }

  /** Preview rows of a card, identity, secure note or Wi-Fi network (M10). */
  #typedPreview(data: EntryData, type: ItemType) {
    const { t } = this;
    const prefs = this.state.prefs;
    const others: [TypedField, string][] = [
      [{ name: 'UserName', label: '', kind: 'text' }, t('entry.username_label')],
      [{ name: 'Password', label: '', kind: 'concealed' }, t('entry.password_label')],
      [{ name: 'URL', label: '', kind: 'url' }, t('entry.url_label')],
    ];
    const qrOpen = this.wifiQrFor === data.id;
    return html`
      ${typeFields(type).map((field) => this.#typedPreviewRow(data, field))}
      ${others
        .filter(([field]) => !usesStandardField(type, field.name))
        .map(([field, label]) => this.#typedPreviewRow(data, field, label))}
      ${
        type === 'wifi' && data.userName && !prefs.hide_password_preview
          ? html`<dt>${t('types.wifi_qr')}</dt>
              <dd class="wifi-qr">
                <button
                  type="button"
                  id="preview-wifi-qr"
                  aria-expanded=${qrOpen ? 'true' : 'false'}
                  @click=${() => (this.wifiQrFor = qrOpen ? null : data.id)}
                >
                  ${icon(mdiQrcode)} ${qrOpen ? t('types.wifi_qr_hide') : t('types.wifi_qr_show')}
                </button>
                ${
                  qrOpen
                    ? html`${this.#wifiQr(data)}
                        <p class="hint">${t('types.wifi_qr_hint')}</p>`
                    : nothing
                }
              </dd>`
          : nothing
      }
    `;
  }

  #preview() {
    const { t } = this;
    const prefs = this.state.prefs;
    if (!prefs.show_preview || !this.selectedId) return nothing;
    const summary = this.state.entries.find((entry) => entry.id === this.selectedId);
    const data = this.#previewData(this.selectedId);
    if (!summary || !data) return nothing;
    const revealed = this.revealed.get(data.id);
    const type = summary.type;
    const typedNames = typedAttributeNames(type);
    return html`<section class="preview" id="preview" aria-label=${t('preview.title')}>
      <h2>
        ${entryIcon(type, data.icon, data.customIconId, this.state.iconUrls)}
        ${data.title || t('table.untitled')}
      </h2>
      <dl>
        ${
          type !== 'login'
            ? this.#typedPreview(data, type)
            : html` <dt>${t('entry.username_label')}</dt>
                <dd>
                  ${prefs.hide_usernames ? '••••••' : data.userName}
                  ${
                    data.userName
                      ? html`<button
                          type="button"
                          class="icon-button"
                          aria-label=${t('table.copy_username')}
                          @click=${() => void this.controller.copyField(data.id, 'UserName')}
                        >
                          ${icon(mdiContentCopy)}
                        </button>`
                      : nothing
                  }
                </dd>
                <dt>${t('entry.password_label')}</dt>
                <dd>
                  ${
                    data.password
                      ? html`${
                            !prefs.hide_password_preview && revealed !== undefined
                              ? html`<span class="secret">${revealed}</span>`
                              : html`<span class="masked">••••••••</span>`
                          }
                          ${
                            prefs.hide_password_preview
                              ? nothing
                              : html`<button
                                  type="button"
                                  class="icon-button"
                                  aria-label=${revealed !== undefined ? t('table.conceal') : t('table.reveal')}
                                  @click=${() => this.#toggleReveal(data.id)}
                                >
                                  ${icon(revealed !== undefined ? mdiEyeOff : mdiEye)}
                                </button>`
                          }
                          <button
                            type="button"
                            class="icon-button"
                            aria-label=${t('table.copy_password')}
                            @click=${() => void this.controller.copyField(data.id, 'Password')}
                          >
                            ${icon(mdiContentCopy)}
                          </button>`
                      : nothing
                  }
                </dd>
                ${this.#previewUrl(data, t('entry.url_label'))}`
        }
        ${
          summary.hasTotp
            ? html`<dt>${t('table.totp')}</dt>
                <dd>
                  ${
                    prefs.hide_totp_preview
                      ? html`<button type="button" @click=${() => this.#openTotp(summary)}>
                          ${t('totp.show')}
                        </button>`
                      : html`<span class="secret" id="preview-totp">${this.totpCode}</span>
                          <button
                            type="button"
                            class="icon-button"
                            aria-label=${t('totp.copy')}
                            @click=${() => void this.controller.copyTotp(data.id)}
                          >
                            ${icon(mdiContentCopy)}
                          </button>`
                  }
                </dd>`
            : nothing
        }
        ${
          data.tags.length > 0
            ? html`<dt>${t('entry.tags_label')}</dt>
                <dd>${data.tags.map((tag) => html`<span class="chip">${tag}</span>`)}</dd>`
            : nothing
        }
        ${
          data.expires && data.expiryTime !== null
            ? html`<dt>${t('entry.expires')}</dt>
                <dd>${formatDateTime(data.expiryTime, this.language)}</dd>`
            : nothing
        }
        ${data.attributes
          .filter(
            (a) => !a.name.startsWith('KP2A_URL') && a.name !== 'otp' && !typedNames.has(a.name),
          )
          .map(
            (attribute) =>
              html`<dt>${attribute.name}</dt>
                <dd>
                  ${attribute.protected ? '••••••' : attribute.value}
                  <button
                    type="button"
                    class="icon-button"
                    aria-label=${t('common.copy')}
                    @click=${() => void this.controller.copyAttribute(data.id, attribute.name)}
                  >
                    ${icon(mdiContentCopy)}
                  </button>
                </dd>`,
          )}
        ${
          data.attachments.length > 0
            ? html`<dt>${t('entry.attachments')}</dt>
                <dd>${data.attachments.map((a) => html`<span class="chip">${a.name}</span>`)}</dd>`
            : nothing
        }
        ${
          data.notes
            ? html`<dt>${t('entry.notes_label')}</dt>
                <dd class="notes">${prefs.hide_notes ? '••••••' : data.notes}</dd>`
            : nothing
        }
        <dt>${t('table.group')}</dt>
        <dd>${summary.groupPath || t('groups.root')}</dd>
        <dt>${t('table.modified')}</dt>
        <dd>${formatDateTime(data.modified, this.language)}</dd>
      </dl>
    </section>`;
  }

  // ------------------------------------------------------------ render: dialogs

  /** On a phone the details are under the list: bring them into view (M11). */
  async #selectRow(id: string): Promise<void> {
    const changed = this.selectedId !== id;
    this.selectedId = id;
    if (!changed || !this.#narrow) return;
    await this.updateComplete;
    this.renderRoot
      .querySelector('#preview')
      ?.scrollIntoView({ block: 'start', behavior: this.#smoothScroll() });
  }

  #smoothScroll(): ScrollBehavior {
    return getComputedStyle(document.documentElement).getPropertyValue('--haskp-motion').trim() ===
      '0'
      ? 'auto'
      : 'smooth';
  }

  /** A file dropped on the first-run guide, for the import dialog (M11). */
  #importFile: File | null = null;

  /** The settings tab the next "Settings" opens on (quick find's "Change theme"). */
  #settingsTab: 'general' | 'appearance' = 'general';

  /** Quick find picked an entry: show it in the full list, selected and focused. */
  async #revealEntry(id: string): Promise<void> {
    const entry = this.state.entries.find((item) => item.id === id);
    if (!entry) return;
    this.dialog = null;
    if (this.state.groups) this.selection = { kind: 'group', id: this.state.groups.id };
    if (this.query) this.#setQuery('', true);
    this.selectedId = id;
    this.controller.markUsed(id);
    await this.updateComplete;
    const row = this.renderRoot.querySelector<HTMLElement>(`tr[data-entry="${CSS.escape(id)}"]`);
    row?.scrollIntoView({ block: 'nearest' });
    row?.focus();
  }

  #quickAction(action: QuickAction): void {
    this.dialog = null;
    switch (action) {
      case 'new':
        this.#addEntry();
        break;
      case 'generator':
        this.dialog = 'generator';
        break;
      case 'lock':
        void this.controller.lock('manual');
        break;
      case 'theme':
        this.#settingsTab = 'appearance';
        this.dialog = 'app-settings';
        break;
      case 'settings':
        this.dialog = 'app-settings';
        break;
      case 'reports':
        this.dialog = 'reports';
        break;
    }
  }

  #closeDialog(selector: string): void {
    this.renderRoot.querySelector<HTMLDialogElement>(selector)?.close();
  }

  #deleteDialog() {
    const { t } = this;
    const deleting = this.deleting;
    if (!deleting) return nothing;
    const permanent = this.controller.deletesPermanently(deleting.id);
    const title = deleting.title || t('table.untitled');
    return html`<dialog
      id="delete-dialog"
      aria-labelledby="delete-dialog-title"
      @close=${() => (this.deleting = null)}
    >
      <h2 id="delete-dialog-title">
        ${t(permanent ? 'entry.delete_permanent_title' : 'entry.delete_title')}
      </h2>
      <p>${t(permanent ? 'entry.delete_permanent_body' : 'entry.delete_body', { title })}</p>
      <div class="actions">
        <button type="button" @click=${() => this.#closeDialog('#delete-dialog')}>
          ${t('common.cancel')}
        </button>
        <button type="button" class="primary danger" @click=${() => this.#confirmDelete()}>
          ${t('common.delete')}
        </button>
      </div>
    </dialog>`;
  }

  #cloneDialog() {
    const { t } = this;
    const entry = this.cloning;
    if (!entry) return nothing;
    const run = () => {
      const form = this.renderRoot.querySelector<HTMLElement>('#clone-dialog');
      const checked = (name: string) =>
        form?.querySelector<HTMLInputElement>(`[name="${name}"]`)?.checked ?? false;
      const id = this.controller.cloneEntry(entry.id, {
        titleSuffix: checked('clone-title') ? t('clone.suffix') : '',
        references: checked('clone-refs'),
        includeHistory: checked('clone-history'),
      });
      if (id) this.selectedId = id;
      this.#closeDialog('#clone-dialog');
    };
    return html`<dialog
      id="clone-dialog"
      aria-labelledby="clone-dialog-title"
      @close=${() => (this.cloning = null)}
    >
      <h2 id="clone-dialog-title">${t('clone.title')}</h2>
      <p>${entry.title || t('table.untitled')}</p>
      <label class="inline"
        ><input type="checkbox" name="clone-title" checked /> ${t('clone.rename')}</label
      >
      <label class="inline"
        ><input type="checkbox" name="clone-refs" /> ${t('clone.references')}</label
      >
      <label class="inline"
        ><input type="checkbox" name="clone-history" /> ${t('clone.history')}</label
      >
      <div class="actions">
        <button type="button" @click=${() => this.#closeDialog('#clone-dialog')}>
          ${t('common.cancel')}
        </button>
        <button type="button" class="primary" id="run-clone" @click=${run}>
          ${t('clone.run')}
        </button>
      </div>
    </dialog>`;
  }

  #groupOptions(exclude?: string) {
    const { t } = this;
    if (!this.#root) return nothing;
    const excluded = exclude ? this.#subtree(this.#nodes().get(exclude)!) : new Set<string>();
    return flattenGroups(this.#root)
      .filter((group) => !group.inRecycleBin && !excluded.has(group.id))
      .map(
        (group) =>
          html`<option value=${group.id}>
            ${group.isRoot ? t('groups.root') : group.path.join(' / ')}
          </option>`,
      );
  }

  #moveDialog() {
    const { t } = this;
    const entry = this.moving;
    if (!entry) return nothing;
    const run = () => {
      const select = this.renderRoot.querySelector<HTMLSelectElement>('#move-target');
      if (select?.value) this.controller.moveEntries([entry.id], select.value);
      this.#closeDialog('#move-dialog');
    };
    return html`<dialog
      id="move-dialog"
      aria-labelledby="move-dialog-title"
      @close=${() => (this.moving = null)}
    >
      <h2 id="move-dialog-title">${t('move.title')}</h2>
      <p>${entry.title || t('table.untitled')}</p>
      <label class="field">
        ${t('move.target')}
        <select id="move-target" .value=${entry.groupId}>
          ${this.#groupOptions()}
        </select>
      </label>
      <div class="actions">
        <button type="button" @click=${() => this.#closeDialog('#move-dialog')}>
          ${t('common.cancel')}
        </button>
        <button type="button" class="primary" id="run-move" @click=${run}>${t('move.run')}</button>
      </div>
    </dialog>`;
  }

  #totpDialog() {
    const { t } = this;
    const entry = this.totpFor;
    if (!entry) return nothing;
    const settings = this.controller.unlocked ? this.controller.totpSettings(entry.id) : null;
    let qr: unknown = nothing;
    if (settings && !validateTotp(settings)) {
      try {
        const matrix = qrMatrix(
          otpauthUri(settings, entry.title, this.controller.resolvedField(entry.id, 'UserName')),
        );
        qr = svgPath(qrPath(matrix), matrix.size, 'qr', t('totp.qr'));
      } catch {
        qr = nothing;
      }
    }
    return html`<dialog
      id="totp-dialog"
      aria-labelledby="totp-dialog-title"
      @close=${() => (this.totpFor = null)}
    >
      <h2 id="totp-dialog-title">${t('totp.title')}</h2>
      <p>${entry.title || t('table.untitled')}</p>
      <p class="code" id="totp-dialog-code" aria-live="polite">${this.totpCode}</p>
      ${settings ? html`<p class="hint">${t('totp.remaining', { seconds: secondsRemaining(settings.period) })}</p>` : nothing}
      <div class="actions">
        <button type="button" @click=${() => void this.controller.copyTotp(entry.id)}>
          ${icon(mdiContentCopy)} ${t('totp.copy')}
        </button>
      </div>
      <details>
        <summary>${t('totp.qr')}</summary>
        <p class="hint">${t('totp.qr_hint')}</p>
        ${qr}
      </details>
      <div class="actions">
        <button type="button" @click=${() => this.#closeDialog('#totp-dialog')}>
          ${t('common.close')}
        </button>
      </div>
    </dialog>`;
  }

  #groupDialog() {
    const { t } = this;
    const editing = this.groupEditing;
    if (!editing) return nothing;
    const fields = editing.fields;
    const patch = (next: Partial<GroupFields>) =>
      (this.groupEditing = { ...editing, fields: { ...editing.fields, ...next }, error: null });
    return html`<dialog
      id="group-dialog"
      aria-labelledby="group-dialog-title"
      @close=${() => (this.groupEditing = null)}
    >
      <form @keydown=${onEnter(() => this.#saveGroup())} novalidate>
        <h2 id="group-dialog-title">${editing.id ? t('groups.edit') : t('groups.add')}</h2>
        <label class="field">
          ${t('groups.name')}
          <input
            name="group-name"
            .value=${fields.name}
            @input=${(e: Event) => patch({ name: (e.target as HTMLInputElement).value })}
          />
        </label>
        <label class="field">
          ${t('entry.notes_label')}
          <textarea
            .value=${fields.notes}
            @input=${(e: Event) => patch({ notes: (e.target as HTMLTextAreaElement).value })}
          ></textarea>
        </label>
        <label class="field">
          ${t('groups.searching')}
          <select
            @change=${(e: Event) => {
              const value = (e.target as HTMLSelectElement).value;
              patch({ searching: value === 'inherit' ? null : value === 'on' });
            }}
          >
            <option value="inherit" ?selected=${fields.searching === null}>
              ${t('groups.inherit')}
            </option>
            <option value="on" ?selected=${fields.searching === true}>${t('groups.enable')}</option>
            <option value="off" ?selected=${fields.searching === false}>
              ${t('groups.disable')}
            </option>
          </select>
        </label>
        <details id="group-browser">
          <summary>${t('groups.browser')}</summary>
          ${(['hide', 'skipAutoSubmit', 'onlyHttpAuth', 'notHttpAuth', 'omitWww'] as const).map(
            (key) => {
              const browser = fields.browser ?? {
                hide: 'inherit',
                skipAutoSubmit: 'inherit',
                onlyHttpAuth: 'inherit',
                notHttpAuth: 'inherit',
                omitWww: 'inherit',
              };
              return html`<label class="field">
                ${t(`groups.browser_${key}`)}
                <select
                  name=${`group-browser-${key}`}
                  @change=${(e: Event) =>
                    patch({
                      browser: {
                        ...browser,
                        [key]: (e.target as HTMLSelectElement).value as
                          'inherit' | 'enable' | 'disable',
                      },
                    })}
                >
                  <option value="inherit" ?selected=${browser[key] === 'inherit'}>
                    ${t('groups.inherit')}
                  </option>
                  <option value="enable" ?selected=${browser[key] === 'enable'}>
                    ${t('groups.enable')}
                  </option>
                  <option value="disable" ?selected=${browser[key] === 'disable'}>
                    ${t('groups.disable')}
                  </option>
                </select>
              </label>`;
            },
          )}
          ${this.#restrictKeyField(fields, patch)}
        </details>
        <label class="inline">
          <input
            type="checkbox"
            .checked=${fields.expires}
            @change=${(e: Event) => {
              const expires = (e.target as HTMLInputElement).checked;
              patch({
                expires,
                expiryTime:
                  expires && fields.expiryTime === null
                    ? Date.now() + 365 * 86_400_000
                    : fields.expiryTime,
              });
            }}
          />
          ${t('entry.expires')}
        </label>
        ${
          fields.expires
            ? html`<input
                type="datetime-local"
                aria-label=${t('entry.expiry_date')}
                .value=${toLocalInput(fields.expiryTime)}
                @change=${(e: Event) => {
                  const value = (e.target as HTMLInputElement).value;
                  patch({ expiryTime: value ? new Date(value).getTime() : null });
                }}
              />`
            : nothing
        }
        <h3>${t('entry.tab_icon')}</h3>
        ${iconGrid(
          fields.customIconId ? null : fields.icon,
          (id) => t('entry.icon_number', { number: id }),
          (id) => patch({ icon: id, customIconId: null }),
        )}
        ${editing.id ? this.#containerSection(editing) : nothing}
        ${editing.error ? html`<p class="error" role="alert">${t(editing.error)}</p>` : nothing}
        <div class="actions">
          ${
            editing.id
              ? html`<button type="button" class="danger" @click=${() => this.#deleteGroup()}>
                    ${t('groups.delete')}
                  </button>
                  <span class="menu-wrap">
                    <select
                      aria-label=${t('groups.move')}
                      @change=${(e: Event) => {
                        const target = (e.target as HTMLSelectElement).value;
                        if (target && editing.id && this.controller.moveGroup(editing.id, target)) {
                          this.#closeDialog('#group-dialog');
                        }
                      }}
                    >
                      <option value="" selected>${t('groups.move')}</option>
                      ${this.#groupOptions(editing.id)}
                    </select>
                  </span>`
              : nothing
          }
          <button type="button" @click=${() => this.#closeDialog('#group-dialog')}>
            ${t('common.cancel')}
          </button>
          <button type="button" class="primary" id="save-group" @click=${() => this.#saveGroup()}>
            ${t('common.save')}
          </button>
        </div>
      </form>
    </dialog>`;
  }

  /** The one connected browser that sees the group's logins (KeePassXC BrowserRestrictKey, M9). */
  #restrictKeyField(fields: GroupFields, patch: (next: Partial<GroupFields>) => void) {
    const { t } = this;
    const devices = this.state.devices ?? [];
    const current = fields.restrictKey ?? '';
    const known = current === '' || devices.some((device) => device.device_id === current);
    return html`<label class="field">
      ${t('groups.restrict_key')}
      <select
        name="group-restrict-key"
        @change=${(e: Event) => patch({ restrictKey: (e.target as HTMLSelectElement).value })}
      >
        <option value="" ?selected=${current === ''}>${t('groups.inherit')}</option>
        ${devices.map(
          (device) =>
            html`<option value=${device.device_id} ?selected=${device.device_id === current}>
              ${device.name}
            </option>`,
        )}
        ${known ? nothing : html`<option value=${current} selected>${t('groups.restrict_unknown')}</option>`}
      </select>
      <span class="hint">${t('groups.restrict_hint')}</span>
    </label>`;
  }

  /**
   * Group sharing as a file (KeePassXC KeeShare, M9): export the group as a
   * separate `.kdbx` with its own password, or merge such a file into it.
   * Enter here does not save the group dialog.
   */
  #containerSection(editing: GroupEditing) {
    const { t } = this;
    const message = editing.containerMessage;
    const file = editing.containerFile;
    return html`<details
      id="group-container"
      @keydown=${(e: KeyboardEvent) => {
        if (e.key === 'Enter') e.stopPropagation();
      }}
    >
      <summary>${t('keeshare.title')}</summary>
      <p class="hint">${t('keeshare.hint')}</p>
      <h3>${t('keeshare.export_title')}</h3>
      <label class="field">
        ${t('keeshare.password')}
        <input type="password" name="container-password" autocomplete="new-password" />
      </label>
      <label class="field">
        ${t('create.confirm_label')}
        <input type="password" name="container-confirm" autocomplete="new-password" />
      </label>
      <div class="actions">
        <button
          type="button"
          class="outlined"
          id="export-container"
          @click=${() => void this.#exportContainer()}
        >
          ${icon(mdiPackageUp)} ${t('keeshare.export')}
        </button>
      </div>
      <h3>${t('keeshare.import_title')}</h3>
      <p class="hint">${t('keeshare.import_hint')}</p>
      <div class="row">
        <label class="file-button">
          ${t('keeshare.choose_file')}
          <input
            type="file"
            id="container-file"
            @change=${async (event: Event) => {
              const picked = (event.target as HTMLInputElement).files?.[0];
              const data = picked ? await readFile(picked) : null;
              if (!this.groupEditing) return;
              this.groupEditing = {
                ...this.groupEditing,
                containerFile: picked && data ? { name: picked.name, data } : null,
                containerMessage: null,
              };
            }}
          />
        </label>
        ${file ? html`<span class="hint">${file.name}</span>` : nothing}
      </div>
      <label class="field">
        ${t('keeshare.password')}
        <input type="password" name="container-import-password" autocomplete="off" />
      </label>
      <div class="actions">
        <button
          type="button"
          class="outlined"
          id="import-container"
          ?disabled=${!file}
          @click=${() => void this.#importContainer()}
        >
          ${icon(mdiPackageDown)} ${t('keeshare.import')}
        </button>
      </div>
      ${
        message
          ? html`<p class=${message.error ? 'error' : 'hint'} role="status" id="container-message">
              ${t(message.key, message.params)}
            </p>`
          : nothing
      }
    </details>`;
  }

  #generatorDialog() {
    const { t } = this;
    if (this.dialog !== 'generator') return nothing;
    return html`<dialog
      id="generator-dialog"
      aria-labelledby="generator-dialog-title"
      @close=${() => (this.dialog = null)}
    >
      <h2 id="generator-dialog-title">${t('generator.title')}</h2>
      <haskp-generator
        .t=${t}
        .settings=${this.state.prefs.generator}
        .applyLabel=${null}
        @settings-changed=${(e: CustomEvent<GeneratorPrefs>) => void this.controller.savePrefs({ generator: e.detail }, true)}
        @copy=${(e: CustomEvent<string>) => void this.controller.copyText(e.detail, true)}
      ></haskp-generator>
      <div class="actions">
        <button type="button" @click=${() => this.#closeDialog('#generator-dialog')}>
          ${t('common.close')}
        </button>
      </div>
    </dialog>`;
  }

  #saveSearchDialog() {
    const { t } = this;
    if (this.dialog !== 'save-search') return nothing;
    const run = () => {
      const input = this.renderRoot.querySelector<HTMLInputElement>('#search-name');
      const name = input?.value.trim() ?? '';
      if (!name) return;
      this.controller.saveSearch(name, this.query);
      this.selection = { kind: 'search', name };
      this.#closeDialog('#save-search-dialog');
    };
    return html`<dialog
      id="save-search-dialog"
      aria-labelledby="save-search-dialog-title"
      @close=${() => (this.dialog = null)}
    >
      <h2 id="save-search-dialog-title">${t('search.save')}</h2>
      <p class="hint">${this.query}</p>
      <label class="field">
        ${t('search.name')}
        <input id="search-name" maxlength="64" @keydown=${onEnter(run)} />
      </label>
      <div class="actions">
        <button type="button" @click=${() => this.#closeDialog('#save-search-dialog')}>
          ${t('common.cancel')}
        </button>
        <button type="button" class="primary" @click=${run}>${t('common.save')}</button>
      </div>
    </dialog>`;
  }

  #shortcutsDialog() {
    const { t } = this;
    if (this.dialog !== 'shortcuts') return nothing;
    return html`<dialog
      id="shortcuts-dialog"
      aria-labelledby="shortcuts-title"
      @close=${() => (this.dialog = null)}
    >
      <h2 id="shortcuts-title">${t('shortcuts.title')}</h2>
      <table class="shortcuts">
        <thead>
          <tr>
            <th scope="col">${t('shortcuts.action')}</th>
            <th scope="col">${t('shortcuts.keys')}</th>
          </tr>
        </thead>
        <tbody>
          ${SHORTCUTS.map(
            ([label, keys]) =>
              html`<tr>
                <td>${t(label)}</td>
                <td>
                  ${keys.map(
                    (combo, index) => html`${index > 0 ? html` · ` : nothing}<kbd>${combo}</kbd>`,
                  )}
                </td>
              </tr>`,
          )}
        </tbody>
      </table>
      <p class="hint">${t('shortcuts.browser_note')}</p>
      <div class="actions">
        <button
          type="button"
          class="primary"
          @click=${() => this.#closeDialog('#shortcuts-dialog')}
        >
          ${t('common.close')}
        </button>
      </div>
    </dialog>`;
  }

  #componentDialogs() {
    const { t, state, controller } = this;
    const close = () => (this.dialog = null);
    switch (this.dialog) {
      case 'reports':
        return html`<haskp-reports
          .controller=${controller}
          .state=${state}
          .t=${t}
          .language=${this.language}
          @edit-entry=${(e: CustomEvent<string>) => (this.editing = { id: e.detail, groupId: null })}
          @closed=${close}
        ></haskp-reports>`;
      case 'vault-settings':
        return html`<haskp-vault-settings
          .controller=${controller}
          .state=${state}
          .t=${t}
          .language=${this.language}
          @closed=${close}
        ></haskp-vault-settings>`;
      case 'import':
        return html`<haskp-import
          .controller=${controller}
          .state=${state}
          .t=${t}
          @closed=${() => {
            this.#importFile = null;
            close();
          }}
          ${ref((element) => {
            const file = this.#importFile;
            if (element && file) {
              this.#importFile = null;
              void (element as ImportDialog).updateComplete.then(() =>
                (element as ImportDialog).loadFile(file),
              );
            }
          })}
        ></haskp-import>`;
      case 'passkey-import':
        return html`<haskp-passkey-import
          .controller=${controller}
          .state=${state}
          .t=${t}
          @closed=${close}
        ></haskp-passkey-import>`;
      case 'export':
        return html`<haskp-export
          .controller=${controller}
          .t=${t}
          @closed=${close}
        ></haskp-export>`;
      case 'app-settings':
        return html`<haskp-app-settings
          .controller=${controller}
          .state=${state}
          .t=${t}
          .language=${this.language}
          .tab=${this.#settingsTab}
          @closed=${() => {
            this.#settingsTab = 'general';
            close();
          }}
        ></haskp-app-settings>`;
      case 'quick-find':
        return html`<haskp-quick-find
          .t=${t}
          .entries=${state.entries}
          .readOnly=${controller.readOnly}
          @pick-entry=${(e: CustomEvent<string>) => void this.#revealEntry(e.detail)}
          @pick-action=${(e: CustomEvent<QuickAction>) => this.#quickAction(e.detail)}
          @closed=${() => {
            if (this.dialog === 'quick-find') close();
          }}
        ></haskp-quick-find>`;
      default:
        return nothing;
    }
  }

  // ------------------------------------------------------------ render

  override render() {
    const { t, state } = this;
    const nodes = this.#nodes();
    const rows = this.#visible(nodes);
    const binSelected = this.#binSelected(nodes);
    const live = state.entries.filter((entry) => !entry.inRecycleBin).length;
    return html`
      <div class="layout">
        <aside data-open=${this.sidebarOpen ? 'true' : 'false'}>
          <haskp-sidebar
            .t=${t}
            .root=${state.groups}
            .tags=${state.tags}
            .searches=${state.savedSearches}
            .iconUrls=${state.iconUrls}
            .selected=${this.selection}
            .counts=${this.#counts(nodes)}
            .typeCounts=${this.#typeCounts()}
            .sections=${this.state.prefs.sidebar_sections}
            .favoriteCount=${this.#quickCounts().favorites}
            .recentCount=${this.#quickCounts().recent}
            @select=${(e: CustomEvent<SidebarSelection>) => this.#onSidebarSelect(e.detail)}
            @add-group=${(e: CustomEvent<string>) => this.#editGroup(null, e.detail === state.groups?.id ? null : e.detail)}
            @edit-group=${(e: CustomEvent<string>) => this.#editGroup(e.detail, null)}
            @empty-bin=${() => {
              if (confirm(t('groups.empty_bin_confirm'))) this.controller.emptyRecycleBin();
            }}
            @rename-tag=${(e: CustomEvent<string>) => {
              const next = prompt(t('tags.rename_prompt', { tag: e.detail }), e.detail);
              if (next && next.trim() && next !== e.detail)
                this.controller.renameTag(e.detail, next.trim());
            }}
            @delete-search=${(e: CustomEvent<string>) => {
              this.controller.deleteSavedSearch(e.detail);
              if (
                this.selection?.kind === 'search' &&
                this.selection.name === e.detail &&
                state.groups
              ) {
                this.selection = { kind: 'group', id: state.groups.id };
              }
            }}
          ></haskp-sidebar>
        </aside>
        <main>
          ${this.#vaultTabs()} ${this.#hero(live)} ${this.#toolbar()} ${this.#banners()}
          ${
            binSelected && rows.length > 0
              ? html`<div class="actions bin-actions">
                  <button
                    type="button"
                    class="danger"
                    @click=${() => {
                      if (confirm(t('groups.empty_bin_confirm'))) this.controller.emptyRecycleBin();
                    }}
                  >
                    ${icon(mdiDelete)} ${t('groups.empty_bin')}
                  </button>
                </div>`
              : nothing
          }
          <div
            class="table-wrap ${this.state.prefs.list_style === 'cards' || this.#narrow ? 'cards' : ''}"
          >
            ${this.#table(rows)}
          </div>
          <p class="count">
            ${
              this.searchIds || binSelected || !this.#selectedGroup(nodes)?.isRoot
                ? t('vault.count_of', { shown: rows.length, total: live })
                : t('vault.count', { count: live })
            }
          </p>
          ${rows.some((entry) => entry.id === this.selectedId) ? this.#preview() : nothing}
        </main>
      </div>
      ${
        this.editing
          ? html`<haskp-entry-editor
              .controller=${this.controller}
              .state=${state}
              .t=${t}
              .language=${this.language}
              .entryId=${this.editing.id}
              .groupId=${this.editing.groupId}
              .itemType=${this.editing.type ?? 'login'}
              @saved=${(e: CustomEvent<string>) => {
                this.selectedId = e.detail;
                this.#forgetReveals(e.detail);
              }}
              @closed=${() => (this.editing = null)}
            ></haskp-entry-editor>`
          : nothing
      }
      ${this.#deleteDialog()} ${this.#cloneDialog()} ${this.#moveDialog()} ${this.#totpDialog()}
      ${this.#groupDialog()} ${this.#generatorDialog()} ${this.#saveSearchDialog()}
      ${this.#shortcutsDialog()} ${this.#componentDialogs()}
    `;
  }
}

customElements.define('haskp-vault', VaultView);
