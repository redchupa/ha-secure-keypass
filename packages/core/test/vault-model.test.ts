/**
 * M3 data management on a real kdbxweb vault: groups, recycle bin, history,
 * clone, move, attachments, tags, settings, master key, KDF and format
 * changes. Every change is saved and reopened to prove it survives the file.
 */
import * as kdbxweb from 'kdbxweb';
import { describe, expect, it } from 'vitest';
import { resolvePlaceholders } from '../src/placeholders';
import {
  addCustomIcon,
  allTags,
  applyGeneralSettings,
  applySecurity,
  attachmentData,
  changeMasterKey,
  clearHistory,
  cloneEntry,
  commonUserNames,
  createFullEntry,
  createGroup,
  createVault,
  customIconData,
  deleteEntries,
  deleteGroup,
  deleteHistoryItem,
  deleteSavedSearch,
  deletesPermanently,
  emptyRecycleBin,
  entryHistory,
  fillValues,
  findAnyEntry,
  findGroup,
  flattenGroups,
  generateKeyFile,
  groupTree,
  makeCredentials,
  moveEntries,
  moveGroup,
  openVault,
  readEntry,
  readGeneralSettings,
  readHistoryItem,
  readSecurity,
  recycleBin,
  renameTag,
  restoreFromRecycleBin,
  restoreHistoryItem,
  saveEntry,
  saveSearch,
  savedSearches,
  saveVault,
  summarizeEntries,
  updateGroup,
  upgradeFormat,
  validateEdit,
  validateSecurity,
  type EntryEdit,
  type Kdbx,
} from '../src/vault';
import { FAST_KDF, readFixture, TEST_PASSWORD } from './helpers';

const blank: EntryEdit = {
  title: '',
  userName: '',
  password: '',
  url: '',
  notes: '',
  tags: [],
  expires: false,
  expiryTime: null,
  icon: 0,
  customIconId: null,
  fgColor: '',
  bgColor: '',
  attributes: [],
};

function vault(): Kdbx {
  return createVault({ name: 'Model', password: TEST_PASSWORD, kdf: FAST_KDF });
}

async function reopen(db: Kdbx, password = TEST_PASSWORD, keyFile?: ArrayBuffer): Promise<Kdbx> {
  return openVault(await saveVault(db), makeCredentials(password, keyFile));
}

