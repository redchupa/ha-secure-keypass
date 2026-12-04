/**
 * Every UI catalog (locales/<code>.json), keyed by the codes in LANGUAGES.
 * The frame and the extension pages bundle them all; the shell bundles a
 * few groups only (packages/shell/src/i18n.ts), because card.js loads on
 * every dashboard page.
 */
import de from '../../../../locales/de.json';
import en from '../../../../locales/en.json';
import es from '../../../../locales/es.json';
import fr from '../../../../locales/fr.json';
import it from '../../../../locales/it.json';
import ja from '../../../../locales/ja.json';
import ko from '../../../../locales/ko.json';
import nl from '../../../../locales/nl.json';
import pt from '../../../../locales/pt.json';
import zhHans from '../../../../locales/zh-Hans.json';
import type { Catalog, Language } from './index';

export const CATALOGS: Readonly<Record<Language, Catalog>> = {
  en: en as Catalog,
  ko: ko as Catalog,
  de: de as Catalog,
  es: es as Catalog,
  fr: fr as Catalog,
  it: it as Catalog,
  ja: ja as Catalog,
  nl: nl as Catalog,
  pt: pt as Catalog,
  'zh-Hans': zhHans as Catalog,
};
