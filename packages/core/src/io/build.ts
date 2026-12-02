/**
 * Shared plumbing for importers: an in-memory database the importer fills
 * (like KeePassXC's readers return a Database), and copying it into the open
 * vault as a new group (ImportWizard "existing database").
 *
 * Imported entries get new UUIDs so a file imported twice, or a backup of the
 * same vault, never collides with entries already present; `{REF:…@I:…}`
 * references inside the imported data are rewritten to the new UUIDs.
 */
import * as kdbxweb from 'kdbxweb';
import { parseTotpSettings, totpAttributes } from '../totp/index';
import { fieldValue, isStandardField, normaliseTags, uuidHex } from '../vault/entry-data';
import { findGroup, isInRecycleBin, recycleBin, rootGroup } from '../vault/groups';
import type { Kdbx, KdbxEntry, KdbxGroup } from '../vault/kdbx';

export interface ImportSummary {
  groupId: string;
  entries: number;
  groups: number;
}

/** A throwaway database for an importer (never saved, so the key is irrelevant). */
export function newImportDatabase(rootName: string): Kdbx {
  const db = kdbxweb.Kdbx.create(
    new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString('')),
    rootName,
  );
  const root = db.getDefaultGroup();
  root.groups = [];
  db.meta.recycleBinUuid = undefined;
  return db;
}

export class ImportBuilder {
  readonly db: Kdbx;

  constructor(rootName: string) {
    this.db = newImportDatabase(rootName);
  }

  get root(): KdbxGroup {
    return rootGroup(this.db);
  }

  group(parent: KdbxGroup, name: string, notes = ''): KdbxGroup {
    const group = this.db.createGroup(parent, name);
    if (notes) group.notes = notes;
    return group;
  }

  /** Finds or creates `a/b/c` under the root (BitwardenReader createGroup). */
  groupByPath(path: string, separator = '/'): KdbxGroup {
    let current = this.root;
    for (const name of path.split(separator).filter(Boolean)) {
      current = current.groups.find((group) => group.name === name) ?? this.group(current, name);
    }
    return current;
  }

  entry(
    group: KdbxGroup,
    fields: { title?: string; userName?: string; password?: string; url?: string; notes?: string },
  ): KdbxEntry {
    const entry = this.db.createEntry(group);
    entry.fields.set('Title', fields.title ?? '');
    entry.fields.set('UserName', fields.userName ?? '');
    entry.fields.set('Password', kdbxweb.ProtectedValue.fromString(fields.password ?? ''));
    entry.fields.set('URL', fields.url ?? '');
    entry.fields.set('Notes', fields.notes ?? '');
    return entry;
  }

  /** Sets a custom attribute; an existing name gets a short random suffix (like KeePassXC). */
  attribute(entry: KdbxEntry, name: string, value: string, protect = false): string {
    let key = name.trim() || 'attribute';
    if (isStandardField(key) || entry.fields.has(key)) {
      key = `${key}_${kdbxweb.KdbxUuid.random()
        .id.replace(/[^A-Za-z0-9]/g, '')
        .slice(0, 5)}`;
    }
    entry.fields.set(key, protect ? kdbxweb.ProtectedValue.fromString(value) : value);
    return key;
  }

  /** Additional URLs as KP2A_URL_1, KP2A_URL_2, … (KeePassXC readers). */
  additionalUrls(entry: KdbxEntry, urls: string[]): void {
    let index = 1;
    for (const url of urls) {
      if (!url) continue;
      if (!fieldValue(entry, 'URL')) {
        entry.fields.set('URL', url);
        continue;
      }
      if (url === fieldValue(entry, 'URL')) continue;
      entry.fields.set(`KP2A_URL_${index++}`, url);
    }
  }

  tag(entry: KdbxEntry, ...tags: string[]): void {
    entry.tags = normaliseTags([...entry.tags, ...tags]);
  }

