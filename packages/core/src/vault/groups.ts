/**
 * Groups and the recycle bin (PLAN.md §6 M3, KeePassXC src/core/Group.cpp,
 * src/core/Database.cpp).
 *
 * - Groups nest freely; every group has a name, notes, an icon, an optional
 *   expiry and a "searching" setting that children inherit when unset.
 * - Deleting moves to the recycle bin when it is enabled (created on first
 *   use, like KeePassXC); deleting inside the bin, or with the bin disabled,
 *   is permanent and leaves a deleted-object record so merges drop the item
 *   on every device.
 * - Restoring returns an item to the group it was deleted from when that group
 *   still exists outside the bin (KDBX 4.1 `PreviousParentGroup`), otherwise
 *   to the root.
 */
import * as kdbxweb from 'kdbxweb';
import {
  applyGroupBrowserOptions,
  groupBrowserOptions,
  ownRestrictKey,
  setGroupRestrictKey,
  type GroupBrowserOptions,
} from './browser-options';
import type { Kdbx, KdbxEntry, KdbxGroup } from './kdbx';

/** KeePass standard icons used by default (src/core/Database.h, kdbxweb Icons). */
export const ICON_KEY = 0;
export const ICON_FOLDER = 48;
export const ICON_TRASH = 43;
export const STANDARD_ICON_COUNT = 69;

export interface GroupFields {
  name: string;
  notes: string;
  icon: number;
  customIconId: string | null;
  expires: boolean;
  expiryTime: number | null;
  /** `null` inherits the parent's setting (KDBX EnableSearching). */
  searching: boolean | null;
  /** KeePassXC browser integration options (M4); left as they are when missing. */
  browser?: GroupBrowserOptions;
  /**
   * The one browser (connected device id) that sees this group's entries,
   * '' to inherit the parent's (KeePassXC `BrowserRestrictKey`, M9).
   */
  restrictKey?: string;
}

export interface GroupNode extends GroupFields {
  id: string;
  parentId: string | null;
  /** Group names from the root's child down to this group (the root has []). */
  path: string[];
  isRoot: boolean;
  isRecycleBin: boolean;
  inRecycleBin: boolean;
  /** Entries directly in this group. */
  entryCount: number;
  children: GroupNode[];
}

export function rootGroup(db: Kdbx): KdbxGroup {
  return db.getDefaultGroup();
}

export function findGroup(db: Kdbx, id: string): KdbxGroup | undefined {
  return db.getGroup(id);
}

/** The recycle bin group if it exists and is enabled. */
export function recycleBin(db: Kdbx): KdbxGroup | undefined {
  if (db.meta.recycleBinEnabled === false) return undefined;
  const uuid = db.meta.recycleBinUuid;
  if (!uuid || uuid.empty) return undefined;
  return db.getGroup(uuid);
}

export function isRecycleBinEnabled(db: Kdbx): boolean {
  // KeePass treats a missing flag as enabled.
  return db.meta.recycleBinEnabled !== false;
}

export function isInRecycleBin(db: Kdbx, item: KdbxGroup | KdbxEntry | undefined): boolean {
  const bin = db.meta.recycleBinUuid;
  if (!bin || bin.empty) return false;
  let group = item instanceof kdbxweb.KdbxEntry ? item.parentGroup : item;
  for (; group; group = group.parentGroup) {
    if (group.uuid.equals(bin)) return true;
  }
  return false;
}

/** Group::resolveSearchingEnabled: the nearest explicit setting wins; default on. */
export function searchingEnabled(group: KdbxGroup | undefined): boolean {
  for (let current = group; current; current = current.parentGroup) {
    if (current.enableSearching === true) return true;
    if (current.enableSearching === false) return false;
  }
  return true;
}

export function groupPath(db: Kdbx, group: KdbxGroup | undefined): string[] {
  const names: string[] = [];
  const root = rootGroup(db);
  for (let current = group; current && current !== root; current = current.parentGroup) {
    names.unshift(current.name ?? '');
  }
  return names;
}

function fieldsOf(group: KdbxGroup): GroupFields {
  return {
    name: group.name ?? '',
    notes: group.notes ?? '',
    icon: group.icon ?? ICON_FOLDER,
    customIconId: group.customIcon && !group.customIcon.empty ? group.customIcon.id : null,
    expires: Boolean(group.times.expires),
    expiryTime: group.times.expiryTime?.getTime() ?? null,
    searching: typeof group.enableSearching === 'boolean' ? group.enableSearching : null,
    browser: groupBrowserOptions(group),
    restrictKey: ownRestrictKey(group),
  };
}

/** The whole tree, root first; children keep the file's order. */
export function groupTree(db: Kdbx): GroupNode {
  const binId = recycleBin(db)?.uuid.id;
  const build = (group: KdbxGroup, parent: GroupNode | null, inBin: boolean): GroupNode => {
    const isRecycleBin = group.uuid.id === binId;
    const node: GroupNode = {
      ...fieldsOf(group),
      id: group.uuid.id,
      parentId: parent?.id ?? null,
      path: parent ? [...parent.path, group.name ?? ''] : [],
      isRoot: parent === null,
      isRecycleBin,
      inRecycleBin: inBin || isRecycleBin,
      entryCount: group.entries.length,
      children: [],
    };
    node.children = group.groups.map((child) => build(child, node, node.inRecycleBin));
    return node;
  };
  return build(rootGroup(db), null, false);
}

/** Flat list (depth-first) of every group, for pickers. */
export function flattenGroups(node: GroupNode): GroupNode[] {
  return [node, ...node.children.flatMap(flattenGroups)];
}

