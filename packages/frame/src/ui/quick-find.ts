/**
 * Quick find (M11, Ctrl/⌘+K): one box for entries and actions. Typing
 * filters both; ↑ ↓ move, Enter picks, Esc closes. It shows titles,
 * usernames and sites the vault view already shows, never a secret.
 *
 * WAI-ARIA combobox with a listbox popup (always shown in the dialog).
 */
import { css, html, LitElement, nothing } from 'lit';
import {
  mdiCog,
  mdiDice5,
  mdiLock,
  mdiPaletteOutline,
  mdiPlus,
  mdiShieldCheckOutline,
  mdiStar,
} from '@mdi/js';
import type { EntrySummary } from '@haskp/core/vault';
import { siteAvatar } from '@haskp/core/theme/avatar';
import { cssProps } from './css-props';
import { hostOf } from '../table-model';
import { baseStyles, icon, type T } from './shared';

export type QuickAction = 'new' | 'generator' | 'lock' | 'theme' | 'settings' | 'reports';

const ACTIONS: [QuickAction, string, string][] = [
  ['new', 'quick.new', mdiPlus],
  ['generator', 'generator.title', mdiDice5],
  ['lock', 'common.lock', mdiLock],
  ['theme', 'quick.theme', mdiPaletteOutline],
  ['settings', 'common.settings', mdiCog],
  ['reports', 'tools.reports', mdiShieldCheckOutline],
];

/** Most entries listed at once; typing narrows them. */
export const QUICK_LIMIT = 30;

type Item =
  | { kind: 'action'; action: QuickAction; label: string; picture: string }
  | { kind: 'entry'; entry: EntrySummary };

/** Entries matching every word of the query in title, username, address or tags. */
export function quickMatches(entries: EntrySummary[], query: string): EntrySummary[] {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const live = entries.filter((entry) => !entry.inRecycleBin);
  const scored = live
    .map((entry) => {
      const title = entry.title.toLocaleLowerCase();
      const haystack = [title, entry.userName, entry.url, entry.subtitle, ...entry.tags]
        .join('\n')
        .toLocaleLowerCase();
      if (!words.every((word) => haystack.includes(word))) return null;
      // Title starts with the query first, then favourites, then recent use.
      const rank =
        (words.length > 0 && title.startsWith(words[0]!) ? 4 : 0) +
        (entry.favorite ? 2 : 0) +
        (entry.usageCount > 0 ? 1 : 0);
      return { entry, rank };
    })
    .filter((item): item is { entry: EntrySummary; rank: number } => item !== null);
  scored.sort(
    (a, b) =>
      b.rank - a.rank ||
      b.entry.accessed - a.entry.accessed ||
      a.entry.title.localeCompare(b.entry.title),
  );
  return scored.slice(0, QUICK_LIMIT).map((item) => item.entry);
}

export class QuickFind extends LitElement {
  static override properties = {
    t: { attribute: false },
    entries: { attribute: false },
    readOnly: { attribute: false },
    query: { state: true },
    active: { state: true },
  };

  declare t: T;
  declare entries: EntrySummary[];
  declare readOnly: boolean;
  declare query: string;
  declare active: number;

  constructor() {
    super();
    this.entries = [];
    this.readOnly = false;
    this.query = '';
    this.active = 0;
  }

  static override styles = [
    baseStyles,
    css`
      dialog {
        width: min(560px, calc(100vw - 24px));
        margin-top: 10vh;
        padding: 0;
      }
      .box {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 12px 14px;
        border-bottom: 1px solid var(--divider);
      }
      .box input {
        flex: 1;
        border: none;
        font-size: 1.05rem;
        background: transparent;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 6px;
        max-height: min(420px, 60vh);
        overflow-y: auto;
      }
      li.heading {
        padding: 8px 10px 4px;
        font-size: 0.78rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--muted);
      }
      li[role='option'] {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 10px;
        border-radius: var(--radius-sm);
        cursor: pointer;
        min-height: 40px;
      }
      li[role='option'][aria-selected='true'] {
        background: color-mix(in srgb, var(--tint-primary) 10%, transparent);
        box-shadow: inset 3px 0 0 var(--primary);
      }
      .avatar {
        flex: none;
        display: inline-grid;
        place-items: center;
        width: 26px;
        height: 26px;
        border-radius: var(--radius-sm);
        font-size: 0.8rem;
        font-weight: 600;
      }
      .text {
        display: grid;
        min-width: 0;
      }
      .text span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .sub {
        color: var(--muted);
        font-size: 0.85rem;
      }
      .star {
        margin-inline-start: auto;
        color: var(--muted);
      }
      .empty {
        padding: 16px;
        color: var(--muted);
      }
      .foot {
        padding: 8px 14px;
        border-top: 1px solid var(--divider);
        color: var(--muted);
        font-size: 0.85rem;
      }
    `,
  ];

  override firstUpdated(): void {
    this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.showModal();
    this.renderRoot.querySelector<HTMLInputElement>('#quick-input')?.focus();
  }

