/**
 * Shared styles and helpers for the frame UI (Lit).
 *
 * Invariant I9: vault strings are only ever rendered through Lit text and
 * attribute bindings. No `unsafeHTML`, no `innerHTML`; a source scan test
 * enforces this.
 */
import { css, html, nothing, svg, type TemplateResult } from 'lit';
import type { Params } from '@haskp/core/i18n';

export type T = (key: string, params?: Params) => string;

/**
 * Forms cannot be submitted in the sandboxed frame (no `allow-forms`, and the
 * browser then never fires "submit"). Buttons call handlers directly and Enter
 * in a text field triggers the same handler; IME composition is respected.
 */
export function onEnter(handler: () => void): (event: KeyboardEvent) => void {
  return (event) => {
    const target = event.target as HTMLElement | null;
    if (event.key !== 'Enter' || event.isComposing || target instanceof HTMLTextAreaElement) return;
    if (target instanceof HTMLButtonElement || target instanceof HTMLSelectElement) return;
    event.preventDefault();
    handler();
  };
}

export function icon(path: string): TemplateResult {
  return html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    ${svg`<path d=${path}></path>`}
  </svg>`;
}

/**
 * A square SVG drawing of one path (QR codes); `d` holds numbers only.
 * `margin` adds empty modules around it (QR codes need a 4-module quiet zone).
 */
export function svgPath(
  d: string,
  size: number,
  className: string,
  label: string,
  margin = 4,
): TemplateResult {
  return html`<svg
    class=${className}
    viewBox=${`${-margin} ${-margin} ${size + 2 * margin} ${size + 2 * margin}`}
    role="img"
    aria-label=${label}
    shape-rendering="crispEdges"
  >
    ${svg`<path d=${d}></path>`}
  </svg>`;
}

/**
 * WAI-ARIA tabs (M7): the selected tab is the only Tab stop; the arrow keys,
 * Home and End move to another tab and select it. Pair with `tabPanel`,
 * which the selected tab labels. Name the list with `labelledBy` (the id of
 * a heading in the same shadow root) or `label`.
 */
export function tabList<T extends string>(options: {
  idPrefix: string;
  tabs: readonly (readonly [T, string])[];
  selected: T;
  select: (tab: T) => void;
  labelledBy?: string;
  label?: string;
  /** The id of each tab's panel, when every panel stays in the page (default: one shared panel). */
  controls?: (tab: T) => string;
}): TemplateResult {
  const { idPrefix, tabs, selected, select } = options;
  return html`<div
    class="tabs"
    role="tablist"
    aria-labelledby=${options.labelledBy ?? nothing}
    aria-label=${options.label ?? nothing}
    @keydown=${moveBetweenTabs}
  >
    ${tabs.map(
      ([tab, text]) =>
        html`<button
          type="button"
          role="tab"
          id=${`${idPrefix}-${tab}`}
          aria-selected=${tab === selected ? 'true' : 'false'}
          aria-controls=${options.controls ? options.controls(tab) : `${idPrefix}-panel`}
          tabindex=${tab === selected ? '0' : '-1'}
          @click=${() => select(tab)}
        >
          ${text}
        </button>`,
    )}
  </div>`;
}

/** The panel of a `tabList`, labelled by its selected tab. */
export function tabPanel(idPrefix: string, selected: string, body: unknown): TemplateResult {
  return html`<div
    role="tabpanel"
    id=${`${idPrefix}-panel`}
    aria-labelledby=${`${idPrefix}-${selected}`}
  >
    ${body}
  </div>`;
}

const TAB_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);

function moveBetweenTabs(event: KeyboardEvent): void {
  if (!TAB_KEYS.has(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
  const list = event.currentTarget as HTMLElement;
  const tabs = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const index = tabs.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  event.preventDefault();
  const forward = (event.key === 'ArrowRight') !== (getComputedStyle(list).direction === 'rtl');
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? tabs.length - 1
        : (index + (forward ? 1 : tabs.length - 1)) % tabs.length;
  tabs[next]!.focus();
  tabs[next]!.click();
}

export function formatDate(epochMs: number, language: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: 'medium' }).format(epochMs);
}

export function formatDateTime(epochMs: number, language: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(
    epochMs,
  );
}

/** Reads a file the user picked inside the frame. */
export function readFile(file: Blob): Promise<ArrayBuffer> {
  return file.arrayBuffer();
}

/**
 * Colors come from the Home Assistant theme through `theme.ts`, which makes
 * text readable (`--haskp-*`, WCAG AA). The fallbacks are what it derives
 * from Home Assistant's default light theme (a test keeps them in step).
 * `--primary` and `--error` are for text, icons and outlines; filled buttons
 * use the `-fill` variants under `--on-primary` or white text. Tinted
 * backgrounds mix a `--tint-*` color (the theme's own) into the card, no
 * more than `TINTS` in `theme.ts` allows; text colors are readable on those.
 */
export const baseStyles = css`
  :host {
    --bg: var(--ha-primary-background-color, #fafafa);
    --card: var(--ha-card-background-color, #ffffff);
    --text: var(--haskp-text, #212121);
    --muted: var(--haskp-muted, #646464);
    --primary: var(--haskp-primary, #026a9a);
    --primary-fill: var(--haskp-primary-fill, #027eb6);
    --on-primary: var(--haskp-on-primary, #ffffff);
    --divider: var(--ha-divider-color, rgba(0, 0, 0, 0.12));
    --border: var(--haskp-border, #919191);
    --error: var(--haskp-error, #b4382d);
    --error-fill: var(--haskp-error-fill, #d54236);
    --warning: var(--haskp-warning, #8a5a00);
    --success: var(--haskp-success, #307132);
    --tint-primary: var(--haskp-tint-primary, #03a9f4);
    --tint-warning: var(--haskp-tint-warning, #ffa600);
    --tint-error: var(--haskp-tint-error, #db4437);
    --tint-muted: var(--haskp-tint-muted, #727272);
    --surface2: var(--haskp-surface2, #f2f2f2);
    --accent2: var(--haskp-accent2, #ff9800);
    --hero-from: var(--haskp-hero-from, #027eb6);
    --hero-to: var(--haskp-hero-to, #01587f);
    --on-hero: var(--haskp-hero-on, var(--haskp-on-hero, #ffffff));
    --hero-bg: var(--haskp-hero-bg, linear-gradient(120deg, var(--hero-from), var(--hero-to)));
    /* M11 glass: see-through main surfaces (only when text stays readable). */
    --glass: var(--haskp-glass, var(--card));
    --glass-blur: var(--haskp-glass-blur, none);
    --radius: var(--haskp-radius, 12px);
    --radius-sm: var(--haskp-radius-sm, 8px);
    color: var(--text);
    font: inherit;
  }
  * {
    box-sizing: border-box;
  }
  .icon {
    width: 20px;
    height: 20px;
    fill: currentColor;
    flex: none;
  }
  button {
    font: inherit;
    cursor: pointer;
    border-radius: var(--radius-sm);
    border: 1px solid transparent;
    min-height: var(--haskp-control, 36px);
    padding: 0 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    color: var(--primary);
    background: transparent;
  }
  button.primary {
    background: var(--primary-fill);
    color: var(--on-primary);
  }
  button.outlined {
    border-color: var(--border);
  }
  button.danger {
    color: var(--error);
  }
  button.danger.primary {
    background: var(--error-fill);
    color: #ffffff;
  }
  button.icon-button {
    padding: 0;
    width: var(--haskp-control, 36px);
    min-width: var(--haskp-control, 36px);
    color: var(--muted);
  }
  button.icon-button:hover,
  button:not(.primary):hover {
    background: color-mix(in srgb, var(--tint-primary) 8%, transparent);
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  button:focus-visible,
  input:focus-visible,
  select:focus-visible,
  textarea:focus-visible {
    outline: 2px solid var(--primary);
    outline-offset: 2px;
  }
  label.field {
    display: grid;
    gap: 6px;
    margin-block: 12px;
    font-size: 0.9rem;
    color: var(--muted);
  }
  input,
  select,
  textarea {
    font: inherit;
    color: var(--text);
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: var(--haskp-input-pad, 9px 12px);
    min-height: var(--haskp-input, 40px);
    width: 100%;
  }
  textarea {
    min-height: 88px;
    resize: vertical;
  }
  .row {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  .row > input {
    flex: 1;
  }
  .hint {
    font-size: 0.85rem;
    color: var(--muted);
    margin: 4px 0 0;
  }
  .error {
    color: var(--error);
    margin: 8px 0;
  }
  .card {
    background: var(--card);
    border-radius: var(--radius);
    box-shadow:
      0 1px 2px rgba(0, 0, 0, 0.12),
      0 1px 3px rgba(0, 0, 0, 0.08);
    padding: 24px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    justify-content: flex-end;
    margin-top: 16px;
  }
  dialog {
    border: none;
    border-radius: var(--radius);
    background: var(--card);
    color: var(--text);
    padding: 24px;
    width: min(520px, calc(100vw - 32px));
    max-height: calc(100vh - 32px);
  }
  dialog::backdrop {
    background: rgba(0, 0, 0, 0.45);
  }
  h1,
  h2 {
    margin: 0 0 8px;
    font-weight: 500;
  }
  h1 {
    font-size: 1.4rem;
  }
  h2 {
    font-size: 1.15rem;
  }
  h3 {
    margin: 16px 0 4px;
    font-size: 1rem;
    font-weight: 500;
  }
  label.file-button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    padding: 0 14px;
    min-height: 36px;
    color: var(--primary);
    position: relative;
  }
  label.file-button:focus-within {
    outline: 2px solid var(--primary);
    outline-offset: 2px;
  }
  label.file-button input[type='file'] {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    cursor: pointer;
  }
  .menu-wrap {
    position: relative;
    display: inline-block;
  }
  .menu {
    position: absolute;
    inset-inline-end: 0;
    top: 100%;
    z-index: 20;
    min-width: 220px;
    background: var(--card);
    border: 1px solid var(--divider);
    border-radius: var(--radius-sm);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.2);
    padding: 4px;
    display: grid;
  }
  .menu button,
  .menu label {
    justify-content: flex-start;
    width: 100%;
    color: var(--text);
    border-radius: 6px;
    padding: 0 10px;
    min-height: 34px;
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.9rem;
  }
  .menu label input {
    width: auto;
    min-height: 0;
  }
  .menu hr {
    border: none;
    border-top: 1px solid var(--divider);
    margin: 4px 0;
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
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
`;
