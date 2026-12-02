/**
 * Shared look for the popup and the options page (Lit). Vault strings are
 * rendered with text and attribute bindings only (invariant I9); a source
 * scan test forbids HTML sinks.
 */
import { css, html, svg, type TemplateResult } from 'lit';

export const LANGUAGE_NAMES: Record<string, string> = { en: 'English', ko: '한국어' };

export function icon(path: string): TemplateResult {
  return html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    ${svg`<path d=${path}></path>`}
  </svg>`;
}

/** Enter in a text field runs `handler` (IME composition respected). */
export function onEnter(handler: () => void): (event: KeyboardEvent) => void {
  return (event) => {
    if (event.key !== 'Enter' || event.isComposing) return;
    if (event.target instanceof HTMLTextAreaElement) return;
    event.preventDefault();
    handler();
  };
}

/** Host name of an origin for display; IDNs stay in their ASCII (punycode) form. */
export function hostOf(origin: string | null): string {
  if (!origin) return '';
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

export const baseStyles = css`
  :host {
    --bg: #ffffff;
    --surface: #f5f7fa;
    --text: #1c1f23;
    --muted: #5f6670;
    --primary: #1e6fd9;
    --on-primary: #ffffff;
    --divider: rgba(0, 0, 0, 0.12);
    --error: #c62828;
    --warning: #9a5b00;
    --warning-bg: #fff4e0;
    --info-bg: #e8f1fd;
    --success: #2e7d32;
    --radius: 10px;
    color: var(--text);
    background: var(--bg);
    font:
      14px/1.4 system-ui,
      'Segoe UI',
      'Apple SD Gothic Neo',
      'Malgun Gothic',
      sans-serif;
    display: block;
  }
  @media (prefers-color-scheme: dark) {
    :host {
      --bg: #1d2024;
      --surface: #272b31;
      --text: #e8eaed;
      --muted: #a3a9b2;
      --primary: #7ab0ff;
      --on-primary: #0b1a2e;
      --divider: rgba(255, 255, 255, 0.14);
      --error: #ff8a80;
      --warning: #ffcc80;
      --warning-bg: #3a2c12;
      --info-bg: #1b2a40;
      --success: #81c784;
    }
  }
  * {
    box-sizing: border-box;
  }
  .icon {
    width: 18px;
    height: 18px;
    fill: currentColor;
    flex: none;
  }
  h1,
  h2,
  h3 {
    margin: 0;
    font-weight: 600;
  }
  h1 {
    font-size: 16px;
  }
  h2 {
    font-size: 15px;
  }
  h3 {
    font-size: 13px;
    color: var(--muted);
    text-transform: none;
  }
  p {
    margin: 0;
  }
  button {
    font: inherit;
    cursor: pointer;
    border-radius: 8px;
    border: 1px solid transparent;
    min-height: 32px;
    padding: 0 12px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    color: var(--primary);
    background: transparent;
  }
  button:hover {
    background: color-mix(in srgb, var(--primary) 10%, transparent);
  }
  button.primary {
    background: var(--primary);
    color: var(--on-primary);
  }
  button.primary:hover {
    background: color-mix(in srgb, var(--primary) 85%, black);
  }
  button.outlined {
    border-color: var(--divider);
  }
  button.icon-button {
    padding: 0;
    width: 32px;
    min-width: 32px;
    color: var(--muted);
  }
  button.icon-button:hover {
    color: var(--text);
  }
  button.danger {
    color: var(--error);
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
    outline-offset: 1px;
  }
  label {
    display: grid;
    gap: 4px;
    font-size: 13px;
    color: var(--muted);
  }
  label.check {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--text);
  }
  /* A button-looking label over a transparent file input (keyboard and click both work). */
  label.file-button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    justify-self: start;
    cursor: pointer;
    border: 1px solid var(--divider);
    border-radius: 8px;
    padding: 0 12px;
    min-height: 32px;
    color: var(--primary);
    position: relative;
  }
  label.file-button:focus-within {
    outline: 2px solid var(--primary);
    outline-offset: 1px;
  }
  label.file-button input[type='file'] {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    min-height: 0;
    padding: 0;
    opacity: 0;
    cursor: pointer;
  }
  input,
  select,
  textarea {
    font: inherit;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--divider);
    border-radius: 8px;
    padding: 6px 10px;
    min-height: 34px;
    width: 100%;
  }
  input[type='checkbox'],
  input[type='range'] {
    width: auto;
    min-height: 0;
  }
  textarea {
    min-height: 64px;
    resize: vertical;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .grow {
    flex: 1;
    min-width: 0;
  }
  .muted {
    color: var(--muted);
  }
  .small {
    font-size: 12px;
  }
  .ellipsis {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .error {
    color: var(--error);
  }
  .notice {
    border-radius: 8px;
    padding: 8px 10px;
    background: var(--info-bg);
    display: flex;
    gap: 8px;
    align-items: flex-start;
  }
  .notice.warning,
  .notice.error {
    background: var(--warning-bg);
    color: var(--warning);
  }
  .notice.error {
    color: var(--error);
  }
  .mono {
    font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
    word-break: break-all;
  }
  .stack {
    display: grid;
    gap: 10px;
  }
`;
