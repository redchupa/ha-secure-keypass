/**
 * Proton Pass JSON import, ported from KeePassXC src/format/ProtonPassReader.cpp
 * (Copyright (C) KeePassXC Team, GPL-2.0-or-later or GPL-3.0; this port is part
 * of a GPL-3.0-or-later work). Accepts the unencrypted `data.json` or the zip
 * Proton Pass writes around it (`Proton Pass/data.json`). PGP-encrypted
 * exports are refused, as in KeePassXC.
 */
import * as kdbxweb from 'kdbxweb';
import { fieldValue } from '../vault/entry-data';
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
    entry.fields.set('UserName', text(content.number));
    setPassword(text(content.verificationNumber));
    for (const key of ['cardholderName', 'pin', 'expirationDate']) {
      const value = text(content[key]);
      if (value) builder.attribute(entry, `card_${key}`, value, key === 'pin');
    }
  } else if (type === 'wifi') {
    entry.fields.set('UserName', text(content.ssid));
    setPassword(text(content.password));
    builder.attribute(entry, 'wifi_security', text(content.security));
  } else if (type === 'sshkey') {
    builder.attribute(entry, 'ssh_public_key', text(content.publicKey));
    builder.attribute(entry, 'ssh_private_key', text(content.privateKey), true);
  } else if (type !== 'custom' && type !== 'note') {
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
