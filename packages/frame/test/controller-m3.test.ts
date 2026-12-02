/**
 * M3 data management through the frame controller against the fake shell:
 * groups and the recycle bin, full entries, history, clone with references,
 * search, TOTP, vault settings, master key change, backups, import and
 * export — and that none of it puts plaintext into a shell message (I2).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { importCsv, parseCsv, guessMapping } from '../../core/src/io';
import { defaultTotp, generateTotp, totpAttributes } from '../../core/src/totp';
import {
  createFullEntry,
  createVault,
  makeCredentials,
  openVault,
  readSecurity,
  saveVault,
  summarizeEntries,
  type EntryEdit,
} from '../../core/src/vault';
import { FAST_KDF } from '../../core/test/helpers';
import { ClipboardService } from '../src/clipboard';
import { FrameController } from '../src/controller';
import { ShellLink } from '../src/shell-link';
import { FakeShell, settle } from './fake-shell';

const MASTER = 'violet tractor quietly sings 7 tunes';
const NEW_MASTER = 'amber kettle softly hums 9 songs';
const SECRET = 'S3cret-Pa55-여기';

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

interface Harness {
  shell: FakeShell;
  controller: FrameController;
  clipboard: string[];
  downloads: { name: string; data: ArrayBuffer }[];
  clock: { now: number };
}

const harnesses: Harness[] = [];

async function harness(shell = new FakeShell()): Promise<Harness> {
  const clipboard: string[] = [];
  const downloads: { name: string; data: ArrayBuffer }[] = [];
  const clock = { now: Date.now() };
  const controller = new FrameController({
    link: new ShellLink(shell.framePort),
    init: shell.init(),
    clipboard: new ClipboardService({ writeText: async (text) => void clipboard.push(text) }),
    kdf: async () => ({ ...FAST_KDF }),
    download: (name, data) => downloads.push({ name, data }),
    now: () => clock.now,
  });
  await controller.start();
  const result = { shell, controller, clipboard, downloads, clock };
  harnesses.push(result);
  return result;
}

afterEach(() => {
  for (const { controller, shell } of harnesses.splice(0)) {
    controller.dispose();
    shell.close();
  }
});

async function created(): Promise<Harness> {
  const h = await harness();
  expect(await h.controller.createVault('Personal', MASTER, MASTER, true)).toBe(true);
  return h;
}

async function serverDb(shell: FakeShell, password = MASTER, keyFile?: ArrayBuffer) {
  const [stored] = [...shell.vaults.values()];
  return openVault(stored!.data.slice(0), makeCredentials(password, keyFile));
}

/** No frame → shell message may contain these strings (I2). */
function expectNoPlaintext(shell: FakeShell, secrets: string[]): void {
  for (const message of shell.received) {
    const text = JSON.stringify(message, (_key, value: unknown) =>
      value instanceof ArrayBuffer ? new TextDecoder().decode(value) : value,
    );
    for (const secret of secrets) expect(text).not.toContain(secret);
  }
}

describe('groups and the recycle bin', () => {
  it('creates groups, files entries, deletes to the bin, restores and empties it', async () => {
    const h = await created();
    const c = h.controller;
    const work = c.createGroup(null, { name: 'Work' })!;
    const id = (await c.saveFullEntry(null, work, { ...blank, title: 'Mail', password: SECRET }))!;
    expect(c.state.groups!.children.map((g) => g.name)).toContain('Work');
    expect(c.state.entries.find((e) => e.id === id)).toMatchObject({ groupPath: 'Work' });

    expect(c.deleteGroup(work)).toBe(true);
    expect(c.state.entries.find((e) => e.id === id)?.inRecycleBin).toBe(true);
    expect(c.restoreFromRecycleBin(work)).toBe(true);
    expect(c.state.entries.find((e) => e.id === id)?.inRecycleBin).toBe(false);

    c.deleteEntries([id]);
    expect(c.emptyRecycleBin()).toBe(1);
    expect(c.state.entries).toHaveLength(0);
    await c.flush();
    const db = await serverDb(h.shell);
    expect(summarizeEntries(db, { includeRecycleBin: true })).toHaveLength(0);
    expect(db.deletedObjects.some((d) => d.uuid?.id === id)).toBe(true);
    expectNoPlaintext(h.shell, [SECRET]);
  });
});

