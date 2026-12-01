/**
 * Entry list model for the panel table (PLAN.md §4.4): saved date, site name,
 * site address, account id and a masked password that is read only on demand.
 */
import type { Kdbx, KdbxEntry, KdbxGroup } from './kdbx';
import { addEntry, editEntry, fieldText, type EntryFields } from './kdbx';

export interface EntrySummary {
  id: string;
  title: string;
  userName: string;
  url: string;
  notes: string;
  /** `Times.CreationTime`, shown as "saved". */
  created: number;
  modified: number;
  hasPassword: boolean;
  groupName: string;
}

function inRecycleBin(db: Kdbx, group: KdbxGroup | undefined): boolean {
  const binId = db.meta.recycleBinUuid?.id;
  for (let current = group; current; current = current.parentGroup) {
    if (binId && current.uuid.id === binId) return true;
  }
  return false;
}

function visit(db: Kdbx, callback: (entry: KdbxEntry, group: KdbxGroup) => void): void {
  const walk = (group: KdbxGroup): void => {
    if (inRecycleBin(db, group)) return;
    for (const entry of group.entries) callback(entry, group);
    group.groups.forEach(walk);
  };
  db.groups.forEach(walk);
}

/** Every entry outside the recycle bin, as plain data without the password. */
export function summarizeEntries(db: Kdbx): EntrySummary[] {
  const rows: EntrySummary[] = [];
  const root = db.getDefaultGroup();
  visit(db, (entry, group) => {
    rows.push({
      id: entry.uuid.id,
      title: fieldText(entry, 'Title'),
      userName: fieldText(entry, 'UserName'),
      url: fieldText(entry, 'URL'),
      notes: fieldText(entry, 'Notes'),
      created: entry.times.creationTime?.getTime() ?? 0,
      modified: entry.times.lastModTime?.getTime() ?? 0,
      hasPassword: fieldText(entry, 'Password').length > 0,
      groupName: group === root ? '' : (group.name ?? ''),
    });
  });
  return rows;
}

export function findEntryById(db: Kdbx, id: string): KdbxEntry | undefined {
  let found: KdbxEntry | undefined;
  visit(db, (entry) => {
    if (!found && entry.uuid.id === id) found = entry;
  });
  return found;
}

/** Plaintext password of one entry; only call inside the frame or the engine. */
export function entryPassword(db: Kdbx, id: string): string {
  const entry = findEntryById(db, id);
  return entry ? fieldText(entry, 'Password') : '';
}

export function entryField(db: Kdbx, id: string, field: 'UserName' | 'Password' | 'URL'): string {
  const entry = findEntryById(db, id);
  return entry ? fieldText(entry, field) : '';
}

export function createEntry(db: Kdbx, fields: EntryFields): string {
  return addEntry(db, fields).uuid.id;
}

export function updateEntry(db: Kdbx, id: string, fields: Partial<EntryFields>): boolean {
  const entry = findEntryById(db, id);
  if (!entry) return false;
  editEntry(entry, fields);
  return true;
}

/** Moves the entry to the recycle bin (permanent delete if it is disabled). */
export function deleteEntry(db: Kdbx, id: string): boolean {
  const entry = findEntryById(db, id);
  if (!entry) return false;
  db.remove(entry);
  return true;
}

/** Only http(s) addresses become links (PLAN.md §4.4). */
export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}
