/**
 * Passkeys inside vault entries, stored exactly as KeePassXC stores them so
 * the same file works there: `KPEX_PASSKEY_*` attributes (credential id,
 * private key and user handle protected), the "Passkey" tag, and on new
 * entries the title "<RP name> (Passkey)" with the key icon KeePassXC uses.
 * StrongBox's `KPEX_PASSKEY_GENERATED_USER_ID` and `KPXC_PASSKEY_USERNAME`
 * are read first when present, as KeePassXC does.
 *
 * Port of parts of KeePassXC src/browser/BrowserService.cpp,
 * src/browser/PasskeyUtils.cpp and src/core/EntryAttributes.cpp,
 * Copyright (C) KeePassXC Team, GPL-3.0-or-later.
 */
import * as kdbxweb from 'kdbxweb';
import { liveEntries } from '../reports/walk';
import { OPTION_HIDE_ENTRY, resolvedFlag } from '../vault/browser-options';
import { truncateHistory } from '../vault/entry-data';
import { findGroup, isInRecycleBin } from '../vault/groups';
import { fieldText, pushHistory, type Kdbx, type KdbxEntry, type KdbxGroup } from '../vault/kdbx';
import { canonicalId } from './bytes';

/** Every passkey attribute starts with this (EntryAttributes::isPasskeyAttribute). */
export const KPEX_PASSKEY_PREFIX = 'KPEX_PASSKEY';
export const KPEX_PASSKEY_USERNAME = 'KPEX_PASSKEY_USERNAME';
export const KPEX_PASSKEY_CREDENTIAL_ID = 'KPEX_PASSKEY_CREDENTIAL_ID';
export const KPEX_PASSKEY_PRIVATE_KEY_PEM = 'KPEX_PASSKEY_PRIVATE_KEY_PEM';
export const KPEX_PASSKEY_RELYING_PARTY = 'KPEX_PASSKEY_RELYING_PARTY';
export const KPEX_PASSKEY_USER_HANDLE = 'KPEX_PASSKEY_USER_HANDLE';
export const KPEX_PASSKEY_FLAG_BE = 'KPEX_PASSKEY_FLAG_BE';
export const KPEX_PASSKEY_FLAG_BS = 'KPEX_PASSKEY_FLAG_BS';
/** StrongBox: the credential id under another name. */
export const KPEX_PASSKEY_GENERATED_USER_ID = 'KPEX_PASSKEY_GENERATED_USER_ID';
/** StrongBox: the user name under another name. */
export const KPXC_PASSKEY_USERNAME = 'KPXC_PASSKEY_USERNAME';

/** Tag KeePassXC adds to entries with a passkey (untranslated, so both apps agree). */
export const PASSKEY_TAG = 'Passkey';
/** KeePassXC KEEPASSXCBROWSER_PASSKEY_ICON. */
export const PASSKEY_ICON = 13;
/** KeePassXC's group for imported `.passkey` files (PasskeyImporter). */
export const IMPORTED_PASSKEYS_GROUP = 'Imported Passkeys';

/** A passkey as stored in an entry. */
export interface StoredPasskey {
  rpId: string;
  username: string;
  /** base64url, as the relying party sees it. */
  credentialId: string;
  /** base64url user.id from registration; empty when unknown. */
  userHandle: string;
  privateKeyPem: string;
  /** Backup eligible (BE) and backup state (BS) flags; KeePassXC writes both as "1". */
  backupEligible: boolean;
  backupState: boolean;
}

/**
 * True for attributes that belong to a passkey: every `KPEX_PASSKEY*` one
 * (EntryAttributes::isPasskeyAttribute) and StrongBox's user name.
 */
export function isPasskeyAttribute(name: string): boolean {
  return name.startsWith(KPEX_PASSKEY_PREFIX) || name === KPXC_PASSKEY_USERNAME;
}

/** Entry::hasPasskey: any `KPEX_PASSKEY*` attribute. */
export function hasPasskey(entry: KdbxEntry): boolean {
  for (const name of entry.fields.keys()) if (name.startsWith(KPEX_PASSKEY_PREFIX)) return true;
  return false;
}

/**
 * Reads attributes by name: their text, or undefined when absent. An entry
 * and the entry editor's unsaved rows read the same way.
 */
export type AttributeLookup = (name: string) => string | undefined;

function entryLookup(entry: KdbxEntry): AttributeLookup {
  return (name) => (entry.fields.has(name) ? fieldText(entry, name) : undefined);
}

function readFlag(get: AttributeLookup, name: string): boolean {
  const value = get(name);
  return value === undefined || value === '1' || value === 'true';
}

/** PasskeyUtils::getCredentialIdFromEntry over any attributes. */
export function credentialIdOf(get: AttributeLookup): string {
  return get(KPEX_PASSKEY_GENERATED_USER_ID) ?? get(KPEX_PASSKEY_CREDENTIAL_ID) ?? '';
}

