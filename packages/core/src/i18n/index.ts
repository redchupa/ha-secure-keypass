/**
 * Small i18n runtime shared by the panel and the extension (PLAN.md §4.11).
 *
 * - Catalogs are nested JSON (`unlock.title`), English is the source.
 * - `{name}` placeholders, `Intl.PluralRules` plural objects
 *   (`{ "one": "...", "other": "..." }`, selected by `params.count`).
 * - Fallback chain per key: `pt-BR` → `pt` → `en` → the key itself.
 *   Chinese goes by script: `zh`, `zh-CN`, `zh-SG` → `zh-Hans`;
 *   `zh-TW`, `zh-HK`, `zh-MO` → `zh-Hant` (no catalog, so English).
 * - Language can change at runtime; listeners re-render without a reload.
 */

/** UI languages (PLAN.md A-7) in menu order. Catalogs: locales/<code>.json. */
export const LANGUAGES = ['en', 'ko', 'de', 'es', 'fr', 'it', 'ja', 'nl', 'pt', 'zh-Hans'] as const;
export type Language = (typeof LANGUAGES)[number];

/** Each language in its own name, for language menus. */
export const LANGUAGE_NAMES: Readonly<Record<Language, string>> = {
  en: 'English',
  ko: '한국어',
  de: 'Deutsch',
  es: 'Español',
  fr: 'Français',
  it: 'Italiano',
  ja: '日本語',
  nl: 'Nederlands',
  pt: 'Português',
  'zh-Hans': '简体中文',
};

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value);
}

export interface Catalog {
  [key: string]: string | Catalog;
}

export type Params = Record<string, string | number>;

const PLURAL_CATEGORIES = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);
const PLACEHOLDER = /\{(\w+)\}/g;

export function isPluralNode(node: unknown): node is Record<string, string> {
  if (typeof node !== 'object' || node === null) return false;
  const keys = Object.keys(node);
  return (
    keys.length > 0 &&
    keys.includes('other') &&
    keys.every((key) => PLURAL_CATEGORIES.has(key)) &&
    Object.values(node).every((value) => typeof value === 'string')
  );
}

const TRADITIONAL_CHINESE_REGIONS = new Set(['tw', 'hk', 'mo']);

/** `zh-TW` → `zh-hant`, `zh-CN` or `zh` → `zh-hans`: catalogs go by script. */
function chineseScript(parts: string[]): string {
  if (parts.includes('hant')) return 'zh-hant';
  if (parts.includes('hans')) return 'zh-hans';
  return parts.some((part) => TRADITIONAL_CHINESE_REGIONS.has(part)) ? 'zh-hant' : 'zh-hans';
}

/** `pt-BR` → `['pt-br', 'pt', 'en']`, deduplicated, lower case. */
export function languageChain(tag: string, fallback = 'en'): string[] {
  const chain: string[] = [];
  const parts = tag.trim().toLowerCase().replace(/_/g, '-').split('-').filter(Boolean);
  for (let length = parts.length; length > 0; length--) {
    chain.push(parts.slice(0, length).join('-'));
  }
  if (parts[0] === 'zh') {
    // A bare "zh" says nothing about the script, so it never names a catalog.
    chain.pop();
    chain.push(chineseScript(parts));
  }
  chain.push(fallback);
  return [...new Set(chain)];
}

export function interpolate(text: string, params: Params = {}): string {
  return text.replace(PLACEHOLDER, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}

function lookup(catalog: Catalog | undefined, key: string): string | Catalog | undefined {
  let node: string | Catalog | undefined = catalog;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null || !Object.hasOwn(node, part)) return undefined;
    node = node[part];
  }
  return node;
}

export class Translator {
  readonly #catalogs: Map<string, Catalog>;
  readonly #fallback: string;
  readonly #listeners = new Set<() => void>();
  #chain: string[];
  #language: string;

  constructor(catalogs: Record<string, Catalog>, initial = 'en', fallback = 'en') {
    this.#catalogs = new Map(
      Object.entries(catalogs).map(([tag, catalog]) => [tag.toLowerCase(), catalog]),
    );
    this.#fallback = fallback;
    this.#chain = [fallback];
    this.#language = fallback;
    this.setLanguage(initial);
  }

  /** Languages with a catalog, e.g. `['en', 'ko']`. */
  get available(): string[] {
    return [...this.#catalogs.keys()];
  }

  /** The best available language for the last `setLanguage` call. */
  get language(): string {
    return this.#language;
  }

  /** Switches language; returns the language actually used. */
  setLanguage(tag: string): string {
    const chain = languageChain(tag || this.#fallback, this.#fallback).filter((code) =>
      this.#catalogs.has(code),
    );
    const resolved = chain[0] ?? this.#fallback;
    const changed = resolved !== this.#language;
    this.#chain = chain.length > 0 ? chain : [this.#fallback];
    this.#language = resolved;
    if (changed) this.#listeners.forEach((listener) => listener());
    return resolved;
  }

  /** Called after every language change. Returns the unsubscribe function. */
  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  has(key: string): boolean {
    return this.#chain.some((code) => lookup(this.#catalogs.get(code), key) !== undefined);
  }

  t(key: string, params: Params = {}): string {
    for (const code of this.#chain) {
      const node = lookup(this.#catalogs.get(code), key);
      if (typeof node === 'string') return interpolate(node, params);
      if (isPluralNode(node)) {
        const count = Number(params.count ?? 0);
        const category = new Intl.PluralRules(code).select(count);
        return interpolate(node[category] ?? node.other ?? '', params);
      }
    }
    return key;
  }

  formatDateTime(epochMs: number, options?: Intl.DateTimeFormatOptions): string {
    return new Intl.DateTimeFormat(
      this.#language,
      options ?? { dateStyle: 'medium', timeStyle: 'short' },
    ).format(new Date(epochMs));
  }

  formatDate(epochMs: number): string {
    return this.formatDateTime(epochMs, { dateStyle: 'medium' });
  }
}

/** Flattens a catalog to `key → text`; plural nodes become `key.category`. */
export function flattenCatalog(catalog: Catalog, prefix = ''): Map<string, string> {
  const flat = new Map<string, string>();
  for (const [key, value] of Object.entries(catalog)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      flat.set(path, value);
    } else if (isPluralNode(value)) {
      for (const [category, text] of Object.entries(value)) flat.set(`${path}#${category}`, text);
    } else {
      for (const [childKey, text] of flattenCatalog(value, path)) flat.set(childKey, text);
    }
  }
  return flat;
}

export function placeholders(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((match) => match[1] ?? '').sort();
}
