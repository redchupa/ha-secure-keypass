/**
 * Proton Pass JSON import, ported from KeePassXC src/format/ProtonPassReader.cpp
 * (Copyright (C) KeePassXC Team, GPL-2.0-or-later or GPL-3.0; this port is part
 * of a GPL-3.0-or-later work). Accepts the unencrypted `data.json` or the zip
 * Proton Pass writes around it (`Proton Pass/data.json`). PGP-encrypted
 * exports are refused, as in KeePassXC.
 *
 * Unlike KeePassXC, cards, identities, notes and Wi-Fi networks become typed
 * items (M10, `HASKP_TYPE`): a card keeps its number and security code in
 * `card_number` and `card_code` (not in UserName and Password, where every
 * card's three-digit code would show up as a weak password).
 */
import * as kdbxweb from 'kdbxweb';
import { fieldValue } from '../vault/entry-data';
import { parseExpiry, TYPE_ICONS, type ItemType } from '../vault/item-types';
import { setEntryType } from '../vault/item-values';
import type { Kdbx, KdbxEntry } from '../vault/kdbx';
import { ImportBuilder } from './build';
import { ImportError } from './errors';
import { unzip } from './onepux';

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export interface ProtonPassLabels {
  rootName: string;
  favorite: string;
  /** Note prefix for item types KeePassXC does not know; `{type}` is replaced. */
  unknownType: string;
}

export const DEFAULT_PROTONPASS_LABELS: ProtonPassLabels = {
  rootName: 'Proton Pass Import',
  favorite: 'Favorite',
  unknownType: "Unknown entry type '{type}'. Content data fields have been added as attributes.",
};

/** Marks an imported item with its type and the type's icon (M10). */
function typeItem(entry: KdbxEntry, type: ItemType): void {
  setEntryType(entry, type);
  entry.icon = TYPE_ICONS[type];
}

/** Proton Pass identity fields → this project's identity fields (others stay `content_*`). */
const IDENTITY_KEYS: Record<string, [string, boolean]> = {
  firstName: ['identity_firstName', false],
  middleName: ['identity_middleName', false],
  lastName: ['identity_lastName', false],
  organization: ['identity_company', false],
  email: ['identity_email', false],
  phoneNumber: ['identity_phone', false],
  streetAddress: ['identity_address1', false],
  floor: ['identity_address2', false],
  city: ['identity_city', false],
  stateOrProvince: ['identity_state', false],
  zipOrPostalCode: ['identity_postalCode', false],
  countryOrRegion: ['identity_country', false],
  birthdate: ['identity_birthDate', false],
  socialSecurityNumber: ['identity_ssn', true],
  passportNumber: ['identity_passportNumber', true],
  licenseNumber: ['identity_licenseNumber', true],
};

