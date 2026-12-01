/**
 * Shared styles and helpers for the frame UI (Lit).
 *
 * Invariant I9: vault strings are only ever rendered through Lit text and
 * attribute bindings. No `unsafeHTML`, no `innerHTML`; a source scan test
 * enforces this.
 */
import { css, html, svg, type TemplateResult } from 'lit';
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

export const baseStyles = css`
  :host {
    --bg: var(--ha-primary-background-color, #fafafa);
    --card: var(--ha-card-background-color, #ffffff);
    --text: var(--ha-primary-text-color, #212121);
    --muted: var(--ha-secondary-text-color, #616161);
    --primary: var(--ha-primary-color, #03a9f4);
    --on-primary: var(--ha-text-primary-color, #ffffff);
    --divider: var(--ha-divider-color, rgba(0, 0, 0, 0.12));
    --error: var(--ha-error-color, #db4437);
    --warning: var(--ha-warning-color, #ffa600);
    --success: var(--ha-success-color, #43a047);
    --radius: 12px;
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
    border-radius: 8px;
    border: 1px solid transparent;
    min-height: 36px;
    padding: 0 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    color: var(--primary);
    background: transparent;
  }
  button.primary {
    background: var(--primary);
    color: var(--on-primary);
  }
  button.outlined {
    border-color: var(--divider);
  }
  button.danger {
    color: var(--error);
  }
  button.danger.primary {
    background: var(--error);
    color: #ffffff;
  }
  button.icon-button {
    padding: 0;
    width: 36px;
    min-width: 36px;
    color: var(--muted);
  }
  button.icon-button:hover,
  button:not(.primary):hover {
    background: color-mix(in srgb, var(--primary) 10%, transparent);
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
    border: 1px solid var(--divider);
    border-radius: 8px;
    padding: 9px 12px;
    min-height: 40px;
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
  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
`;
