/**
 * Item types in the panel (M10): the type pictures and labels shared by the
 * list, the sidebar, the preview and the editor. The type definitions are
 * in core (`vault/item-types.ts`); the forms are in entry-editor.ts.
 */
import type { TemplateResult } from 'lit';
import {
  mdiCardAccountDetailsOutline,
  mdiCreditCardOutline,
  mdiKeyOutline,
  mdiNoteTextOutline,
  mdiWifi,
} from '@mdi/js';
import {
  cardBrand,
  cardLast4,
  fullName,
  TYPE_ICONS,
  type ItemType,
  type TypedField,
} from '@haskp/core/vault';
import { itemIcon } from './icons';
import { icon, type T } from './shared';

export const TYPE_PICTURES: Readonly<Record<ItemType, string>> = Object.freeze({
  login: mdiKeyOutline,
  card: mdiCreditCardOutline,
  identity: mdiCardAccountDetailsOutline,
  note: mdiNoteTextOutline,
  wifi: mdiWifi,
});

/**
 * An entry's icon. A typed item still on its type's default KeePass icon
 * shows the type's picture (KeePassXC shows the KeePass icon, which is kept
 * in the file); a custom or picked icon shows as usual.
 */
export function entryIcon(
  type: ItemType,
  iconId: number,
  customIconId: string | null,
  iconUrls: Record<string, string>,
): TemplateResult {
  if (type !== 'login' && !customIconId && iconId === TYPE_ICONS[type]) {
    return icon(TYPE_PICTURES[type]);
  }
  return itemIcon(iconId, customIconId, iconUrls);
}

export function typeLabel(t: T, type: ItemType): string {
  return t(`types.${type}`);
}

export function fieldLabel(t: T, field: TypedField): string {
  return t(`types.fields.${field.label}`);
}

/** Korean, Japanese and Chinese forms ask for the family name first. */
export function familyNameFirst(language: string): boolean {
  return /^(ko|ja|zh)\b/i.test(language);
}

/**
 * The name a typed item gets when saved without one: the card network and
 * last four digits, the person's name, the network name, or the type.
 */
export function defaultTitle(t: T, type: ItemType, value: (name: string) => string): string {
  switch (type) {
    case 'card': {
      const number = value('card_number');
      const brand = value('card_brand').trim() || cardBrand(number) || typeLabel(t, 'card');
      const last4 = cardLast4(number);
      return last4 ? `${brand} •••• ${last4}` : brand;
    }
    case 'identity':
      return (
        fullName(
          value('identity_firstName'),
          value('identity_middleName'),
          value('identity_lastName'),
        ) || typeLabel(t, 'identity')
      );
    case 'wifi':
      return value('UserName').trim() || typeLabel(t, 'wifi');
    default:
      return typeLabel(t, type);
  }
}
