/**
 * Spike S6 — two clients edit the same vault concurrently, then sync through
 * a server that enforces If-Match revisions; kdbxweb merges the conflict.
 * Covers add / modify / delete (recycle bin and permanent) / history.
 * Results: docs/spikes/S6.md
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONFLICT_GROUP_NAME,
  SyncClient,
  type UploadResult,
  type VaultTransport,
} from '../src/sync';
import {
  addEntry,
  allEntries,
  createVault,
  editEntry,
  fieldText,
  findEntryByTitle,
  makeCredentials,
  openVault,
  saveVault,
  type Kdbx,
} from '../src/vault';
import { FAST_KDF, TEST_PASSWORD } from './helpers';

/** In-memory stand-in for PUT/GET /vaults/{id}/blob with If-Match revisions. */
class MemoryServer {
  readonly revisions: ArrayBuffer[] = [];
  uploads = 0;
  conflicts = 0;

  get revision(): number {
    return this.revisions.length;
  }

  seed(data: ArrayBuffer): void {
    this.revisions.push(data.slice(0));
  }

  rollbackTo(revision: number): void {
    this.revisions.length = revision;
  }

  transport(): VaultTransport {
    return {
      latestRevision: async () => this.revision,
      download: async () => ({ revision: this.revision, data: this.revisions.at(-1)!.slice(0) }),
      upload: async (data, ifMatch): Promise<UploadResult> => {
        this.uploads++;
        if (ifMatch !== this.revision) {
          this.conflicts++;
          return { ok: false, reason: 'revision_conflict', currentRevision: this.revision };
        }
        this.revisions.push(data.slice(0));
        return { ok: true, revision: this.revision };
      },
    };
  }
}

const T0 = Date.parse('2026-12-01T00:00:00Z');
const at = (seconds: number): void => {
  vi.setSystemTime(new Date(T0 + seconds * 1000));
};

const SEED = ['Router', 'Streaming', 'Bank', 'Mail', 'Parking', 'Wifi', 'Shared'];

async function seededServer(): Promise<MemoryServer> {
  at(0);
  const db = createVault({ name: 'Family', password: TEST_PASSWORD, kdf: FAST_KDF });
  for (const title of SEED) {
    addEntry(db, {
      title,
      userName: `${title.toLowerCase()}-user`,
      password: `${title.toLowerCase()}-pass-0`,
      url: `https://${title.toLowerCase()}.example.com`,
    });
  }
  const server = new MemoryServer();
  server.seed(await saveVault(db));
  return server;
}

const open = (server: MemoryServer) =>
  SyncClient.open(server.transport(), makeCredentials(TEST_PASSWORD));

function entry(db: Kdbx, title: string) {
  const found = findEntryByTitle(db, title);
  if (!found) throw new Error(`entry ${title} not found`);
  return found;
}

function inRecycleBin(db: Kdbx, title: string): boolean {
  const bin = db.meta.recycleBinUuid?.id;
  return entry(db, title).parentGroup?.uuid.id === bin;
}

function activeTitles(db: Kdbx): string[] {
  return allEntries(db)
    .map((e) => fieldText(e, 'Title'))
    .sort();
}

/** Every password ever stored in current fields or history (incl. recycle bin). */
function allPasswords(db: Kdbx): Set<string> {
  const out = new Set<string>();
  for (const e of allEntries(db, true)) {
    out.add(fieldText(e, 'Password'));
    for (const h of e.history) out.add(fieldText(h, 'Password'));
  }
  return out;
}

