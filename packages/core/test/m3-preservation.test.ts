/**
 * M3 acceptance: a vault made by KeePassXC keeps every field after this
 * project's M3 operations (edit with history, attachments, groups, clone,
 * move, recycle bin, saved search, settings).
 *
 * - With keepassxc-cli (CI): a rich vault is imported by KeePassXC itself
 *   (`keepassxc-cli import`), changed here, and both files are exported by
 *   KeePassXC (`export -f xml`): everything not touched on purpose is
 *   identical in KeePassXC's own view. Attachments are read with
 *   `attachment-export`, because KeePassXC's XML export of a KDBX 4 file
 *   leaves their data out. KeePassXC's CSV export and ours carry the same
 *   values, and KeePassXC reads our XML export, attachments included.
 * - Without it: the same check on keepassxc/share/demo.kdbx (made by
 *   KeePassXC) through kdbxweb, when the reference copy is present.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as kdbxweb from 'kdbxweb';
import { afterAll, describe, expect, it } from 'vitest';
import { exportCsv, exportXml, parseCsv } from '../src/io';
import { defaultTotp, totpAttributes } from '../src/totp';
import {
  applyGeneralSettings,
  cloneEntry,
  createFullEntry,
  createGroup,
  createVault,
  deleteEntries,
  fieldValue,
  isInRecycleBin,
  makeCredentials,
  moveEntries,
  openVault,
  readEntry,
  recycleBin,
  saveEntry,
  saveSearch,
  saveVault,
  uuidHex,
  type Kdbx,
  type KdbxEntry,
  type KdbxGroup,
} from '../src/vault';
import { FAST_KDF, readFixture, toArrayBuffer } from './helpers';

const PASSWORD = 'interop pass phrase 2026';

// ------------------------------------------------------------------ snapshot

const sha = (data: ArrayBuffer | Uint8Array) =>
  createHash('sha256')
    .update(data instanceof Uint8Array ? data : new Uint8Array(data))
    .digest('hex');

function bytesOf(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (value instanceof kdbxweb.ProtectedValue) return value.getBinary();
  if (value && typeof value === 'object' && 'value' in value) {
    return bytesOf((value as { value: unknown }).value);
  }
  return new Uint8Array();
}

const time = (date: Date | undefined) => (date ? Math.floor(date.getTime() / 1000) : null);

function iconHash(db: Kdbx, uuid: kdbxweb.KdbxUuid | undefined): string | null {
  if (!uuid || uuid.empty) return null;
  const icon = db.meta.customIcons.get(uuid.id);
  return icon ? sha(icon.data) : `missing:${uuid.id}`;
}

function customData(map: kdbxweb.KdbxCustomDataMap | undefined): Record<string, string> {
  return Object.fromEntries([...(map ?? [])].map(([key, item]) => [key, item.value ?? '']).sort());
}

function entrySnap(db: Kdbx, entry: KdbxEntry, withHistory = true): Record<string, unknown> {
  return {
    fields: Object.fromEntries(
      [...entry.fields]
        .map(([name, value]) => {
          const text = typeof value === 'string' ? value : value.getText();
          // An empty value has nothing to protect; XML readers drop the flag.
          return [name, { value: text, protected: text !== '' && typeof value !== 'string' }];
        })
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    ),
    tags: [...entry.tags].sort(),
    icon: entry.icon ?? 0,
    customIcon: iconHash(db, entry.customIcon),
    fg: (entry.fgColor ?? '').toLowerCase(),
    bg: (entry.bgColor ?? '').toLowerCase(),
    overrideUrl: entry.overrideUrl ?? '',
    times: {
      created: time(entry.times.creationTime),
      modified: time(entry.times.lastModTime),
      accessed: time(entry.times.lastAccessTime),
      expiry: time(entry.times.expiryTime),
      expires: Boolean(entry.times.expires),
      usage: entry.times.usageCount ?? 0,
      moved: time(entry.times.locationChanged),
    },
    autoType: {
      enabled: entry.autoType.enabled,
      obfuscation: entry.autoType.obfuscation,
      sequence: entry.autoType.defaultSequence ?? '',
      items: entry.autoType.items.map((item) => [item.window, item.keystrokeSequence]),
    },
    binaries: Object.fromEntries(
      [...entry.binaries].map(([name, value]) => [name, sha(bytesOf(value))]).sort(),
    ),
    customData: customData(entry.customData),
    parent: entry.parentGroup?.uuid.id ?? null,
    ...(withHistory ? { history: entry.history.map((item) => entrySnap(db, item, false)) } : {}),
  };
}

function groupSnap(db: Kdbx, group: KdbxGroup): Record<string, unknown> {
  return {
    name: group.name ?? '',
    notes: group.notes ?? '',
    icon: group.icon ?? 0,
    customIcon: iconHash(db, group.customIcon),
    times: {
      created: time(group.times.creationTime),
      modified: time(group.times.lastModTime),
      expiry: time(group.times.expiryTime),
      expires: Boolean(group.times.expires),
    },
    enableAutoType: group.enableAutoType ?? null,
    enableSearching: group.enableSearching ?? null,
    defaultAutoTypeSeq: group.defaultAutoTypeSeq ?? '',
    customData: customData(group.customData),
    parent: group.parentGroup?.uuid.id ?? null,
    children: group.groups.map((child) => child.uuid.id),
  };
}

interface Snapshot {
  groups: Map<string, Record<string, unknown>>;
  entries: Map<string, Record<string, unknown>>;
}

function snapshot(db: Kdbx): Snapshot {
  const groups = new Map<string, Record<string, unknown>>();
  const entries = new Map<string, Record<string, unknown>>();
  for (const group of db.getDefaultGroup().allGroups()) {
    groups.set(group.uuid.id, groupSnap(db, group));
    for (const entry of group.entries) entries.set(entry.uuid.id, entrySnap(db, entry));
  }
  return { groups, entries };
}

// ------------------------------------------------------------- M3 changes

interface Applied {
  edited: string;
  moved: string;
  recycled: string;
  newGroup: string;
  newEntries: string[];
  /** Groups whose child list changes (they gain the new group). */
  parentsChanged: string[];
}

