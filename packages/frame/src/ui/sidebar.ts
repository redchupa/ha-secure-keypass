/**
 * Left side of the vault view (KeePassXC group view and tag view): the group
 * tree, item types (M10), tags, saved searches and the recycle bin. It only
 * reports clicks; the vault view decides what they mean.
 */
import { css, html, LitElement, nothing } from 'lit';
import {
  mdiBookmarkOutline,
  mdiChevronDown,
  mdiHistory,
  mdiStar,
  mdiChevronRight,
  mdiClose,
  mdiDelete,
  mdiFolderEditOutline,
  mdiFolderPlusOutline,
  mdiTagOutline,
} from '@mdi/js';
import { SIDEBAR_SECTIONS, type SidebarSection } from '@haskp/core/theme';
import { ITEM_TYPES, type GroupNode, type ItemType } from '@haskp/core/vault';
import { itemIcon } from './icons';
import { TYPE_PICTURES, typeLabel } from './item-types-ui';
import { baseStyles, icon, type T } from './shared';

export type SidebarSelection =
  | { kind: 'group'; id: string }
  | { kind: 'tag'; tag: string }
  | { kind: 'search'; name: string }
  | { kind: 'type'; type: ItemType }
  // M11: entries marked as favourites, and the ones used last.
  | { kind: 'favorites' }
  | { kind: 'recent' };

export class VaultSidebar extends LitElement {
  static override properties = {
    t: { attribute: false },
    root: { attribute: false },
    tags: { attribute: false },
    searches: { attribute: false },
    iconUrls: { attribute: false },
    favoriteCount: { attribute: false },
    recentCount: { attribute: false },
    selected: { attribute: false },
    counts: { attribute: false },
    typeCounts: { attribute: false },
    sections: { attribute: false },
    collapsed: { state: true },
  };

  declare t: T;
  declare root: GroupNode | null;
  declare tags: string[];
  declare searches: Record<string, string>;
  declare iconUrls: Record<string, string>;
  declare selected: SidebarSelection | null;
  /** Entries per group id, subgroups included. */
  declare counts: Map<string, number>;
  /** Entries per item type, outside the recycle bin (M10). */
  declare typeCounts: Map<ItemType, number>;
  /** M11: favourites and recently used entries (outside the recycle bin). */
  declare favoriteCount: number;
  /** M11: the sections to show, in order (the user's choice). */
  declare sections: readonly SidebarSection[] | undefined;
  declare recentCount: number;
  declare collapsed: Set<string>;

  constructor() {
    super();
    this.root = null;
    this.tags = [];
    this.searches = {};
    this.iconUrls = {};
    this.selected = null;
    this.counts = new Map();
    this.typeCounts = new Map();
    this.favoriteCount = 0;
    this.recentCount = 0;
    this.collapsed = new Set();
  }

  static override styles = [
    baseStyles,
    css`
      :host {
        display: block;
        font-size: 0.92rem;
      }
      nav + nav {
        margin-top: 12px;
      }
      h3 {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin: 4px 0;
        font-size: 0.8rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--muted);
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      li > .item {
        display: flex;
        align-items: center;
        gap: 2px;
        border-radius: var(--radius-sm);
      }
      li > .item.current {
        background: color-mix(in srgb, var(--tint-primary) 10%, transparent);
        box-shadow: inset 3px 0 0 var(--primary);
      }
      .item > button.label {
        flex: 1;
        min-width: 0;
        justify-content: flex-start;
        color: var(--text);
        padding: 0 6px;
        min-height: var(--haskp-item, 32px);
        text-align: start;
      }
      .label span.name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .label .count {
        margin-inline-start: auto;
        color: var(--muted);
        font-size: 0.8rem;
      }
      .toggle {
        width: 24px;
        min-width: 24px;
        min-height: 24px;
        padding: 0;
        color: var(--muted);
      }
      .spacer {
        display: inline-block;
        width: 24px;
      }
      .item .tools {
        display: none;
      }
      .item:hover .tools,
      .item:focus-within .tools,
      .item.current .tools {
        display: inline-flex;
      }
      .tools button {
        width: 28px;
        min-width: 28px;
        min-height: 28px;
      }
      .custom-icon {
        width: 20px;
        height: 20px;
        object-fit: contain;
      }
    `,
  ];

