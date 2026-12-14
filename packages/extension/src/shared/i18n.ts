/**
 * UI language for the extension (PLAN.md §4.11). chrome.i18n cannot switch
 * language at run time, so pages use the shared runtime with the bundled
 * `locales/` catalogs; `_locales/` only names the extension in the manifest.
 */
import { Translator, type Params } from '@haskp/core/i18n';
import { CATALOGS } from '@haskp/core/i18n/catalogs';
import type { LanguageSetting } from './settings';

export const translator = new Translator(CATALOGS, globalThis.navigator?.language ?? 'en');

export type T = (key: string, params?: Params) => string;
export const t: T = (key, params) => translator.t(key, params);

/** A length of time as people say it: "8 hours" rather than "480 minutes". */
export function minutesLabel(minutes: number): string {
  return minutes >= 60 && minutes % 60 === 0
    ? t('common.hours', { count: minutes / 60 })
    : t('common.minutes', { count: minutes });
}

/** "auto" follows the browser language. Returns the language in use. */
export function applyLanguage(setting: LanguageSetting): string {
  const language = setting === 'auto' ? (globalThis.navigator?.language ?? 'en') : setting;
  const resolved = translator.setLanguage(language);
  if (globalThis.document) document.documentElement.lang = resolved;
  return resolved;
}