describe('groups and the recycle bin', () => {
  it('creates nested groups, edits, moves and keeps them in the file', async () => {
    const db = vault();
    const work = createGroup(db, null, { name: 'Work', notes: 'job', icon: 37 });
    const bank = createGroup(db, work, {
      name: 'Bank',
      searching: false,
      expires: true,
      expiryTime: 1_900_000_000_000,
    });
    const home = createGroup(db, null, { name: 'Home' });
    expect(moveGroup(db, bank, home)).toBe(true);
    expect(moveGroup(db, home, bank)).toBe(false); // not below itself
    updateGroup(db, work, { name: 'Office' });

    const tree = groupTree(await reopen(db));
    const names = tree.children.map((g) => g.name);
    expect(names).toEqual(expect.arrayContaining(['Office', 'Home', 'Recycle Bin']));
    const homeNode = tree.children.find((g) => g.name === 'Home')!;
    expect(homeNode.children[0]).toMatchObject({
      name: 'Bank',
      path: ['Home', 'Bank'],
      searching: false,
      expires: true,
      expiryTime: 1_900_000_000_000,
    });
    expect(tree.children.find((g) => g.name === 'Office')).toMatchObject({
      notes: 'job',
      icon: 37,
    });
  });

  it('recycles, restores to the previous group, and deletes permanently from the bin', async () => {
    const db = vault();
    const work = createGroup(db, null, { name: 'Work' });
    const id = await createFullEntry(db, work, { ...blank, title: 'Mail' });
    expect(deletesPermanently(db, id)).toBe(false);
    expect(deleteEntries(db, [id])).toEqual({ recycled: 1, deleted: 0 });
    expect(summarizeEntries(db)).toHaveLength(0);
    expect(summarizeEntries(db, { includeRecycleBin: true })[0]).toMatchObject({
      inRecycleBin: true,
    });

    expect(restoreFromRecycleBin(db, id)).toBe(true);
    expect(summarizeEntries(db)[0]).toMatchObject({ groupId: work, inRecycleBin: false });

    deleteEntries(db, [id]);
    expect(deletesPermanently(db, id)).toBe(true);
    expect(deleteEntries(db, [id])).toEqual({ recycled: 0, deleted: 1 });
    const reopened = await reopen(db);
    expect(findAnyEntry(reopened, id)).toBeUndefined();
    expect(reopened.deletedObjects.some((d) => d.uuid?.id === id)).toBe(true);
  });

  it('recycles groups, empties the bin, and deletes directly when the bin is off', async () => {
    const db = vault();
    const g = createGroup(db, null, { name: 'Old' });
    await createFullEntry(db, g, { ...blank, title: 'a' });
    expect(deleteGroup(db, g)).toBe(true);
    expect(groupTree(db).children.find((n) => n.isRecycleBin)!.children[0]!.name).toBe('Old');
    expect(emptyRecycleBin(db)).toBe(2);
    expect(recycleBin(db)!.groups).toHaveLength(0);

    applyGeneralSettings(db, { recycleBinEnabled: false });
    const id = await createFullEntry(db, null, { ...blank, title: 'gone' });
    expect(deleteEntries(db, [id])).toEqual({ recycled: 0, deleted: 1 });
  });

  it('creates the recycle bin on first delete for vaults that have none (KeePassXC)', async () => {
    const db = vault();
    db.getDefaultGroup().groups = [];
    db.meta.recycleBinUuid = new kdbxweb.KdbxUuid();
    const id = await createFullEntry(db, null, { ...blank, title: 'x' });
    expect(deleteEntries(db, [id])).toEqual({ recycled: 1, deleted: 0 });
    expect(recycleBin(db)).toBeDefined();
  });
});

