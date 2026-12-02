/**
 * 1Password 1PUX import, ported from KeePassXC src/format/OPUXReader.cpp
 * (Copyright (C) KeePassXC Team, GPL-2.0-or-later or GPL-3.0; this port is part
 * of a GPL-3.0-or-later work). A 1PUX file is a zip with `export.data`
 * (JSON) and attachments under `files/<documentId>__<fileName>`; `fflate`
 * (MIT) reads the zip.
 */
import { unzipSync } from 'fflate';
import * as kdbxweb from 'kdbxweb';
import { fieldValue } from '../vault/entry-data';
import { hasTotpFields } from '../totp/index';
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

async function readItem(
  builder: ImportBuilder,
  item: Json,
  entry: KdbxEntry,
  files: Record<string, Uint8Array>,
  labels: OnePuxLabels,
): Promise<void> {
  const overview = isObject(item.overview) ? item.overview : {};
  const details = isObject(item.details) ? item.details : {};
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
