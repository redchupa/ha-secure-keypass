/** UI strings bundled into the frame (locales/*.json, PLAN.md §4.11). */
import { Translator, type Catalog } from '@haskp/core/i18n';
import en from '../../../locales/en.json';
import ko from '../../../locales/ko.json';

export const LANGUAGES: Record<string, string> = { en: 'English', ko: '한국어' };

export const translator = new Translator({ en: en as Catalog, ko: ko as Catalog }, 'en');
