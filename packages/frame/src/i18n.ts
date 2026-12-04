/** UI strings bundled into the frame (locales/*.json, PLAN.md §4.11). */
import { LANGUAGE_NAMES, Translator } from '@haskp/core/i18n';
import { CATALOGS } from '@haskp/core/i18n/catalogs';

/** Language menu entries: code → the language's own name. */
export const LANGUAGES: Readonly<Record<string, string>> = LANGUAGE_NAMES;

export const translator = new Translator(CATALOGS, 'en');
