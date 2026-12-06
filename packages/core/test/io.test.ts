/**
 * Import and export round trips per format (PLAN.md §6 M3 acceptance).
 * Fixtures are synthetic, except the two password-protected Bitwarden
 * exports copied from KeePassXC tests/data (GPL; password "a"), which are
 * real Bitwarden output and prove the decryption chain.
 */
import { zipSync } from 'fflate';
import * as kdbxweb from 'kdbxweb';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BOM,
  copyIntoVault,
  CSV_EXPORT_HEADER,
  csvRow,
  detectFormat,
  detectPreset,
  detectSeparator,
  exportCsv,
  exportHtml,
  exportXml,
  guessMapping,
  importBitwarden,
  importCsv,
  importKdbx,
  importOnePux,
  importProtonPass,
  importXml,
  ImportError,
  parseCsv,
  parseCsvTime,
} from '../src/io';
import { readTotp } from '../src/totp';
import {
  attachmentData,
  createFullEntry,
  createGroup,
  createVault,
  entryHistory,
  fieldValue,
  findAnyEntry,
  groupTree,
  makeCredentials,
  openVault,
  readEntry,
  saveEntry,
  saveVault,
  summarizeEntries,
  uuidHex,
  type EntryEdit,
  type Kdbx,
} from '../src/vault';
import { FAST_KDF, REPO_ROOT, TEST_PASSWORD } from './helpers';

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

const fixture = (name: string) =>
  readFileSync(resolve(REPO_ROOT, 'packages/core/test/fixtures', name), 'utf8');
const bytes = (text: string) => new TextEncoder().encode(text);

/** A vault with nested groups, TOTP, attributes, an attachment and history. */
async function sampleVault(): Promise<Kdbx> {
  const db = createVault({ name: 'Sample', password: TEST_PASSWORD, kdf: FAST_KDF });
  const work = createGroup(db, null, { name: 'Work' });
  const bank = createGroup(db, work, { name: 'Bank', notes: 'money "notes"' });
  await createFullEntry(db, null, {
    ...blank,
    title: 'Example, "quoted"',
    userName: 'user@example.com',
    password: 'p,"w"\n2',
    url: 'https://example.com/login',
    notes: 'line 1\nline 2 — 메모',
    icon: 5,
    tags: ['web'],
  });
  const id = await createFullEntry(
    db,
    bank,
    {
      ...blank,
      title: 'Bank <script>alert(1)</script>',
      userName: 'me',
      password: 'secret&<>',
      url: 'javascript:alert(1)',
      attributes: [
        {
          name: 'otp',
          value: 'otpauth://totp/Bank:me?secret=JBSWY3DPEHPK3PXP&period=30&digits=6&issuer=Bank',
          protected: true,
        },
        { name: 'Account <no>', value: '123\n456', protected: false },
      ],
    },
    { add: [{ name: 'card.png', data: new Uint8Array([1, 2, 3, 4]).buffer as ArrayBuffer }] },
  );
  await saveEntry(db, id, { notes: 'edited once' });
  return db;
}