/** Applies M3 operations to a few chosen items of a KeePassXC-made vault. */
async function applyM3(db: Kdbx): Promise<Applied> {
  const live = [...db.getDefaultGroup().allEntries()].filter((entry) => !isInRecycleBin(db, entry));
  expect(live.length).toBeGreaterThanOrEqual(3);
  const [edited, moved, recycled] = live as [KdbxEntry, KdbxEntry, KdbxEntry];
  const before = readEntry(db, edited.uuid.id)!;
  await saveEntry(
    db,
    edited.uuid.id,
    {
      notes: `${before.notes}\nedited by HA Secure KeyPass`,
      attributes: [
        ...before.attributes,
        { name: 'Added in M3', value: 'm3-value', protected: true },
      ],
    },
    { add: [{ name: 'm3.txt', data: toArrayBuffer(new TextEncoder().encode('added')) }] },
  );
  const root = db.getDefaultGroup();
  const newGroup = createGroup(db, null, { name: 'Added by M3', notes: 'n', icon: 61 });
  const added = await createFullEntry(db, newGroup, {
    title: 'New in M3',
    userName: 'user@example.com',
    password: 'new-m3-pw',
    url: 'https://example.com',
    notes: '',
    tags: ['m3'],
    expires: false,
    expiryTime: null,
    icon: 0,
    customIconId: null,
    fgColor: '',
    bgColor: '',
    attributes: [],
  });
  const clone = cloneEntry(db, moved.uuid.id, {
    titleSuffix: ' - Clone',
    references: true,
    includeHistory: true,
  })!;
  moveEntries(db, [moved.uuid.id], newGroup);
  deleteEntries(db, [recycled.uuid.id]);
  saveSearch(db, 'M3 search', 'tag:m3');
  applyGeneralSettings(db, { description: 'touched by M3' });
  const bin = recycleBin(db)!;
  return {
    edited: edited.uuid.id,
    moved: moved.uuid.id,
    recycled: recycled.uuid.id,
    newGroup,
    newEntries: [added, clone],
    parentsChanged: [root.uuid.id, bin.uuid.id],
  };
}