describe('entries: full edit, history, clone, move', () => {
  it('saves every editable field and attachments, and keeps them after reopening', async () => {
    const db = vault();
    const icon = addCustomIcon(db, new Uint8Array([0x89, 0x50, 0x4e, 0x47]), 'png');
    const id = await createFullEntry(
      db,
      null,
      {
        ...blank,
        title: 'Example',
        userName: 'user@example.com',
        password: 'pw-1',
        url: 'https://example.com',
        notes: '메모',
        tags: ['work', ' bank ;work'],
        expires: true,
        expiryTime: 1_893_456_000_000,
        icon: 12,
        customIconId: icon,
        fgColor: '#112233',
        bgColor: '#ffeedd',
        attributes: [
          { name: 'PIN', value: '0000', protected: true },
          { name: 'Hint', value: 'blue', protected: false },
        ],
      },
      {
        add: [{ name: 'note.txt', data: new TextEncoder().encode('hello').buffer as ArrayBuffer }],
      },
    );
    const reopened = await reopen(db);
    const data = readEntry(reopened, id)!;
    expect(data).toMatchObject({
      title: 'Example',
      userName: 'user@example.com',
      password: 'pw-1',
      tags: ['work', 'bank'],
      expires: true,
      expiryTime: 1_893_456_000_000,
      icon: 12,
      customIconId: icon,
      fgColor: '#112233',
      bgColor: '#ffeedd',
      attachments: [{ name: 'note.txt', size: 5 }],
    });
    expect(data.attributes).toEqual([
      { name: 'PIN', value: '0000', protected: true },
      { name: 'Hint', value: 'blue', protected: false },
    ]);
    expect(new TextDecoder().decode(attachmentData(reopened, id, 'note.txt')!)).toBe('hello');
    expect(customIconData(reopened, icon)).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  });

  it('keeps history, restores and deletes history items, and honours the limits', async () => {
    const db = vault();
    const id = await createFullEntry(db, null, { ...blank, title: 'v1', password: 'p1' });
    await saveEntry(db, id, { title: 'v2', password: 'p2' });
    await saveEntry(db, id, { title: 'v3', password: 'p3' });
    const history = entryHistory(db, id);
    expect(history.map((h) => h.title)).toEqual(['v2', 'v1']);
    expect(readHistoryItem(db, id, 0)).toMatchObject({ title: 'v1', password: 'p1' });

    expect(restoreHistoryItem(db, id, 0)).toBe(true);
    expect(readEntry(db, id)).toMatchObject({ title: 'v1', password: 'p1', historyCount: 3 });
    expect(entryHistory(db, id)[0]!.title).toBe('v3');
    expect(deleteHistoryItem(db, id, 0)).toBe(true);
    expect(entryHistory(db, id).map((h) => h.title)).toEqual(['v3', 'v2']);
    expect(clearHistory(db, id)).toBe(true);
    expect(entryHistory(db, id)).toEqual([]);

    applyGeneralSettings(db, { historyMaxItems: 2 });
    for (let i = 0; i < 5; i++) await saveEntry(db, id, { notes: String(i) });
    expect(entryHistory(db, id)).toHaveLength(2);
    applyGeneralSettings(db, { historyMaxItems: -1, historyMaxSize: 10 });
    await saveEntry(db, id, { notes: 'x'.repeat(50) });
    expect(entryHistory(db, id)).toHaveLength(0);
  });

  it('clones with suffix, references and history (CloneDialog)', async () => {
    const db = vault();
    const id = await createFullEntry(db, null, {
      ...blank,
      title: 'Bank',
      userName: 'me',
      password: 'secret',
    });
    await saveEntry(db, id, { password: 'secret2' });
    const copy = cloneEntry(db, id, {
      titleSuffix: ' - Clone',
      references: true,
      includeHistory: true,
    })!;
    const reopened = await reopen(db);
    const data = readEntry(reopened, copy)!;
    expect(data.title).toBe('Bank - Clone');
    expect(data.userName).toMatch(/^\{REF:U@I:[0-9A-F]{32}\}$/);
    expect(data.password).toMatch(/^\{REF:P@I:[0-9A-F]{32}\}$/);
    expect(data.historyCount).toBe(1);
    expect(fillValues(reopened, copy)).toEqual({
      userName: 'me',
      password: 'secret2',
      stringFields: [],
    });
    const entry = findAnyEntry(reopened, copy)!;
    expect(resolvePlaceholders(reopened, entry, '{PASSWORD}')).toBe('secret2');
    const plain = cloneEntry(db, id, {
      titleSuffix: '',
      references: false,
      includeHistory: false,
    })!;
    expect(readEntry(db, plain)).toMatchObject({
      title: 'Bank',
      password: 'secret2',
      historyCount: 0,
    });
  });

  it('moves entries and validates edits', async () => {
    const db = vault();
    const g = createGroup(db, null, { name: 'G' });
    const a = await createFullEntry(db, null, { ...blank, title: 'a' });
    expect(moveEntries(db, [a], g)).toBe(1);
    expect(readEntry(db, a)!.groupId).toBe(g);
    expect(moveEntries(db, [a], recycleBin(db)!.uuid.id)).toBe(1);
    expect(readEntry(db, a)!.inRecycleBin).toBe(true);
    expect(validateEdit({ attributes: [{ name: 'Password', value: '', protected: false }] })).toBe(
      'attribute_name_reserved',
    );
    expect(validateEdit({ attributes: [{ name: ' ', value: '', protected: false }] })).toBe(
      'attribute_name_required',
    );
    expect(
      validateEdit({
        attributes: [
          { name: 'a', value: '', protected: false },
          { name: 'a', value: '', protected: false },
        ],
      }),
    ).toBe('attribute_name_duplicate');
    expect(validateEdit({ fgColor: 'red' })).toBe('invalid_color');
  });

  it('lists tags and common usernames, renames tags', async () => {
    const db = vault();
    await createFullEntry(db, null, { ...blank, title: '1', userName: 'alice', tags: ['b', 'a'] });
    await createFullEntry(db, null, { ...blank, title: '2', userName: 'alice', tags: ['a'] });
    await createFullEntry(db, null, { ...blank, title: '3', userName: 'bob' });
    expect(allTags(db)).toEqual(['a', 'b']);
    expect(commonUserNames(db)).toEqual(['alice']);
    expect(renameTag(db, 'a', 'z')).toBe(2);
    expect(allTags(db)).toEqual(['b', 'z']);
  });
});

