/**
 * Plaintext of typed fields for the extension (M10): one field for the
 * popup's reveal and copy, and the values a page form gets at fill time.
 */
import { resolvePlaceholders } from '../placeholders/index';
import { fieldText, type Kdbx, type KdbxEntry } from './kdbx';
import {
  cardBrand,
  isFillableType,
  normalizeMonth,
  normalizeYear,
  typeFields,
  type FillToken,
} from './item-types';
import { entryType } from './item-values';

/** The plaintext of one field of the entry's type (popup reveal and copy); null for other names. */
export function typedFieldValue(db: Kdbx, entry: KdbxEntry, name: string): string | null {
  const field = typeFields(entryType(entry)).find((item) => item.name === name);
  if (!field) return null;
  return resolvePlaceholders(db, entry, fieldText(entry, field.name));
}

/**
 * Values a page form gets from a card or identity, only for the tokens
 * asked for (I3: the page receives what its fields take, at fill time).
 * Month and year are normalised (`01`, `2027`); placeholders and references
 * are resolved like logins. Null when the entry is not a card or identity.
 */
export function itemFillValues(
  db: Kdbx,
  entry: KdbxEntry,
  tokens: readonly FillToken[],
): Partial<Record<FillToken, string>> | null {
  const type = entryType(entry);
  if (!isFillableType(type)) return null;
  const wanted = new Set(tokens);
  const out: Partial<Record<FillToken, string>> = {};
  for (const field of typeFields(type)) {
    if (!field.fill || !wanted.has(field.fill)) continue;
    let value = resolvePlaceholders(db, entry, fieldText(entry, field.name)).trim();
    if (field.fill === 'cc-number') value = value.replace(/[\s-]/g, '');
    if (field.fill === 'cc-exp-month') value = normalizeMonth(value);
    if (field.fill === 'cc-exp-year') value = normalizeYear(value);
    if (field.fill === 'cc-type' && !value) {
      value = cardBrand(fieldText(entry, 'card_number')) ?? '';
    }
    if (value) out[field.fill] = value;
  }
  return out;
}