function applyFields(group: KdbxGroup, fields: Partial<GroupFields>): void {
  if (fields.name !== undefined) group.name = fields.name;
  if (fields.notes !== undefined) group.notes = fields.notes;
  if (fields.icon !== undefined) group.icon = clampIcon(fields.icon);
  if (fields.customIconId !== undefined) {
    group.customIcon = fields.customIconId ? new kdbxweb.KdbxUuid(fields.customIconId) : undefined;
  }
  if (fields.expires !== undefined) group.times.expires = fields.expires;
  if (fields.expiryTime !== undefined) {
    group.times.expiryTime = fields.expiryTime === null ? undefined : new Date(fields.expiryTime);
  }
  if (fields.searching !== undefined) group.enableSearching = fields.searching;
  if (fields.browser) applyGroupBrowserOptions(group, fields.browser);
  if (fields.restrictKey !== undefined) setGroupRestrictKey(group, fields.restrictKey);
  group.times.update();
}

export function clampIcon(icon: number): number {
  return Number.isInteger(icon) && icon >= 0 && icon < STANDARD_ICON_COUNT ? icon : ICON_KEY;
}

/** Creates a group under `parentId` (the root when missing); returns its id. */
export function createGroup(
  db: Kdbx,
  parentId: string | null,
  fields: Partial<GroupFields>,
): string {
  const parent = (parentId && findGroup(db, parentId)) || rootGroup(db);
  if (isInRecycleBin(db, parent)) throw new Error('cannot create a group in the recycle bin');
  const group = db.createGroup(parent, fields.name ?? '');
  applyFields(group, fields);
  return group.uuid.id;
}

export function updateGroup(db: Kdbx, id: string, fields: Partial<GroupFields>): boolean {
  const group = findGroup(db, id);
  if (!group) return false;
  applyFields(group, fields);
  return true;
}

/** True when `candidate` is `group` or below it. */
function isSameOrDescendant(candidate: KdbxGroup | undefined, group: KdbxGroup): boolean {
  for (let current = candidate; current; current = current.parentGroup) {
    if (current === group) return true;
  }
  return false;
}

/** Can `groupId` move under `targetId`? Not the root, not into itself or below. */
export function canMoveGroup(db: Kdbx, groupId: string, targetId: string): boolean {
  const group = findGroup(db, groupId);
  const target = findGroup(db, targetId);
  if (!group || !target || group === rootGroup(db) || group === recycleBin(db)) return false;
  if (group.parentGroup === target) return false;
  return !isSameOrDescendant(target, group);
}

export function moveGroup(db: Kdbx, groupId: string, targetId: string): boolean {
  if (!canMoveGroup(db, groupId, targetId)) return false;
  const target = findGroup(db, targetId)!;
  if (target === recycleBin(db)) return deleteGroup(db, groupId);
  db.move(findGroup(db, groupId)!, target);
  return true;
}

/**
 * Moves an entry or group to the recycle bin, or deletes it permanently when
 * the bin is disabled or the item is already in it (Database::recycleEntry).
 */
function recycleOrDelete(db: Kdbx, item: KdbxEntry | KdbxGroup): 'recycled' | 'deleted' {
  if (isRecycleBinEnabled(db) && !isInRecycleBin(db, item)) {
    db.createRecycleBin();
    db.move(item, recycleBin(db));
    return 'recycled';
  }
  db.move(item, null);
  return 'deleted';
}

export function deleteGroup(db: Kdbx, groupId: string): boolean {
  const group = findGroup(db, groupId);
  if (!group || group === rootGroup(db) || group === recycleBin(db)) return false;
  recycleOrDelete(db, group);
  return true;
}

/** Deletes an entry (to the bin, or permanently from inside the bin). */
export function recycleEntry(db: Kdbx, entry: KdbxEntry): 'recycled' | 'deleted' {
  return recycleOrDelete(db, entry);
}

/** Permanently deletes everything in the recycle bin; returns the number of items. */
export function emptyRecycleBin(db: Kdbx): number {
  const bin = recycleBin(db);
  if (!bin) return 0;
  let count = 0;
  for (const entry of [...bin.entries]) {
    db.move(entry, null);
    count++;
  }
  for (const group of [...bin.groups]) {
    count += [...group.allEntries()].length + 1;
    db.move(group, null);
  }
  return count;
}

/** Where a recycled item goes back to: its previous group, else the root. */
function restoreTarget(db: Kdbx, item: KdbxEntry | KdbxGroup): KdbxGroup {
  const previous = item.previousParentGroup;
  const group = previous && !previous.empty ? db.getGroup(previous) : undefined;
  return group && !isInRecycleBin(db, group) ? group : rootGroup(db);
}

/** Moves an entry or group out of the recycle bin; returns false if it is not there. */
export function restoreFromRecycleBin(db: Kdbx, id: string): boolean {
  const bin = recycleBin(db);
  if (!bin) return false;
  const group = findGroup(db, id);
  if (group && group !== bin && isInRecycleBin(db, group)) {
    db.move(group, restoreTarget(db, group));
    return true;
  }
  for (const entry of bin.allEntries()) {
    if (entry.uuid.id === id) {
      db.move(entry, restoreTarget(db, entry));
      return true;
    }
  }
  return false;
}

/** Turning the bin off keeps its contents; turning it on creates it on first delete. */
export function setRecycleBinEnabled(db: Kdbx, enabled: boolean): void {
  db.meta.recycleBinEnabled = enabled;
  db.meta.recycleBinChanged = new Date();
}

/** Entries of one group, optionally including every group below it. */
export function entriesIn(group: KdbxGroup, recursive: boolean): KdbxEntry[] {
  if (!recursive) return [...group.entries];
  return [...group.allEntries()];
}