describe('vault settings', () => {
  it('general settings and saved searches live in the file (KPXC_SavedSearch)', async () => {
    const db = vault();
    applyGeneralSettings(db, {
      name: 'Family',
      description: 'desc',
      defaultUserName: 'me@example.com',
      historyMaxItems: 5,
      historyMaxSize: 1024,
    });
    saveSearch(db, 'Expired', 'is:expired');
    saveSearch(db, 'Banks', 'tag:bank');
    deleteSavedSearch(db, 'Banks');
    const reopened = await reopen(db);
    expect(readGeneralSettings(reopened)).toEqual({
      name: 'Family',
      description: 'desc',
      defaultUserName: 'me@example.com',
      recycleBinEnabled: true,
      historyMaxItems: 5,
      historyMaxSize: 1024,
    });
    expect(savedSearches(reopened)).toEqual({ Expired: 'is:expired' });
    expect(JSON.parse(reopened.meta.customData.get('KPXC_SavedSearch')!.value!)).toEqual({
      Expired: 'is:expired',
    });
    // New entries take the default username (kdbxweb KdbxEntry.create).
    expect(reopened.createEntry(reopened.getDefaultGroup()).fields.get('UserName')).toBe(
      'me@example.com',
    );
  });

  it('changes cipher, KDF and compression, and reopens', async () => {
    const db = vault();
    applySecurity(db, {
      cipher: 'aes256',
      kdf: 'argon2d',
      memoryKiB: 2048,
      iterations: 2,
      parallelism: 1,
      compression: false,
    });
    const reopened = await reopen(db);
    expect(readSecurity(reopened)).toMatchObject({
      cipher: 'aes256',
      kdf: 'argon2d',
      memoryKiB: 2048,
      iterations: 2,
      parallelism: 1,
      compression: false,
      versionMajor: 4,
    });
    applySecurity(reopened, {
      cipher: 'chacha20',
      kdf: 'aes-kdf',
      memoryKiB: 0,
      iterations: 100_000,
      parallelism: 0,
      compression: true,
    });
    expect(readSecurity(await reopen(reopened))).toMatchObject({
      kdf: 'aes-kdf',
      iterations: 100_000,
    });
    expect(validateSecurity({ ...readSecurity(reopened), kdf: 'argon2id', memoryKiB: 10 })).toBe(
      'kdf_memory_invalid',
    );
    expect(validateSecurity({ ...readSecurity(reopened), kdf: 'aes-kdf', iterations: 10 })).toBe(
      'kdf_rounds_too_low',
    );
  });

  it('changes the master key to password + key file', async () => {
    const db = vault();
    await createFullEntry(db, null, { ...blank, title: 'kept' });
    const keyFile = await generateKeyFile();
    const keyBuffer = keyFile.buffer.slice(
      keyFile.byteOffset,
      keyFile.byteOffset + keyFile.byteLength,
    ) as ArrayBuffer;
    await changeMasterKey(db, 'new password 새 비밀번호', keyBuffer);
    const bytes = await saveVault(db);
    await expect(openVault(bytes, makeCredentials(TEST_PASSWORD))).rejects.toThrow();
    await expect(openVault(bytes, makeCredentials('new password 새 비밀번호'))).rejects.toThrow();
    const reopened = await openVault(bytes, makeCredentials('new password 새 비밀번호', keyBuffer));
    expect(summarizeEntries(reopened)[0]!.title).toBe('kept');
    expect(new TextDecoder().decode(keyFile)).toContain('<KeyFile>');
  });

  it('upgrades a KDBX 3.1 vault (AES-KDF) to KDBX 4 with Argon2id', async () => {
    const fixture = readFixture('tests/fixtures/kdbx31-aes.kdbx');
    expect(fixture).toBeDefined();
    const db = await openVault(fixture!, makeCredentials('fixture-password'));
    expect(readSecurity(db)).toMatchObject({ versionMajor: 3, kdf: 'aes-kdf' });
    upgradeFormat(db, {
      cipher: 'chacha20',
      kdf: 'argon2id',
      memoryKiB: 1024,
      iterations: 1,
      parallelism: 1,
      compression: true,
    });
    const upgraded = await openVault(await saveVault(db), makeCredentials('fixture-password'));
    expect(readSecurity(upgraded)).toMatchObject({
      versionMajor: 4,
      kdf: 'argon2id',
      cipher: 'chacha20',
    });
    expect(summarizeEntries(upgraded).length).toBe(summarizeEntries(db).length);
  });
});

