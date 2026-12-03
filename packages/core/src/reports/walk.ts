/**
 * Walking a vault the way KeePassXC's reports do: groups root first, each
 * group's entries before its subgroups (Group::groupsRecursive(true),
 * Group::entriesRecursive), skipping the recycle bin.
 */
import { isInRecycleBin, rootGroup } from '../vault/groups';
import type { Kdbx, KdbxEntry, KdbxGroup } from '../vault/kdbx';

/** Groups outside the recycle bin, root first. */
export function* liveGroups(db: Kdbx): Generator<KdbxGroup> {
  for (const group of rootGroup(db).allGroups()) {
    if (!isInRecycleBin(db, group)) yield group;
  }
}

/** Entries outside the recycle bin, with their group. */
export function* liveEntries(db: Kdbx): Generator<[KdbxEntry, KdbxGroup]> {
  for (const group of liveGroups(db)) {
    for (const entry of group.entries) yield [entry, group];
  }
}

/** Group::hierarchy joined with "/": every name from the root down. */
export function hierarchy(group: KdbxGroup | undefined): string {
  const names: string[] = [];
  for (let current = group; current; current = current.parentGroup) {
    names.unshift(current.name ?? '');
  }
  return names.join('/');
}
