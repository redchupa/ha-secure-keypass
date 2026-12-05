/**
 * M9: linked vaults (AutoOpen) and group containers (KeeShare export/import).
 */
import { zipSync } from 'fflate';
import * as kdbxweb from 'kdbxweb';
import { describe, expect, it } from 'vitest';
import {
  CONTAINER_FILE_NAME,
  ContainerError,
  containerDatabase,
  exportGroupContainer,
  mergeContainer,
  readContainer,
} from '../src/io/keeshare';
import {
  AUTO_OPEN_GROUP,
  autoOpenTargets,
  entryVaultLink,
  parseVaultUrl,
  vaultUrl,
} from '../src/vault/autoopen';
import { uuidHex } from '../src/vault/entry-data';
import { createVault, openVault, saveVault, type Kdbx, type KdbxGroup } from '../src/vault/kdbx';
import { FAST_KDF } from './helpers';

const VAULT_A = 'a'.repeat(32);
const VAULT_B = 'b'.repeat(32);

function vault(name = 'Vault'): Kdbx {
  return createVault({ name, password: 'pw', kdf: FAST_KDF });
}

function entry(db: Kdbx, group: KdbxGroup, fields: Record<string, string>) {
  const item = db.createEntry(group);
  for (const [name, value] of Object.entries(fields)) {
    item.fields.set(name, name === 'Password' ? kdbxweb.ProtectedValue.fromString(value) : value);
  }
  item.times.update();
  return item;
}

const text = (value: kdbxweb.KdbxEntryField | undefined) =>
  value === undefined ? '' : typeof value === 'string' ? value : value.getText();

describe('AutoOpen', () => {
  it('reads haskp://vault/ entries in the root AutoOpen group by KeePassXC rules', () => {
    const db = vault();
    const group = db.createGroup(db.getDefaultGroup(), AUTO_OPEN_GROUP);
    entry(db, group, { Title: 'B', URL: vaultUrl(VAULT_B), Password: 'secret-b' });
    entry(db, group, { Title: 'dup', URL: vaultUrl(VAULT_B), Password: 'other' });
    entry(db, group, { Title: 'no url', Password: 'x' });
    entry(db, group, { Title: 'no password', URL: vaultUrl(VAULT_A) });
    entry(db, group, { Title: 'file', URL: 'kdbx://C:/vaults/x.kdbx', Password: 'x' });
    entry(db, group, { Title: 'key file', URL: vaultUrl(VAULT_A), UserName: 'C:/k.keyx' });
    entry(db, group, {
      Title: 'device',
      URL: vaultUrl('c'.repeat(32)),
      Password: '{REF:P@T:B}',
      IfDevice: 'laptop',
    });

    const targets = autoOpenTargets(db);
    expect(targets.map((t) => [t.vaultId, t.password, t.needsKeyFile])).toEqual([
      [VAULT_B, 'secret-b', false],
      [VAULT_A, '', true],
      ['c'.repeat(32), 'secret-b', false], // placeholders resolve; IfDevice is ignored
    ]);
  });

  it('ignores an AutoOpen group that is not at the root or sits in the recycle bin', () => {
    const db = vault();
    const nested = db.createGroup(db.createGroup(db.getDefaultGroup(), 'Other'), AUTO_OPEN_GROUP);
    entry(db, nested, { URL: vaultUrl(VAULT_B), Password: 'x' });
    expect(autoOpenTargets(db)).toEqual([]);
  });

  it('parses vault URLs strictly', () => {
    expect(parseVaultUrl(vaultUrl(VAULT_A))).toBe(VAULT_A);
    expect(parseVaultUrl(`HASKP://vault/${VAULT_A.toUpperCase()}/`)).toBe(VAULT_A);
    expect(parseVaultUrl('haskp://vault/xyz')).toBeNull();
    expect(parseVaultUrl(`https://example.com/${VAULT_A}`)).toBeNull();
    const db = vault();
    const link = entry(db, db.getDefaultGroup(), { URL: vaultUrl(VAULT_A) });
    expect(entryVaultLink(db, link)).toBe(VAULT_A);
  });
});

