/**
 * 1Password 1PUX import, ported from KeePassXC src/format/OPUXReader.cpp
 * (Copyright (C) KeePassXC Team, GPL-2.0-or-later or GPL-3.0; this port is part
 * of a GPL-3.0-or-later work). A 1PUX file is a zip with `export.data`
 * (JSON) and attachments under `files/<documentId>__<fileName>`; `fflate`
 * (MIT) reads the zip.
 *
 * Unlike KeePassXC, credit cards (category 002), secure notes (003),
 * identities (004) and wireless routers (109) become typed items (M10,
 * `HASKP_TYPE`): the fields the item forms and page fill use are read by
 * their 1Password field id; every other field is kept as before.
 */
import { unzipSync } from 'fflate';
import * as kdbxweb from 'kdbxweb';
import { fieldValue } from '../vault/entry-data';
import { hasTotpFields } from '../totp/index';
import { TYPE_ICONS, type ItemType } from '../vault/item-types';
import { setEntryType } from '../vault/item-values';
import type { Kdbx, KdbxEntry } from '../vault/kdbx';
import { ImportBuilder } from './build';
import { ImportError } from './errors';

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** Zip entries larger than this are refused (decompression bombs). */
const MAX_UNZIPPED_BYTES = 256 * 1024 * 1024;

export interface OnePuxLabels {
  rootName: string;
  favorite: string;
  archived: string;
}

export const DEFAULT_ONEPUX_LABELS: OnePuxLabels = {
  rootName: '1Password Import',
  favorite: 'Favorite',
  archived: 'Archived',
};

export function unzip(bytes: Uint8Array): Record<string, Uint8Array> {
  let total = 0;
  try {
    return unzipSync(bytes, {
      filter: (file) => {
        total += file.originalSize;
        if (total > MAX_UNZIPPED_BYTES) throw new ImportError('archive_too_large');
        return true;
      },
    });
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError('invalid_zip');
  }
}

/** 1Password categories (1PUX `categoryUuid`) that become typed items (M10). */
const CATEGORY_TYPES: Record<string, ItemType> = {
  '002': 'card',
  '003': 'note',
  '004': 'identity',
  '109': 'wifi',
};

const CARD_BRAND_NAMES: Record<string, string> = {
  visa: 'Visa',
  mc: 'Mastercard',
  mastercard: 'Mastercard',
  amex: 'Amex',
  discover: 'Discover',
  diners: 'Diners Club',
  jcb: 'JCB',
  maestro: 'Maestro',
  unionpay: 'UnionPay',
};

function wifiSecurity(value: string): string {
  if (/^wpa3/i.test(value)) return 'WPA3';
  if (/^wpa2/i.test(value)) return 'WPA2';
  if (/^wpa/i.test(value)) return 'WPA';
  if (/^wep/i.test(value)) return 'WEP';
  if (/^(none|no)/i.test(value)) return 'None';
  return value;
}

/**
 * A 1Password field of a typed category as this project's fields (name,
 * value, protected), or null to keep it under its section title.
 */
function typedFields(
  type: ItemType,
  id: string,
  key: string,
  value: unknown,
): [string, string, boolean][] | null {
  const plain = text(value);
  if (type === 'card') {
    if (id === 'cardholder') return [['card_cardholderName', plain, false]];
    if (id === 'ccnum') return [['card_number', plain, true]];
    if (id === 'cvv') return [['card_code', plain, true]];
    if (id === 'pin') return [['card_pin', plain, true]];
    if (id === 'type') {
      return [['card_brand', CARD_BRAND_NAMES[plain.toLowerCase()] ?? plain, false]];
    }
    if (id === 'expiry' && key === 'monthYear') {
      const match = /^(\d{4})(\d{2})$/.exec(plain);
      return match
        ? [
            ['card_expMonth', match[2]!, false],
            ['card_expYear', match[1]!, false],
          ]
        : null;
    }
  } else if (type === 'identity') {
    const simple: Record<string, string> = {
      firstname: 'identity_firstName',
      initial: 'identity_middleName',
      lastname: 'identity_lastName',
      company: 'identity_company',
      defphone: 'identity_phone',
    };
    if (Object.hasOwn(simple, id)) return [[simple[id]!, plain, false]];
    if (id === 'email') {
      return [['identity_email', isObject(value) ? text(value.email_address) : plain, false]];
    }
    if (id === 'birthdate' && key === 'date') {
      const date = new Date(Number(value) * 1000);
      return Number.isNaN(date.getTime())
        ? null
        : [['identity_birthDate', date.toISOString().slice(0, 10), false]];
    }
    if (id === 'address' && key === 'address' && isObject(value)) {
      return [
        ['identity_address1', text(value.street), false],
        ['identity_city', text(value.city), false],
        ['identity_state', text(value.state), false],
        ['identity_postalCode', text(value.zip), false],
        ['identity_country', text(value.country), false],
      ];
    }
  } else if (type === 'wifi') {
    if (id === 'network_name') return [['UserName', plain, false]];
    if (id === 'wireless_password') return [['Password', plain, true]];
    if (id === 'wireless_security') return [['wifi_security', wifiSecurity(plain), false]];
  }
  return null;
}

