/**
 * Everything the entry editor reads and writes (PLAN.md §6 M3, KeePassXC
 * src/core/Entry.cpp, EntryAttributes.cpp, EntryAttachments.cpp).
 *
 * Standard fields, custom attributes with their protection flag, tags,
 * expiry, icon, colours, attachments, history (view, restore, delete),
 * clone and move. Every edit stores the previous state in the entry history
 * first, which is what KeePass clients do and what lets a merge keep both
 * sides. Fields this module does not edit (auto-type, custom data, override
 * URL, quality check) are left untouched so nothing written by another
 * client is lost.
 */
import * as kdbxweb from 'kdbxweb';
import {
  applyEntryBrowserOptions,
  entryBrowserOptions,
  type EntryBrowserOptions,
} from './browser-options';
import {
  findGroup,
  isInRecycleBin,
  isRecycleBinEnabled,
  recycleBin,
  recycleEntry,
  rootGroup,
  clampIcon,
  ICON_KEY,
} from './groups';
import { isExcludedFromReports, setExcludedFromReports } from '../reports/flags';
import { cardExpiryEnd, type ItemType } from './item-types';
import { entryType, setEntryType } from './item-values';
import { pushHistory, type Kdbx, type KdbxEntry, type KdbxGroup } from './kdbx';

export const STANDARD_FIELDS = ['Title', 'UserName', 'Password', 'URL', 'Notes'] as const;
export type StandardField = (typeof STANDARD_FIELDS)[number];

/** Default history limits (KeePassXC Metadata.cpp, KeePass 2). */
export const DEFAULT_HISTORY_MAX_ITEMS = 10;
export const DEFAULT_HISTORY_MAX_SIZE = 6 * 1024 * 1024;

export interface AttributeData {
  name: string;
  value: string;
  protected: boolean;
}

export interface AttachmentInfo {
  name: string;
  size: number;
}

/** The editable state of an entry, in plain values. */
export interface EntryEdit {
  title: string;
  userName: string;
  password: string;
  url: string;
  notes: string;
  tags: string[];
  expires: boolean;
  expiryTime: number | null;
  icon: number;
  customIconId: string | null;
  /** CSS hex colour (`#rrggbb`) or ''. */
  fgColor: string;
  bgColor: string;
  /** Custom attributes (standard field names are not allowed here). */
  attributes: AttributeData[];
  /** KeePassXC browser integration options (M4); left as they are when missing. */
  browser?: EntryBrowserOptions;
  /** "Exclude from database reports" (M6); left as it is when missing. */
  excludeFromReports?: boolean;
  /** Item type (M10, `HASKP_TYPE`); left as it is when missing. */
  type?: ItemType;
}

export interface EntryData extends EntryEdit {
  id: string;
  groupId: string;
  attachments: AttachmentInfo[];
  created: number;
  modified: number;
  accessed: number;
  locationChanged: number;
  usageCount: number;
  historyCount: number;
  inRecycleBin: boolean;
  /** UUID as 32 upper-case hex digits, as KeePassXC shows it. */
  uuidHex: string;
}

export interface AttachmentChanges {
  remove?: string[];
  add?: { name: string; data: ArrayBuffer }[];
}

