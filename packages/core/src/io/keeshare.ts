/**
 * Group containers: KeePassXC's KeeShare export and import (PLAN.md M9,
 * docs/PARITY.md "공유 컨테이너").
 *
 * Ported from KeePassXC — src/keeshare/ShareExport.cpp (extractIntoDatabase),
 * src/keeshare/ShareImport.cpp (containerInto) and src/core/Merger.cpp (merge
 * in Synchronize mode). Copyright (C) KeePassXC Team, GPL-3.0-or-later.
 *
 * Export: the group becomes the root of a new KDBX 4 database protected by a
 * password. Entries keep their UUIDs and history; subgroups follow when
 * `keepGroups` is set (KeePassXC's default); custom icons follow; the
 * database is named after the group; every deleted object of the vault is
 * carried over; references that point outside the group are replaced by
 * their values. The recycle bin is never exported (KeePassXC would copy it
 * when the root is shared). Only unsigned `.kdbx` containers are written:
 * KeeShare signing certificates are not supported (PARITY "서명 인증서").
 *
 * Import: a `.kdbx`, or a `.kdbx.share` zip (its `container.share.kdbx`; the
 * signature file is ignored, as KeePassXC does), merged into a target group.
 * Entries and groups are matched by UUID anywhere in the vault; deletions of
 * both sides apply to items not modified after their deletion; the vault's
 * own custom data is left alone.
 */
import { unzipSync } from 'fflate';
import * as kdbxweb from 'kdbxweb';
import { isReference, referencedEntry, resolvePlaceholders } from '../placeholders/index';
import { fieldValue, truncateHistory } from '../vault/entry-data';
import { findGroup, isInRecycleBin, recycleBin, rootGroup } from '../vault/groups';
import {
  createVault,
  makeCredentials,
  openVault,
  saveVault,
  type Kdbx,
  type KdbxEntry,
  type KdbxGroup,
  type KdfSettings,
} from '../vault/kdbx';

/** The database inside a signed `.kdbx.share` container (KeeShare::containerFileName). */
export const CONTAINER_FILE_NAME = 'container.share.kdbx';
/** KeeShare's own group custom data (KeeShare::setReferenceTo); not exported. */
const KEESHARE_REFERENCE_KEY = 'KeeShare/Reference';
const STANDARD_ATTRIBUTES = ['Title', 'UserName', 'Password', 'URL', 'Notes'] as const;
const MAX_CONTAINER_BYTES = 64 * 1024 * 1024;
const KDBX_SIGNATURE = [0x03, 0xd9, 0xa2, 0x9a, 0x67, 0xfb, 0x4b, 0xb5];

function isKdbx(bytes: Uint8Array): boolean {
  return KDBX_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

export class ContainerError extends Error {
  constructor(readonly code: 'not_container' | 'too_large') {
    super(`container: ${code}`);
    this.name = 'ContainerError';
  }
}

// ------------------------------------------------------------------ cloning

function cloneCustomData(
  map: kdbxweb.KdbxCustomDataMap | undefined,
): kdbxweb.KdbxCustomDataMap | undefined {
  return map ? new Map([...map].map(([key, item]) => [key, { ...item }])) : undefined;
}

class Cloner {
  constructor(
    private readonly source: Kdbx,
    private readonly target: Kdbx,
  ) {}

  #icon(uuid: kdbxweb.KdbxUuid | undefined): kdbxweb.KdbxUuid | undefined {
    if (!uuid || uuid.empty) return undefined;
    const icon = this.source.meta.customIcons.get(uuid.id);
    if (icon && !this.target.meta.customIcons.has(uuid.id))
      this.target.meta.customIcons.set(uuid.id, { ...icon, data: icon.data.slice(0) });
    return uuid;
  }

  #binaries(entry: KdbxEntry): void {
    for (const [, value] of entry.binaries) {
      if (kdbxweb.KdbxBinaries.isKdbxBinaryWithHash(value)) {
        if (!this.target.binaries.getValueByHash(value.hash))
          this.target.binaries.addWithHash(value);
      }
    }
  }

  /** A copy that keeps the UUID (Entry::clone without CloneNewUuid). */
  entryState(source: KdbxEntry): KdbxEntry {
    const entry = new kdbxweb.KdbxEntry();
    entry.copyFrom(source);
    entry.customData = cloneCustomData(source.customData);
    entry.qualityCheck = source.qualityCheck;
    entry.previousParentGroup = source.previousParentGroup;
    entry.customIcon = this.#icon(source.customIcon);
    this.#binaries(entry);
    return entry;
  }

  /** Entry::clone(CloneIncludeHistory). */
  entry(source: KdbxEntry): KdbxEntry {
    const entry = this.entryState(source);
    entry.history = source.history.map((item) => this.entryState(item));
    return entry;
  }

  /** Group::clone(CloneNoFlags, CloneNoFlags): same UUID, no entries, no children. */
  group(source: KdbxGroup): KdbxGroup {
    const group = new kdbxweb.KdbxGroup();
    group.uuid = source.uuid;
    group.name = source.name;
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
    return group;
  }
}