  /** Entry::setTotp(Totp::parseSettings(uri)); a bare secret becomes an otpauth URI first. */
  totp(entry: KdbxEntry, value: string): void {
    const raw = value.trim();
    if (!raw) return;
    const title = fieldValue(entry, 'Title');
    const user = fieldValue(entry, 'UserName');
    const uri = raw.toLowerCase().startsWith('otpauth://')
      ? raw
      : `otpauth://totp/${encodeURIComponent(title)}:${encodeURIComponent(user)}?secret=${encodeURIComponent(raw)}`;
    const settings = parseTotpSettings(uri);
    if (!settings || !settings.secret) {
      this.attribute(entry, 'otp_unparsed', raw, true);
      return;
    }
    const change = totpAttributes(settings, title, user);
    for (const name of change.remove) entry.fields.delete(name);
    for (const item of change.set) {
      entry.fields.set(
        item.name,
        item.protected ? kdbxweb.ProtectedValue.fromString(item.value) : item.value,
      );
    }
  }

  async attach(entry: KdbxEntry, name: string, data: Uint8Array): Promise<void> {
    let key = name || 'attachment';
    for (let n = 2; entry.binaries.has(key); n++) key = `${name} (${n})`;
    const buffer = data.buffer.slice(
      data.byteOffset,
      data.byteOffset + data.byteLength,
    ) as ArrayBuffer;
    entry.binaries.set(key, await this.db.createBinary(buffer));
  }

  times(entry: KdbxEntry | KdbxGroup, created?: Date | null, modified?: Date | null): void {
    if (created && !Number.isNaN(created.getTime())) entry.times.creationTime = created;
    if (modified && !Number.isNaN(modified.getTime())) {
      entry.times.lastModTime = modified;
      entry.times.lastAccessTime = modified;
    }
  }

  /** A history state with an older password (Bitwarden passwordHistory). */
  passwordHistory(entry: KdbxEntry, password: string, when: Date): void {
    const item = new kdbxweb.KdbxEntry();
    item.copyFrom(entry);
    item.fields.set('Password', kdbxweb.ProtectedValue.fromString(password));
    item.times.lastModTime = when;
    item.times.lastAccessTime = when;
    entry.history.push(item);
  }

  customIcon(png: Uint8Array): kdbxweb.KdbxUuid {
    const uuid = kdbxweb.KdbxUuid.random();
    this.db.meta.customIcons.set(uuid.id, {
      data: png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer,
      lastModified: new Date(),
    });
    return uuid;
  }
}

// ------------------------------------------------------------------ copying

function cloneCustomData(
  map: kdbxweb.KdbxCustomDataMap | undefined,
): kdbxweb.KdbxCustomDataMap | undefined {
  return map ? new Map([...map].map(([key, item]) => [key, { ...item }])) : undefined;
}

class Copier {
  readonly uuidMap = new Map<string, string>();
  readonly copied: KdbxEntry[] = [];
  entries = 0;
  groups = 0;

  constructor(
    private readonly target: Kdbx,
    private readonly source: Kdbx,
  ) {}

