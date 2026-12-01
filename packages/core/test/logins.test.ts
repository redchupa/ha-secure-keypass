/**
 * Vault side of the browser integration: candidates from KDBX entries with
 * KeePassXC's option names, page matches, search, saving from the extension.
 */
import * as kdbxweb from 'kdbxweb';
import { describe, expect, it } from 'vitest';
import {
  addEntry,
  addLogin,
  createVault,
  ensureExtensionGroup,
  entryMatchesPage,
  EXTENSION_GROUP_NAME,
  fieldText,
  fillValues,
  findEntryById,
  findSameLogin,
  loginCandidates,
  loginDetail,
  loginsForPage,
  openVault,
  saveVault,
  searchLogins,
  updateLogin,
  type Kdbx,
} from '../src/vault/index';
import { FAST_KDF, TEST_PASSWORD } from './helpers';
import { makeCredentials } from '../src/vault/kdbx';

function vault(): Kdbx {
  return createVault({ name: 'Logins', password: TEST_PASSWORD, kdf: FAST_KDF });
}

function setCustom(map: kdbxweb.KdbxCustomDataMap | undefined, key: string, value: string) {
  const target = map ?? new Map();
  target.set(key, { value });
  return target;
}

describe('loginCandidates', () => {
  it('reads URLs, additional URLs and KeePassXC browser options', () => {
    const db = vault();
    const root = db.getDefaultGroup();
    const plain = addEntry(db, { title: 'Plain', url: 'https://example.com/login' });
    plain.fields.set('KP2A_URL', 'https://login.example.org');
    plain.fields.set('KP2A_URL_1', 'https://*.example.net/*');

    const hidden = addEntry(db, { title: 'Hidden', url: 'https://example.com' });
    hidden.customData = setCustom(hidden.customData, 'BrowserHideEntry', 'true');

    const omitGroup = db.createGroup(root, 'Omit www');
    omitGroup.customData = setCustom(omitGroup.customData, 'BrowserOmitWww', 'true');
    const child = db.createGroup(omitGroup, 'Child');
    addEntry(db, { title: 'In child', url: 'https://www.example.com' }, child);

    const expired = addEntry(db, { title: 'Expired', url: 'https://example.com' });
    expired.times.expires = true;
    expired.times.expiryTime = new Date(Date.now() - 1000);

    const httpOnly = addEntry(db, { title: 'HTTP auth', url: 'https://example.com' });
    httpOnly.customData = setCustom(httpOnly.customData, 'BrowserOnlyHttpAuth', 'true');

    const byTitle = new Map(
      loginCandidates(db).map((c) => [fieldText(findEntryById(db, c.ref)!, 'Title'), c]),
    );
    expect(byTitle.get('Plain')).toMatchObject({
      url: 'https://example.com/login',
      additionalUrls: ['https://login.example.org', 'https://*.example.net/*'],
      hidden: false,
      omitWww: false,
      expired: false,
      onlyHttpAuth: false,
    });
    expect(byTitle.get('Hidden')?.hidden).toBe(true);
    expect(byTitle.get('In child')?.omitWww).toBe(true);
    expect(byTitle.get('Expired')?.expired).toBe(true);
    expect(byTitle.get('HTTP auth')?.onlyHttpAuth).toBe(true);
  });

  it('applies group hide options like KeePassXC (TestBrowser::testHideEntry)', () => {
    const db = vault();
    const root = db.getDefaultGroup();
    const entry = addEntry(db, { title: 'GitHub', url: 'https://github.com/' });
    const visible = () => loginsForPage(db, 'https://github.com').length;
    expect(visible()).toBe(1);
    entry.customData = setCustom(entry.customData, 'BrowserHideEntry', 'true');
    expect(visible()).toBe(0);
    root.customData = setCustom(root.customData, 'BrowserHideEntry', 'false');
    expect(visible()).toBe(1);
    root.customData = setCustom(root.customData, 'BrowserHideEntry', 'true');
    expect(visible()).toBe(0);
    entry.customData = setCustom(entry.customData, 'BrowserHideEntry', 'false');
    root.customData?.delete('BrowserHideEntry');
    expect(visible()).toBe(1);
  });

  it('skips the recycle bin', () => {
    const db = vault();
    const entry = addEntry(db, { title: 'Gone', url: 'https://example.com' });
    db.remove(entry);
    expect(loginCandidates(db)).toEqual([]);
    expect(loginsForPage(db, 'https://example.com')).toEqual([]);
    expect(searchLogins(db, 'gone')).toEqual([]);
  });
});

