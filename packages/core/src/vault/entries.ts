/**
 * Entry list model for the panel table (PLAN.md §4.4): saved date, site name,
 * site address, account id and a masked password that is read only on demand,
 * plus the optional KeePassXC columns of M3 (group, notes, expiry, created,
 * modified, accessed, attachments, size, TOTP, colours).
 *
 * Summaries never carry the password. Entries in the recycle bin are listed
 * with `inRecycleBin` so the bin view can show them; every other view filters
 * them out.
 */
import { hasTotpFields } from '../totp/index';
import { entrySize, fieldValue, findAnyEntry, isEntryExpired } from './entry-data';
import {
  groupPath,
  isInRecycleBin,
  recycleBin,
  recycleEntry,
  rootGroup,
  searchingEnabled,
} from './groups';
import { isFavorite } from './favorites';
import type { ItemType } from './item-types';
import { entrySubtitle, entryType } from './item-values';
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
  accessed: number;
  hasPassword: boolean;
  groupId: string;
  /** '' for entries directly in the root. */
  groupName: string;
  /** Group names below the root, joined with "/". */
  groupPath: string;
  tags: string[];
  expires: boolean;
  expiryTime: number | null;
  expired: boolean;
  attachmentCount: number;
  size: number;
  hasTotp: boolean;
  icon: number;
  customIconId: string | null;
  fgColor: string;
  bgColor: string;
  inRecycleBin: boolean;
  /** Excluded from searches by its group (EnableSearching = false). */
  searchable: boolean;
  /** Item type (M10). */
  type: ItemType;
  /** What the list shows for a typed item in place of the username (card network and last digits, a name). */
  subtitle: string;
  /** `HASKP_FAVORITE` (M11). */
  favorite: boolean;
  /** `Times.UsageCount`: copies, fills and views counted (M11). */
  usageCount: number;
}

function summarize(
  db: Kdbx,
  entry: KdbxEntry,
  group: KdbxGroup,
  inBin: boolean,
  now: number,
): EntrySummary {
  const root = rootGroup(db);
  const type = entryType(entry);
  return {
    id: entry.uuid.id,
    title: fieldValue(entry, 'Title'),
    userName: fieldValue(entry, 'UserName'),
    url: fieldValue(entry, 'URL'),
    notes: fieldValue(entry, 'Notes'),
    created: entry.times.creationTime?.getTime() ?? 0,
    modified: entry.times.lastModTime?.getTime() ?? 0,
    accessed: entry.times.lastAccessTime?.getTime() ?? 0,
    hasPassword: fieldValue(entry, 'Password').length > 0,
    groupId: group.uuid.id,
    groupName: group === root ? '' : (group.name ?? ''),
    groupPath: groupPath(db, group).join('/'),
    tags: [...entry.tags],
    expires: Boolean(entry.times.expires),
    expiryTime: entry.times.expiryTime?.getTime() ?? null,
    expired: isEntryExpired(entry, now),
    attachmentCount: entry.binaries.size,
    size: entrySize(entry),
    hasTotp: hasTotpFields(entry.fields.keys()),
    icon: entry.icon ?? 0,
    customIconId: entry.customIcon && !entry.customIcon.empty ? entry.customIcon.id : null,
    fgColor: entry.fgColor ?? '',
    bgColor: entry.bgColor ?? '',
    inRecycleBin: inBin,
    searchable: searchingEnabled(group),
    type,
    subtitle: type === 'login' ? '' : entrySubtitle(entry, type),
    favorite: isFavorite(entry),
    usageCount: entry.times.usageCount ?? 0,
  };
}

/**
 * Every entry as plain data without the password, in file order. Recycle bin
 * entries are included (flagged) only when `includeRecycleBin` is set.
 */
export function summarizeEntries(
  db: Kdbx,
  options: { includeRecycleBin?: boolean; now?: number } = {},
): EntrySummary[] {
  const now = options.now ?? Date.now();
  const bin = recycleBin(db);
  const rows: EntrySummary[] = [];
  const walk = (group: KdbxGroup, inBin: boolean): void => {
    const here = inBin || group === bin;
    if (here && !options.includeRecycleBin) return;
    for (const entry of group.entries) rows.push(summarize(db, entry, group, here, now));
    group.groups.forEach((child) => walk(child, here));
  };
  db.groups.forEach((group) => walk(group, false));
  return rows;
}

/** An entry outside the recycle bin (what the extension and fill may use). */
export function findEntryById(db: Kdbx, id: string): KdbxEntry | undefined {
  const entry = findAnyEntry(db, id);
  return entry && !isInRecycleBin(db, entry) ? entry : undefined;
}

/** Plaintext password of one entry; only call inside the frame or the engine. */
export function entryPassword(db: Kdbx, id: string): string {
  const entry = findEntryById(db, id);
  return entry ? fieldText(entry, 'Password') : '';
}

export function entryField(db: Kdbx, id: string, field: 'UserName' | 'Password' | 'URL'): string {
  const entry = findAnyEntry(db, id);
  return entry ? fieldText(entry, field) : '';
}

export function createEntry(db: Kdbx, fields: EntryFields): string {
  return addEntry(db, fields).uuid.id;
}

export function updateEntry(db: Kdbx, id: string, fields: Partial<EntryFields>): boolean {
  const entry = findAnyEntry(db, id);
  if (!entry) return false;
  editEntry(entry, fields);
  return true;
}

/** Moves the entry to the recycle bin (permanent delete if it is disabled). */
export function deleteEntry(db: Kdbx, id: string): boolean {
  const entry = findEntryById(db, id);
  if (!entry) return false;
  recycleEntry(db, entry);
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