async function readItem(
  builder: ImportBuilder,
  item: Json,
  entry: KdbxEntry,
  files: Record<string, Uint8Array>,
  labels: OnePuxLabels,
): Promise<void> {
  const overview = isObject(item.overview) ? item.overview : {};
  const details = isObject(item.details) ? item.details : {};
  const category = text(item.categoryUuid);
  const type = Object.hasOwn(CATEGORY_TYPES, category) ? CATEGORY_TYPES[category]! : null;
  if (type) {
    setEntryType(entry, type);
    entry.icon = TYPE_ICONS[type];
  }
  entry.fields.set('Title', text(overview.title));
  entry.fields.set('URL', text(overview.url));
  let extra = 1;
  for (const raw of list(overview.urls)) {
    const url = isObject(raw) ? text(raw.url) : '';
    if (url && url !== fieldValue(entry, 'URL')) entry.fields.set(`KP2A_URL_${extra++}`, url);
  }
  builder.tag(entry, ...list(overview.tags).map(text));
  if (text(item.favIndex) === '1') builder.tag(entry, labels.favorite);
  if (text(item.state) === 'archived') builder.tag(entry, labels.archived);

  for (const raw of list(details.loginFields)) {
    if (!isObject(raw)) continue;
    const designation = text(raw.designation).toLowerCase();
    if (designation === 'username') entry.fields.set('UserName', text(raw.value));
    else if (designation === 'password') {
      entry.fields.set('Password', kdbxweb.ProtectedValue.fromString(text(raw.value)));
    }
  }
  if (!fieldValue(entry, 'Password') && 'password' in details) {
    entry.fields.set('Password', kdbxweb.ProtectedValue.fromString(text(details.password)));
  }
  entry.fields.set('Notes', text(details.notesPlain));

  for (const rawSection of list(details.sections)) {
    if (!isObject(rawSection)) continue;
    const prefix =
      text(rawSection.title) ||
      kdbxweb.KdbxUuid.random()
        .id.replace(/[^A-Za-z0-9]/g, '')
        .slice(0, 5);
    for (const rawField of list(rawSection.fields)) {
      if (!isObject(rawField)) continue;
      const name = `${prefix}_${text(rawField.title) || text(rawField.id)}`;
      const valueMap = isObject(rawField.value) ? rawField.value : {};
      const key = Object.keys(valueMap)[0];
      if (key === undefined) continue;
      const value = valueMap[key];
      const typed = type ? typedFields(type, text(rawField.id), key, value) : null;
      if (typed) {
        for (const [field, content, protect] of typed) {
          if (!content) continue;
          if (field === 'UserName') entry.fields.set('UserName', content);
          else if (field === 'Password') {
            entry.fields.set('Password', kdbxweb.ProtectedValue.fromString(content));
          } else builder.attribute(entry, field, content, protect);
        }
        continue;
      }
      if (key === 'totp') {
        if (!hasTotpFields(entry.fields.keys())) {
          builder.totp(entry, text(value));
        } else {
          // Further codes are kept as otp_1, otp_2, … like KeePassXC.
          let index = 1;
          while (entry.fields.has(`otp_${index}`)) index++;
          entry.fields.set(`otp_${index}`, kdbxweb.ProtectedValue.fromString(text(value)));
        }
      } else if (key === 'file') {
        const file = isObject(value) ? value : {};
        const data = files[`files/${text(file.documentId)}__${text(file.fileName)}`];
        if (data) await builder.attach(entry, text(file.fileName), data);
      } else {
        let content = text(value);
        if (key === 'date') content = new Date(Number(value) * 1000).toUTCString();
        else if (key === 'email' && isObject(value)) content = text(value.email_address);
        else if (key === 'address' && isObject(value)) {
          content = `${text(value.street)}\n${text(value.city)}, ${text(value.state)} ${text(value.zip)}\n${text(value.country)}`;
        }
        if (content) builder.attribute(entry, name, content, key === 'concealed');
      }
    }
  }
  if (isObject(details.documentAttributes)) {
    const document = details.documentAttributes;
    const data = files[`files/${text(document.documentId)}__${text(document.fileName)}`];
    if (data) await builder.attach(entry, text(document.fileName), data);
  }
  const created = Number(item.createdAt);
  const updated = Number(item.updatedAt);
  builder.times(
    entry,
    Number.isFinite(created) && created > 0 ? new Date(created * 1000) : null,
    Number.isFinite(updated) && updated > 0 ? new Date(updated * 1000) : null,
  );
}

/** OPUXReader::convert */
export async function importOnePux(
  bytes: Uint8Array,
  labels: OnePuxLabels = DEFAULT_ONEPUX_LABELS,
): Promise<Kdbx> {
  const files = unzip(bytes);
  const data = files['export.data'];
  if (!data) throw new ImportError('onepux_missing_export');
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(data));
  } catch {
    throw new ImportError('invalid_json');
  }
  const account = isObject(json) ? list(json.accounts)[0] : undefined;
  if (!isObject(account)) throw new ImportError('onepux_format');

  const builder = new ImportBuilder(labels.rootName);
  for (const rawVault of list(account.vaults)) {
    if (!isObject(rawVault) || !isObject(rawVault.attrs) || !Array.isArray(rawVault.items))
      continue;
    const group = builder.group(builder.root, text(rawVault.attrs.name));
    for (const raw of rawVault.items) {
      if (!isObject(raw)) continue;
      await readItem(builder, raw, builder.entry(group, {}), files, labels);
    }
    const avatar = text(rawVault.attrs.avatar);
    const icon = avatar ? files[`files/${avatar}`] : undefined;
    if (icon) group.customIcon = builder.customIcon(icon);
  }
  return builder.db;
}