function expectPreserved(before: Snapshot, after: Snapshot, applied: Applied): void {
  const touched = new Set([applied.edited, applied.moved, applied.recycled]);
  for (const [id, snap] of before.entries) {
    if (touched.has(id)) continue;
    expect(
      after.entries.get(id),
      `entry ${(snap.fields as Record<string, { value: string }>).Title?.value}`,
    ).toEqual(snap);
  }
  for (const [id, snap] of before.groups) {
    const next = after.groups.get(id);
    expect(next, `group ${snap.name as string}`).toBeDefined();
    if (applied.parentsChanged.includes(id)) {
      const { children: _a, ...restBefore } = snap;
      const { children: _b, ...restAfter } = next!;
      expect(restAfter, `group ${snap.name as string}`).toEqual(restBefore);
    } else {
      expect(next, `group ${snap.name as string}`).toEqual(snap);
    }
  }
  // The edited entry: old state in history, new values present, the rest kept.
  const old = before.entries.get(applied.edited)!;
  const edited = after.entries.get(applied.edited)!;
  const fields = edited.fields as Record<string, { value: string; protected: boolean }>;
  expect(fields['Added in M3']).toEqual({ value: 'm3-value', protected: true });
  expect(fields.Notes!.value).toContain('edited by HA Secure KeyPass');
  const history = edited.history as Record<string, unknown>[];
  expect(history).toHaveLength((old.history as unknown[]).length + 1);
  // History items have no parent group; everything else is the old state.
  const { history: _h, times: oldTimes, parent: _p, ...oldRest } = old;
  const { times: lastTimes, parent: _q, ...lastRest } = history.at(-1)!;
  expect(lastRest).toEqual(oldRest);
  expect((lastTimes as { created: number }).created).toBe(
    (oldTimes as { created: number }).created,
  );
  for (const [name, value] of Object.entries(old.fields as Record<string, unknown>)) {
    if (name !== 'Notes') expect(fields[name], name).toEqual(value);
  }
  expect(Object.keys(edited.binaries as object)).toContain('m3.txt');
  // Moved and recycled entries keep their content.
  for (const id of [applied.moved, applied.recycled]) {
    const { parent: _p1, times: t1, ...a } = before.entries.get(id)!;
    const { parent: _p2, times: t2, ...b } = after.entries.get(id)!;
    expect(b).toEqual(a);
    expect((t2 as { modified: number }).modified).toBe((t1 as { modified: number }).modified);
  }
  expect(after.entries.get(applied.moved)!.parent).toBe(applied.newGroup);
  for (const id of applied.newEntries) expect(after.entries.has(id)).toBe(true);
  expect(after.groups.get(applied.newGroup)).toMatchObject({ name: 'Added by M3', icon: 61 });
}

// ---------------------------------------------------------- demo.kdbx path

describe('KeePassXC demo.kdbx keeps every field (kdbxweb view)', () => {
  const demo = readFixture('keepassxc/share/demo.kdbx');

  it.skipIf(!demo)('after M3 operations and a save', async () => {
    const db = await openVault(demo!, makeCredentials('secret'));
    const before = snapshot(db);
    const applied = await applyM3(db);
    const reopened = await openVault(await saveVault(db), makeCredentials('secret'));
    expectPreserved(before, snapshot(reopened), applied);
  });
});

// ------------------------------------------------------- keepassxc-cli path

const CLI = process.env.KEEPASSXC_CLI ?? 'keepassxc-cli';
const available = spawnSync(CLI, ['--version'], { encoding: 'utf8' }).status === 0;
const dir = available ? mkdtempSync(join(tmpdir(), 'haskp-m3-')) : '';

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function cli([command, ...rest]: string[], stdinLines: string[]): string {
  const args = [command!, '-q', ...rest];
  const result = spawnSync(CLI, args, {
    input: `${stdinLines.join('\n')}\n`,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`keepassxc-cli ${args[0]} failed (${result.status}): ${result.stderr}`);
  }
  return result.stdout;
}

let exportCount = 0;

/**
 * Attachments of current entries as KeePassXC itself reads them. Written to
 * a file with `attachment-export`: `--stdout` goes through a text stream and
 * changes bytes that are not UTF-8. Entries are found by path.
 */