function readItem(
  builder: ImportBuilder,
  item: Json,
  entry: KdbxEntry,
  labels: ProtonPassLabels,
): void {
  const data = isObject(item.data) ? item.data : {};
  const metadata = isObject(data.metadata) ? data.metadata : {};
  const content = isObject(data.content) ? data.content : {};
  entry.fields.set('Title', text(metadata.name));
  entry.fields.set('Notes', text(metadata.note));
  if (item.pinned === true) builder.tag(entry, labels.favorite);
  const setPassword = (value: string) =>
    entry.fields.set('Password', kdbxweb.ProtectedValue.fromString(value));

  const type = text(data.type).toLowerCase();
  if (type === 'login') {
    entry.fields.set('UserName', text(content.itemUsername));
    setPassword(text(content.password));
    if (text(content.totpUri)) builder.totp(entry, text(content.totpUri));
    const email = text(content.itemEmail);
    if (email) {
      if (!fieldValue(entry, 'UserName')) entry.fields.set('UserName', email);
      else builder.attribute(entry, 'login_email', email);
    }
    builder.additionalUrls(entry, list(content.urls).map(text));
  } else if (type === 'creditcard') {
    typeItem(entry, 'card');
    const card: [string, string, boolean][] = [
      ['cardholderName', 'card_cardholderName', false],
      ['number', 'card_number', true],
      ['verificationNumber', 'card_code', true],
      ['pin', 'card_pin', true],
    ];
    for (const [key, name, protect] of card) {
      const value = text(content[key]);
      if (value) builder.attribute(entry, name, value, protect);
    }
    const expiry = text(content.expirationDate);
    const parsed = parseExpiry(expiry);
    if (parsed) {
      builder.attribute(entry, 'card_expMonth', parsed.month);
      builder.attribute(entry, 'card_expYear', parsed.year);
    } else if (expiry) builder.attribute(entry, 'card_expirationDate', expiry);
  } else if (type === 'wifi') {
    typeItem(entry, 'wifi');
    entry.fields.set('UserName', text(content.ssid));
    setPassword(text(content.password));
    builder.attribute(entry, 'wifi_security', text(content.security));
  } else if (type === 'identity') {
    typeItem(entry, 'identity');
    for (const [key, value] of Object.entries(content)) {
      if (key === 'fullName') continue;
      const known = Object.hasOwn(IDENTITY_KEYS, key) ? IDENTITY_KEYS[key] : undefined;
      if (Array.isArray(value)) {
        // extraPersonalDetails, extraAddressDetails, …: lists of extra fields.
        for (const raw of value) {
          if (!isObject(raw)) continue;
          const data = isObject(raw.data) ? raw.data : {};
          const content = text(data.content);
          if (content) {
            builder.attribute(entry, text(raw.fieldName), content, text(raw.type) === 'hidden');
          }
        }
      } else if (text(value)) {
        if (known) builder.attribute(entry, known[0], text(value), known[1]);
        else builder.attribute(entry, `content_${key}`, text(value));
      }
    }
    const fullName = text(content.fullName);
    if (fullName) {
      // Kept whole when there are no parts; next to the parts it may say more (a title).
      const parts =
        fieldValue(entry, 'identity_firstName') || fieldValue(entry, 'identity_lastName');
      builder.attribute(entry, parts ? 'content_fullName' : 'identity_firstName', fullName);
    }
  } else if (type === 'sshkey') {
    builder.attribute(entry, 'ssh_public_key', text(content.publicKey));
    builder.attribute(entry, 'ssh_private_key', text(content.privateKey), true);
  } else if (type === 'note') {
    typeItem(entry, 'note');
  } else if (type !== 'custom') {
    entry.fields.set(
      'Notes',
      `${labels.unknownType.replace('{type}', text(data.type))}\n\n${fieldValue(entry, 'Notes')}`,
    );
    for (const [key, value] of Object.entries(content)) {
      if (text(value)) builder.attribute(entry, `content_${key}`, text(value));
    }
  }

  for (const raw of list(data.extraFields)) {
    if (!isObject(raw)) continue;
    const fieldType = text(raw.type).toLowerCase();
    const fieldData = isObject(raw.data) ? raw.data : {};
    const value = fieldType === 'totp' ? text(fieldData.totpUri) : text(fieldData.content);
    builder.attribute(entry, text(raw.fieldName), value, fieldType === 'hidden');
  }
  if (item.state === 2) {
    entry.times.expires = true;
    entry.times.expiryTime = new Date();
  }
  const created = Number(item.createTime);
  const modified = Number(item.modifyTime);
  builder.times(
    entry,
    Number.isFinite(created) && created > 0 ? new Date(created * 1000) : null,
    Number.isFinite(modified) && modified > 0 ? new Date(modified * 1000) : null,
  );
}

function parseExport(input: Uint8Array): Json {
  let textData: string;
  if (input[0] === 0x50 && input[1] === 0x4b) {
    const files = unzip(input);
    const name = Object.keys(files).find((file) => /(^|\/)data\.json$/.test(file));
    if (!name) throw new ImportError('protonpass_missing_data');
    textData = new TextDecoder().decode(files[name]);
  } else {
    textData = new TextDecoder().decode(input);
  }
  let json: unknown;
  try {
    json = JSON.parse(textData);
  } catch {
    if (textData.startsWith('-----BEGIN PGP')) throw new ImportError('encrypted_not_supported');
    throw new ImportError('invalid_json');
  }
  if (!isObject(json)) throw new ImportError('protonpass_format');
  if (json.encrypted === true) throw new ImportError('encrypted_not_supported');
  return json;
}

/** ProtonPassReader::convert */
export function importProtonPass(
  input: Uint8Array,
  labels: ProtonPassLabels = DEFAULT_PROTONPASS_LABELS,
): Kdbx {
  const json = parseExport(input);
  if (!isObject(json.vaults)) throw new ImportError('protonpass_format');
  const builder = new ImportBuilder(labels.rootName);
  for (const vault of Object.values(json.vaults)) {
    if (!isObject(vault)) continue;
    const group = builder.group(builder.root, text(vault.name), text(vault.description));
    for (const raw of list(vault.items)) {
      if (isObject(raw)) readItem(builder, raw, builder.entry(group, {}), labels);
    }
  }
  return builder.db;
}
