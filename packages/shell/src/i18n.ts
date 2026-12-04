/**
 * The shell's few strings. Only the `common`, `shell` and `card` groups of
 * the shared catalogs are bundled: card.js loads on every dashboard page, so
 * it must stay small (the frame carries the full catalogs). Named JSON
 * imports let the bundler drop every other group.
 */
import { Translator, type Catalog, type Language } from '@haskp/core/i18n';
import { card as deCard, common as deCommon, shell as deShell } from '../../../locales/de.json';
import { card as enCard, common as enCommon, shell as enShell } from '../../../locales/en.json';
import { card as esCard, common as esCommon, shell as esShell } from '../../../locales/es.json';
import { card as frCard, common as frCommon, shell as frShell } from '../../../locales/fr.json';
import { card as itCard, common as itCommon, shell as itShell } from '../../../locales/it.json';
import { card as jaCard, common as jaCommon, shell as jaShell } from '../../../locales/ja.json';
import { card as koCard, common as koCommon, shell as koShell } from '../../../locales/ko.json';
import { card as nlCard, common as nlCommon, shell as nlShell } from '../../../locales/nl.json';
import { card as ptCard, common as ptCommon, shell as ptShell } from '../../../locales/pt.json';
import {
  card as zhCard,
  common as zhCommon,
  shell as zhShell,
} from '../../../locales/zh-Hans.json';

const group = (common: unknown, shell: unknown, card: unknown): Catalog =>
  ({ common, shell, card }) as Catalog;

const CATALOGS: Record<Language, Catalog> = {
  en: group(enCommon, enShell, enCard),
  ko: group(koCommon, koShell, koCard),
  de: group(deCommon, deShell, deCard),
  es: group(esCommon, esShell, esCard),
  fr: group(frCommon, frShell, frCard),
  it: group(itCommon, itShell, itCard),
  ja: group(jaCommon, jaShell, jaCard),
  nl: group(nlCommon, nlShell, nlCard),
  pt: group(ptCommon, ptShell, ptCard),
  'zh-Hans': group(zhCommon, zhShell, zhCard),
};

export const translator = new Translator(CATALOGS, 'en');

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