describe('loginsForPage', () => {
  it('lists the best matches first without passwords', () => {
    const db = vault();
    addEntry(db, { title: 'Root', url: 'https://example.com', userName: 'a', password: 'pa' });
    addEntry(db, {
      title: 'Exact',
      url: 'https://shop.example.com/login',
      userName: 'b',
      password: 'pb',
    });
    addEntry(db, { title: 'Other', url: 'https://example.org', userName: 'c', password: 'pc' });
    const logins = loginsForPage(db, 'https://shop.example.com/login');
    expect(logins.map((login) => login.title)).toEqual(['Exact', 'Root']);
    expect(logins[0]).toMatchObject({ userName: 'b', priority: 100, insecure: false });
    expect(JSON.stringify(logins)).not.toMatch(/pa|pb|pc/);
  });

  it('re-checks one entry against a page before filling', () => {
    const db = vault();
    const id = addEntry(db, { title: 'Shop', url: 'https://shop.example.com' }).uuid.id;
    expect(entryMatchesPage(db, id, 'https://shop.example.com/login')).toBe(true);
    expect(entryMatchesPage(db, id, 'https://evil.example.org/login')).toBe(false);
    expect(entryMatchesPage(db, id, 'https://shop.example.com.evil.org/')).toBe(false);
    expect(entryMatchesPage(db, 'missing', 'https://shop.example.com/')).toBe(false);
  });
});

describe('searchLogins', () => {
  it('finds by title, username, URL and notes, all words required', () => {
    const db = vault();
    addEntry(db, {
      title: 'Example Shop',
      userName: 'user@example.com',
      url: 'https://shop.example.com',
    });
    addEntry(db, {
      title: 'Router',
      userName: 'admin',
      url: 'http://192.0.2.1',
      notes: 'living room',
    });
    expect(searchLogins(db, 'shop').map((l) => l.title)).toEqual(['Example Shop']);
    expect(searchLogins(db, 'ADMIN').map((l) => l.title)).toEqual(['Router']);
    expect(searchLogins(db, 'living room').map((l) => l.title)).toEqual(['Router']);
    expect(searchLogins(db, 'shop router')).toEqual([]);
    expect(searchLogins(db, '').map((l) => l.title)).toEqual(['Example Shop', 'Router']);
  });
});

describe('saving from the extension', () => {
  it('adds logins to the "HA Secure KeyPass" group and survives a save', async () => {
    const db = vault();
    const id = addLogin(db, {
      title: 'Shop',
      url: 'https://shop.example.com/login',
      userName: 'user@example.com',
      password: 'Hunter2-비밀',
    });
    const group = ensureExtensionGroup(db);
    expect(group.name).toBe(EXTENSION_GROUP_NAME);
    expect(group.entries.map((e) => e.uuid.id)).toEqual([id]);
    expect(ensureExtensionGroup(db)).toBe(group);

    const reopened = await openVault(await saveVault(db), makeCredentials(TEST_PASSWORD));
    expect(fillValues(reopened, id)).toEqual({
      userName: 'user@example.com',
      password: 'Hunter2-비밀',
    });
    expect(loginDetail(reopened, id)).toMatchObject({
      title: 'Shop',
      groupName: EXTENSION_GROUP_NAME,
      hasPassword: true,
    });
    // The password is a protected value inside the file.
    const entry = findEntryById(reopened, id)!;
    expect(entry.fields.get('Password')).toBeInstanceOf(kdbxweb.ProtectedValue);
  });

  it('finds the same login to update instead of duplicating', () => {
    const db = vault();
    const id = addLogin(db, { title: 'Shop', url: 'https://shop.example.com/', userName: 'me' });
    expect(findSameLogin(db, 'https://shop.example.com', 'me')).toBe(id);
    expect(findSameLogin(db, 'https://shop.example.com', 'someone else')).toBeNull();
    expect(updateLogin(db, id, { password: 'new' })).toBe(true);
    const entry = findEntryById(db, id)!;
    expect(fieldText(entry, 'Password')).toBe('new');
    expect(entry.history).toHaveLength(1);
    expect(updateLogin(db, 'missing', { password: 'x' })).toBe(false);
  });
});