function attach(entry: KdbxEntry, group: KdbxGroup): void {
  entry.parentGroup = group;
  group.entries.push(entry);
}

function attachGroup(group: KdbxGroup, parent: KdbxGroup): void {
  group.parentGroup = parent;
  parent.groups.push(group);
}

function detachEntry(entry: KdbxEntry): void {
  const group = entry.parentGroup;
  if (!group) return;
  const index = group.entries.indexOf(entry);
  if (index >= 0) group.entries.splice(index, 1);
  entry.parentGroup = undefined;
}

function detachGroup(group: KdbxGroup): void {
  const parent = group.parentGroup;
  if (!parent) return;
  const index = parent.groups.indexOf(group);
  if (index >= 0) parent.groups.splice(index, 1);
  group.parentGroup = undefined;
}

function* allEntries(group: KdbxGroup): Generator<KdbxEntry> {
  yield* group.entries;
  for (const child of group.groups) yield* allEntries(child);
}

function* allGroups(group: KdbxGroup): Generator<KdbxGroup> {
  for (const child of group.groups) {
    yield child;
    yield* allGroups(child);
  }
}

// ------------------------------------------------------------------- export

export interface ExportContainerOptions {
  password: string;
  /** Copy subgroups too (KeeShareSettings::Reference::keepGroups, default true). */
  keepGroups?: boolean;
  kdf?: KdfSettings;
}

/** Builds the container database for one group (ShareExport extractIntoDatabase). */
export function containerDatabase(
  source: Kdbx,
  groupId: string,
  options: ExportContainerOptions,
): Kdbx {
  const sourceRoot = findGroup(source, groupId);
  if (!sourceRoot || isInRecycleBin(source, sourceRoot)) throw new RangeError('group not found');
  const name = sourceRoot.name ?? '';
  const target = createVault({
    name,
    password: options.password,
    ...(options.kdf ? { kdf: options.kdf } : {}),
  });
  const cloner = new Cloner(source, target);
  const bin = recycleBin(source);

  const root = cloner.group(sourceRoot);
  root.customData?.delete(KEESHARE_REFERENCE_KEY);
  target.groups = [root];
  target.meta.recycleBinEnabled = false;
  target.meta.recycleBinUuid = undefined;
  target.meta.name = name;

  const cloneEntries = (from: KdbxGroup, to: KdbxGroup) => {
    for (const entry of from.entries) attach(cloner.entry(entry), to);
  };
  const cloneChildren = (from: KdbxGroup, to: KdbxGroup) => {
    for (const child of from.groups) {
      if (child === bin) continue;
      const copy = cloner.group(child);
      attachGroup(copy, to);
      cloneEntries(child, copy);
      cloneChildren(child, copy);
    }
  };
  cloneEntries(sourceRoot, root);
  if (options.keepGroups ?? true) cloneChildren(sourceRoot, root);

  // Push all deletions of the source database to the target.
  for (const deleted of source.deletedObjects) {
    const copy = new kdbxweb.KdbxDeletedObject();
    copy.uuid = deleted.uuid;
    copy.deletionTime = deleted.deletionTime;
    target.deletedObjects.push(copy);
  }

  // References that point outside the group become their values.
  for (const entry of allEntries(root)) {
    for (const attribute of STANDARD_ATTRIBUTES) {
      const value = fieldValue(entry, attribute);
      if (!isReference(value)) continue;
      if (referencedEntry(target, entry, value)) continue; // in scope
      const original = findSourceEntry(source, entry.uuid);
      if (!original) continue;
      const resolved = resolvePlaceholders(source, original, value);
      const current = entry.fields.get(attribute);
      entry.fields.set(
        attribute,
        current instanceof kdbxweb.ProtectedValue
          ? kdbxweb.ProtectedValue.fromString(resolved)
          : resolved,
      );
    }
  }
  return target;
}

