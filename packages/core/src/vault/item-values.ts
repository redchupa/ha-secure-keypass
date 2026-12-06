/**
 * Item types on KDBX entries (M10): reading and setting `HASKP_TYPE`, the
 * one-line subtitle lists show and the popup's field list. Values for pages
 * are in item-fill.ts; definitions in item-types.ts (no kdbxweb there).
 */
import { fieldText, type KdbxEntry } from './kdbx';
import {
  cardBrand,
  cardLast4,
  fullName,
  TYPE_KEY,
  typeFields,
  typeFromStored,
  type FieldKind,
  type ItemType,
} from './item-types';

export function entryType(entry: KdbxEntry): ItemType {
  return typeFromStored(entry.customData?.get(TYPE_KEY)?.value);
}

/**
 * Sets the entry's type (a login removes the key). An unknown stored value
 * from a later version is replaced only when the type really changes, which
 * the callers check against `entryType` first. Returns whether it changed.
 */
export function setEntryType(entry: KdbxEntry, type: ItemType): boolean {
  const current = entry.customData?.get(TYPE_KEY)?.value;
  if (type === 'login') {
    if (current === undefined || !entry.customData) return false;
    entry.customData.delete(TYPE_KEY);
    return true;
  }
  if (current === type) return false;
  entry.customData ??= new Map();
  entry.customData.set(TYPE_KEY, { value: type, lastModified: new Date() });
  return true;
}

/**
 * What a list shows under or beside the title: the card network and last
 * four digits, a person's name, a network name. Logins show their username.
 */
export function entrySubtitle(entry: KdbxEntry, type = entryType(entry)): string {
  const value = (name: string) => fieldText(entry, name).trim();
  switch (type) {
    case 'card': {
      const number = value('card_number');
      const last4 = cardLast4(number);
      const brand = value('card_brand') || cardBrand(number) || '';
      return [brand, last4 ? `•••• ${last4}` : ''].filter(Boolean).join(' ');
    }
    case 'identity':
      return (
        fullName(
          value('identity_firstName'),
          value('identity_middleName'),
          value('identity_lastName'),
        ) || value('identity_email')
      );
    case 'note':
      return '';
    default:
      return value('UserName');
  }
}

/** One typed field as the extension popup shows it; concealed values only on request. */
export interface TypedValue {
  name: string;
  label: string;
  kind: FieldKind;
  /** Null for a concealed field: read it with `typedFieldValue`. */
  value: string | null;
  /** The field holds a value (concealed fields too). */
  present: boolean;
}

/** The type's fields that hold a value, in display order (for the popup's details). */
export function typedValues(entry: KdbxEntry, type = entryType(entry)): TypedValue[] {
  const out: TypedValue[] = [];
  for (const field of typeFields(type)) {
    const text = fieldText(entry, field.name);
    if (text === '') continue;
    out.push({
      name: field.name,
      label: field.label,
      kind: field.kind,
      value: field.kind === 'concealed' ? null : text,
      present: true,
    });
  }
  return out;
}