describe('KeeShare containers', () => {
  function family() {
    const db = vault('Mine');
    const root = db.getDefaultGroup();
    const shared = db.createGroup(root, 'Family');
    shared.notes = 'for everyone';
    const sub = db.createGroup(shared, 'Streaming');
    const outside = entry(db, root, {
      Title: 'Outside',
      UserName: 'out@example.com',
      Password: 'p0',
    });
    const wifi = entry(db, shared, { Title: 'Wi-Fi', UserName: 'home', Password: 'p1' });
    wifi.pushHistory();
    // History states are told apart by their modification second (KDBX precision).
    wifi.history[0]!.times.lastModTime = new Date(Date.now() - 60_000);
    wifi.fields.set('Password', kdbxweb.ProtectedValue.fromString('p1-new'));
    wifi.times.update();
    const tv = entry(db, sub, {
      Title: 'TV',
      UserName: `{REF:U@I:${uuidHex(outside.uuid)}}`,
      Password: 'p2',
    });
    const icon = kdbxweb.KdbxUuid.random();
    db.meta.customIcons.set(icon.id, { data: new Uint8Array([1, 2, 3]).buffer });
    tv.customIcon = icon;
    shared.customData = new Map([['KeeShare/Reference', { value: 'x' }]]);
    return { db, shared, sub, wifi, tv, outside, icon };
  }

  it('exports a group as its own database the way KeePassXC does', () => {
    const { db, shared, wifi, tv, icon } = family();
    const deleted = entry(db, db.getDefaultGroup(), { Title: 'Gone' });
    db.move(deleted, null);
    const container = containerDatabase(db, shared.uuid.id, {
      password: 'share-pw',
      kdf: FAST_KDF,
    });
    const root = container.getDefaultGroup();
    expect(root.uuid.equals(shared.uuid)).toBe(true);
    expect(root.name).toBe('Family');
    expect(container.meta.name).toBe('Family');
    expect(root.customData?.has('KeeShare/Reference')).toBe(false);
    expect(container.meta.recycleBinEnabled).toBe(false);
    expect(root.groups.map((g) => g.name)).toEqual(['Streaming']);
    const copiedWifi = root.entries[0]!;
    expect(copiedWifi.uuid.equals(wifi.uuid)).toBe(true);
    expect(copiedWifi.history).toHaveLength(1);
    const copiedTv = root.groups[0]!.entries[0]!;
    expect(copiedTv.uuid.equals(tv.uuid)).toBe(true);
    // The reference pointed outside the group: its value is copied instead.
    expect(text(copiedTv.fields.get('UserName'))).toBe('out@example.com');
    expect(container.meta.customIcons.has(icon.id)).toBe(true);
    expect(container.deletedObjects.some((d) => d.uuid?.equals(deleted.uuid))).toBe(true);

    const flat = containerDatabase(db, shared.uuid.id, {
      password: 'share-pw',
      keepGroups: false,
      kdf: FAST_KDF,
    });
    expect(flat.getDefaultGroup().groups).toEqual([]);
  });

  it('round-trips: import adds, updates with merged history, moves and deletes', async () => {
    const { db: source, shared, wifi, tv } = family();
    const file = new Uint8Array(
      await exportGroupContainer(source, shared.uuid.id, { password: 'share-pw', kdf: FAST_KDF }),
    );

    const target = vault('Theirs');
    const inbox = target.createGroup(target.getDefaultGroup(), 'From family');
    const first = mergeContainer(target, inbox.uuid.id, await readContainer(file, 'share-pw'));
    expect(first.added).toBe(2);
    expect(first.groupsAdded).toBe(1);
    expect(inbox.entries[0]!.uuid.equals(wifi.uuid)).toBe(true);
    expect(inbox.groups[0]!.entries[0]!.uuid.equals(tv.uuid)).toBe(true);

    // Same container again: nothing to do.
    const again = mergeContainer(target, inbox.uuid.id, await readContainer(file, 'share-pw'));
    expect(again.added + again.updated + again.deleted).toBe(0);

    // The source changes one entry (a second later) and deletes another for good.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    wifi.pushHistory();
    wifi.fields.set('Password', kdbxweb.ProtectedValue.fromString('p1-newest'));
    wifi.times.update();
    source.move(tv, null);
    const second = new Uint8Array(
      await exportGroupContainer(source, shared.uuid.id, { password: 'share-pw', kdf: FAST_KDF }),
    );
    const result = mergeContainer(target, inbox.uuid.id, await readContainer(second, 'share-pw'));
    expect(result.updated).toBe(1);
    expect(result.deleted).toBe(1);
    const updated = inbox.entries[0]!;
    expect(text(updated.fields.get('Password'))).toBe('p1-newest');
    expect(updated.history.map((h) => text(h.fields.get('Password')))).toEqual(['p1', 'p1-new']);
    expect(inbox.groups[0]!.entries).toEqual([]);

    // The vault stays valid KDBX.
    const reopened = await openVault(await saveVault(target), target.credentials);
    expect(reopened.getDefaultGroup().groups.find((g) => g.name === 'From family')).toBeTruthy();
  });

  it('keeps a local edit that is newer than the container', async () => {
    const { db: source, shared, wifi } = family();
    const file = new Uint8Array(
      await exportGroupContainer(source, shared.uuid.id, { password: 'pw2', kdf: FAST_KDF }),
    );
    const target = vault();
    const inbox = target.createGroup(target.getDefaultGroup(), 'In');
    mergeContainer(target, inbox.uuid.id, await readContainer(file, 'pw2'));
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const local = inbox.entries.find((e) => e.uuid.equals(wifi.uuid))!;
    local.pushHistory();
    local.fields.set('Notes', 'mine');
    local.times.update();
    mergeContainer(target, inbox.uuid.id, await readContainer(file, 'pw2'));
    expect(text(inbox.entries.find((e) => e.uuid.equals(wifi.uuid))!.fields.get('Notes'))).toBe(
      'mine',
    );
  });

  it('reads the database inside a signed .kdbx.share zip and refuses other files', async () => {
    const { db, shared } = family();
    const kdbx = new Uint8Array(
      await exportGroupContainer(db, shared.uuid.id, { password: 'zip-pw', kdf: FAST_KDF }),
    );
    const zip = zipSync({
      'container.share.signature': new TextEncoder().encode('<KeeShare/>'),
      [CONTAINER_FILE_NAME]: kdbx,
    });
    const container = await readContainer(zip, 'zip-pw');
    expect(container.getDefaultGroup().name).toBe('Family');
    await expect(readContainer(new TextEncoder().encode('hello'), 'x')).rejects.toThrow(
      ContainerError,
    );
    await expect(readContainer(zipSync({ 'other.txt': new Uint8Array([1]) }), 'x')).rejects.toThrow(
      'not_container',
    );
    await expect(readContainer(kdbx, 'wrong')).rejects.toThrow();
  });
});