function findSourceEntry(db: Kdbx, uuid: kdbxweb.KdbxUuid): KdbxEntry | undefined {
  for (const entry of allEntries(rootGroup(db))) if (entry.uuid.equals(uuid)) return entry;
  return undefined;
}

/** The container file for a group: a password-protected `.kdbx`. */
export async function exportGroupContainer(
  source: Kdbx,
  groupId: string,
  options: ExportContainerOptions,
): Promise<ArrayBuffer> {
  return saveVault(containerDatabase(source, groupId, options));
}

// ------------------------------------------------------------------- import

/** The KDBX bytes in a container file: the file itself or the zip's `container.share.kdbx`. */
export function containerBytes(file: Uint8Array): Uint8Array {
  if (file.byteLength > MAX_CONTAINER_BYTES) throw new ContainerError('too_large');
  if (isKdbx(file)) return file;
  if (file[0] === 0x50 && file[1] === 0x4b) {
    let inside: Record<string, Uint8Array>;
    try {
      inside = unzipSync(file, {
        filter: (info) =>
          info.name === CONTAINER_FILE_NAME && info.originalSize <= MAX_CONTAINER_BYTES,
      });
    } catch {
      throw new ContainerError('not_container');
    }
    const db = inside[CONTAINER_FILE_NAME];
    if (db && isKdbx(db)) return db;
  }
  throw new ContainerError('not_container');
}

/** Opens a container file with its password. */
export async function readContainer(file: Uint8Array, password: string): Promise<Kdbx> {
  const bytes = containerBytes(file);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return openVault(buffer as ArrayBuffer, makeCredentials(password));
}

export interface ContainerMergeSummary {
  added: number;
  updated: number;
  moved: number;
  deleted: number;
  groupsAdded: number;
  /** Ids of entries that changed (for sync). */
  entryIds: string[];
}

/** Seconds, as KDBX stores times (CompareItemIgnoreMilliseconds, Clock::serialized). */
function seconds(date: Date | undefined): number {
  return Math.floor((date?.getTime() ?? 0) / 1000);
}

function compareSeconds(a: Date | undefined, b: Date | undefined): number {
  return Math.sign(seconds(a) - seconds(b));
}

function sameState(a: KdbxEntry, b: KdbxEntry): boolean {
  if (seconds(a.times.lastModTime) !== seconds(b.times.lastModTime)) return false;
  if (a.fields.size !== b.fields.size) return false;
  for (const [name, value] of a.fields) {
    const other = b.fields.get(name);
    if (other === undefined) return false;
    const left = typeof value === 'string' ? value : value.getText();
    const right = typeof other === 'string' ? other : other.getText();
    if (left !== right) return false;
  }
  return true;
}

class ContainerMerger {
  readonly summary: ContainerMergeSummary = {
    added: 0,
    updated: 0,
    moved: 0,
    deleted: 0,
    groupsAdded: 0,
    entryIds: [],
  };
  readonly #cloner: Cloner;
  readonly #targetRoot: KdbxGroup;
  readonly #sourceBin: KdbxGroup | undefined;

  constructor(
    private readonly source: Kdbx,
    private readonly target: Kdbx,
  ) {
    this.#cloner = new Cloner(source, target);
    this.#targetRoot = rootGroup(target);
    this.#sourceBin = recycleBin(source);
  }