  #emit(name: string, detail: unknown): void {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  #isSelected(selection: SidebarSelection): boolean {
    const current = this.selected;
    if (!current || current.kind !== selection.kind) return false;
    if (current.kind === 'group' && selection.kind === 'group') return current.id === selection.id;
    if (current.kind === 'tag' && selection.kind === 'tag') return current.tag === selection.tag;
    if (current.kind === 'search' && selection.kind === 'search')
      return current.name === selection.name;
    if (current.kind === 'type' && selection.kind === 'type')
      return current.type === selection.type;
    return current.kind === 'favorites' || current.kind === 'recent';
  }

  /** M11: Favourites and Recent, above the groups once there is something in them. */
  #quick(): unknown {
    const { t } = this;
    if (this.favoriteCount === 0 && this.recentCount === 0) return nothing;
    const item = (selection: SidebarSelection, picture: string, label: string, count: number) => {
      const current = this.#isSelected(selection);
      return html`<li>
        <div class=${current ? 'item current' : 'item'} data-quick=${selection.kind}>
          <span class="spacer"></span>
          <button
            type="button"
            class="label"
            aria-current=${current ? 'true' : nothing}
            @click=${() => this.#emit('select', selection)}
          >
            ${icon(picture)} <span class="name">${label}</span>
            <span class="count">${count}</span>
          </button>
        </div>
      </li>`;
    };
    return html`<nav aria-labelledby="quick-title">
      <h3 id="quick-title">${t('favorites.title')}</h3>
      <ul id="quick-list">
        ${item({ kind: 'favorites' }, mdiStar, t('favorites.favorites'), this.favoriteCount)}
        ${
          this.recentCount > 0
            ? item({ kind: 'recent' }, mdiHistory, t('favorites.recent'), this.recentCount)
            : nothing
        }
      </ul>
    </nav>`;
  }

  /**
   * Item types (M10), shown once the vault holds anything but logins: only
   * the types it holds, each with its count.
   */
  #types(): unknown {
    const { t } = this;
    const present = ITEM_TYPES.filter((type) => (this.typeCounts.get(type) ?? 0) > 0);
    if (!present.some((type) => type !== 'login')) return nothing;
    return html`<nav aria-labelledby="types-title">
      <h3 id="types-title">${t('types.title')}</h3>
      <ul id="type-list">
        ${present.map((type) => {
          const selection: SidebarSelection = { kind: 'type', type };
          const current = this.#isSelected(selection);
          return html`<li>
            <div class=${current ? 'item current' : 'item'} data-type=${type}>
              <span class="spacer"></span>
              <button
                type="button"
                class="label"
                aria-current=${current ? 'true' : nothing}
                @click=${() => this.#emit('select', selection)}
              >
                ${icon(TYPE_PICTURES[type])} <span class="name">${typeLabel(t, type)}</span>
                <span class="count">${this.typeCounts.get(type) ?? 0}</span>
              </button>
            </div>
          </li>`;
        })}
      </ul>
    </nav>`;
  }

  #toggle(id: string): void {
    const next = new Set(this.collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.collapsed = next;
  }

  #group(node: GroupNode, depth: number): unknown {
    const { t } = this;
    const selection: SidebarSelection = { kind: 'group', id: node.id };
    const current = this.#isSelected(selection);
    const open = !this.collapsed.has(node.id);
    const name = node.isRoot
      ? t('groups.all')
      : node.isRecycleBin
        ? t('groups.recycle_bin')
        : node.name || t('groups.untitled');
    const children = node.isRoot
      ? node.children.filter((child) => !child.isRecycleBin)
      : node.children;
    return html`<li>
      <div class=${current ? 'item current' : 'item'} data-group=${node.id}>
        <span class="indent" aria-hidden="true"
          >${Array.from({ length: depth }, () => html`<span class="spacer"></span>`)}</span
        >
        ${
          children.length > 0
            ? html`<button
                type="button"
                class="icon-button toggle"
                aria-expanded=${open ? 'true' : 'false'}
                aria-label=${open ? t('groups.collapse') : t('groups.expand')}
                @click=${() => this.#toggle(node.id)}
              >
                ${icon(open ? mdiChevronDown : mdiChevronRight)}
              </button>`
            : html`<span class="spacer"></span>`
        }
        <button
          type="button"
          class="label"
          aria-current=${current ? 'true' : nothing}
          @click=${() => this.#emit('select', selection)}
        >
          ${itemIcon(node.icon, node.customIconId, this.iconUrls)}
          <span class="name">${name}</span>
          <span class="count">${this.counts.get(node.id) ?? 0}</span>
        </button>
        <span class="tools">
          ${
            node.isRecycleBin
              ? html`<button
                  type="button"
                  class="icon-button danger"
                  id="empty-bin"
                  aria-label=${t('groups.empty_bin')}
                  title=${t('groups.empty_bin')}
                  @click=${() => this.#emit('empty-bin', null)}
                >
                  ${icon(mdiDelete)}
                </button>`
              : node.inRecycleBin
                ? nothing
                : html`<button
                      type="button"
                      class="icon-button"
                      aria-label=${t('groups.add_sub')}
                      title=${t('groups.add_sub')}
                      @click=${() => this.#emit('add-group', node.id)}
                    >
                      ${icon(mdiFolderPlusOutline)}
                    </button>
                    ${
                      node.isRoot
                        ? nothing
                        : html`<button
                            type="button"
                            class="icon-button"
                            aria-label=${t('groups.edit')}
                            title=${t('groups.edit')}
                            @click=${() => this.#emit('edit-group', node.id)}
                          >
                            ${icon(mdiFolderEditOutline)}
                          </button>`
                    }`
          }
        </span>
      </div>
      ${
        open && children.length > 0
          ? html`<ul>
              ${children.map((child) => this.#group(child, depth + 1))}
            </ul>`
          : nothing
      }
    </li>`;
  }

  override render() {
    const { t } = this;
    const root = this.root;
    if (!root) return nothing;
    const bin = root.children.find((child) => child.isRecycleBin);
    const searches = Object.entries(this.searches).sort(([a], [b]) => a.localeCompare(b));
    const parts: Record<SidebarSection, () => unknown> = {
      quick: () => this.#quick(),
      groups: () =>
        html`<nav aria-labelledby="groups-title">
          <h3 id="groups-title">${t('groups.title')}</h3>
          <ul id="group-tree">
            ${this.#group(root, 0)}
          </ul>
        </nav>`,
      types: () => this.#types(),
      tags: () =>
        this.tags.length > 0
          ? html`<nav aria-labelledby="tags-title">
              <h3 id="tags-title">${t('tags.title')}</h3>
              <ul id="tag-list">
                ${this.tags.map((tag) => {
                  const selection: SidebarSelection = { kind: 'tag', tag };
                  const current = this.#isSelected(selection);
                  return html`<li>
                    <div class=${current ? 'item current' : 'item'}>
                      <span class="spacer"></span>
                      <button
                        type="button"
                        class="label"
                        aria-current=${current ? 'true' : nothing}
                        @click=${() => this.#emit('select', selection)}
                      >
                        ${icon(mdiTagOutline)} <span class="name">${tag}</span>
                      </button>
                      <span class="tools">
                        <button
                          type="button"
                          class="icon-button"
                          aria-label=${t('tags.rename')}
                          title=${t('tags.rename')}
                          @click=${() => this.#emit('rename-tag', tag)}
                        >
                          ${icon(mdiFolderEditOutline)}
                        </button>
                      </span>
                    </div>
                  </li>`;
                })}
              </ul>
            </nav>`
          : nothing,
      searches: () =>
        searches.length > 0
          ? html`<nav aria-labelledby="searches-title">
              <h3 id="searches-title">${t('searches.title')}</h3>
              <ul id="saved-searches">
                ${searches.map(([name, query]) => {
                  const selection: SidebarSelection = { kind: 'search', name };
                  const current = this.#isSelected(selection);
                  return html`<li>
                    <div class=${current ? 'item current' : 'item'}>
                      <span class="spacer"></span>
                      <button
                        type="button"
                        class="label"
                        aria-current=${current ? 'true' : nothing}
                        title=${query}
                        @click=${() => this.#emit('select', selection)}
                      >
                        ${icon(mdiBookmarkOutline)} <span class="name">${name}</span>
                      </button>
                      <span class="tools">
                        <button
                          type="button"
                          class="icon-button"
                          aria-label=${t('searches.delete')}
                          title=${t('searches.delete')}
                          @click=${() => this.#emit('delete-search', name)}
                        >
                          ${icon(mdiClose)}
                        </button>
                      </span>
                    </div>
                  </li>`;
                })}
              </ul>
            </nav>`
          : nothing,
      bin: () =>
        bin
          ? html`<nav aria-label=${t('groups.recycle_bin')}>
              <ul id="recycle-bin">
                ${this.#group(bin, 0)}
              </ul>
            </nav>`
          : nothing,
    };
    const order = this.sections ?? SIDEBAR_SECTIONS;
    return html`${order.map((section) => parts[section]())}`;
  }
}

customElements.define('haskp-sidebar', VaultSidebar);