describe('CSV parsing', () => {
  it('handles quotes, doubled quotes, separators, CRLF and line breaks in fields', () => {
    expect(parseCsv(BOM + 'a,"b,""c""",d\r\n"x\ny",,z\n\n')).toEqual([
      ['a', 'b,"c"', 'd'],
      ['x\ny', '', 'z'],
    ]);
    expect(parseCsv('a;b\n1;2', ';')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
    expect(detectSeparator('a;b;c\n1;2;3')).toBe(';');
    expect(detectSeparator('a\tb\n')).toBe('\t');
    expect(csvRow(['a', 'b"c', ''])).toBe('"a","b""c",""');
  });

  it('parses KeePassXC timestamps (seconds, milliseconds, ISO)', () => {
    expect(parseCsvTime('1700000000')!.toISOString()).toBe('2023-11-14T22:13:20.000Z');
    expect(parseCsvTime('1700000000000')!.toISOString()).toBe('2023-11-14T22:13:20.000Z');
    expect(parseCsvTime('2026-12-01T10:00:00Z')!.toISOString()).toBe('2026-12-01T10:00:00.000Z');
    expect(parseCsvTime('nope')).toBeNull();
  });
});

describe('CSV export → import round trip (KeePassXC columns)', () => {
  it('keeps group path, fields, TOTP, icon and times', async () => {
    const db = await sampleVault();
    const csv = exportCsv(db);
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual(CSV_EXPORT_HEADER);
    expect(rows).toHaveLength(3); // header + 2 entries, recycle bin left out
    expect(detectPreset(rows[0]!)).toBe('keepassxc');

    const mapping = guessMapping(rows[0]!);
    expect(mapping).toMatchObject({
      group: 0,
      title: 1,
      username: 2,
      password: 3,
      url: 4,
      notes: 5,
      totp: 6,
      icon: 7,
      modified: 8,
      created: 9,
    });
    const imported = importCsv(rows, mapping, { hasHeader: true, rootName: 'CSV Import' });
    // The common first path segment ("Sample") names the import root.
    expect(imported.getDefaultGroup().name).toBe('Sample');
    const before = summarizeEntries(db);
    const after = summarizeEntries(imported);
    expect(after.map((e) => [e.groupPath, e.title, e.userName, e.url, e.notes, e.icon])).toEqual(
      before.map((e) => [e.groupPath, e.title, e.userName, e.url, e.notes, e.icon]),
    );
    for (const entry of after) {
      const source = before.find((e) => e.title === entry.title)!;
      expect(Math.floor(entry.created / 1000)).toBe(Math.floor(source.created / 1000));
      expect(Math.floor(entry.modified / 1000)).toBe(Math.floor(source.modified / 1000));
    }
    const bank = findAnyEntry(imported, after.find((e) => e.title.startsWith('Bank'))!.id)!;
    expect(fieldValue(bank, 'Password')).toBe('secret&<>');
    const totp = readTotp((name) => (bank.fields.has(name) ? fieldValue(bank, name) : undefined));
    expect(totp).toMatchObject({ secret: 'JBSWY3DPEHPK3PXP', period: 30, digits: 6 });
    const example = findAnyEntry(imported, after.find((e) => e.title.startsWith('Example'))!.id)!;
    expect(fieldValue(example, 'Password')).toBe('p,"w"\n2');
  });

  it('imports Chrome/Edge and Firefox exports with their presets', () => {
    const chrome = parseCsv(
      'name,url,username,password,note\nexample.com,https://example.com/,user@example.com,pw1,hi\n',
    );
    expect(detectPreset(chrome[0]!)).toBe('chrome');
    const db1 = importCsv(chrome, guessMapping(chrome[0]!), {
      hasHeader: true,
      rootName: 'Chrome',
    });
    expect(summarizeEntries(db1)[0]).toMatchObject({
      title: 'example.com',
      userName: 'user@example.com',
      notes: 'hi',
    });

    const firefox = parseCsv(
      '"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"\n' +
        '"https://www.example.org","alice","pw2",,"https://www.example.org","{abc}","1700000000000","1700000001000","1700000002000"\n',
    );
    expect(detectPreset(firefox[0]!)).toBe('firefox');
    const db2 = importCsv(firefox, guessMapping(firefox[0]!), {
      hasHeader: true,
      rootName: 'Firefox',
      titleFromUrl: true,
    });
    expect(summarizeEntries(db2)[0]).toMatchObject({
      title: 'example.org',
      userName: 'alice',
      url: 'https://www.example.org',
      created: 1_700_000_000_000,
      modified: 1_700_000_002_000,
    });
  });
});

describe('XML export → import round trip', () => {
  it('keeps every entry field, attachment, history and group', async () => {
    // Saved and reopened first: KDBX and XML both store times in whole seconds.
    const db = await openVault(
      await saveVault(await sampleVault()),
      makeCredentials(TEST_PASSWORD),
    );
    const xml = await exportXml(db);
    expect(xml).toContain('<KeePassFile>');
    expect(xml).toContain('secret&amp;&lt;&gt;'); // plaintext, XML escaped
    const back = await importXml(xml);
    const before = summarizeEntries(db, { includeRecycleBin: true });
    const after = summarizeEntries(back, { includeRecycleBin: true });
    expect(after).toEqual(before);
    for (const entry of after) {
      expect(readEntry(back, entry.id)).toEqual(readEntry(db, entry.id));
      expect(entryHistory(back, entry.id)).toEqual(entryHistory(db, entry.id));
    }
    const bankId = after.find((e) => e.title.startsWith('Bank'))!.id;
    expect(attachmentData(back, bankId, 'card.png')).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(groupTree(back)).toEqual(groupTree(db));
  });

  it('rejects something that is not KeePass XML', async () => {
    await expect(importXml('<html></html>')).rejects.toBeInstanceOf(ImportError);
  });
});

describe('HTML export', () => {
  it('escapes vault text, links only http(s) and forbids scripts', async () => {
    const html = exportHtml(await sampleVault());
    expect(html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'"`);
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('Bank &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('secret&amp;&lt;&gt;');
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('<a href="https://example.com/login" rel="noreferrer">');
    expect(html).toContain('Account &lt;no&gt;');
    expect(html).toContain('123<br>456');
    expect(html).toContain('money &quot;notes&quot;');
    expect(html).toContain('Sample &rarr; Work &rarr; Bank');
  });
});

describe('Bitwarden JSON', () => {
  const plain = {
    encrypted: false,
    folders: [
      { id: 'f1', name: 'Social' },
      { id: 'f2', name: 'Social/Chat' },
    ],
    items: [
      {
        id: 'i1',
        folderId: 'f2',
        type: 1,
        name: 'Chat',
        notes: 'note',
        favorite: true,
        fields: [
          { name: 'Security question', value: 'blue', type: 0 },
          { name: 'Recovery', value: 'r-123', type: 1 },
        ],
        login: {
          uris: [{ uri: 'https://chat.example.com' }, { uri: 'https://m.chat.example.com' }],
          username: 'user@example.com',
          password: 'pw-chat',
          totp: 'JBSWY3DPEHPK3PXP',
        },
        passwordHistory: [{ lastUsedDate: '2025-01-02T03:04:05.000Z', password: 'old-pw' }],
        creationDate: '2024-05-06T07:08:09.000Z',
        revisionDate: '2025-02-03T04:05:06.000Z',
      },
      {
        id: 'i2',
        folderId: null,
        type: 3,
        name: 'Card',
        card: { cardholderName: 'Test User', number: '4111111111111111', code: '123' },
      },
    ],
  };

  it('maps folders, logins, extra URLs, TOTP, fields, history and times', async () => {
    const db = await importBitwarden(JSON.stringify(plain));
    expect(db.getDefaultGroup().name).toBe('Bitwarden Import');
    const rows = summarizeEntries(db);
    const chat = rows.find((r) => r.title === 'Chat')!;
    expect(chat).toMatchObject({
      groupPath: 'Social/Chat',
      userName: 'user@example.com',
      url: 'https://chat.example.com',
      tags: ['Favorite'],
      hasTotp: true,
      created: Date.parse('2024-05-06T07:08:09.000Z'),
      modified: Date.parse('2025-02-03T04:05:06.000Z'),
    });
    const data = readEntry(db, chat.id)!;
    expect(data.password).toBe('pw-chat');
    expect(data.attributes).toEqual(
      expect.arrayContaining([
        { name: 'KP2A_URL_1', value: 'https://m.chat.example.com', protected: false },
        { name: 'Security question', value: 'blue', protected: false },
        { name: 'Recovery', value: 'r-123', protected: true },
      ]),
    );
    expect(entryHistory(db, chat.id)).toHaveLength(1);
    const card = readEntry(db, rows.find((r) => r.title === 'Card')!.id)!;
    // M10: a typed card; its number is protected like the code.
    expect(card.type).toBe('card');
    expect(card.attributes).toEqual(
      expect.arrayContaining([
        { name: 'card_number', value: '4111111111111111', protected: true },
        { name: 'card_code', value: '123', protected: true },
      ]),
    );
  });

  it('decrypts real password-protected exports (PBKDF2 and Argon2id)', async () => {
    for (const name of ['bitwarden-encrypted-pbkdf2.json', 'bitwarden-encrypted-argon2id.json']) {
      const db = await importBitwarden(fixture(name), 'a');
      expect(summarizeEntries(db)).toEqual([
        expect.objectContaining({
          title: 'KeePassXC',
          userName: 'keepassxc',
          url: 'https://keepassxc.org',
        }),
      ]);
    }
  });

  it('refuses a wrong password and tampered data', async () => {
    await expect(
      importBitwarden(fixture('bitwarden-encrypted-pbkdf2.json'), 'b'),
    ).rejects.toMatchObject({
      code: 'wrong_password',
    });
    const tampered = JSON.parse(fixture('bitwarden-encrypted-pbkdf2.json')) as { data: string };
    tampered.data = tampered.data.replace(/\|[^|]{8}/, '|AAAAAAAA');
    await expect(importBitwarden(JSON.stringify(tampered), 'a')).rejects.toMatchObject({
      code: 'bitwarden_corrupt',
    });
    await expect(importBitwarden('{not json')).rejects.toMatchObject({ code: 'invalid_json' });
  });
});

describe('1Password 1PUX', () => {
  it('reads vaults, login fields, sections, TOTP, attachments and the vault icon', async () => {
    const exportData = {
      accounts: [
        {
          vaults: [
            {
              attrs: { name: 'Personal', avatar: 'avatar.png' },
              items: [
                {
                  favIndex: 1,
                  createdAt: 1_700_000_000,
                  updatedAt: 1_700_000_100,
                  state: 'active',
                  overview: {
                    title: 'Mail',
                    url: 'https://mail.example.com',
                    urls: [
                      { url: 'https://mail.example.com' },
                      { url: 'https://webmail.example.com' },
                    ],
                    tags: ['work'],
                  },
                  details: {
                    loginFields: [
                      { designation: 'username', value: 'user@example.com' },
                      { designation: 'password', value: 'pw-mail' },
                    ],
                    notesPlain: 'plain notes',
                    sections: [
                      {
                        title: 'Extra',
                        fields: [
                          { title: 'PIN', id: 'pin', value: { concealed: '9999' } },
                          { title: 'one-time', id: 'otp', value: { totp: 'JBSWY3DPEHPK3PXP' } },
                          {
                            title: 'scan',
                            id: 'f',
                            value: { file: { fileName: 'scan.txt', documentId: 'doc1' } },
                          },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    };
    const zip = zipSync({
      'export.data': bytes(JSON.stringify(exportData)),
      'files/doc1__scan.txt': bytes('scanned'),
      'files/avatar.png': new Uint8Array([9, 9]),
    });
    const db = await importOnePux(zip);
    const [row] = summarizeEntries(db);
    expect(row).toMatchObject({
      groupPath: 'Personal',
      title: 'Mail',
      userName: 'user@example.com',
      url: 'https://mail.example.com',
      notes: 'plain notes',
      tags: ['work', 'Favorite'],
      hasTotp: true,
      created: 1_700_000_000_000,
      modified: 1_700_000_100_000,
    });
    const data = readEntry(db, row!.id)!;
    expect(data.password).toBe('pw-mail');
    expect(data.attributes).toEqual(
      expect.arrayContaining([
        { name: 'KP2A_URL_1', value: 'https://webmail.example.com', protected: false },
        { name: 'Extra_PIN', value: '9999', protected: true },
      ]),
    );
    expect(new TextDecoder().decode(attachmentData(db, row!.id, 'scan.txt')!)).toBe('scanned');
    expect(groupTree(db).children[0]!.customIconId).not.toBeNull();
  });

  it('refuses a zip without export.data', async () => {
    await expect(importOnePux(zipSync({ 'a.txt': bytes('x') }))).rejects.toMatchObject({
      code: 'onepux_missing_export',
    });
    await expect(importOnePux(bytes('not a zip'))).rejects.toMatchObject({ code: 'invalid_zip' });
  });
});

describe('Proton Pass', () => {
  const data = {
    encrypted: false,
    userId: 'u',
    version: '1.0.0',
    vaults: {
      v1: {
        name: 'Personal',
        description: 'my vault',
        items: [
          {
            itemId: 'a',
            pinned: true,
            state: 1,
            createTime: 1_700_000_000,
            modifyTime: 1_700_000_500,
            data: {
              type: 'login',
              metadata: { name: 'Shop', note: 'n' },
              content: {
                itemEmail: 'user@example.com',
                itemUsername: '',
                password: 'pw-shop',
                urls: ['https://shop.example.com', 'https://shop.example.net'],
                totpUri: 'otpauth://totp/Shop:user?secret=JBSWY3DPEHPK3PXP',
              },
              extraFields: [{ fieldName: 'Code', type: 'hidden', data: { content: '42' } }],
            },
          },
          {
            itemId: 'b',
            state: 2,
            data: {
              type: 'wifi',
              metadata: { name: 'Home WiFi', note: '' },
              content: { ssid: 'net', password: 'wifi-pw', security: 'WPA2' },
            },
          },
        ],
      },
    },
  };

  it('reads JSON and the zip around it', () => {
    for (const input of [
      bytes(JSON.stringify(data)),
      zipSync({ 'Proton Pass/data.json': bytes(JSON.stringify(data)) }),
    ]) {
      const db = importProtonPass(input);
      const rows = summarizeEntries(db);
      expect(rows.find((r) => r.title === 'Shop')).toMatchObject({
        groupPath: 'Personal',
        userName: 'user@example.com',
        url: 'https://shop.example.com',
        tags: ['Favorite'],
        hasTotp: true,
        created: 1_700_000_000_000,
      });
      const wifi = rows.find((r) => r.title === 'Home WiFi')!;
      expect(wifi).toMatchObject({ userName: 'net', expires: true });
      expect(readEntry(db, wifi.id)!.attributes).toEqual([
        { name: 'wifi_security', value: 'WPA2', protected: false },
      ]);
    }
  });

  it('refuses encrypted exports', () => {
    expect(() => importProtonPass(bytes(JSON.stringify({ encrypted: true, vaults: {} })))).toThrow(
      ImportError,
    );
    expect(() => importProtonPass(bytes('-----BEGIN PGP MESSAGE-----'))).toThrow(ImportError);
  });
});

describe('KDBX import into the open vault', () => {
  it('copies groups, entries, attachments and history under new UUIDs, fixing references', async () => {
    const source = await sampleVault();
    const sourceRows = summarizeEntries(source);
    const original = findAnyEntry(source, sourceRows[0]!.id)!;
    const refId = await createFullEntry(source, null, {
      ...blank,
      title: 'Ref',
      password: `{REF:P@I:${uuidHex(original.uuid)}}`,
    });
    const file = await saveVault(source);

    const target = createVault({ name: 'Target', password: 'other', kdf: FAST_KDF });
    const into = createGroup(target, null, { name: 'Imported' });
    const opened = await importKdbx(file, TEST_PASSWORD);
    const result = copyIntoVault(target, into, opened);
    expect(result).toMatchObject({ entries: 3, groups: 2 });

    // Importing the same file twice must not collide.
    copyIntoVault(target, into, await importKdbx(file, TEST_PASSWORD));
    const rows = summarizeEntries(target);
    expect(rows).toHaveLength(6);
    expect(new Set(rows.map((r) => r.id)).size).toBe(6);
    expect(rows.every((r) => !sourceRows.some((s) => s.id === r.id))).toBe(true);

    const copiedRef = rows.find(
      (r) => r.title === 'Ref' && r.groupPath.startsWith('Imported/Sample'),
    )!;
    const copied = findAnyEntry(target, copiedRef.id)!;
    const reference = fieldValue(copied, 'Password');
    expect(reference).not.toContain(uuidHex(original.uuid));
    const reopened = await (
      await import('../src/vault')
    ).openVault(await saveVault(target), (await import('../src/vault')).makeCredentials('other'));
    const { fillValues } = await import('../src/vault');
    expect(fillValues(reopened, copiedRef.id)!.password).toBe('p,"w"\n2');
    const bank = rows.find((r) => r.title.startsWith('Bank'))!;
    expect(attachmentData(reopened, bank.id, 'card.png')).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect(entryHistory(reopened, bank.id)).toHaveLength(1);
    expect(refId).toBeTruthy();
  });

  it('fails on a wrong password', async () => {
    const file = await saveVault(await sampleVault());
    await expect(importKdbx(file, 'wrong')).rejects.toBeInstanceOf(kdbxweb.KdbxError);
  });
});

describe('format detection', () => {
  it('detects by content and name', async () => {
    const kdbx = new Uint8Array(
      await saveVault(createVault({ name: 'x', password: 'x', kdf: FAST_KDF })),
    );
    expect(detectFormat('a.kdbx', kdbx)).toBe('kdbx');
    expect(detectFormat('a.1pux', zipSync({ 'export.data': bytes('{}') }))).toBe('onepux');
    expect(detectFormat('a.zip', zipSync({ 'data.json': bytes('{}') }))).toBe('protonpass');
    expect(detectFormat('a.xml', bytes('<?xml version="1.0"?><KeePassFile/>'))).toBe('xml');
    expect(detectFormat('a.json', bytes('{"encrypted":false,"folders":[],"items":[]}'))).toBe(
      'bitwarden',
    );
    expect(detectFormat('a.json', bytes('{"encrypted":false,"vaults":{}}'))).toBe('protonpass');
    expect(detectFormat('a.csv', bytes('name,url\n'))).toBe('csv');
  });
});