function keepassxcAttachments(file: string, db: Kdbx): Map<string, Record<string, string>> {
  const found = new Map<string, Record<string, string>>();
  const walk = (group: KdbxGroup, path: string): void => {
    for (const entry of group.entries) {
      const names = [...entry.binaries.keys()].sort();
      if (names.length === 0) continue;
      const binaries: Record<string, string> = {};
      for (const name of names) {
        const target = join(dir, `attachment-${++exportCount}`);
        cli(
          ['attachment-export', file, `${path}${fieldValue(entry, 'Title')}`, name, target],
          [PASSWORD],
        );
        binaries[name] = sha(readFileSync(target));
      }
      found.set(entry.uuid.id, binaries);
    }
    for (const child of group.groups) walk(child, `${path}${child.name ?? ''}/`);
  };
  walk(db.getDefaultGroup(), '/');
  return found;
}

/** A vault using every KDBX feature this project edits or must keep. */
async function richVault(): Promise<Kdbx> {
  const db = createVault({ name: 'Interop', password: PASSWORD, kdf: FAST_KDF });
  db.meta.desc = 'Synthetic data for the M3 interop test';
  db.meta.defaultUser = 'user@example.com';
  const icon = kdbxweb.KdbxUuid.random();
  db.meta.customIcons.set(icon.id, {
    data: toArrayBuffer(
      Uint8Array.from(
        atob(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        ),
        (c) => c.charCodeAt(0),
      ),
    ),
  });
  const root = db.getDefaultGroup();
  const work = db.createGroup(root, 'Work');
  work.notes = 'work notes\nline 2';
  work.icon = 37;
  work.enableSearching = false;
  work.defaultAutoTypeSeq = '{USERNAME}{TAB}{PASSWORD}';
  work.customData = new Map([['plugin-group', { value: 'g' }]]);
  const banks = db.createGroup(work, 'Banks');
  banks.customIcon = icon;
  banks.times.expires = true;
  banks.times.expiryTime = new Date('2030-01-01T00:00:00Z');
  const personal = db.createGroup(root, 'Personal');

  const bank = db.createEntry(banks);
  bank.fields.set('Title', 'Example Bank');
  bank.fields.set('UserName', 'user@example.com');
  bank.fields.set('Password', kdbxweb.ProtectedValue.fromString('bank-pw-1'));
  bank.fields.set('URL', 'https://bank.example.com/login');
  bank.fields.set('Notes', '메모 첫 줄\nsecond line');
  bank.fields.set('PIN', kdbxweb.ProtectedValue.fromString('4321'));
  bank.fields.set('Account', '123-456');
  bank.fields.set('KP2A_URL_1', 'https://m.bank.example.com');
  for (const item of totpAttributes(
    defaultTotp('JBSWY3DPEHPK3PXP'),
    'Example Bank',
    'user@example.com',
  ).set) {
    bank.fields.set(
      item.name,
      item.protected ? kdbxweb.ProtectedValue.fromString(item.value) : item.value,
    );
  }
  bank.tags = ['bank', 'money'];
  bank.icon = 37;
  bank.customIcon = icon;
  bank.fgColor = '#112233';
  bank.bgColor = '#ffeedd';
  bank.overrideUrl = 'cmd://example';
  bank.times.expires = true;
  bank.times.expiryTime = new Date('2031-02-03T04:05:06Z');
  bank.times.usageCount = 7;
  bank.autoType = {
    enabled: false,
    obfuscation: 1,
    defaultSequence: '{USERNAME}{TAB}{PASSWORD}{ENTER}',
    items: [{ window: 'Example Bank*', keystrokeSequence: '{PASSWORD}{ENTER}' }],
  };
  bank.binaries.set(
    'statement.txt',
    await db.createBinary(toArrayBuffer(new TextEncoder().encode('statement'))),
  );
  bank.binaries.set(
    'blob.bin',
    await db.createBinary(toArrayBuffer(new Uint8Array([0, 1, 2, 255]))),
  );
  bank.customData = new Map([
    [
      'KeePassXC-Browser Settings',
      { value: '{"Allow":["https://bank.example.com"],"Deny":[],"Realm":""}' },
    ],
    ['BrowserHideEntry', { value: 'false' }],
  ]);
  bank.times.creationTime = new Date('2024-01-02T03:04:05Z');
  bank.times.lastModTime = new Date('2024-02-03T04:05:06Z');
  bank.pushHistory();
  bank.fields.set('Password', kdbxweb.ProtectedValue.fromString('bank-pw-2'));
  bank.times.lastModTime = new Date('2024-03-04T05:06:07Z');
  bank.pushHistory();
  bank.fields.set('Password', kdbxweb.ProtectedValue.fromString('bank-pw-3'));
  bank.times.lastModTime = new Date('2024-04-05T06:07:08Z');
  bank.times.lastAccessTime = new Date('2024-04-05T06:07:08Z');

  const mail = db.createEntry(personal);
  mail.fields.set('Title', 'Example Mail');
  mail.fields.set('UserName', 'mail@example.com');
  mail.fields.set('Password', kdbxweb.ProtectedValue.fromString('mail-pw'));
  mail.fields.set('URL', 'https://mail.example.com');
  mail.fields.set(
    'TOTP Seed',
    kdbxweb.ProtectedValue.fromString('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'),
  );
  mail.fields.set('TOTP Settings', '30;8');
  mail.tags = ['mail'];

  const ref = db.createEntry(personal);
  ref.fields.set('Title', 'Reference');
  ref.fields.set('UserName', `{REF:U@I:${uuidHex(bank.uuid)}}`);
  ref.fields.set('Password', kdbxweb.ProtectedValue.fromString(`{REF:P@I:${uuidHex(bank.uuid)}}`));

  const plain = db.createEntry(root);
  plain.fields.set('Title', 'Router');
  plain.fields.set('UserName', 'admin');
  plain.fields.set('Password', kdbxweb.ProtectedValue.fromString('router-pw'));
  plain.fields.set('URL', 'http://192.0.2.1');

  const gone = db.createEntry(root);
  gone.fields.set('Title', 'Already deleted');
  db.remove(gone);
  for (const entry of db.getDefaultGroup().allEntries()) {
    for (const date of [
      'creationTime',
      'lastModTime',
      'lastAccessTime',
      'locationChanged',
    ] as const) {
      const value = entry.times[date];
      if (value) entry.times[date] = new Date(Math.floor(value.getTime() / 1000) * 1000);
    }
  }
  return db;
}