/** Entry UUID as upper-case hex (references, `{UUID}`, KeePassXC display). */
export function uuidHex(uuid: kdbxweb.KdbxUuid): string {
  return Array.from(new Uint8Array(uuid.bytes), (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

export function fieldValue(entry: KdbxEntry, name: string): string {
  const value = entry.fields.get(name);
  if (value === undefined) return '';
  return typeof value === 'string' ? value : value.getText();
}

export function isStandardField(name: string): boolean {
  return (STANDARD_FIELDS as readonly string[]).includes(name);
}

/** Every entry in the file, including the recycle bin. */
export function findAnyEntry(db: Kdbx, id: string): KdbxEntry | undefined {
  for (const entry of rootGroup(db).allEntries()) {
    if (entry.uuid.id === id) return entry;
  }
  return undefined;
}

type BinaryLike = kdbxweb.KdbxBinary | kdbxweb.KdbxBinaryWithHash | { ref: string } | undefined;

export function binaryBytes(value: BinaryLike): Uint8Array {
  if (value === undefined) return new Uint8Array();
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (value instanceof kdbxweb.ProtectedValue) return value.getBinary();
  if ('value' in value) return binaryBytes(value.value);
  return new Uint8Array();
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** Approximate stored size of an entry without history (KeePassXC Entry::size). */
export function entrySize(entry: KdbxEntry): number {
  let size = 0;
  for (const [name, value] of entry.fields) {
    size += utf8Length(name) + utf8Length(typeof value === 'string' ? value : value.getText());
  }
  for (const [name, value] of entry.binaries) {
    size += utf8Length(name) + binaryBytes(value).length;
  }
  for (const tag of entry.tags) size += utf8Length(tag);
  for (const [key, item] of entry.customData ?? []) {
    size += utf8Length(key) + utf8Length(item.value ?? '');
  }
  return size;
}

export function attachmentsOf(entry: KdbxEntry): AttachmentInfo[] {
  return [...entry.binaries].map(([name, value]) => ({ name, size: binaryBytes(value).length }));
}

export function customAttributes(entry: KdbxEntry): AttributeData[] {
  const out: AttributeData[] = [];
  for (const [name, value] of entry.fields) {
    if (isStandardField(name)) continue;
    out.push({
      name,
      value: typeof value === 'string' ? value : value.getText(),
      protected: value instanceof kdbxweb.ProtectedValue,
    });
  }
  return out;
}

export function isEntryExpired(entry: KdbxEntry, now = Date.now(), days = 0): boolean {
  const expiry = entry.times.expiryTime?.getTime();
  return Boolean(entry.times.expires) && expiry !== undefined && expiry < now + days * 86_400_000;
}

function editOf(entry: KdbxEntry): EntryEdit {
  return {
    title: fieldValue(entry, 'Title'),
    userName: fieldValue(entry, 'UserName'),
    password: fieldValue(entry, 'Password'),
    url: fieldValue(entry, 'URL'),
    notes: fieldValue(entry, 'Notes'),
    tags: [...entry.tags],
    expires: Boolean(entry.times.expires),
    expiryTime: entry.times.expiryTime?.getTime() ?? null,
    icon: entry.icon ?? ICON_KEY,
    customIconId: entry.customIcon && !entry.customIcon.empty ? entry.customIcon.id : null,
    fgColor: entry.fgColor ?? '',
    bgColor: entry.bgColor ?? '',
    attributes: customAttributes(entry),
    browser: entryBrowserOptions(entry),
    excludeFromReports: isExcludedFromReports(entry),
    type: entryType(entry),
  };
}

function dataOf(db: Kdbx, entry: KdbxEntry): EntryData {
  return {
    ...editOf(entry),
    id: entry.uuid.id,
    groupId: entry.parentGroup?.uuid.id ?? rootGroup(db).uuid.id,
    attachments: attachmentsOf(entry),
    created: entry.times.creationTime?.getTime() ?? 0,
    modified: entry.times.lastModTime?.getTime() ?? 0,
    accessed: entry.times.lastAccessTime?.getTime() ?? 0,
    locationChanged: entry.times.locationChanged?.getTime() ?? 0,
    usageCount: entry.times.usageCount ?? 0,
    historyCount: entry.history.length,
    inRecycleBin: isInRecycleBin(db, entry),
    uuidHex: uuidHex(entry.uuid),
  };
}

/** Full plaintext view of one entry; only for the frame UI. */
export function readEntry(db: Kdbx, id: string): EntryData | null {
  const entry = findAnyEntry(db, id);
  return entry ? dataOf(db, entry) : null;
}

/** Trims tags, drops empty and duplicate ones (KeePassXC splits on `,` and `;`). */
export function normaliseTags(tags: Iterable<string>): string[] {
  const out: string[] = [];
  for (const raw of tags) {
    for (const part of raw.split(/[,;]/)) {
      const tag = part.trim();
      if (tag && !out.includes(tag)) out.push(tag);
    }
  }
  return out;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export function validateEdit(edit: Partial<EntryEdit>): string | null {
  const names = new Set<string>();
  for (const attribute of edit.attributes ?? []) {
    const name = attribute.name.trim();
    if (!name) return 'attribute_name_required';
    if (isStandardField(name)) return 'attribute_name_reserved';
    if (names.has(name)) return 'attribute_name_duplicate';
    names.add(name);
  }
  for (const color of [edit.fgColor, edit.bgColor]) {
    if (color && !HEX_COLOR.test(color)) return 'invalid_color';
  }
  return null;
}

function protectStandard(db: Kdbx, entry: KdbxEntry, name: StandardField): boolean {
  if (name === 'Password') return true;
  if (entry.fields.get(name) instanceof kdbxweb.ProtectedValue) return true;
  const protection = db.meta.memoryProtection;
  const flag = {
    Title: protection.title,
    UserName: protection.userName,
    URL: protection.url,
    Notes: protection.notes,
  }[name];
  return Boolean(flag);
}

function setField(entry: KdbxEntry, name: string, value: string, protect: boolean): void {
  entry.fields.set(name, protect ? kdbxweb.ProtectedValue.fromString(value) : value);
}

function applyEdit(db: Kdbx, entry: KdbxEntry, edit: Partial<EntryEdit>): void {
  const standard: Record<StandardField, string | undefined> = {
    Title: edit.title,
    UserName: edit.userName,
    Password: edit.password,
    URL: edit.url,
    Notes: edit.notes,
  };
  for (const name of STANDARD_FIELDS) {
    const value = standard[name];
    if (value !== undefined) setField(entry, name, value, protectStandard(db, entry, name));
  }
  if (edit.attributes) {
    const keep = new Set(edit.attributes.map((attribute) => attribute.name.trim()));
    for (const name of [...entry.fields.keys()]) {
      if (!isStandardField(name) && !keep.has(name)) entry.fields.delete(name);
    }
    for (const attribute of edit.attributes) {
      setField(entry, attribute.name.trim(), attribute.value, attribute.protected);
    }
  }
  if (edit.tags) entry.tags = normaliseTags(edit.tags);
  if (edit.expires !== undefined) entry.times.expires = edit.expires;
  if (edit.expiryTime !== undefined) {
    entry.times.expiryTime = edit.expiryTime === null ? undefined : new Date(edit.expiryTime);
  }
  if (edit.icon !== undefined) entry.icon = clampIcon(edit.icon);
  if (edit.customIconId !== undefined) {
    entry.customIcon = edit.customIconId ? new kdbxweb.KdbxUuid(edit.customIconId) : undefined;
  }
  if (edit.fgColor !== undefined) entry.fgColor = edit.fgColor || undefined;
  if (edit.bgColor !== undefined) entry.bgColor = edit.bgColor || undefined;
  if (edit.browser) applyEntryBrowserOptions(entry, edit.browser);
  if (edit.excludeFromReports !== undefined) {
    setExcludedFromReports(db, entry, edit.excludeFromReports);
  }
  if (edit.type !== undefined && edit.type !== entryType(entry)) setEntryType(entry, edit.type);
}

/**
 * A card is good through the end of its expiry month, so a card's expiry
 * month and year make the entry's expiry (M10): the expiry notice, the
 * reports and the Home Assistant expiry sensors then count cards too.
 * Returns the edit unchanged when the attributes hold no readable expiry.
 */
export function withCardExpiry(edit: EntryEdit): EntryEdit {
  const value = (name: string) =>
    edit.attributes.find((attribute) => attribute.name === name)?.value ?? '';
  const end = cardExpiryEnd(value('card_expMonth'), value('card_expYear'));
  return end === null ? edit : { ...edit, expires: true, expiryTime: end };
}

async function applyAttachments(
  db: Kdbx,
  entry: KdbxEntry,
  changes: AttachmentChanges | undefined,
): Promise<void> {
  for (const name of changes?.remove ?? []) entry.binaries.delete(name);
  for (const file of changes?.add ?? []) {
    entry.binaries.set(uniqueName(entry, file.name), await db.createBinary(file.data));
  }
}

/** `name`, or `name (2)`, `name (3)`, … if an attachment already uses it. */
function uniqueName(entry: KdbxEntry, name: string): string {
  const clean = name.replace(/[\\/]/g, '_').trim() || 'attachment';
  if (!entry.binaries.has(clean)) return clean;
  const dot = clean.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, ''];
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!entry.binaries.has(candidate)) return candidate;
  }
}

/** Removes the oldest history items beyond the vault limits (Entry::truncateHistory). */
export function truncateHistory(db: Kdbx, entry: KdbxEntry): void {
  const maxItems = db.meta.historyMaxItems ?? DEFAULT_HISTORY_MAX_ITEMS;
  if (maxItems >= 0 && entry.history.length > maxItems) {
    entry.removeHistory(0, entry.history.length - maxItems);
  }
  const maxSize = db.meta.historyMaxSize ?? DEFAULT_HISTORY_MAX_SIZE;
  if (maxSize < 0) return;
  // Count each attachment once, like KeePassXC (shared binaries are stored once).
  let total = 0;
  for (let index = entry.history.length - 1; index >= 0; index--) {
    total += entrySize(entry.history[index]!);
    if (total > maxSize) {
      entry.removeHistory(0, index + 1);
      return;
    }
  }
}

/** Creates an entry in `groupId` (the root when missing); returns its id. */
export async function createFullEntry(
  db: Kdbx,
  groupId: string | null,
  edit: EntryEdit,
  attachments?: AttachmentChanges,
): Promise<string> {
  const target = (groupId && findGroup(db, groupId)) || rootGroup(db);
  const group = isInRecycleBin(db, target) ? rootGroup(db) : target;
  const entry = db.createEntry(group);
  applyEdit(db, entry, edit);
  await applyAttachments(db, entry, attachments);
  entry.times.update();
  return entry.uuid.id;
}

/** Saves an edit; the previous state goes into the history first. */
export async function saveEntry(
  db: Kdbx,
  id: string,
  edit: Partial<EntryEdit>,
  attachments?: AttachmentChanges,
): Promise<boolean> {
  const entry = findAnyEntry(db, id);
  if (!entry) return false;
  pushHistory(entry);
  applyEdit(db, entry, edit);
  await applyAttachments(db, entry, attachments);
  entry.times.update();
  truncateHistory(db, entry);
  return true;
}

export function attachmentData(db: Kdbx, id: string, name: string): Uint8Array | null {
  const entry = findAnyEntry(db, id);
  const binary = entry?.binaries.get(name);
  return binary === undefined ? null : binaryBytes(binary);
}

// ------------------------------------------------------------------ history

export interface HistoryItem {
  index: number;
  modified: number;
  title: string;
  userName: string;
  url: string;
  hasPassword: boolean;
  attachmentCount: number;
  size: number;
}

/** History of an entry, newest first (index refers to the stored order). */
export function entryHistory(db: Kdbx, id: string): HistoryItem[] {
  const entry = findAnyEntry(db, id);
  if (!entry) return [];
  return entry.history
    .map((item, index) => ({
      index,
      modified: item.times.lastModTime?.getTime() ?? 0,
      title: fieldValue(item, 'Title'),
      userName: fieldValue(item, 'UserName'),
      url: fieldValue(item, 'URL'),
      hasPassword: fieldValue(item, 'Password').length > 0,
      attachmentCount: item.binaries.size,
      size: entrySize(item),
    }))
    .reverse();
}

/** One history state, read-only (for the history viewer). */
export function readHistoryItem(db: Kdbx, id: string, index: number): EntryData | null {
  const entry = findAnyEntry(db, id);
  const item = entry?.history[index];
  if (!entry || !item) return null;
  return {
    ...dataOf(db, entry),
    ...editOf(item),
    attachments: attachmentsOf(item),
    historyCount: 0,
  };
}

/** Makes an old state current again; the current state goes into history first. */
export function restoreHistoryItem(db: Kdbx, id: string, index: number): boolean {
  const entry = findAnyEntry(db, id);
  const item = entry?.history[index];
  if (!entry || !item) return false;
  pushHistory(entry);
  entry.icon = item.icon;
  entry.customIcon = item.customIcon;
  entry.fgColor = item.fgColor;
  entry.bgColor = item.bgColor;
  entry.overrideUrl = item.overrideUrl;
  entry.tags = [...item.tags];
  entry.fields = new Map(
    [...item.fields].map(([name, value]) => [
      name,
      value instanceof kdbxweb.ProtectedValue ? value.clone() : value,
    ]),
  );
  entry.binaries = new Map(
    [...item.binaries].map(([name, value]) => [
      name,
      value instanceof kdbxweb.ProtectedValue
        ? value.clone()
        : kdbxweb.KdbxBinaries.isKdbxBinaryWithHash(value)
          ? { hash: value.hash, value: value.value }
          : value,
    ]),
  );
  entry.autoType = JSON.parse(JSON.stringify(item.autoType)) as typeof entry.autoType;
  entry.times.expires = item.times.expires;
  entry.times.expiryTime = item.times.expiryTime;
  entry.times.update();
  truncateHistory(db, entry);
  return true;
}

export function deleteHistoryItem(db: Kdbx, id: string, index: number): boolean {
  const entry = findAnyEntry(db, id);
  if (!entry || index < 0 || index >= entry.history.length) return false;
  entry.removeHistory(index, 1);
  return true;
}

export function clearHistory(db: Kdbx, id: string): boolean {
  const entry = findAnyEntry(db, id);
  if (!entry) return false;
  entry.removeHistory(0, entry.history.length);
  return true;
}

// -------------------------------------------------------------- clone, move

export interface CloneOptions {
  /** Appended title, e.g. " - Clone"; empty keeps the title. */
  titleSuffix: string;
  /** Replace username and password with references to the original. */
  references: boolean;
  includeHistory: boolean;
}

export function referenceTo(entry: KdbxEntry, field: 'T' | 'U' | 'P' | 'A' | 'N'): string {
  return `{REF:${field}@I:${uuidHex(entry.uuid)}}`;
}

/** Entry::clone with the CloneDialog choices; returns the new entry id. */
export function cloneEntry(db: Kdbx, id: string, options: CloneOptions): string | null {
  const source = findAnyEntry(db, id);
  if (!source) return null;
  const group = source.parentGroup ?? rootGroup(db);
  const copy = db.createEntry(group);
  const uuid = copy.uuid;
  copy.copyFrom(source);
  copy.uuid = uuid;
  copy.customData = source.customData
    ? new Map([...source.customData].map(([key, item]) => [key, { ...item }]))
    : undefined;
  copy.qualityCheck = source.qualityCheck;
  if (options.references) {
    const userName = source.fields.get('UserName');
    const password = source.fields.get('Password');
    setField(
      copy,
      'UserName',
      referenceTo(source, 'U'),
      userName instanceof kdbxweb.ProtectedValue,
    );
    setField(
      copy,
      'Password',
      referenceTo(source, 'P'),
      password instanceof kdbxweb.ProtectedValue,
    );
  }
  if (options.includeHistory) {
    copy.history = source.history.map((item) => {
      const clone = new kdbxweb.KdbxEntry();
      clone.copyFrom(item);
      clone.uuid = uuid;
      return clone;
    });
  }
  const now = new Date();
  copy.times.creationTime = now;
  copy.times.lastModTime = now;
  copy.times.lastAccessTime = now;
  copy.times.locationChanged = now;
  if (options.titleSuffix) {
    copy.fields.set('Title', `${fieldValue(source, 'Title')}${options.titleSuffix}`);
  }
  return copy.uuid.id;
}

/** Moves entries to a group; moving into the recycle bin deletes them. */
export function moveEntries(db: Kdbx, ids: string[], groupId: string): number {
  const target = findGroup(db, groupId);
  if (!target) return 0;
  const toBin = target === recycleBin(db);
  let moved = 0;
  for (const id of ids) {
    const entry = findAnyEntry(db, id);
    if (!entry || entry.parentGroup === target) continue;
    if (toBin) recycleEntry(db, entry);
    else db.move(entry, target);
    moved++;
  }
  return moved;
}

/** Deletes entries (recycle bin first, permanent inside it or when disabled). */
export function deleteEntries(db: Kdbx, ids: string[]): { recycled: number; deleted: number } {
  const result = { recycled: 0, deleted: 0 };
  for (const id of ids) {
    const entry = findAnyEntry(db, id);
    if (!entry) continue;
    result[recycleEntry(db, entry)]++;
  }
  return result;
}

/** Would deleting this entry be permanent? (For the confirmation text.) */
export function deletesPermanently(db: Kdbx, id: string): boolean {
  const entry = findAnyEntry(db, id);
  return !isRecycleBinEnabled(db) || (entry !== undefined && isInRecycleBin(db, entry));
}

// ----------------------------------------------------------- suggestions

/** Usernames used more than once, most used first (Database::commonUsernames). */
export function commonUserNames(db: Kdbx, limit = 10): string[] {
  const counts = new Map<string, number>();
  for (const entry of rootGroup(db).allEntries()) {
    if (isInRecycleBin(db, entry)) continue;
    const name = fieldValue(entry, 'UserName');
    if (!name || name.startsWith('{REF:')) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts]
    .filter(([, count]) => count > 1)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name]) => name);
}

/** Every tag in use outside the recycle bin, sorted. */
export function allTags(db: Kdbx): string[] {
  const tags = new Set<string>();
  for (const entry of rootGroup(db).allEntries()) {
    if (!isInRecycleBin(db, entry)) entry.tags.forEach((tag) => tags.add(tag));
  }
  return [...tags].sort((a, b) => a.localeCompare(b));
}

/** Renames a tag on every entry (KeePassXC tag view); history is kept. */
export function renameTag(db: Kdbx, from: string, to: string): number {
  const target = to.trim();
  let changed = 0;
  for (const entry of rootGroup(db).allEntries()) {
    if (!entry.tags.includes(from)) continue;
    pushHistory(entry);
    entry.tags = normaliseTags(entry.tags.map((tag) => (tag === from ? target : tag)));
    entry.times.update();
    truncateHistory(db, entry);
    changed++;
  }
  return changed;
}

export function groupOfEntry(db: Kdbx, id: string): KdbxGroup | undefined {
  return findAnyEntry(db, id)?.parentGroup;
}