/** PasskeyUtils::getUsernameFromEntry over any attributes. */
export function passkeyUsernameOf(get: AttributeLookup): string {
  return get(KPXC_PASSKEY_USERNAME) ?? get(KPEX_PASSKEY_USERNAME) ?? '';
}

/** PasskeyUtils::getCredentialIdFromEntry. */
export function passkeyCredentialId(entry: KdbxEntry): string {
  return credentialIdOf(entryLookup(entry));
}

/** PasskeyUtils::getUsernameFromEntry. */
export function passkeyUsername(entry: KdbxEntry): string {
  return passkeyUsernameOf(entryLookup(entry));
}

/**
 * The passkey in a set of attributes, or null when there is none that could
 * sign (no credential id, private key or relying party). Missing BE and BS
 * flags read as set, as in KeePassXC (DEFAULT_BE_FLAG, DEFAULT_BS_FLAG).
 */
export function passkeyFromAttributes(get: AttributeLookup): StoredPasskey | null {
  const credentialId = credentialIdOf(get);
  const privateKeyPem = get(KPEX_PASSKEY_PRIVATE_KEY_PEM) ?? '';
  const rpId = get(KPEX_PASSKEY_RELYING_PARTY) ?? '';
  if (!credentialId || !privateKeyPem || !rpId) return null;
  return {
    rpId,
    username: passkeyUsernameOf(get),
    credentialId,
    userHandle: get(KPEX_PASSKEY_USER_HANDLE) ?? '',
    privateKeyPem,
    backupEligible: readFlag(get, KPEX_PASSKEY_FLAG_BE),
    backupState: readFlag(get, KPEX_PASSKEY_FLAG_BS),
  };
}

/** The entry's passkey, or null when it has none that could sign. */
export function readPasskey(entry: KdbxEntry): StoredPasskey | null {
  return passkeyFromAttributes(entryLookup(entry));
}

/** One attribute as the entry editor keeps it. */
export interface PasskeyAttribute {
  name: string;
  value: string;
  protected: boolean;
}

/**
 * The attributes BrowserService::addPasskeyToEntry writes: the credential
 * id, private key and user handle protected, both flags written out.
 */
export function passkeyAttributes(passkey: StoredPasskey): PasskeyAttribute[] {
  return [
    { name: KPEX_PASSKEY_USERNAME, value: passkey.username, protected: false },
    { name: KPEX_PASSKEY_CREDENTIAL_ID, value: passkey.credentialId, protected: true },
    { name: KPEX_PASSKEY_PRIVATE_KEY_PEM, value: passkey.privateKeyPem, protected: true },
    { name: KPEX_PASSKEY_RELYING_PARTY, value: passkey.rpId, protected: false },
    { name: KPEX_PASSKEY_USER_HANDLE, value: passkey.userHandle, protected: true },
    { name: KPEX_PASSKEY_FLAG_BE, value: passkey.backupEligible ? '1' : '0', protected: false },
    { name: KPEX_PASSKEY_FLAG_BS, value: passkey.backupState ? '1' : '0', protected: false },
  ];
}

function clearPasskeyFields(entry: KdbxEntry): void {
  for (const name of [...entry.fields.keys()]) {
    if (isPasskeyAttribute(name)) entry.fields.delete(name);
  }
}

/**
 * BrowserService::addPasskeyToEntry without the dialog. The StrongBox names
 * go too, so a stale copy of an old credential id can never win over the new one.
 */
function writePasskeyFields(entry: KdbxEntry, passkey: StoredPasskey): void {
  clearPasskeyFields(entry);
  for (const attribute of passkeyAttributes(passkey)) {
    entry.fields.set(
      attribute.name,
      attribute.protected ? kdbxweb.ProtectedValue.fromString(attribute.value) : attribute.value,
    );
  }
  if (!entry.tags.includes(PASSKEY_TAG)) entry.tags = [...entry.tags, PASSKEY_TAG];
  entry.times.update();
}

/** Puts a passkey on an existing entry, keeping the previous state in its history. */
export function setEntryPasskey(db: Kdbx, entry: KdbxEntry, passkey: StoredPasskey): void {
  pushHistory(entry);
  writePasskeyFields(entry, passkey);
  truncateHistory(db, entry);
}

/** Entry::removePasskey: the attributes and the tag, with a history item. */
export function removeEntryPasskey(db: Kdbx, entry: KdbxEntry): boolean {
  if (![...entry.fields.keys()].some(isPasskeyAttribute)) return false;
  pushHistory(entry);
  clearPasskeyFields(entry);
  entry.tags = entry.tags.filter((tag) => tag !== PASSKEY_TAG);
  entry.times.update();
  truncateHistory(db, entry);
  return true;
}

