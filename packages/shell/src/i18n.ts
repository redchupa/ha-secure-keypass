/**
 * The shell's few strings. Only the `common`, `shell` and `card` groups of
 * the shared catalogs are bundled: card.js loads on every dashboard page, so
 * it must stay small (the frame carries the full catalogs).
 */
import { Translator, type Catalog } from '@haskp/core/i18n';
import { card as enCard, common as enCommon, shell as enShell } from '../../../locales/en.json';
import { card as koCard, common as koCommon, shell as koShell } from '../../../locales/ko.json';

export const translator = new Translator(
  {
    en: { common: enCommon, shell: enShell, card: enCard } as Catalog,
    ko: { common: koCommon, shell: koShell, card: koCard } as Catalog,
  },
  'en',
);

/** A centred message box (HTTPS required, frame missing, no vault). */
export function noticeBox(titleKey: string, bodyKey?: string): HTMLElement {
  const box = document.createElement('div');
  box.setAttribute('role', 'alert');
  box.style.cssText =
    'max-width:560px;margin:32px auto;padding:16px 20px;border-radius:12px;' +
    'background:var(--card-background-color);color:var(--primary-text-color);' +
    'box-shadow:var(--ha-card-box-shadow,0 1px 3px rgba(0,0,0,.2));';
  const title = document.createElement('h2');
  title.textContent = translator.t(titleKey);
  title.style.cssText = 'margin:0 0 8px;font-size:18px;font-weight:500;';
  box.append(title);
  if (bodyKey) {
    const body = document.createElement('p');
    body.textContent = translator.t(bodyKey);
    body.style.margin = '0';
    box.append(body);
  }
  return box;
}