  #icon(uuid: kdbxweb.KdbxUuid | undefined): kdbxweb.KdbxUuid | undefined {
    if (!uuid || uuid.empty) return undefined;
    const icon = this.source.meta.customIcons.get(uuid.id);
    if (!icon) return undefined;
    if (!this.target.meta.customIcons.has(uuid.id)) {
      this.target.meta.customIcons.set(uuid.id, { ...icon, data: icon.data.slice(0) });
    }
    return uuid;
  }

  #binaries(entry: KdbxEntry): void {
    for (const [name, value] of entry.binaries) {
      if (kdbxweb.KdbxBinaries.isKdbxBinaryWithHash(value)) {
        if (!this.target.binaries.getValueByHash(value.hash))
          this.target.binaries.addWithHash(value);
      } else {
        entry.binaries.set(name, value);
      }
    }
  }

  entry(source: KdbxEntry, group: KdbxGroup): void {
    const entry = new kdbxweb.KdbxEntry();
    entry.copyFrom(source);
    entry.uuid = kdbxweb.KdbxUuid.random();
    entry.customData = cloneCustomData(source.customData);
    entry.qualityCheck = source.qualityCheck;
    entry.customIcon = this.#icon(source.customIcon);
    entry.history = source.history.map((item) => {
      const copy = new kdbxweb.KdbxEntry();
      copy.copyFrom(item);
      copy.uuid = entry.uuid;
      copy.customIcon = this.#icon(item.customIcon);
      this.#binaries(copy);
      return copy;
    });
    this.#binaries(entry);
    entry.parentGroup = group;
    group.entries.push(entry);
    this.uuidMap.set(uuidHex(source.uuid), uuidHex(entry.uuid));
    this.copied.push(entry);
    this.entries++;
  }

  group(source: KdbxGroup, parent: KdbxGroup): KdbxGroup {
    const group = this.target.createGroup(parent, source.name ?? '');
    group.notes = source.notes;
    group.icon = source.icon;
    group.customIcon = this.#icon(source.customIcon);
    group.tags = [...source.tags];
    group.times = source.times.clone();
    group.expanded = source.expanded;
    group.defaultAutoTypeSeq = source.defaultAutoTypeSeq;
    group.enableAutoType = source.enableAutoType;
    group.enableSearching = source.enableSearching;
    group.customData = cloneCustomData(source.customData);
    this.groups++;
    const sourceBin = recycleBin(this.source);
    for (const entry of source.entries) this.entry(entry, group);
    for (const child of source.groups) {
      if (child !== sourceBin) this.group(child, group);
    }
    return group;
  }

  /** Points `{REF:x@I:<old>}` at the copies. */
  remapReferences(): void {
    if (this.uuidMap.size === 0) return;
    const pattern = /(\{REF:[TUPANI]@I:)([0-9A-Fa-f]{32})(\})/g;
    const fix = (entry: KdbxEntry): void => {
      for (const [name, value] of entry.fields) {
        const text = typeof value === 'string' ? value : value.getText();
        if (!text.includes('{REF:')) continue;
        const next = text.replace(pattern, (all, head: string, hex: string, tail: string) =>
          this.uuidMap.has(hex.toUpperCase())
            ? `${head}${this.uuidMap.get(hex.toUpperCase())}${tail}`
            : all,
        );
        if (next !== text) {
          entry.fields.set(
            name,
            typeof value === 'string' ? next : kdbxweb.ProtectedValue.fromString(next),
          );
        }
      }
    };
    for (const entry of this.copied) {
      fix(entry);
      entry.history.forEach(fix);
    }
  }
}

/**
 * Copies the imported database into `targetGroupId` (the root when missing)
 * as one new group named after the import root; the source recycle bin is
 * left out. Returns the new group's id and counts.
 */
export function copyIntoVault(
  target: Kdbx,
  targetGroupId: string | null,
  source: Kdbx,
  rootName?: string,
): ImportSummary {
  const found = targetGroupId ? findGroup(target, targetGroupId) : undefined;
  const parent = found && !isInRecycleBin(target, found) ? found : rootGroup(target);
  const copier = new Copier(target, source);
  const sourceRoot = rootGroup(source);
  const group = copier.group(sourceRoot, parent);
  if (rootName !== undefined) group.name = rootName;
  group.times.update();
  copier.remapReferences();
  return { groupId: group.uuid.id, entries: copier.entries, groups: copier.groups - 1 };
}

/** Number of entries outside the recycle bin (for the import preview). */
export function countEntries(db: Kdbx): number {
  let count = 0;
  for (const entry of rootGroup(db).allEntries()) if (!isInRecycleBin(db, entry)) count++;
  return count;
}