export interface NewPasskeyEntry {
  /** The page's origin (KeePassXC stores the origin as the entry URL). */
  url: string;
  /** The relying party's display name; the RP ID when the page gave none. */
  rpName: string;
  passkey: StoredPasskey;
}

/** BrowserService::addPasskeyToGroup; returns the new entry's id. */
export function addPasskeyEntry(db: Kdbx, group: KdbxGroup, fields: NewPasskeyEntry): string {
  const entry = db.createEntry(group);
  entry.fields.set('Title', `${fields.rpName || fields.passkey.rpId} (Passkey)`);
  entry.fields.set('UserName', fields.passkey.username);
  entry.fields.set('URL', fields.url);
  entry.icon = PASSKEY_ICON;
  writePasskeyFields(entry, fields.passkey);
  return entry.uuid.id;
}

/** KeePassXC's "Imported Passkeys" group under the root, created on first use. */
export function importedPasskeysGroup(db: Kdbx): KdbxGroup {
  const root = db.getDefaultGroup();
  return (
    root.groups.find((group) => group.name === IMPORTED_PASSKEYS_GROUP) ??
    db.createGroup(root, IMPORTED_PASSKEYS_GROUP)
  );
}

/** A live group by id, or `fallback` when the id is empty, unknown or in the recycle bin. */
export function groupOrDefault(
  db: Kdbx,
  id: string | null | undefined,
  fallback: () => KdbxGroup,
): KdbxGroup {
  const group = id ? findGroup(db, id) : undefined;
  return group && !isInRecycleBin(db, group) ? group : fallback();
}

/** A passkey the user can pick (no secrets). */
export interface PasskeyCandidate {
  entryId: string;
  title: string;
  username: string;
  groupName: string;
}

interface Found {
  entry: KdbxEntry;
  group: KdbxGroup;
  passkey: StoredPasskey;
}

/**
 * Live, visible entries with a passkey for `rpId`
 * (BrowserService::searchEntries with passkeys: the relying party must match
 * exactly; recycle bin and hidden entries are left out).
 */
function passkeysFor(db: Kdbx, rpId: string): Found[] {
  const out: Found[] = [];
  for (const [entry, group] of liveEntries(db)) {
    if (resolvedFlag(entry, group, OPTION_HIDE_ENTRY)) continue;
    if (fieldText(entry, KPEX_PASSKEY_RELYING_PARTY) !== rpId) continue;
    const passkey = readPasskey(entry);
    if (passkey) out.push({ entry, group, passkey });
  }
  return out;
}

function candidate(found: Found): PasskeyCandidate {
  return {
    entryId: found.entry.uuid.id,
    title: fieldText(found.entry, 'Title'),
    username: found.passkey.username,
    groupName: found.group.name ?? '',
  };
}

/**
 * Passkeys that may answer a sign-in (BrowserService::getPasskeyAllowedEntries):
 * with an allow list, those whose credential id is on it; without one (a
 * discoverable sign-in), those that have a user handle attribute.
 */
export function findPasskeys(
  db: Kdbx,
  rpId: string,
  allowCredentials?: readonly string[],
): PasskeyCandidate[] {
  const allowed = allowCredentials?.map(canonicalId);
  return passkeysFor(db, rpId)
    .filter(({ entry, passkey }) =>
      allowed
        ? allowed.includes(canonicalId(passkey.credentialId))
        : entry.fields.has(KPEX_PASSKEY_USER_HANDLE),
    )
    .map(candidate);
}

/** BrowserService::isPasskeyCredentialExcluded. */
export function isPasskeyExcluded(
  db: Kdbx,
  rpId: string,
  excludeCredentials: readonly string[],
): boolean {
  if (excludeCredentials.length === 0) return false;
  const excluded = excludeCredentials.map(canonicalId);
  return passkeysFor(db, rpId).some(({ passkey }) =>
    excluded.includes(canonicalId(passkey.credentialId)),
  );
}

/**
 * Entries that already hold a passkey for this user at this relying party
 * (BrowserService::getPasskeyEntriesWithUserHandle); registering again may
 * replace one of them instead of adding another entry.
 */
export function passkeysForUser(db: Kdbx, rpId: string, userHandle: string): PasskeyCandidate[] {
  const wanted = canonicalId(userHandle);
  return passkeysFor(db, rpId)
    .filter(({ passkey }) => passkey.userHandle && canonicalId(passkey.userHandle) === wanted)
    .map(candidate);
}

/** The stored passkey of a live entry that matches `rpId`, for signing. */
export function passkeyForSigning(db: Kdbx, entryId: string, rpId: string): StoredPasskey | null {
  const found = passkeysFor(db, rpId).find(({ entry }) => entry.uuid.id === entryId);
  return found?.passkey ?? null;
}
