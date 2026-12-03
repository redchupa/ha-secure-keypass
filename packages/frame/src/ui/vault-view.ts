/**
 * Unlocked vault (KeePassXC DatabaseWidget): sidebar (groups, tags, saved
 * searches, recycle bin), toolbar with KeePassXC search, the entry table with
 * selectable columns, the preview pane, and the dialogs for entries, groups,
 * clone, move, TOTP, generator, reports, vault settings, import, export and
 * settings.
 */
import { css, html, LitElement, nothing, type PropertyValues } from 'lit';
import {
  mdiBookmarkPlusOutline,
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
  mdiLock,
  mdiMagnify,
  mdiMenu,
  mdiOpenInNew,
  mdiPaperclip,
  mdiPencil,
  mdiPlus,
  mdiQrcode,
  mdiRestore,
  mdiShieldCheckOutline,
  mdiViewColumnOutline,
} from '@mdi/js';
import { TABLE_COLUMNS, type GeneratorPrefs, type TableColumn } from '@haskp/core/frame-protocol';
import type { Quality } from '@haskp/core/generator/password';
import { otpauthUri, secondsRemaining, validateTotp } from '@haskp/core/totp';
import { qrMatrix, qrPath } from '@haskp/core/totp/qr';
import {
  flattenGroups,
  isHttpUrl,
  type EntryData,
  type EntrySummary,
  type GroupFields,
  type GroupNode,
} from '@haskp/core/vault';
import type { FrameController, FrameState } from '../controller';
import { groupBySite, hostOf, sortEntries, type SortKey } from '../table-model';
import './app-settings';
import './entry-editor';
import { formatSize } from './entry-editor';
import './generator';
import { iconGrid, itemIcon } from './icons';
import './import-export';
import { cssProps } from './css-props';
import './reports';
import { baseStyles, formatDate, formatDateTime, icon, onEnter, svgPath, type T } from './shared';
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
  | 'export'
  | 'app-settings'
  | 'save-search';

