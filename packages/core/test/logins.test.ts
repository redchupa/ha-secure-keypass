/**
 * Vault side of the browser integration: candidates from KDBX entries with
 * KeePassXC's option names, page matches, search, saving from the extension.
 */
import * as kdbxweb from 'kdbxweb';
import { describe, expect, it } from 'vitest';
import {
  addEntry,
  addLogin,
  applyEntryBrowserOptions,
  applyGroupBrowserOptions,
  checkAccess,
  createVault,
  entryAccess,
  entryBrowserOptions,
  entryTotp,
  forgetAllAccess,
  groupBrowserOptions,
  needsAccessConfirmation,
  rememberAccess,
  skipsAutoSubmit,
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
  loginsForPages,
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
    // '-' and '!' never occur in the random base64 entry ids, so these
    // passwords can't turn up in the list by chance (two letters such as
    // 'pc' did, about once in thirty-five runs).
    addEntry(db, { title: 'Root', url: 'https://example.com', userName: 'a', password: 'pw-a!' });
    addEntry(db, {
      title: 'Exact',
      url: 'https://shop.example.com/login',
      userName: 'b',
      password: 'pw-b!',
    });
    addEntry(db, { title: 'Other', url: 'https://example.org', userName: 'c', password: 'pw-c!' });
    const logins = loginsForPage(db, 'https://shop.example.com/login');
    expect(logins.map((login) => login.title)).toEqual(['Exact', 'Root']);
    expect(logins[0]).toMatchObject({ userName: 'b', priority: 100, insecure: false });
    expect(JSON.stringify(logins)).not.toMatch(/pw-[abc]!/);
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
      stringFields: [],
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

describe('browser integration options (M4, KeePassXC names)', () => {
  function site(db: Kdbx, title: string, url: string, group = db.getDefaultGroup()) {
    return addEntry(db, { title, url, userName: `${title.toLowerCase()}@example.com` }, group);
  }

  it('reads and writes entry options as KeePassXC custom data', () => {
    const db = vault();
    const entry = site(db, 'Shop', 'https://shop.example.com');
    expect(entryBrowserOptions(entry)).toEqual({
      hide: false,
      skipAutoSubmit: false,
      onlyHttpAuth: false,
      notHttpAuth: false,
    });
    expect(applyEntryBrowserOptions(entry, { skipAutoSubmit: true, hide: false })).toBe(true);
    expect(entry.customData?.get('BrowserSkipAutoSubmit')?.value).toBe('true');
    // Turning an unset option off writes nothing; an existing one becomes "false".
    expect(entry.customData?.has('BrowserHideEntry')).toBe(false);
    expect(applyEntryBrowserOptions(entry, { skipAutoSubmit: false })).toBe(true);
    expect(entry.customData?.get('BrowserSkipAutoSubmit')?.value).toBe('false');
    expect(applyEntryBrowserOptions(entry, { skipAutoSubmit: false })).toBe(false);
    expect(skipsAutoSubmit(db, entry.uuid.id)).toBe(false);
  });

  it('group options are tri-state and inherited by entries', () => {
    const db = vault();
    const work = db.createGroup(db.getDefaultGroup(), 'Work');
    const inner = db.createGroup(work, 'Inner');
    const entry = site(db, 'Intranet', 'https://intranet.example.com', inner);
    expect(groupBrowserOptions(work)).toMatchObject({
      skipAutoSubmit: 'inherit',
      omitWww: 'inherit',
    });
    applyGroupBrowserOptions(work, { skipAutoSubmit: 'enable', hide: 'disable' });
    expect(work.customData?.get('BrowserSkipAutoSubmit')?.value).toBe('true');
    expect(work.customData?.get('BrowserHideEntry')?.value).toBe('false');
    expect(skipsAutoSubmit(db, entry.uuid.id)).toBe(true);
    applyGroupBrowserOptions(inner, { skipAutoSubmit: 'disable' });
    expect(skipsAutoSubmit(db, entry.uuid.id)).toBe(false);
    applyGroupBrowserOptions(work, { skipAutoSubmit: 'inherit' });
    expect(work.customData?.has('BrowserSkipAutoSubmit')).toBe(false);
  });

  it('HTTP authentication counts "only HTTP auth" entries and drops "not HTTP auth" ones', () => {
    const db = vault();
    const only = site(db, 'Router', 'http://router.example.com');
    const not = site(db, 'Form', 'http://router.example.com/login');
    applyEntryBrowserOptions(only, { onlyHttpAuth: true });
    applyEntryBrowserOptions(not, { notHttpAuth: true });
    const titles = (httpAuth: boolean) =>
      loginsForPage(db, 'http://router.example.com/', undefined, { httpAuth }).map((l) => l.title);
    expect(titles(false)).toEqual(['Form']);
    expect(titles(true)).toEqual(['Router']);
  });

  it('honours KeePassXC Allow/Deny lists and remembers decisions in the same JSON', () => {
    const db = vault();
    const entry = site(db, 'Bank', 'https://bank.example.com');
    const id = entry.uuid.id;
    expect(checkAccess(entry, 'https://bank.example.com/login')).toBe('unknown');
    expect(needsAccessConfirmation(db, id, 'https://bank.example.com/login')).toBe(true);
    expect(rememberAccess(db, id, 'https://bank.example.com:8443/login', true)).toBe(true);
    expect(entry.customData?.get('KeePassXC-Browser Settings')?.value).toBe(
      '{"Allow":["bank.example.com"],"Deny":[],"Realm":""}',
    );
    expect(checkAccess(entry, 'https://bank.example.com/x')).toBe('allowed');
    expect(needsAccessConfirmation(db, id, 'https://bank.example.com/x')).toBe(false);
    rememberAccess(db, id, 'https://bank.example.com/', false);
    expect(entryAccess(entry)).toEqual({ allow: [], deny: ['bank.example.com'], realm: '' });
    expect(loginsForPage(db, 'https://bank.example.com/login')).toEqual([]);
    // A file KeePassXC wrote (other key order, extra spaces) reads the same.
    entry.customData!.set('KeePassXC-Browser Settings', {
      value: '{ "Realm": "", "Deny": [], "Allow": ["bank.example.com"] }',
    });
    expect(loginsForPage(db, 'https://bank.example.com/login').map((l) => l.id)).toEqual([id]);
    entry.customData!.set('KeePassXC-Browser Settings', { value: 'not json' });
    expect(checkAccess(entry, 'https://bank.example.com/')).toBe('unknown');
    expect(forgetAllAccess(db)).toBe(1);
  });

  it('marks entries with TOTP and gives KPH string fields in name order', () => {
    const db = vault();
    const entry = site(db, 'Mail', 'https://mail.example.com');
    entry.fields.set('otp', 'otpauth://totp/Mail:me?secret=JBSWY3DPEHPK3PXP&issuer=Mail');
    entry.fields.set('KPH: b', 'second');
    entry.fields.set('KPH: a', '{USERNAME}');
    const [login] = loginsForPage(db, 'https://mail.example.com/');
    expect(login?.hasTotp).toBe(true);
    expect(entryTotp(entry)?.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(fillValues(db, entry.uuid.id)?.stringFields).toEqual(['mail@example.com', 'second']);
  });
});

describe('groups restricted to one browser (M9, BrowserRestrictKey)', () => {
  it('shows a restricted group to that browser only, inherited by subgroups', async () => {
    const { browserEntry, groupRestrictKey, setGroupRestrictKey, OPTION_RESTRICT_KEY } =
      await import('../src/vault/index');
    const db = createVault({ name: 'r', password: TEST_PASSWORD, kdf: FAST_KDF });
    const laptop = db.createGroup(db.getDefaultGroup(), 'Laptop only');
    const nested = db.createGroup(laptop, 'Nested');
    const open = addEntry(db, {
      title: 'Open',
      userName: 'a',
      password: 'p',
      url: 'https://example.com',
    });
    const only = db.createEntry(nested);
    only.fields.set('Title', 'Only');
    only.fields.set('URL', 'https://example.com');
    only.fields.set('UserName', 'b');
    const LAPTOP = 'c'.repeat(32);
    const PHONE = 'd'.repeat(32);
    expect(setGroupRestrictKey(laptop, LAPTOP)).toBe(true);
    expect(laptop.customData?.get(OPTION_RESTRICT_KEY)?.value).toBe(LAPTOP);
    expect(groupRestrictKey(nested)).toBe(LAPTOP);

    const names = (key?: string) =>
      loginsForPage(db, 'https://example.com/login', undefined, key ? { browserKey: key } : {})
        .map((login) => login.title)
        .sort();
    expect(names(LAPTOP)).toEqual(['Only', 'Open']);
    expect(names(PHONE)).toEqual(['Open']);
    expect(names()).toEqual(['Open']);
    expect(searchLogins(db, 'only', 50, PHONE)).toEqual([]);
    expect(searchLogins(db, 'only', 50, LAPTOP).map((l) => l.title)).toEqual(['Only']);
    expect(browserEntry(db, only.uuid.id, PHONE)).toBeUndefined();
    expect(browserEntry(db, only.uuid.id, LAPTOP)).toBe(only);
    expect(browserEntry(db, open.uuid.id, PHONE)).toBe(open);
    // "Update instead of a duplicate" does not see the restricted entry either.
    expect(findSameLogin(db, 'https://example.com', 'b', PHONE)).toBeNull();
    expect(findSameLogin(db, 'https://example.com', 'b', LAPTOP)).toBe(only.uuid.id);

    // The setting survives a save and goes back to inherit.
    const reopened = await openVault(await saveVault(db), makeCredentials(TEST_PASSWORD));
    const again = reopened.getDefaultGroup().groups.find((g) => g.name === 'Laptop only')!;
    expect(groupRestrictKey(again)).toBe(LAPTOP);
    expect(setGroupRestrictKey(again, '')).toBe(true);
    expect(groupRestrictKey(again)).toBe('');
  });
});

describe('logins from several open vaults (M9, Browser_SearchInAllDatabases)', () => {
  const A = 'a'.repeat(32);
  const B = 'b'.repeat(32);

  it('sorts the matches of all vaults together and names each one’s vault', () => {
    const first = vault();
    addEntry(first, { title: 'Site', url: 'https://example.com', userName: 'first' });
    const second = vault();
    addEntry(second, { title: 'Exact page', url: 'https://example.com/login', userName: 'second' });
    addEntry(second, { title: 'Other', url: 'https://other.example.org', userName: 'nobody' });

    const all = loginsForPages(
      [
        { vaultId: A, db: first },
        { vaultId: B, db: second },
      ],
      'https://example.com/login',
    );
    expect(all.map(({ vaultId, login }) => [vaultId, login.userName])).toEqual([
      [B, 'second'],
      [A, 'first'],
    ]);
    expect(all[0]!.login.priority).toBeGreaterThan(all[1]!.login.priority);

    // "Best match only" keeps the best matches across all vaults, as KeePassXC does.
    const best = loginsForPages(
      [
        { vaultId: A, db: first },
        { vaultId: B, db: second },
      ],
      'https://example.com/login',
      { matchScheme: true, bestMatchOnly: true, allowExpired: false },
    );
    expect(best.map(({ vaultId }) => vaultId)).toEqual([B]);
  });

  it('keeps entries with the same uuid in two vaults apart', async () => {
    const first = vault();
    addEntry(first, { title: 'Copy', url: 'https://example.com', userName: 'one' });
    const second = await openVault(await saveVault(first), makeCredentials(TEST_PASSWORD));
    const all = loginsForPages(
      [
        { vaultId: A, db: first },
        { vaultId: B, db: second },
      ],
      'https://example.com',
    );
    expect(all).toHaveLength(2);
    expect(new Set(all.map(({ vaultId }) => vaultId))).toEqual(new Set([A, B]));
    expect(all[0]!.login.id).toBe(all[1]!.login.id);
  });
});