  #items(): Item[] {
    const { t } = this;
    const query = this.query.trim().toLocaleLowerCase();
    const actions: Item[] = ACTIONS.filter(([action]) => !this.readOnly || action === 'lock')
      .map(([action, key, picture]) => ({
        kind: 'action' as const,
        action,
        label: t(key),
        picture,
      }))
      .filter((item) => !query || item.label.toLocaleLowerCase().includes(query));
    const entries: Item[] = quickMatches(this.entries, this.query).map((entry) => ({
      kind: 'entry' as const,
      entry,
    }));
    // With nothing typed, entries (favourites and recent first) lead.
    return query ? [...entries, ...actions] : [...entries.slice(0, 8), ...actions];
  }

  #pick(item: Item): void {
    this.dispatchEvent(
      new CustomEvent(item.kind === 'entry' ? 'pick-entry' : 'pick-action', {
        detail: item.kind === 'entry' ? item.entry.id : item.action,
      }),
    );
    this.renderRoot.querySelector<HTMLDialogElement>('dialog')?.close();
  }

  #onKey(event: KeyboardEvent, items: Item[]): void {
    if (event.isComposing) return;
    const last = items.length - 1;
    switch (event.key) {
      case 'ArrowDown':
        this.active = this.active >= last ? 0 : this.active + 1;
        break;
      case 'ArrowUp':
        this.active = this.active <= 0 ? last : this.active - 1;
        break;
      case 'Home':
        this.active = 0;
        break;
      case 'End':
        this.active = last;
        break;
      case 'Enter': {
        const item = items[this.active];
        if (item) this.#pick(item);
        break;
      }
      default:
        return;
    }
    event.preventDefault();
    void this.updateComplete.then(() =>
      this.renderRoot
        .querySelector(`#quick-option-${this.active}`)
        ?.scrollIntoView({ block: 'nearest' }),
    );
  }

  #option(item: Item, index: number) {
    const { t } = this;
    const selected = index === this.active;
    if (item.kind === 'action') {
      return html`<li
        role="option"
        id=${`quick-option-${index}`}
        data-action=${item.action}
        aria-selected=${selected ? 'true' : 'false'}
        @click=${() => this.#pick(item)}
        @pointermove=${() => (this.active = index)}
      >
        ${icon(item.picture)}
        <span class="text"><span>${item.label}</span></span>
      </li>`;
    }
    const entry = item.entry;
    const avatar = siteAvatar(entry.url, entry.title);
    const sub = entry.type === 'login' ? entry.userName : entry.subtitle;
    return html`<li
      role="option"
      id=${`quick-option-${index}`}
      data-entry=${entry.id}
      aria-selected=${selected ? 'true' : 'false'}
      @click=${() => this.#pick(item)}
      @pointermove=${() => (this.active = index)}
    >
      <span
        class="avatar"
        aria-hidden="true"
        ${cssProps({ background: avatar.background, color: avatar.foreground })}
        >${avatar.letter}</span
      >
      <span class="text">
        <span>${entry.title || t('table.untitled')}</span>
        <span class="sub"
          >${[sub, entry.url ? hostOf(entry.url) : ''].filter(Boolean).join(' · ')}</span
        >
      </span>
      ${
        entry.favorite
          ? html`<span class="star" aria-label=${t('favorites.favorites')}>${icon(mdiStar)}</span>`
          : nothing
      }
    </li>`;
  }

  override render() {
    const { t } = this;
    const items = this.#items();
    if (this.active >= items.length) this.active = Math.max(0, items.length - 1);
    const firstAction = items.findIndex((item) => item.kind === 'action');
    return html`<dialog
      id="quick-find"
      aria-label=${t('quick.title')}
      @close=${() => this.dispatchEvent(new CustomEvent('closed'))}
    >
      <div class="box">
        <input
          id="quick-input"
          type="text"
          role="combobox"
          autocomplete="off"
          spellcheck="false"
          aria-expanded="true"
          aria-controls="quick-list"
          aria-autocomplete="list"
          aria-label=${t('quick.title')}
          aria-activedescendant=${items.length > 0 ? `quick-option-${this.active}` : nothing}
          placeholder=${t('quick.placeholder')}
          .value=${this.query}
          @input=${(event: Event) => {
            this.query = (event.target as HTMLInputElement).value;
            this.active = 0;
          }}
          @keydown=${(event: KeyboardEvent) => this.#onKey(event, items)}
        />
      </div>
      ${
        items.length === 0
          ? html`<p class="empty" role="status">${t('quick.nothing')}</p>`
          : nothing
      }
      <ul id="quick-list" role="listbox" aria-label=${t('quick.title')}>
        ${items.map((item, index) => [
          index === firstAction && index > 0
            ? html`<li class="heading" role="presentation">${t('quick.actions')}</li>`
            : nothing,
          this.#option(item, index),
        ])}
      </ul>
      <p class="foot">${t('quick.hint')}</p>
    </dialog>`;
  }
}

customElements.define('haskp-quick-find', QuickFind);
