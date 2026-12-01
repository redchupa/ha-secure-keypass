/**
 * UI language for the extension (PLAN.md §4.11). chrome.i18n cannot switch
 * language at run time, so pages use the shared runtime with the bundled
 * `locales/` catalogs; `_locales/` only names the extension in the manifest.
 */
import { Translator, type Catalog, type Params } from '@haskp/core/i18n';
import en from '../../../../locales/en.json';
import ko from '../../../../locales/ko.json';
import type { LanguageSetting } from './settings';

export const translator = new Translator(
  { en: en as Catalog, ko: ko as Catalog },
  globalThis.navigator?.language ?? 'en',
);

export type T = (key: string, params?: Params) => string;
export const t: T = (key, params) => translator.t(key, params);

/** "auto" follows the browser language. Returns the language in use. */
export function applyLanguage(setting: LanguageSetting): string {
  const language = setting === 'auto' ? (globalThis.navigator?.language ?? 'en') : setting;
  const resolved = translator.setLanguage(language);
  if (globalThis.document) document.documentElement.lang = resolved;
  return resolved;
}