describe('full entries, history, clone', () => {
  it('saves attributes, tags and attachments; keeps and restores history; clones with references', async () => {
    const h = await created();
    const c = h.controller;
    const id = (await c.saveFullEntry(
      null,
      null,
      {
        ...blank,
        title: 'Bank',
        userName: 'me@example.com',
        password: SECRET,
        tags: ['money'],
        attributes: [{ name: 'PIN', value: '4321', protected: true }],
      },
      { add: [{ name: 'card.txt', data: new TextEncoder().encode('card').buffer as ArrayBuffer }] },
    ))!;
    await c.saveFullEntry(id, null, { ...c.readEntry(id)!, password: 'second-pass' });
    expect(c.history(id).map((h) => h.title)).toEqual(['Bank']);
    expect(c.historyItem(id, 0)?.password).toBe(SECRET);
    c.restoreHistory(id, 0);
    expect(c.readEntry(id)?.password).toBe(SECRET);

    const copy = c.cloneEntry(id, {
      titleSuffix: ' - Clone',
      references: true,
      includeHistory: false,
    })!;
    expect(c.readEntry(copy)?.password).toMatch(/^\{REF:P@I:/);
    await c.copyField(copy, 'Password');
    expect(h.clipboard.at(-1)).toBe(SECRET);
    await c.copyAttribute(id, 'PIN');
    expect(h.clipboard.at(-1)).toBe('4321');

    expect(c.search('tag:money').has(id)).toBe(true);
    expect(c.search('pw:Pa55').has(id)).toBe(true);
    expect(c.search('attachment:card').has(id)).toBe(true);
    expect(c.search('-tag:money').has(id)).toBe(false);

    await c.flush();
    const db = await serverDb(h.shell);
    expect(
      summarizeEntries(db)
        .map((e) => e.title)
        .sort(),
    ).toEqual(['Bank', 'Bank - Clone']);
    expectNoPlaintext(h.shell, [SECRET, '4321', 'second-pass']);
  });

  it('shows and copies TOTP codes', async () => {
    const h = await created();
    const settings = defaultTotp('JBSWY3DPEHPK3PXP');
    const id = (await h.controller.saveFullEntry(null, null, {
      ...blank,
      title: 'TOTP site',
      attributes: totpAttributes(settings, 'TOTP site', '').set,
    }))!;
    const expected = await generateTotp(settings, Math.floor(h.clock.now / 1000));
    expect(await h.controller.totpCode(id)).toBe(expected);
    await h.controller.copyTotp(id);
    expect(h.clipboard.at(-1)).toBe(expected);
    expect(h.controller.state.entries.find((e) => e.id === id)?.hasTotp).toBe(true);
  });

  it('counts expired and soon expiring entries after unlocking', async () => {
    const h = await created();
    await h.controller.saveFullEntry(null, null, {
      ...blank,
      title: 'Old',
      expires: true,
      expiryTime: h.clock.now - 1000,
    });
    await h.controller.saveFullEntry(null, null, {
      ...blank,
      title: 'Later',
      expires: true,
      expiryTime: h.clock.now + 30 * 86_400_000,
    });
    await h.controller.lock('manual');
    const [vault] = h.controller.state.vaults;
    await h.controller.unlock(vault!.vault_id, MASTER);
    expect(h.controller.state.expiringCount).toBe(1);
  });
});

describe('vault settings and master key', () => {
  it('applies general and security settings to the file', async () => {
    const h = await created();
    const c = h.controller;
    c.applyGeneralSettings({
      name: 'Family',
      defaultUserName: 'me@example.com',
      historyMaxItems: 3,
    });
    expect(
      c.applySecurity({
        cipher: 'aes256',
        kdf: 'argon2d',
        memoryKiB: 2048,
        iterations: 2,
        parallelism: 1,
        compression: true,
      }),
    ).toBeNull();
    expect(c.applySecurity({ ...c.securitySettings(), kdf: 'aes-kdf', iterations: 5 })).toBe(
      'vault_settings.kdf_rounds_too_low',
    );
    await c.flush();
    const db = await serverDb(h.shell);
    expect(db.meta.name).toBe('Family');
    expect(readSecurity(db)).toMatchObject({ cipher: 'aes256', kdf: 'argon2d', memoryKiB: 2048 });
  });

  it('checks the current key, re-encrypts, merges a concurrent change and tells the server', async () => {
    const h = await created();
    const c = h.controller;
    const id = c.addEntry({ title: 'Kept', password: SECRET })!;
    await c.flush();
    expect(
      await c.changeMasterKey({ password: 'wrong' }, { password: NEW_MASTER, confirm: NEW_MASTER }),
    ).toBe('master_key.wrong_current');
    expect(
      await c.changeMasterKey({ password: MASTER }, { password: 'weak', confirm: 'weak' }),
    ).toBe('create.too_weak');

    // Another device saves with the old key before our upload lands.
    const [stored] = [...h.shell.vaults.values()];
    const other = await openVault(stored!.data.slice(0), makeCredentials(MASTER));
    other.createEntry(other.getDefaultGroup()).fields.set('Title', 'From other device');
    h.shell.putRemote(stored!.meta.vault_id, await saveVault(other));

    const keyFile = new TextEncoder().encode('my-key-file-bytes').buffer as ArrayBuffer;
    expect(
      await c.changeMasterKey(
        { password: MASTER },
        { password: NEW_MASTER, confirm: NEW_MASTER, keyFile },
      ),
    ).toBeNull();
    expect(h.shell.credentialUploads).toBe(1);
    await expect(serverDb(h.shell, MASTER)).rejects.toThrow();
    await expect(serverDb(h.shell, NEW_MASTER)).rejects.toThrow();
    const db = await serverDb(h.shell, NEW_MASTER, keyFile);
    expect(
      summarizeEntries(db)
        .map((e) => e.title)
        .sort(),
    ).toEqual(['From other device', 'Kept']);
    expect(summarizeEntries(db).find((e) => e.title === 'Kept')?.id).toBe(id);
    expectNoPlaintext(h.shell, [NEW_MASTER, MASTER, SECRET]);

    // Later edits keep the new key and do not flag it again.
    c.addEntry({ title: 'After' });
    await c.flush();
    expect(h.shell.credentialUploads).toBe(1);
    expect(summarizeEntries(await serverDb(h.shell, NEW_MASTER, keyFile))).toHaveLength(3);
  });
});

describe('backups', () => {
  it('lists, downloads and restores a backup', async () => {
    const h = await created();
    const c = h.controller;
    c.addEntry({ title: 'First' });
    await c.flush();
    const second = c.addEntry({ title: 'Second' })!;
    await c.flush();
    await c.loadBackups();
    const backups = c.state.backups!;
    expect(backups.length).toBeGreaterThanOrEqual(2);
    // Newest first; revision 2 has only "First".
    expect(backups[0]!.revision).toBeGreaterThan(backups[1]!.revision);
    const withFirstOnly = backups.find((b) => b.revision === 2)!;
    expect(await c.backupUsesCurrentKey(withFirstOnly.revision)).toBe(true);
    expect(await c.downloadBackup(withFirstOnly.revision)).toBe(true);
    expect(h.downloads.at(-1)?.name).toMatch(/revision 2\)\.kdbx$/);

    expect(await c.restoreBackup(withFirstOnly.revision)).toBe(true);
    await settle();
    expect(c.state.entries.map((e) => e.title)).toEqual(['First']);
    expect(c.state.entries.some((e) => e.id === second)).toBe(false);
    const db = await serverDb(h.shell);
    expect(summarizeEntries(db).map((e) => e.title)).toEqual(['First']);
  });
});

