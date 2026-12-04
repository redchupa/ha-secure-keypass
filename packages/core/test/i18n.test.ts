/** i18n runtime and the completeness of every catalog in locales/ (PLAN.md §4.11, A-7). */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  flattenCatalog,
  isLanguage,
  isPluralNode,
  LANGUAGE_NAMES,
  LANGUAGES,
  languageChain,
  placeholders,
  Translator,
  type Catalog,
} from '../src/i18n';
import { CATALOGS } from '../src/i18n/catalogs';
import { REPO_ROOT } from './helpers';

const load = (lang: string): Catalog =>
  JSON.parse(readFileSync(join(REPO_ROOT, 'locales', `${lang}.json`), 'utf8')) as Catalog;

describe('Translator', () => {
  const catalogs: Record<string, Catalog> = {
    en: {
      hello: 'Hello {name}',
      items: { one: '{count} item', other: '{count} items' },
      only_en: 'English only',
      nested: { deep: 'Deep' },
    },
    pt: { hello: 'Olá {name}', items: { one: '{count} item', other: '{count} itens' } },
    ko: { hello: '안녕하세요 {name}', items: { other: '{count}개' } },
  };

  it('resolves the fallback chain', () => {
    expect(languageChain('pt-BR')).toEqual(['pt-br', 'pt', 'en']);
    expect(languageChain('ko_KR')).toEqual(['ko-kr', 'ko', 'en']);
    expect(languageChain('en')).toEqual(['en']);
  });

  it('picks the Chinese catalog by script, never by the bare "zh"', () => {
    expect(languageChain('zh-Hans')).toEqual(['zh-hans', 'en']);
    expect(languageChain('zh')).toEqual(['zh-hans', 'en']);
    expect(languageChain('zh-CN')).toEqual(['zh-cn', 'zh-hans', 'en']);
    expect(languageChain('zh-SG')).toEqual(['zh-sg', 'zh-hans', 'en']);
    expect(languageChain('zh-Hans-CN')).toEqual(['zh-hans-cn', 'zh-hans', 'en']);
    expect(languageChain('zh-TW')).toEqual(['zh-tw', 'zh-hant', 'en']);
    expect(languageChain('zh-HK')).toEqual(['zh-hk', 'zh-hant', 'en']);
    expect(languageChain('zh-Hant')).toEqual(['zh-hant', 'en']);
    const t = new Translator({ en: { x: 'X' }, 'zh-Hans': { x: '简' } }, 'zh-CN');
    expect(t.language).toBe('zh-hans');
    expect(t.t('x')).toBe('简');
    expect(t.setLanguage('zh-TW')).toBe('en');
  });

  it('translates, interpolates and falls back per key', () => {
    const t = new Translator(catalogs, 'pt-BR');
    expect(t.language).toBe('pt');
    expect(t.t('hello', { name: 'Ana' })).toBe('Olá Ana');
    expect(t.t('only_en')).toBe('English only');
    expect(t.t('nested.deep')).toBe('Deep');
    expect(t.t('missing.key')).toBe('missing.key');
    expect(t.t('hello')).toBe('Olá {name}');
  });

  it('selects plural forms with Intl.PluralRules', () => {
    const t = new Translator(catalogs, 'en');
    expect(t.t('items', { count: 1 })).toBe('1 item');
    expect(t.t('items', { count: 2 })).toBe('2 items');
    t.setLanguage('ko');
    expect(t.t('items', { count: 1 })).toBe('1개');
  });

  it('switches language at runtime and notifies listeners', () => {
    const t = new Translator(catalogs, 'en');
    let calls = 0;
    t.onChange(() => calls++);
    expect(t.setLanguage('ko-KR')).toBe('ko');
    expect(t.t('hello', { name: 'A' })).toBe('안녕하세요 A');
    t.setLanguage('ko');
    expect(calls).toBe(1);
    expect(t.setLanguage('xx')).toBe('en');
    expect(calls).toBe(2);
  });

  it('never treats a value as markup', () => {
    const t = new Translator({ en: { x: '{v}' } }, 'en');
    expect(t.t('x', { v: '<img src=x onerror=alert(1)>' })).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('locale catalogs', () => {
  const en = load('en');
  const flatEn = flattenCatalog(en);
  const base = (key: string) => key.split('#')[0] ?? key;
  const others = LANGUAGES.filter((language) => language !== 'en');

  const placeholdersByKey = (flat: Map<string, string>) => {
    const map = new Map<string, Set<string>>();
    for (const [key, text] of flat) {
      const set = map.get(base(key)) ?? new Set<string>();
      placeholders(text).forEach((name) => set.add(name));
      map.set(base(key), set);
    }
    return map;
  };
  const enPlaceholders = placeholdersByKey(flatEn);

  it('ships exactly one catalog per language, each with a name', () => {
    const files = readdirSync(join(REPO_ROOT, 'locales'))
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length))
      .sort();
    expect(files).toEqual([...LANGUAGES].sort());
    expect(Object.keys(CATALOGS).sort()).toEqual([...LANGUAGES].sort());
    for (const language of LANGUAGES) {
      expect(isLanguage(language)).toBe(true);
      expect(LANGUAGE_NAMES[language].trim(), language).not.toBe('');
      // The bundled catalog is the file on disk.
      expect(CATALOGS[language], language).toEqual(load(language));
    }
    expect(isLanguage('zh')).toBe(false);
    expect(isLanguage('auto')).toBe(false);
  });

  it.each(others)('%s covers exactly the English keys', (language) => {
    const keys = new Set([...flattenCatalog(CATALOGS[language]).keys()].map(base));
    const enKeys = new Set([...flatEn.keys()].map(base));
    expect([...enKeys].filter((key) => !keys.has(key))).toEqual([]);
    expect([...keys].filter((key) => !enKeys.has(key))).toEqual([]);
  });

  it.each(LANGUAGES)('%s has no empty strings', (language) => {
    for (const [key, text] of flattenCatalog(CATALOGS[language])) {
      expect(text.trim(), key).not.toBe('');
    }
  });

  it.each(others)('%s uses the English placeholders', (language) => {
    const own = placeholdersByKey(flattenCatalog(CATALOGS[language]));
    for (const [key, names] of enPlaceholders) {
      expect([...(own.get(key) ?? [])].sort(), key).toEqual([...names].sort());
    }
  });

  it.each(others)('%s is translated, not a copy of English', (language) => {
    const flat = flattenCatalog(CATALOGS[language]);
    const same = [...flatEn].filter(([key, text]) => flat.get(key) === text).length;
    // Names, codes and symbols stay the same in every language ("TOTP", "URL").
    expect(same / flatEn.size).toBeLessThan(0.15);
  });

  it.each(LANGUAGES)('%s plural nodes have every form the language needs', (language) => {
    // "many" (fr, es, it, pt: millions) falls back to "other".
    const needed = new Intl.PluralRules(language)
      .resolvedOptions()
      .pluralCategories.filter((category) => category !== 'many');
    const visit = (catalog: Catalog, path: string): void => {
      for (const [key, value] of Object.entries(catalog)) {
        if (typeof value === 'string') continue;
        if (isPluralNode(value)) {
          for (const category of [...needed, 'other']) {
            expect(value[category], `${path}${key}#${category}`).toBeTruthy();
          }
        } else visit(value, `${path}${key}.`);
      }
    };
    visit(CATALOGS[language], '');
  });

  it.each(LANGUAGES)('%s fits the Chrome manifest limits', (language) => {
    const manifest = (CATALOGS[language].ext as Catalog).manifest as Catalog;
    expect(String(manifest.name).length, 'name').toBeLessThanOrEqual(75);
    expect(String(manifest.description).length, 'description').toBeLessThanOrEqual(132);
  });
});