describe('browser integration options in the edit model (M4)', () => {
  it('entries read and save them; unchanged options write nothing', async () => {
    const db = vault();
    const id = await createFullEntry(db, null, {
      ...blank,
      title: 'Router',
      browser: { hide: false, skipAutoSubmit: true, onlyHttpAuth: true, notHttpAuth: false },
    });
    expect(readEntry(db, id)?.browser).toEqual({
      hide: false,
      skipAutoSubmit: true,
      onlyHttpAuth: true,
      notHttpAuth: false,
    });
    const entry = findAnyEntry(db, id)!;
    expect(entry.customData?.get('BrowserOnlyHttpAuth')?.value).toBe('true');
    expect(entry.customData?.has('BrowserHideEntry')).toBe(false);
    // Saving the same options (as the editor does) changes nothing in custom data.
    const before = JSON.stringify([...(entry.customData ?? [])].map(([k, v]) => [k, v.value]));
    await saveEntry(db, id, { notes: 'n', browser: readEntry(db, id)!.browser! });
    expect(JSON.stringify([...(entry.customData ?? [])].map(([k, v]) => [k, v.value]))).toBe(
      before,
    );
    await saveEntry(db, id, {
      browser: { hide: true, skipAutoSubmit: false, onlyHttpAuth: true, notHttpAuth: false },
    });
    expect(entry.customData?.get('BrowserHideEntry')?.value).toBe('true');
    expect(entry.customData?.get('BrowserSkipAutoSubmit')?.value).toBe('false');
    // The previous state, with its options, is in the history.
    expect(entry.history.at(-1)?.customData?.get('BrowserSkipAutoSubmit')?.value).toBe('true');
  });

  it('groups read and save tri-state options', () => {
    const db = vault();
    const id = createGroup(db, null, { name: 'Network' })!;
    const node = () => flattenGroups(groupTree(db)).find((n) => n.id === id)!;
    expect(node().browser?.omitWww).toBe('inherit');
    updateGroup(db, id, {
      browser: {
        hide: 'inherit',
        skipAutoSubmit: 'enable',
        onlyHttpAuth: 'inherit',
        notHttpAuth: 'disable',
        omitWww: 'enable',
      },
    });
    expect(node().browser).toMatchObject({
      skipAutoSubmit: 'enable',
      notHttpAuth: 'disable',
      omitWww: 'enable',
    });
    const group = findGroup(db, id)!;
    expect(group.customData?.get('BrowserOmitWww')?.value).toBe('true');
    expect(group.customData?.get('BrowserNotHttpAuth')?.value).toBe('false');
    expect(group.customData?.has('BrowserHideEntry')).toBe(false);
  });
});