describe('import and export', () => {
  it('imports into a new group and as a separate vault', async () => {
    const h = await created();
    const c = h.controller;
    const rows = parseCsv(
      'name,url,username,password,note\nshop.example.com,https://shop.example.com,alice,pw-shop,\n',
    );
    const source = importCsv(rows, guessMapping(rows[0]!), {
      hasHeader: true,
      rootName: 'CSV Import',
    });
    const summary = c.importDatabase(source, null);
    expect(summary.entries).toBe(1);
    expect(c.state.entries.find((e) => e.title === 'shop.example.com')).toMatchObject({
      groupPath: 'CSV Import',
      userName: 'alice',
    });

    const other = createVault({ name: 'Other', password: 'other pass phrase 42', kdf: FAST_KDF });
    await createFullEntry(other, null, { ...blank, title: 'Elsewhere' });
    const bytes = await saveVault(other);
    expect(await c.uploadAsNewVault('Other', bytes, 'wrong')).toBe('unlock.wrong_password');
    expect(await c.uploadAsNewVault('Other', bytes, 'other pass phrase 42')).toBeNull();
    expect(c.state.vaults.map((v) => v.label)).toEqual(['Personal', 'Other']);
    expect(h.shell.vaults.size).toBe(2);
    await c.flush();
    expectNoPlaintext(h.shell, ['pw-shop', 'other pass phrase 42']);
  });

  it('exports inside the frame only', async () => {
    const h = await created();
    const c = h.controller;
    c.addEntry({ title: 'Exported', userName: 'bob', password: SECRET });
    await c.flush();
    const before = h.shell.received.length;
    await c.exportVault('csv');
    await c.exportVault('html', { userName: 'User', password: 'Pass', url: 'URL', notes: 'Notes' });
    await c.exportVault('xml');
    await c.exportVault('kdbx');
    expect(h.downloads.map((d) => d.name.split('.').pop())).toEqual(['csv', 'html', 'xml', 'kdbx']);
    expect(new TextDecoder().decode(h.downloads[0]!.data)).toContain(SECRET);
    expect(new TextDecoder().decode(h.downloads[3]!.data)).not.toContain(SECRET);
    await settle();
    expect(h.shell.received.length).toBe(before);
    expectNoPlaintext(h.shell, [SECRET]);
  });
});

describe('preferences', () => {
  it('remembers generator settings and columns on the server', async () => {
    const h = await created();
    await h.controller.savePrefs({
      table_columns: ['title', 'userName', 'password', 'tags'],
      generator: { ...h.controller.state.prefs.generator, type: 'passphrase', word_count: 5 },
    });
    expect(h.shell.prefs.table_columns).toEqual(['title', 'userName', 'password', 'tags']);
    expect(h.controller.state.prefs.generator).toMatchObject({ type: 'passphrase', word_count: 5 });
  });
});