interface GroupEditing {
  id: string | null;
  parentId: string | null;
  fields: GroupFields;
  error: string | null;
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
  declare editing: { id: string | null; groupId: string | null } | null;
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
        background: var(--card);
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
        border-radius: 8px;
        margin-bottom: 12px;
        background: color-mix(in srgb, var(--warning) 15%, var(--card));
      }
      .banner p {
        margin: 0;
        flex: 1;
      }
      .table-wrap {
        overflow-x: auto;
        background: var(--card);
        border-radius: var(--radius);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
      }
      table {
        width: 100%;
        border-collapse: collapse;
        min-width: 640px;
      }
      th,
      td {
        text-align: start;
        padding: 6px 10px;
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
        background: color-mix(in srgb, var(--primary) 10%, transparent);
      }
      td.date {
        white-space: nowrap;
        color: var(--muted);
        font-size: 0.9rem;
      }
      td.title {
        font-weight: 500;
        overflow-wrap: anywhere;
      }
      .title-line {
        display: flex;
        gap: 6px;
        align-items: center;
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
        padding: 0;
        min-height: 0;
        text-align: start;
        overflow-wrap: anywhere;
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      .plain-url {
        color: var(--muted);
        overflow-wrap: anywhere;
      }
      .cell {
        display: flex;
        align-items: center;
        gap: 2px;
        min-width: 0;
      }
      .cell > span {
        overflow-wrap: anywhere;
        flex: 1;
      }
      .secret {
        font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
        letter-spacing: 0.04em;
      }
      .masked {
        letter-spacing: 0.15em;
        color: var(--muted);
      }
      .chip {
        display: inline-block;
        margin: 1px 4px 1px 0;
        padding: 0 6px;
        border-radius: 8px;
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
        background: color-mix(in srgb, var(--primary) 8%, transparent);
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
        border-radius: 8px;
        font-size: 0.75rem;
        font-weight: 500;
        color: var(--primary);
        border: 1px solid currentColor;
      }
      button[aria-pressed='true'].icon-button {
        color: var(--primary);
        background: color-mix(in srgb, var(--primary) 12%, transparent);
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
        background: var(--card);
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
        border-radius: 8px;
      }
      .qr path {
        fill: #000000;
      }
      @media (max-width: 720px) {
        .col-optional {
          display: none;
        }
      }
    `,
  ];

  // ------------------------------------------------------------ lifecycle

  override connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener('pointerdown', this.#closeMenu, { capture: true });
    window.addEventListener('keydown', this.#keys);
    this.#totpTimer = setInterval(() => void this.#tickTotp(), 1000);
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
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
    }
  }

  override updated(changed: PropertyValues<this>): void {
    const open = (selector: string) => {
      const dialog = this.renderRoot.querySelector<HTMLDialogElement>(selector);
      if (dialog && !dialog.open) dialog.showModal();
    };
    if (changed.has('deleting') && this.deleting) open('#delete-dialog');
    if (changed.has('cloning') && this.cloning) open('#clone-dialog');
    if (changed.has('moving') && this.moving) open('#move-dialog');
    if (changed.has('totpFor') && this.totpFor) open('#totp-dialog');
    if (changed.has('groupEditing') && this.groupEditing) open('#group-dialog');
    if (changed.has('dialog') && (this.dialog === 'generator' || this.dialog === 'save-search')) {
      open(`#${this.dialog}-dialog`);
    }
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
    if (this.searchIds) rows = rows.filter((entry) => this.searchIds!.has(entry.id));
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

  // ------------------------------------------------------------ reveal

  #toggleReveal(id: string): void {
    const next = new Map(this.revealed);
    if (next.has(id)) {
      next.delete(id);
      clearTimeout(this.#revealTimers.get(id));
    } else {
      next.set(id, this.controller.readField(id, 'Password'));
      clearTimeout(this.#revealTimers.get(id));
      this.#revealTimers.set(
        id,
        setTimeout(() => {
          const after = new Map(this.revealed);
          after.delete(id);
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

  #addEntry(): void {
    const nodes = this.#nodes();
    const group = this.#selectedGroup(nodes);
    const groupId =
      group && !group.isRoot && !group.inRecycleBin && !group.isRecycleBin ? group.id : null;
    this.editing = { id: null, groupId };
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
    if (mod && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      this.renderRoot.querySelector<HTMLInputElement>('#search-input')?.focus();
      return;
    }
    if (typing || anyDialog) return;
    const selected = this.selectedId
      ? this.state.entries.find((e) => e.id === this.selectedId)
      : undefined;
    const key = event.key.toLowerCase();
    if (mod && key === 'n') {
      event.preventDefault();
      this.#addEntry();
    } else if (mod && key === 'l') {
      event.preventDefault();
      void this.controller.lock('manual');
    } else if (!selected) {
      return;
    } else if (mod && key === 'e') {
      event.preventDefault();
      this.editing = { id: selected.id, groupId: selected.groupId };
    } else if (mod && key === 'b') {
      event.preventDefault();
      void this.controller.copyField(selected.id, 'UserName');
    } else if (mod && key === 'c' && !window.getSelection()?.toString()) {
      event.preventDefault();
      void this.controller.copyField(selected.id, 'Password');
    } else if (mod && key === 'u') {
      event.preventDefault();
      this.controller.openUrl(selected.id);
    } else if (mod && key === 't') {
      event.preventDefault();
      void this.controller.copyTotp(selected.id);
    } else if (key === 'delete') {
      event.preventDefault();
      this.#requestDelete(selected);
    }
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
      ${icon(path)} ${t(`sync.${status}`)}
      ${
        status === 'offline' || status === 'stashed'
          ? html`<button type="button" @click=${() => void this.controller.retrySync()}>
              ${t('common.retry')}
            </button>`
          : nothing
      }
    </span>`;
  }

  #menuButton(id: string, label: string, path: string, items: () => unknown) {
    const open = this.menu === id;
    return html`<span class="menu-wrap">
      <button
        type="button"
        class="icon-button"
        id=${`menu-${id}`}
        aria-label=${label}
        title=${label}
        aria-haspopup="true"
        aria-expanded=${open ? 'true' : 'false'}
        @click=${() => (this.menu = open ? null : id)}
      >
        ${icon(path)}
      </button>
      ${open ? html`<div class="menu" role="menu" @click=${() => (this.menu = null)}>${items()}</div>` : nothing}
    </span>`;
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
        <span class="visually-hidden">${t('common.search')}</span>
        <input
          type="search"
          id="search-input"
          placeholder=${t('vault.search_placeholder')}
          .value=${this.query}
          @input=${(e: Event) => this.#setQuery((e.target as HTMLInputElement).value)}
          @keydown=${(e: KeyboardEvent) => {
            if (e.key === 'Escape') this.#setQuery('', true);
          }}
        />
      </label>
      ${this.#menuButton(
        'search',
        t('search.options'),
        mdiFormatLetterCase,
        () => html`
          <label role="menuitemcheckbox" @click=${(e: Event) => e.stopPropagation()}>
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
          <label role="menuitemcheckbox" @click=${(e: Event) => e.stopPropagation()}>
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
            role="menuitem"
            ?disabled=${!this.query.trim()}
            @click=${() => (this.dialog = 'save-search')}
          >
            ${icon(mdiBookmarkPlusOutline)} ${t('search.save')}
          </button>
          <hr />
          <p class="hint" role="note">${t('search.help')}</p>
        `,
      )}
      ${this.#syncBadge()}
      <button class="primary" type="button" id="add" @click=${() => this.#addEntry()}>
        ${icon(mdiPlus)} ${t('vault.add')}
      </button>
      <button
        type="button"
        class="icon-button"
        id="group-by-site"
        aria-label=${t('vault.group_by_site')}
        title=${t('vault.group_by_site')}
        aria-pressed=${this.grouped ? 'true' : 'false'}
        @click=${() => (this.grouped = !this.grouped)}
      >
        ${icon(mdiFormatListGroup)}
      </button>
      ${this.#menuButton(
        'view',
        t('view.title'),
        mdiViewColumnOutline,
        () => html`
          ${TABLE_COLUMNS.map(
            (column) =>
              html`<label role="menuitemcheckbox" @click=${(e: Event) => e.stopPropagation()}>
                <input
                  type="checkbox"
                  .checked=${columns.has(column)}
                  @change=${() => toggleColumn(column)}
                />
                ${t(COLUMN_LABEL[column])}
              </label>`,
          )}
          <hr />
          <label role="menuitemcheckbox" @click=${(e: Event) => e.stopPropagation()}>
            <input
              type="checkbox"
              id="toggle-preview"
              .checked=${prefs.show_preview}
              @change=${(e: Event) => void this.controller.savePrefs({ show_preview: (e.target as HTMLInputElement).checked }, true)}
            />
            ${t('view.preview')}
          </label>
        `,
      )}
      ${this.#menuButton(
        'tools',
        t('tools.title'),
        mdiDotsVertical,
        () => html`
          <button
            type="button"
            role="menuitem"
            id="open-generator-tool"
            @click=${() => (this.dialog = 'generator')}
          >
            ${icon(mdiDice5)} ${t('generator.title')}
          </button>
          <button
            type="button"
            role="menuitem"
            id="open-reports"
            @click=${() => (this.dialog = 'reports')}
          >
            ${icon(mdiShieldCheckOutline)} ${t('tools.reports')}
          </button>
          <button
            type="button"
            role="menuitem"
            id="open-import"
            @click=${() => (this.dialog = 'import')}
          >
            ${icon(mdiImport)} ${t('import.title')}
          </button>
          <button
            type="button"
            role="menuitem"
            id="open-export"
            @click=${() => (this.dialog = 'export')}
          >
            ${icon(mdiExport)} ${t('export.title')}
          </button>
          <hr />
          <button
            type="button"
            role="menuitem"
            id="open-vault-settings"
            @click=${() => (this.dialog = 'vault-settings')}
          >
            ${icon(mdiDatabaseCogOutline)} ${t('vault_settings.title')}
          </button>
        `,
      )}
      <button
        type="button"
        class="icon-button"
        aria-label=${t('common.settings')}
        title=${t('common.settings')}
        @click=${() => (this.dialog = 'app-settings')}
      >
        ${icon(mdiCog)}
      </button>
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
        return html`<td class=${`title ${entry.expired ? 'expired' : ''}`}>
          <span
            class="title-line"
            ${cssProps({ color: entry.fgColor || undefined, 'background-color': entry.bgColor || undefined })}
          >
            ${itemIcon(entry.icon, entry.customIconId, this.state.iconUrls)}
            ${
              accountNumber !== undefined
                ? html`<span class="account"
                    >${t('table.account_number', { number: accountNumber })}</span
                  >`
                : nothing
            }
            <span class="title-text">${entry.title || t('table.untitled')}</span>
          </span>
          ${
            entry.groupName && !prefs.table_columns.includes('group')
              ? html`<span class="group">${entry.groupName}</span>`
              : nothing
          }
        </td>`;
      }
      case 'url':
        return html`<td>
          ${
            entry.url && isHttpUrl(entry.url)
              ? html`<button
                  type="button"
                  class="link"
                  title=${t('table.open_url', { url: entry.url })}
                  @click=${() => this.controller.openUrl(entry.id)}
                >
                  ${hostOf(entry.url)} ${icon(mdiOpenInNew)}
                </button>`
              : html`<span class="plain-url">${entry.url}</span>`
          }
        </td>`;
      case 'userName':
        return html`<td data-column="userName">
          <span class="cell">
            ${
              prefs.hide_usernames && entry.userName
                ? html`<span class="masked" aria-label=${t('table.username')}>••••••</span>`
                : html`<span>${entry.userName}</span>`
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
        return html`<td data-column="password">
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
                </span>`
              : nothing
          }
        </td>`;
      }
      case 'notes':
        return html`<td class="col-optional">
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

  #rowMenu(entry: EntrySummary) {
    const { t } = this;
    const id = `row:${entry.id}`;
    const open = this.menu === id;
    return html`<span class="menu-wrap">
      <button
        type="button"
        class="icon-button"
        aria-label=${t('table.more')}
        title=${t('table.more')}
        aria-haspopup="true"
        aria-expanded=${open ? 'true' : 'false'}
        @click=${() => (this.menu = open ? null : id)}
      >
        ${icon(mdiDotsVertical)}
      </button>
      ${
        open
          ? html`<div class="menu" role="menu" @click=${() => (this.menu = null)}>
              <button type="button" role="menuitem" @click=${() => (this.cloning = entry)}>
                ${icon(mdiContentDuplicate)} ${t('clone.title')}
              </button>
              <button type="button" role="menuitem" @click=${() => (this.moving = entry)}>
                ${icon(mdiFolderMove)} ${t('move.title')}
              </button>
              ${
                entry.hasTotp
                  ? html`<button
                        type="button"
                        role="menuitem"
                        @click=${() => this.#openTotp(entry)}
                      >
                        ${icon(mdiQrcode)} ${t('totp.show')}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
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
                      @click=${() => void this.controller.copyField(entry.id, 'URL')}
                    >
                      ${icon(mdiContentCopy)} ${t('table.copy_url')}
                    </button>`
                  : nothing
              }
            </div>`
          : nothing
      }
    </span>`;
  }

  #row(entry: EntrySummary, columns: TableColumn[], accountNumber?: number) {
    const { t } = this;
    const selected = this.selectedId === entry.id;
    return html`<tr
      data-entry=${entry.id}
      aria-selected=${selected ? 'true' : 'false'}
      @click=${() => (this.selectedId = entry.id)}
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
      <td>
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
      return html`<p class="empty">${t('vault.empty')}</p>`;
    }
    if (rows.length === 0) {
      return html`<p class="empty">
        ${this.query ? t('vault.no_results', { query: this.query }) : t('vault.group_empty')}
      </p>`;
    }
    const span = columns.length + 1;
    return html`<table>
      <thead>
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
        this.grouped
          ? groupBySite(rows).map(
              ([site, entries]) =>
                html`<tbody class="site-group">
                  <tr class="site-row">
                    <th colspan=${span} scope="rowgroup">
                      ${site || t('table.untitled')}
                      <span class="site-count">${t('vault.count', { count: entries.length })}</span>
                    </th>
                  </tr>
                  ${entries.map((entry, index) => this.#row(entry, columns, entries.length > 1 ? index + 1 : undefined))}
                </tbody>`,
            )
          : html`<tbody>
              ${rows.map((entry) => this.#row(entry, columns))}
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

  #preview() {
    const { t } = this;
    const prefs = this.state.prefs;
    if (!prefs.show_preview || !this.selectedId) return nothing;
    const summary = this.state.entries.find((entry) => entry.id === this.selectedId);
    const data = this.#previewData(this.selectedId);
    if (!summary || !data) return nothing;
    const revealed = this.revealed.get(data.id);
    return html`<section class="preview" id="preview" aria-label=${t('preview.title')}>
      <h2>
        ${itemIcon(data.icon, data.customIconId, this.state.iconUrls)}
        ${data.title || t('table.untitled')}
      </h2>
      <dl>
        <dt>${t('entry.username_label')}</dt>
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
        ${
          data.url
            ? html`<dt>${t('entry.url_label')}</dt>
                <dd>
                  ${
                    isHttpUrl(data.url)
                      ? html`<button
                          type="button"
                          class="link"
                          @click=${() => this.controller.openUrl(data.id)}
                        >
                          ${data.url} ${icon(mdiOpenInNew)}
                        </button>`
                      : data.url
                  }
                </dd>`
            : nothing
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
          .filter((a) => !a.name.startsWith('KP2A_URL') && a.name !== 'otp')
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

  #closeDialog(selector: string): void {
    this.renderRoot.querySelector<HTMLDialogElement>(selector)?.close();
  }

  #deleteDialog() {
    const { t } = this;
    const deleting = this.deleting;
    if (!deleting) return nothing;
    const permanent = this.controller.deletesPermanently(deleting.id);
    const title = deleting.title || t('table.untitled');
    return html`<dialog id="delete-dialog" @close=${() => (this.deleting = null)}>
      <h2>${t(permanent ? 'entry.delete_permanent_title' : 'entry.delete_title')}</h2>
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
    return html`<dialog id="clone-dialog" @close=${() => (this.cloning = null)}>
      <h2>${t('clone.title')}</h2>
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
    return html`<dialog id="move-dialog" @close=${() => (this.moving = null)}>
      <h2>${t('move.title')}</h2>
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
    return html`<dialog id="totp-dialog" @close=${() => (this.totpFor = null)}>
      <h2>${t('totp.title')}</h2>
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
    return html`<dialog id="group-dialog" @close=${() => (this.groupEditing = null)}>
      <form @keydown=${onEnter(() => this.#saveGroup())} novalidate>
        <h2>${editing.id ? t('groups.edit') : t('groups.add')}</h2>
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

  #generatorDialog() {
    const { t } = this;
    if (this.dialog !== 'generator') return nothing;
    return html`<dialog id="generator-dialog" @close=${() => (this.dialog = null)}>
      <h2>${t('generator.title')}</h2>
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
    return html`<dialog id="save-search-dialog" @close=${() => (this.dialog = null)}>
      <h2>${t('search.save')}</h2>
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
          @closed=${close}
        ></haskp-import>`;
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
          @closed=${close}
        ></haskp-app-settings>`;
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
          ${this.#toolbar()} ${this.#banners()}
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
          <div class="table-wrap">${this.#table(rows)}</div>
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
              @saved=${(e: CustomEvent<string>) => {
                this.selectedId = e.detail;
                const next = new Map(this.revealed);
                next.delete(e.detail);
                this.revealed = next;
              }}
              @closed=${() => (this.editing = null)}
            ></haskp-entry-editor>`
          : nothing
      }
      ${this.#deleteDialog()} ${this.#cloneDialog()} ${this.#moveDialog()} ${this.#totpDialog()}
      ${this.#groupDialog()} ${this.#generatorDialog()} ${this.#saveSearchDialog()}
      ${this.#componentDialogs()}
    `;
  }
}

customElements.define('haskp-vault', VaultView);
