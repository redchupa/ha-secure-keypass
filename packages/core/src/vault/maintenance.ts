/**
 * Vault maintenance: custom icons, ported from KeePassXC
 * src/gui/dbsettings/DatabaseSettingsWidgetMaintenance.cpp (Copyright (C)
 * KeePassXC Team, GPL-2.0-or-later or GPL-3.0; this port is part of a
 * GPL-3.0-or-later work).
 *
 * A removed icon is also recorded as a deleted object, so a sync merge with
 * an older copy does not bring it back (kdbxweb's own cleanup does the same).
 */
import * as kdbxweb from 'kdbxweb';
import { ICON_FOLDER, ICON_KEY, rootGroup } from './groups';
import type { Kdbx, KdbxEntry, KdbxGroup } from './kdbx';

export interface IconUsage {
  id: string;
  /** Entries and groups using the icon now (recycle bin included). */
  entries: number;
  groups: number;
  /** History items using it. */
  history: number;
}

function iconOf(item: KdbxEntry | KdbxGroup): string | null {
  return item.customIcon && !item.customIcon.empty ? item.customIcon.id : null;
}

/** Where each custom icon is used, in the vault's icon order. */
export function customIconUsage(db: Kdbx): IconUsage[] {
  const usage = new Map<string, IconUsage>();
  for (const id of db.meta.customIcons.keys()) {
    usage.set(id, { id, entries: 0, groups: 0, history: 0 });
  }
  for (const group of rootGroup(db).allGroups()) {
    const groupIcon = iconOf(group);
    if (groupIcon) {
      const record = usage.get(groupIcon);
      if (record) record.groups++;
    }
    for (const entry of group.entries) {
      const entryIcon = iconOf(entry);
      if (entryIcon) {
        const record = usage.get(entryIcon);
        if (record) record.entries++;
      }
      for (const item of entry.history) {
        const historyIcon = iconOf(item);
        if (historyIcon) {
          const record = usage.get(historyIcon);
          if (record) record.history++;
        }
      }
    }
  }
  return [...usage.values()];
}

function forget(db: Kdbx, id: string, now: Date): void {
  db.meta.customIcons.delete(id);
  db.addDeletedObject(new kdbxweb.KdbxUuid(id), now);
}

/** History items keep their icon number only; no time change (setUpdateTimeinfo(false)). */
function clearHistoryIcons(db: Kdbx, ids: Set<string>): void {
  for (const entry of rootGroup(db).allEntries()) {
    for (const item of entry.history) {
      const id = iconOf(item);
      if (id && ids.has(id)) {
        item.customIcon = undefined;
        item.icon = ICON_KEY;
      }
    }
  }
}

/**
 * removeCustomIcon: entries and groups using the icons go back to the
 * default icon (key, folder) with a new modification time; history items
 * lose the icon without one. Returns the entry ids that changed.
 */
export function removeCustomIcons(db: Kdbx, ids: Iterable<string>, now = new Date()): string[] {
  const remove = new Set([...ids].filter((id) => db.meta.customIcons.has(id)));
  if (remove.size === 0) return [];
  const changed: string[] = [];
  for (const group of rootGroup(db).allGroups()) {
    const groupIcon = iconOf(group);
    if (groupIcon && remove.has(groupIcon)) {
      group.customIcon = undefined;
      group.icon = ICON_FOLDER;
      group.times.update();
    }
    for (const entry of group.entries) {
      const entryIcon = iconOf(entry);
      if (entryIcon && remove.has(entryIcon)) {
        entry.customIcon = undefined;
        entry.icon = ICON_KEY;
        entry.times.update();
        changed.push(entry.uuid.id);
      }
    }
  }
  clearHistoryIcons(db, remove);
  for (const id of remove) forget(db, id, now);
  return changed;
}

/**
 * purgeUnusedCustomIcons: removes the icons no entry or group uses now.
 * Icons only history items use go too (those items lose them). Returns how
 * many icons were removed.
 */
export function purgeUnusedCustomIcons(db: Kdbx, now = new Date()): number {
  const unused = new Set(
    customIconUsage(db)
      .filter((usage) => usage.entries === 0 && usage.groups === 0)
      .map((usage) => usage.id),
  );
  if (unused.size === 0) return 0;
  clearHistoryIcons(db, unused);
  for (const id of unused) forget(db, id, now);
  return unused.size;
}