async function serverDb(server: MemoryServer): Promise<Kdbx> {
  return openVault(server.revisions.at(-1)!.slice(0), makeCredentials(TEST_PASSWORD));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('S6 concurrent edits from two clients', () => {
  it('keeps both sides: add, modify, recycle-bin delete, permanent delete, history', async () => {
    const server = await seededServer();
    at(10);
    const a = await open(server);
    const b = await open(server);

    at(20); // client A
    addEntry(a.db, { title: 'A-new', password: 'a-new-pass' });
    editEntry(entry(a.db, 'Router'), { password: 'router-pass-A' });
    a.db.remove(entry(a.db, 'Streaming')); // recycle bin
    a.db.move(entry(a.db, 'Mail'), null); // permanent delete → tombstone
    a.markDirty();

    at(30); // client B, concurrently, from the same base revision
    addEntry(b.db, { title: 'B-new', password: 'b-new-pass' });
    editEntry(entry(b.db, 'Bank'), { title: 'Bank (renamed)' });
    editEntry(entry(b.db, 'Router'), { userName: 'router-user-B' });
    b.markDirty();

    at(40);
    expect(await a.push()).toBe(2);
    at(50);
    expect(await b.push()).toBe(3); // 412 → pull + merge → retry
    expect(server.conflicts).toBe(1);
    at(60);
    expect(await a.pull()).toBe('replaced');

    for (const db of [a.db, b.db, await serverDb(server)]) {
      expect(activeTitles(db)).toEqual(
        ['A-new', 'B-new', 'Bank (renamed)', 'Parking', 'Router', 'Shared', 'Wifi'].sort(),
      );
      expect(inRecycleBin(db, 'Streaming')).toBe(true);
      expect(findEntryByTitle(db, 'Mail')).toBeUndefined(); // tombstone wins, no resurrection

      // Same entry edited on both sides: entry-level last-writer-wins (B was later),
      // A's version is kept in history rather than dropped.
      const router = entry(db, 'Router');
      expect(fieldText(router, 'UserName')).toBe('router-user-B');
      expect(fieldText(router, 'Password')).toBe('router-pass-0');
      const history = router.history.map((h) => fieldText(h, 'Password'));
      expect(history).toContain('router-pass-A');
      expect(history.filter((p) => p === 'router-pass-0')).toHaveLength(1);
    }
  });

  it('documents raw kdbxweb: a remote permanent delete discards a concurrent local edit', async () => {
    const server = await seededServer();
    at(10);
    const a = await open(server);
    const bRaw = await openVault(server.revisions[0]!.slice(0), makeCredentials(TEST_PASSWORD));

    at(20);
    a.db.move(entry(a.db, 'Parking'), null);
    a.markDirty();
    await a.push();

    at(30);
    editEntry(entry(bRaw, 'Parking'), { password: 'parking-pass-B' });
    bRaw.merge(await serverDb(server));
    expect(findEntryByTitle(bRaw, 'Parking')).toBeUndefined();
    expect(allPasswords(bRaw).has('parking-pass-B')).toBe(false); // silently lost
  });

  it('SyncClient rescues a local edit of a remotely deleted entry into a conflict group', async () => {
    const server = await seededServer();
    at(10);
    const a = await open(server);
    const b = await open(server);

    at(20);
    a.db.move(entry(a.db, 'Parking'), null);
    a.markDirty();
    await a.push();

    at(30);
    editEntry(entry(b.db, 'Parking'), { password: 'parking-pass-B' });
    b.markDirty();
    at(40);
    await b.push();

    expect(b.rescued).toHaveLength(1);
    const db = await serverDb(server);
    const rescued = entry(db, 'Parking');
    expect(rescued.parentGroup?.name).toBe(CONFLICT_GROUP_NAME);
    expect(fieldText(rescued, 'Password')).toBe('parking-pass-B');
  });

  it('a recycle-bin delete and a concurrent edit keep the edit (entry ends up in the bin)', async () => {
    const server = await seededServer();
    at(10);
    const a = await open(server);
    const b = await open(server);
    at(20);
    a.db.remove(entry(a.db, 'Wifi'));
    a.markDirty();
    await a.push();
    at(30);
    editEntry(entry(b.db, 'Wifi'), { password: 'wifi-pass-B' });
    b.markDirty();
    at(40);
    await b.push();

    const db = await serverDb(server);
    expect(inRecycleBin(db, 'Wifi')).toBe(true);
    expect(fieldText(entry(db, 'Wifi'), 'Password')).toBe('wifi-pass-B');
  });

  it('documents raw kdbxweb: edits to one entry within the same second can lose a version', async () => {
    const server = await seededServer();
    at(10);
    const a = await open(server);
    const bRaw = await openVault(server.revisions[0]!.slice(0), makeCredentials(TEST_PASSWORD));
    at(20);
    editEntry(entry(a.db, 'Shared'), { password: 'shared-pass-A' });
    editEntry(entry(bRaw, 'Shared'), { password: 'shared-pass-B' });
    a.markDirty();
    await a.push();

    bRaw.merge(await serverDb(server)); // equal lastModTime → neither side wins
    const kept = allPasswords(bRaw);
    expect(kept.has('shared-pass-A') && kept.has('shared-pass-B')).toBe(false);
  });

  it('SyncClient keeps both versions of a same-second edit (one current, one in history)', async () => {
    const server = await seededServer();
    at(10);
    const a = await open(server);
    const b = await open(server);
    at(20);
    editEntry(entry(a.db, 'Shared'), { password: 'shared-pass-A' });
    editEntry(entry(b.db, 'Shared'), { password: 'shared-pass-B' });
    a.markDirty();
    b.markDirty();
    await a.push();
    await b.push();

    const db = await serverDb(server);
    const kept = allPasswords(db);
    expect(kept.has('shared-pass-A')).toBe(true);
    expect(kept.has('shared-pass-B')).toBe(true);
    expect(fieldText(entry(db, 'Shared'), 'Password')).toBe('shared-pass-B');
  });

  it('offline edits survive a restart when the local edit state is restored', async () => {
    const server = await seededServer();
    at(10);
    const a = await open(server);
    const b = await open(server);

    // B: edit twice (two history items), then drop the oldest history item, all offline.
    at(20);
    editEntry(entry(b.db, 'Bank'), { password: 'bank-pass-B1' });
    at(21);
    editEntry(entry(b.db, 'Bank'), { password: 'bank-pass-B2' });
    entry(b.db, 'Bank').removeHistory(0); // drops the 'bank-pass-0' state
    b.markDirty();
    const cached = await saveVault(b.db);
    const snapshot = JSON.parse(JSON.stringify(b.snapshot()));

    // Meanwhile A pushes twice.
    at(30);
    addEntry(a.db, { title: 'A-1', password: 'x' });
    a.markDirty();
    await a.push();
    at(31);
    addEntry(a.db, { title: 'A-2', password: 'y' });
    a.markDirty();
    await a.push();

    // B restarts from its cache + snapshot and syncs.
    at(40);
    const restored = await SyncClient.restore(
      server.transport(),
      makeCredentials(TEST_PASSWORD),
      cached,
      snapshot,
    );
    expect(await restored.push()).toBe(4);

    const db = await serverDb(server);
    expect(activeTitles(db)).toEqual(expect.arrayContaining(['A-1', 'A-2', 'Bank']));
    const bank = entry(db, 'Bank');
    expect(fieldText(bank, 'Password')).toBe('bank-pass-B2');
    const history = bank.history.map((h) => fieldText(h, 'Password'));
    expect(history).toContain('bank-pass-B1');
    expect(history).not.toContain('bank-pass-0'); // local history tombstone honoured
  });

  it('reports a server rollback instead of syncing backwards', async () => {
    const server = await seededServer();
    at(10);
    const a = await open(server);
    addEntry(a.db, { title: 'A-1', password: 'x' });
    a.markDirty();
    await a.push();
    server.rollbackTo(1);
    expect(await a.pull()).toBe('server_rolled_back');
  });
});

describe('SyncClient dirty tracking', () => {
  it('keeps an edit made while an upload is in flight dirty', async () => {
    const server = await seededServer();
    at(10);
    const transport = server.transport();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow: VaultTransport = {
      ...transport,
      upload: async (data, ifMatch) => {
        await gate;
        return transport.upload(data, ifMatch);
      },
    };
    const client = await SyncClient.open(slow, makeCredentials(TEST_PASSWORD));
    addEntry(client.db, { title: 'First', password: 'one' });
    client.markDirty();
    const pushing = client.push();
    // Give push() time to save and start uploading, then edit again.
    await vi.waitFor(() => expect(server.uploads).toBe(0));
    await new Promise((resolve) => setTimeout(resolve, 50));
    addEntry(client.db, { title: 'Second', password: 'two' });
    client.markDirty();
    release();
    expect(await pushing).toBe(2);
    expect(client.dirty).toBe(true);
    expect(await client.push()).toBe(3);
    expect(client.dirty).toBe(false);
    expect(activeTitles(await serverDb(server))).toEqual(
      expect.arrayContaining(['First', 'Second']),
    );
  });

  it('uploads bytes the caller saved when nothing changed since', async () => {
    const server = await seededServer();
    at(10);
    const client = await open(server);
    addEntry(client.db, { title: 'Saved once', password: 'x' });
    client.markDirty();
    const bytes = await saveVault(client.db);
    expect(await client.push(3, { bytes, editVersion: client.editVersion })).toBe(2);
    expect(new Uint8Array(server.revisions[1]!)).toEqual(new Uint8Array(bytes));
    expect(client.lastUploaded).toBe(bytes);

    // Stale bytes (an edit happened after saving) are not used.
    const stale = await saveVault(client.db);
    const version = client.editVersion;
    addEntry(client.db, { title: 'Later', password: 'y' });
    client.markDirty();
    await client.push(3, { bytes: stale, editVersion: version });
    expect(activeTitles(await serverDb(server))).toContain('Later');
  });
});

describe('same-second ties follow the side that changed', () => {
  it('a remote edit wins over an untouched local copy from the same second', async () => {
    const server = await seededServer();
    at(0); // the seed was written in this second
    const local = await open(server);
    const remote = await open(server);
    // Still second 0: the other device edits "Bank"; this device edits "Mail".
    editEntry(entry(remote.db, 'Bank'), { password: 'bank-pass-remote' });
    remote.markDirty([entry(remote.db, 'Bank').uuid.id]);
    await remote.push();
    editEntry(entry(local.db, 'Mail'), { password: 'mail-pass-local' });
    local.markDirty([entry(local.db, 'Mail').uuid.id]);
    await local.push();

    const db = await serverDb(server);
    expect(fieldText(entry(db, 'Bank'), 'Password')).toBe('bank-pass-remote');
    expect(fieldText(entry(db, 'Mail'), 'Password')).toBe('mail-pass-local');
  });

  it('keeps the edited ids across a restart (ids only, no content)', async () => {
    const server = await seededServer();
    at(5);
    const client = await open(server);
    editEntry(entry(client.db, 'Wifi'), { password: 'wifi-new' });
    client.markDirty([entry(client.db, 'Wifi').uuid.id]);
    const snapshot = client.snapshot();
    expect(snapshot.editedIds).toEqual([entry(client.db, 'Wifi').uuid.id]);
    expect(snapshot.editedUnknown).toBe(false);
    expect(JSON.stringify(snapshot)).not.toContain('wifi-new');
  });
});

describe('shared vault key rotation (M9)', () => {
  it('a member follows the owner to a new key and keeps its own pending edit', async () => {
    const server = await seededServer();
    const owner = await open(server);
    const member = await open(server);

    // The member edits while offline; the owner rotates the vault key.
    at(10);
    editEntry(entry(member.db, 'Wifi'), { password: 'wifi-pass-member' });
    member.markDirty([entry(member.db, 'Wifi').uuid.id]);
    at(20);
    const rotated = makeCredentials('new-random-vault-key');
    owner.changeCredentials(rotated);
    expect(owner.credentialsPending).toBe(true);
    await owner.push();
    expect(owner.credentialsPending).toBe(false);

    // The member's old key no longer opens the server copy…
    await expect(member.push()).rejects.toThrow();
    // …until it takes the new key from its envelope; then its edit lands.
    at(30);
    member.useServerCredentials(makeCredentials('new-random-vault-key'));
    await member.push();
    const latest = await openVault(server.revisions.at(-1)!.slice(0), rotated);
    expect(fieldText(entry(latest, 'Wifi'), 'Password')).toBe('wifi-pass-member');
    await expect(serverDb(server)).rejects.toThrow();
  });
});