it.runIf(process.env.HASKP_REQUIRE_KEEPASSXC === '1')('keepassxc-cli is installed', () => {
  expect(available).toBe(true);
});

describe.skipIf(!available)('KeePassXC-made vault keeps every field (KeePassXC view)', () => {
  it('after M3 operations, as KeePassXC exports it', async () => {
    const source = await richVault();
    const xmlFile = join(dir, 'source.xml');
    writeFileSync(xmlFile, await source.saveXml(true));
    const madeByKeePassXC = join(dir, 'made-by-keepassxc.kdbx');
    cli(['import', '--set-password', '-t', '200', xmlFile, madeByKeePassXC], [PASSWORD, PASSWORD]);

    const credentials = () => makeCredentials(PASSWORD);
    const viewOf = async (file: string) => {
      const view = snapshot(
        await kdbxweb.Kdbx.loadXml(cli(['export', '-f', 'xml', file], [PASSWORD]), credentials()),
      );
      // KeePassXC's XML export of a KDBX 4 file has no attachment data
      // (Meta/Binaries is KDBX 3 only; KdbxWriter::extractDatabase passes an
      // empty binary map). Take the attachments from the file itself, and
      // check that KeePassXC reads the same bytes for every current entry.
      const fromFile = await openVault(toArrayBuffer(readFileSync(file)), credentials());
      const own = snapshot(fromFile);
      const readByKeePassXC = keepassxcAttachments(file, fromFile);
      for (const [id, entry] of view.entries) {
        const stored = own.entries.get(id)!;
        expect(readByKeePassXC.get(id) ?? {}, `attachments of ${id} in KeePassXC`).toEqual(
          stored.binaries,
        );
        entry.binaries = stored.binaries;
        const history = entry.history as Record<string, unknown>[];
        const storedHistory = stored.history as Record<string, unknown>[];
        expect(history).toHaveLength(storedHistory.length);
        history.forEach((item, index) => (item.binaries = storedHistory[index]!.binaries));
      }
      return view;
    };

    // KeePassXC read our XML: every entry and group arrived.
    const before = await viewOf(madeByKeePassXC);
    const sourceSnap = snapshot(source);
    expect([...before.entries.keys()].sort()).toEqual([...sourceSnap.entries.keys()].sort());
    for (const [id, snap] of sourceSnap.entries) {
      expect(before.entries.get(id)!.fields, `fields of ${id}`).toEqual(snap.fields);
      expect(before.entries.get(id)!.binaries).toEqual(snap.binaries);
      expect((before.entries.get(id)!.history as unknown[]).length).toBe(
        (snap.history as unknown[]).length,
      );
    }

    // Changed here, saved, and seen again by KeePassXC.
    const db = await openVault(toArrayBuffer(readFileSync(madeByKeePassXC)), credentials());
    const applied = await applyM3(db);
    const changed = join(dir, 'changed-by-haskp.kdbx');
    writeFileSync(changed, new Uint8Array(await saveVault(db)));
    const after = await viewOf(changed);
    expectPreserved(before, after, applied);

    // KeePassXC resolves the clone's references to the original.
    const [, clone] = applied.newEntries;
    const cloneTitle = fieldValue(
      [...db.getDefaultGroup().allEntries()].find((e) => e.uuid.id === clone)!,
      'Title',
    );
    expect(cli(['show', '-s', '-a', 'Password', changed, cloneTitle], [PASSWORD]).trim()).toBe(
      fieldValue(
        [...db.getDefaultGroup().allEntries()].find((e) => e.uuid.id === applied.moved)!,
        'Password',
      ),
    );
  });

  it('our CSV export carries the same values as KeePassXC’s', async () => {
    const source = await richVault();
    const xmlFile = join(dir, 'csv-source.xml');
    writeFileSync(xmlFile, await source.saveXml(true));
    const file = join(dir, 'csv.kdbx');
    cli(['import', '--set-password', '-t', '200', xmlFile, file], [PASSWORD, PASSWORD]);
    const db = await openVault(toArrayBuffer(readFileSync(file)), makeCredentials(PASSWORD));
    const binName = recycleBin(db)?.name ?? 'Recycle Bin';

    const theirs = parseCsv(cli(['export', '-f', 'csv', file], [PASSWORD]));
    const ours = parseCsv(exportCsv(db));
    const header = theirs[0]!;
    const index = (rows: string[][], name: string) => rows[0]!.indexOf(name);
    const rowsTheirs = theirs.slice(1).filter((row) => !row[0]!.split('/').includes(binName));
    const rowsOurs = ours.slice(1);
    expect(rowsOurs).toHaveLength(rowsTheirs.length);
    for (const name of header) {
      const column = index(ours, name);
      expect(column, `column ${name}`).toBeGreaterThanOrEqual(0);
      expect(
        rowsOurs.map((row) => row[column]),
        `column ${name}`,
      ).toEqual(rowsTheirs.map((row) => row[index(theirs, name)]));
    }
  });

  it('KeePassXC imports our XML export with every entry', async () => {
    const source = await richVault();
    const xmlFile = join(dir, 'ours.xml');
    writeFileSync(xmlFile, await exportXml(source));
    const file = join(dir, 'from-our-xml.kdbx');
    cli(['import', '--set-password', '-t', '200', xmlFile, file], [PASSWORD, PASSWORD]);
    const reread = snapshot(
      await kdbxweb.Kdbx.loadXml(
        cli(['export', '-f', 'xml', file], [PASSWORD]),
        makeCredentials(PASSWORD),
      ),
    );
    const original = snapshot(source);
    for (const [id, snap] of original.entries) {
      expect(reread.entries.get(id)?.fields, `entry ${id}`).toEqual(snap.fields);
    }
    // Attachments travel in our XML (Meta/Binaries) and KeePassXC keeps them.
    const imported = await openVault(toArrayBuffer(readFileSync(file)), makeCredentials(PASSWORD));
    const attachments = keepassxcAttachments(file, imported);
    for (const [id, snap] of original.entries) {
      if (Object.keys(snap.binaries as object).length === 0) continue;
      expect(attachments.get(id), `attachments of ${id}`).toEqual(snap.binaries);
    }
  });
});