  #findEntry(uuid: kdbxweb.KdbxUuid): KdbxEntry | undefined {
    for (const entry of allEntries(this.#targetRoot)) if (entry.uuid.equals(uuid)) return entry;
    return undefined;
  }

  #findGroup(uuid: kdbxweb.KdbxUuid): KdbxGroup | undefined {
    if (this.#targetRoot.uuid.equals(uuid)) return this.#targetRoot;
    for (const group of allGroups(this.#targetRoot)) if (group.uuid.equals(uuid)) return group;
    return undefined;
  }

  #changed(entry: KdbxEntry): void {
    if (!this.summary.entryIds.includes(entry.uuid.id)) this.summary.entryIds.push(entry.uuid.id);
  }

  /** Merger::mergeGroup. */
  group(sourceGroup: KdbxGroup, targetGroup: KdbxGroup): void {
    for (const sourceEntry of sourceGroup.entries) {
      const targetEntry = this.#findEntry(sourceEntry.uuid);
      if (!targetEntry) {
        const copy = this.#cloner.entry(sourceEntry);
        attach(copy, targetGroup);
        this.summary.added++;
        this.#changed(copy);
        continue;
      }
      const locationChanged =
        (targetEntry.times.locationChanged?.getTime() ?? 0) <
        (sourceEntry.times.locationChanged?.getTime() ?? 0);
      if (locationChanged && targetEntry.parentGroup !== targetGroup) {
        detachEntry(targetEntry);
        attach(targetEntry, targetGroup);
        this.summary.moved++;
        this.#changed(targetEntry);
      }
      this.#entryConflict(sourceEntry, targetEntry);
    }

    for (const sourceChild of sourceGroup.groups) {
      if (sourceChild === this.#sourceBin) continue;
      let targetChild = this.#findGroup(sourceChild.uuid);
      if (!targetChild) {
        targetChild = this.#cloner.group(sourceChild);
        attachGroup(targetChild, targetGroup);
        targetChild.times.locationChanged = sourceChild.times.locationChanged;
        this.summary.groupsAdded++;
      } else {
        const locationChanged =
          (targetChild.times.locationChanged?.getTime() ?? 0) <
          (sourceChild.times.locationChanged?.getTime() ?? 0);
        if (
          locationChanged &&
          targetChild.parentGroup !== targetGroup &&
          targetChild !== this.#targetRoot &&
          !isAncestor(targetChild, targetGroup)
        ) {
          detachGroup(targetChild);
          attachGroup(targetChild, targetGroup);
          targetChild.times.locationChanged = sourceChild.times.locationChanged;
        }
        groupConflict(sourceChild, targetChild);
      }
      this.group(sourceChild, targetChild);
    }
  }

  /** Merger::resolveEntryConflict_MergeHistories. */
  #entryConflict(sourceEntry: KdbxEntry, targetEntry: KdbxEntry): void {
    const comparison = compareSeconds(targetEntry.times.lastModTime, sourceEntry.times.lastModTime);
    if (comparison < 0) {
      // The container's entry is newer: it goes on top, the local states into its history.
      const cloned = this.#cloner.entry(sourceEntry);
      this.#mergeHistory(targetEntry, cloned);
      const group = targetEntry.parentGroup!;
      const index = group.entries.indexOf(targetEntry);
      cloned.parentGroup = group;
      group.entries[index] = cloned;
      targetEntry.parentGroup = undefined;
      this.summary.updated++;
      this.#changed(cloned);
    } else if (this.#mergeHistory(sourceEntry, targetEntry)) {
      this.summary.updated++;
      this.#changed(targetEntry);
    }
  }

  /** Merger::mergeHistory: the union of both histories by modification second. */
  #mergeHistory(sourceEntry: KdbxEntry, targetEntry: KdbxEntry): boolean {
    const targetHistory = targetEntry.history;
    const comparison = compareSeconds(sourceEntry.times.lastModTime, targetEntry.times.lastModTime);
    const preferLocal = comparison < 0;
    const preferRemote = comparison > 0;

    const merged = new Map<number, KdbxEntry>();
    for (const item of targetHistory)
      merged.set(seconds(item.times.lastModTime), this.#cloner.entryState(item));
    for (const item of sourceEntry.history) {
      const time = seconds(item.times.lastModTime);
      if (preferRemote && merged.has(time)) merged.delete(time);
      if (!merged.has(time)) merged.set(time, this.#cloner.entryState(item));
    }
    const targetTime = seconds(targetEntry.times.lastModTime);
    const sourceTime = seconds(sourceEntry.times.lastModTime);
    if (targetTime < sourceTime) {
      if (preferLocal && merged.has(targetTime)) merged.delete(targetTime);
      if (!merged.has(targetTime)) merged.set(targetTime, this.#cloner.entryState(targetEntry));
    } else if (targetTime > sourceTime) {
      if (!merged.has(sourceTime)) merged.set(sourceTime, this.#cloner.entryState(sourceEntry));
    }

    const updated = [...merged.entries()].sort((a, b) => a[0] - b[0]).map(([, item]) => item);
    const maxItems = this.target.meta.historyMaxItems ?? 10;
    let changed = false;
    for (let i = 0; i < Math.max(maxItems, 0); i++) {
      const oldItem = targetHistory[targetHistory.length - 1 - i];
      const newItem = updated[updated.length - 1 - i];
      if (!oldItem && !newItem) continue;
      if (oldItem && newItem && sameState(oldItem, newItem)) continue;
      changed = true;
      break;
    }
    if (!changed) return false;
    for (const item of updated) item.uuid = targetEntry.uuid;
    targetEntry.history = updated;
    truncateHistory(this.target, targetEntry);
    return true;
  }

  /** Merger::mergeDeletions (Synchronize mode). */
  deletions(): void {
    const merged = new Map<string, kdbxweb.KdbxDeletedObject>();
    const kept: kdbxweb.KdbxDeletedObject[] = [];
    const entries: KdbxEntry[] = [];
    const groups: KdbxGroup[] = [];
    for (const object of [...this.target.deletedObjects, ...this.source.deletedObjects]) {
      if (!object.uuid) continue;
      const known = merged.get(object.uuid.id);
      if (!known) {
        merged.set(object.uuid.id, object);
        const entry = this.#findEntry(object.uuid);
        if (entry) {
          entries.push(entry);
          continue;
        }
        const group = this.#findGroup(object.uuid);
        if (group && group !== this.#targetRoot) {
          groups.push(group);
          continue;
        }
        kept.push(object);
        continue;
      }
      // Keep the earliest deletion time.
      if ((known.deletionTime?.getTime() ?? 0) > (object.deletionTime?.getTime() ?? 0))
        merged.set(object.uuid.id, object);
    }

    for (const entry of entries) {
      const object = merged.get(entry.uuid.id)!;
      if ((entry.times.lastModTime?.getTime() ?? 0) > (object.deletionTime?.getTime() ?? 0))
        continue;
      kept.push(object);
      detachEntry(entry);
      this.summary.deleted++;
      this.#changed(entry);
    }

    const pending = [...groups];
    for (let guard = 0; pending.length > 0 && guard < 10_000; guard++) {
      const group = pending.shift()!;
      if (group.groups.some((child) => pending.includes(child))) {
        pending.push(group);
        continue;
      }
      const object = merged.get(group.uuid.id)!;
      if ((group.times.lastModTime?.getTime() ?? 0) > (object.deletionTime?.getTime() ?? 0))
        continue;
      if (group.entries.length > 0 || group.groups.length > 0) continue;
      kept.push(object);
      detachGroup(group);
    }
    this.target.deletedObjects = kept;
  }

  /** Merger::mergeMetadata with setSkipDatabaseCustomData(true): custom icons only. */
  metadata(): void {
    for (const [id, icon] of this.source.meta.customIcons) {
      if (!this.target.meta.customIcons.has(id))
        this.target.meta.customIcons.set(id, { ...icon, data: icon.data.slice(0) });
    }
  }
}

function isAncestor(group: KdbxGroup, of: KdbxGroup): boolean {
  for (let node: KdbxGroup | undefined = of; node; node = node.parentGroup)
    if (node === group) return true;
  return false;
}

/** Merger::resolveGroupConflict: a newer container group wins name, notes, icon and expiry. */
function groupConflict(source: KdbxGroup, target: KdbxGroup): void {
  if (compareSeconds(target.times.lastModTime, source.times.lastModTime) >= 0) return;
  target.name = source.name;
  target.notes = source.notes;
  if (source.customIcon && !source.customIcon.empty) target.customIcon = source.customIcon;
  else {
    target.icon = source.icon;
    target.customIcon = undefined;
  }
  target.times.expires = source.times.expires;
  target.times.expiryTime = source.times.expiryTime;
  target.times.lastModTime = source.times.lastModTime;
}

/**
 * Merges a container into a group of the vault (ShareImport containerInto:
 * Merger(source root → target group), Synchronize mode, vault custom data
 * untouched). Custom icons the container uses are added to the vault.
 */
export function mergeContainer(
  target: Kdbx,
  targetGroupId: string,
  source: Kdbx,
): ContainerMergeSummary {
  const group = findGroup(target, targetGroupId);
  if (!group || isInRecycleBin(target, group)) throw new RangeError('group not found');
  const merger = new ContainerMerger(source, target);
  merger.metadata();
  merger.group(rootGroup(source), group);
  merger.deletions();
  return merger.summary;
}
