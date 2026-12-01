/** i18n runtime and the completeness of the English and Korean catalogs (PLAN.md §4.11). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  flattenCatalog,
  isPluralNode,
  languageChain,
  placeholders,
  Translator,
  type Catalog,
} from '../src/i18n';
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
  const ko = load('ko');
  const flatEn = flattenCatalog(en);
  const flatKo = flattenCatalog(ko);
  const base = (key: string) => key.split('#')[0] ?? key;

  it('English and Korean cover the same keys', () => {
    const enKeys = new Set([...flatEn.keys()].map(base));
    const koKeys = new Set([...flatKo.keys()].map(base));
    expect([...enKeys].filter((key) => !koKeys.has(key))).toEqual([]);
    expect([...koKeys].filter((key) => !enKeys.has(key))).toEqual([]);
  });

  it('has no empty strings', () => {
    for (const [key, text] of [...flatEn, ...flatKo]) expect(text.trim(), key).not.toBe('');
  });

  it('uses the same placeholders in both languages', () => {
    const byBase = (flat: Map<string, string>) => {
      const map = new Map<string, Set<string>>();
      for (const [key, text] of flat) {
        const set = map.get(base(key)) ?? new Set<string>();
        placeholders(text).forEach((name) => set.add(name));
        map.set(base(key), set);
      }
      return map;
    };
    const enPlaceholders = byBase(flatEn);
    const koPlaceholders = byBase(flatKo);
    for (const [key, names] of enPlaceholders) {
      expect([...(koPlaceholders.get(key) ?? [])].sort(), key).toEqual([...names].sort());
    }
  });

  it('plural nodes always have an "other" form', () => {
    const visit = (catalog: Catalog, path: string): void => {
      for (const [key, value] of Object.entries(catalog)) {
        if (typeof value === 'string') continue;
        if (isPluralNode(value)) expect(value.other, `${path}${key}`).toBeTruthy();
        else visit(value, `${path}${key}.`);
      }
    };
    visit(en, '');
    visit(ko, '');
  });
});
