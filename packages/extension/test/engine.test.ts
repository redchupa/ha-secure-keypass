/**
 * Offscreen vault engine (PLAN.md §4.6, §4.8): unlock online and from the
 * encrypted cache, edits saved as pending and uploaded, offline edits kept
 * and merged later, concurrent edits from another client, events, and the
 * page checks behind filling (I3, I4), quick unlock with a passkey or a
 * session PIN and its end when the master key changes (M5), and a server
 * that went back to an older copy (rollback, M5).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UploadResult } from '@haskp/core/sync';
import {
  addEntry,
  allEntries,
  createVault,
  editEntry,
  fieldText,
  findEntryByTitle,
  generateKeyFile,
  makeCredentials,
  openVault,
  saveVault,
} from '@haskp/core/vault';
import { MemoryCache } from '../src/offscreen/cache';
import { VaultEngine, type EventControl } from '../src/offscreen/engine';
import type { ServerEvent } from '../src/offscreen/events';
import { ApiError, type VaultApi, type VaultList } from '../src/offscreen/ha-api';
import { ExtensionError, type EngineStatus, type VaultSummary } from '../src/shared/messages';

const PASSWORD = 'correct horse battery staple 테스트';
const FAST_KDF = { memoryKiB: 1024, iterations: 1, parallelism: 1 } as const;
const VAULT_ID = 'a'.repeat(32);

/** In-memory Home Assistant vault API with an on/off switch. */
class FakeServer implements VaultApi {
  online = true;
  /** The service worker lost the sign-in (revoked, token refused). */
  signedOut = false;
  revisions: ArrayBuffer[] = [];
  /** `credentials_epoch`: Home Assistant bumps it when the master key changes. */
  epoch = 0;
  /** "Lock all" requests counted for the user (null: an older integration). */
  lockSeq: number | null = 0;
  uploads = 0;
  downloads = 0;

  get revision(): number {
    return this.revisions.length;
  }

  #check(): void {
    if (this.signedOut) throw new ExtensionError('not_logged_in');
    if (!this.online) throw new ApiError('offline', 0);
  }

  async listVaults(): Promise<VaultList> {
    this.#check();
    const vaults: VaultSummary[] = this.revisions.length
      ? [
          {
            vault_id: VAULT_ID,
            label: 'Family',
            revision: this.revision,
            credentials_epoch: this.epoch,
          },
        ]
      : [];
    return { vaults, lockSeq: this.lockSeq };
  }

  async download(vaultId: string, known?: number) {
    this.#check();
    if (vaultId !== VAULT_ID || !this.revisions.length) throw new ApiError('not_found', 404);
    if (known === this.revision) return null;
    this.downloads++;
    return { revision: this.revision, data: this.revisions.at(-1)!.slice(0) };
  }

  async upload(_vaultId: string, data: ArrayBuffer, ifMatch: number): Promise<UploadResult> {
    this.#check();
    this.uploads++;
    if (ifMatch !== this.revision) {
      return { ok: false, reason: 'revision_conflict', currentRevision: this.revision };
    }
    this.revisions.push(data.slice(0));
    return { ok: true, revision: this.revision };
  }

  async latest() {
    return openVault(this.revisions.at(-1)!.slice(0), makeCredentials(PASSWORD));
  }

  /** Home Assistant restored from an older backup: the newest revisions are gone. */
  rollBack(count = 1): void {
    this.revisions.splice(this.revisions.length - count, count);
  }

  /** Another client changes the master key (the upload bumps `credentials_epoch`). */
  async otherClientChangesMasterKey(password: string, bumpEpoch = true): Promise<void> {
    const db = await this.latest();
    db.credentials = makeCredentials(password);
    this.revisions.push(await saveVault(db));
    if (bumpEpoch) this.epoch++;
  }

  /** Another client (the panel) edits and uploads. */
  async otherClientEdits(change: (db: Awaited<ReturnType<FakeServer['latest']>>) => void) {
    const db = await this.latest();
    change(db);
    this.revisions.push(await saveVault(db));
  }
}

async function seededServer(): Promise<FakeServer> {
  const db = createVault({ name: 'Family', password: PASSWORD, kdf: FAST_KDF });
  addEntry(db, {
    title: 'Example Shop',
    url: 'https://shop.example.com',
    userName: 'user@example.com',
    password: 'shop-pass-0',
  });
  addEntry(db, {
    title: 'Router',
    url: 'http://192.0.2.1',
    userName: 'admin',
    password: 'router-0',
  });
  const server = new FakeServer();
  server.revisions.push(await saveVault(db));
  return server;
}

class FakeEvents implements EventControl {
  started = false;
  handlers: { onEvent(event: ServerEvent): void; onConnected(): void };
  constructor(handlers: FakeEvents['handlers']) {
    this.handlers = handlers;
  }
  start() {
    this.started = true;
  }
  stop() {
    this.started = false;
  }
}

interface Harness {
  server: FakeServer;
  cache: MemoryCache;
  engine: VaultEngine;
  statuses: EngineStatus[];
  events: FakeEvents[];
  revoked: string[];
  copied: { text: string; seconds: number }[];
  /** Vaults whose session PIN the engine told the service worker to drop. */
  pinVoids: (string | null)[];
}

async function harness(server?: FakeServer, cache = new MemoryCache()): Promise<Harness> {
  const h: Partial<Harness> = {
    statuses: [],
    events: [],
    revoked: [],
    copied: [],
    pinVoids: [],
  };
  h.server = server ?? (await seededServer());
  h.cache = cache;
  h.engine = new VaultEngine({
    api: h.server,
    cache,
    notify: (status) => h.statuses!.push(status),
    events: (handlers) => {
      const events = new FakeEvents(handlers);
      h.events!.push(events);
      return events;
    },
    clipboard: {
      copy: (text, seconds) => {
        h.copied!.push({ text, seconds });
        return true;
      },
    },
    revoked: (id) => h.revoked!.push(id),
    pinVoid: (id) => h.pinVoids!.push(id),
    deviceId: () => 'd'.repeat(32),
    retryDelaysMs: [20, 20, 20],
  });
  return h as Harness;
}

const until = async (check: () => boolean | Promise<boolean>, timeoutMs = 5000) => {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const titles = async (server: FakeServer) =>
  allEntries(await server.latest())
    .map((entry) => fieldText(entry, 'Title'))
    .sort();

let engines: VaultEngine[] = [];
beforeEach(() => {
  engines = [];
});
afterEach(async () => {
  await Promise.all(engines.map((engine) => engine.lock('manual')));
});

describe('unlock', () => {
  it('opens the vault from Home Assistant and caches the ciphertext', async () => {
    const h = await harness();
    engines.push(h.engine);
    const status = await h.engine.unlock(VAULT_ID, PASSWORD);
    expect(status).toMatchObject({
      unlocked: true,
      vaultId: VAULT_ID,
      offline: false,
      sync: 'saved',
      entries: 2,
    });
    expect((await h.cache.getVault(VAULT_ID))?.revision).toBe(1);
    expect(h.events[0]?.started).toBe(true);
  });

  it('rejects a wrong master password', async () => {
    const h = await harness();
    await expect(h.engine.unlock(VAULT_ID, 'wrong')).rejects.toMatchObject({
      code: 'wrong_password',
    });
    expect(h.engine.status().unlocked).toBe(false);
  });

  it('revalidates the cache instead of downloading again (304)', async () => {
    const h = await harness();
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.lock('manual');
    await h.engine.unlock(VAULT_ID, PASSWORD);
    engines.push(h.engine);
    expect(h.server.downloads).toBe(1);
  });

  it('opens the cached copy when Home Assistant is off (M2 acceptance)', async () => {
    const h = await harness();
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.lock('manual');
    h.server.online = false;
    const status = await h.engine.unlock(VAULT_ID, PASSWORD);
    engines.push(h.engine);
    expect(status).toMatchObject({ unlocked: true, offline: true });
    expect(h.engine.logins('https://shop.example.com/login').map((l) => l.title)).toEqual([
      'Example Shop',
    ]);
    expect(h.engine.search('router').map((l) => l.title)).toEqual(['Router']);
    expect(await h.engine.vaults()).toEqual([
      { vault_id: VAULT_ID, label: 'Family', revision: 1, credentials_epoch: 0 },
    ]);
  });

  it('says so when offline without a cached copy', async () => {
    const h = await harness();
    h.server.online = false;
    await expect(h.engine.unlock(VAULT_ID, PASSWORD)).rejects.toMatchObject({
      code: 'offline_no_cache',
    });
  });

  it('does not open the cached copy without a sign-in (revoked browser)', async () => {
    const h = await harness();
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.lock('manual');
    h.server.signedOut = true;
    await expect(h.engine.unlock(VAULT_ID, PASSWORD)).rejects.toMatchObject({
      code: 'not_logged_in',
    });
    expect(h.engine.status().unlocked).toBe(false);
  });
});

describe('editing and sync', () => {
  it('saves a login as pending, uploads it and clears pending', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    const { entryId } = await h.engine.add({
      title: 'New site',
      url: 'https://new.example.com',
      userName: 'me',
      password: 'Pw-1',
      notes: '',
    });
    expect(h.cache.pending.has(VAULT_ID)).toBe(true);
    await until(() => h.server.revision === 2 && !h.cache.pending.has(VAULT_ID));
    expect(await titles(h.server)).toContain('New site');
    expect(h.engine.status()).toMatchObject({ sync: 'saved', pending: false });
    const saved = findEntryByTitle(await h.server.latest(), 'New site')!;
    expect(saved.parentGroup?.name).toBe('HA Secure KeyPass');
    expect(entryId).toBe(saved.uuid.id);
    expect((await h.cache.getVault(VAULT_ID))?.revision).toBe(2);
  });

  it('keeps offline edits and merges them with the panel’s changes later (two clients)', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    h.server.online = false;
    const shop = h.engine.search('shop')[0]!;
    await h.engine.update(shop.id, { password: 'shop-pass-extension' });
    await h.engine.add({
      title: 'Offline add',
      url: 'https://offline.example.com',
      userName: 'u',
      password: 'p',
      notes: '',
    });
    await until(() => h.engine.status().sync === 'pending');
    // Meanwhile the panel edits another entry.
    await h.server.otherClientEdits((db) => {
      editEntry(findEntryByTitle(db, 'Router')!, { password: 'router-panel' });
    });
    h.server.online = true;
    await h.engine.sync();
    await until(() => h.server.revision >= 3 && !h.cache.pending.has(VAULT_ID));
    const db = await h.server.latest();
    expect(fieldText(findEntryByTitle(db, 'Example Shop')!, 'Password')).toBe(
      'shop-pass-extension',
    );
    expect(fieldText(findEntryByTitle(db, 'Router')!, 'Password')).toBe('router-panel');
    expect(findEntryByTitle(db, 'Offline add')).toBeDefined();
    expect(h.engine.status().notices.map((n) => n.key)).toContain('sync.merged');
  });

  it('survives a restart while offline: pending changes are merged after the next unlock', async () => {
    const cache = new MemoryCache();
    const server = await seededServer();
    const first = await harness(server, cache);
    await first.engine.unlock(VAULT_ID, PASSWORD);
    server.online = false;
    await first.engine.add({
      title: 'Kept',
      url: 'https://kept.example.com',
      userName: 'k',
      password: 'k',
      notes: '',
    });
    await first.engine.lock('manual');
    expect(cache.pending.has(VAULT_ID)).toBe(true);

    await server.otherClientEdits((db) =>
      addEntry(db, { title: 'Panel add', url: 'https://p.example.com' }),
    );
    server.online = true;
    const second = await harness(server, cache);
    engines.push(second.engine);
    const status = await second.engine.unlock(VAULT_ID, PASSWORD);
    expect(status.pending).toBe(true);
    await until(() => !cache.pending.has(VAULT_ID));
    expect(await titles(server)).toEqual(expect.arrayContaining(['Kept', 'Panel add']));
  });

  it('pulls when another device saves (vault_updated)', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.server.otherClientEdits((db) => {
      editEntry(findEntryByTitle(db, 'Example Shop')!, { userName: 'changed@example.com' });
    });
    h.events[0]!.handlers.onEvent({ event: 'vault_updated', vault_id: VAULT_ID, revision: 2 });
    await until(
      () => h.engine.logins('https://shop.example.com')[0]?.userName === 'changed@example.com',
    );
  });

  it('locks on "lock everywhere" and keeps nothing unlocked', async () => {
    const h = await harness();
    await h.engine.unlock(VAULT_ID, PASSWORD);
    h.events[0]!.handlers.onEvent({ event: 'lock_requested' });
    await until(() => !h.engine.status().unlocked);
    expect(h.events[0]!.started).toBe(false);
    expect(() => h.engine.logins('https://shop.example.com')).toThrow();
  });

  it('reports this browser being revoked', async () => {
    const h = await harness();
    await h.engine.unlock(VAULT_ID, PASSWORD);
    h.events[0]!.handlers.onEvent({ event: 'device_revoked', device_id: 'e'.repeat(32) });
    expect(h.revoked).toEqual([]);
    h.events[0]!.handlers.onEvent({ event: 'device_revoked', device_id: 'd'.repeat(32) });
    await until(() => !h.engine.status().unlocked);
    expect(h.revoked).toEqual(['d'.repeat(32)]);
  });

  it('locks when the sign-in is gone and keeps the unsynced change', async () => {
    // The revoke event was missed: the next upload finds no sign-in.
    const h = await harness();
    await h.engine.unlock(VAULT_ID, PASSWORD);
    h.server.signedOut = true;
    await h.engine.add({
      title: 'Made just before',
      url: 'https://late.example.com',
      userName: 'u',
      password: 'p',
      notes: '',
    });
    await until(() => !h.engine.status().unlocked);
    expect(h.events[0]!.started).toBe(false);
    expect(h.engine.status()).toMatchObject({ pending: true, sync: 'pending' });
    expect(h.cache.pending.has(VAULT_ID)).toBe(true);
    expect(() => h.engine.search('late')).toThrow();

    // Signed in again: the kept change is merged and uploaded.
    h.server.signedOut = false;
    await h.engine.unlock(VAULT_ID, PASSWORD);
    engines.push(h.engine);
    await until(() => !h.cache.pending.has(VAULT_ID));
    expect(await titles(h.server)).toContain('Made just before');
  });

  it('keeps changes made with an old master key for export', async () => {
    const cache = new MemoryCache();
    const server = await seededServer();
    const first = await harness(server, cache);
    await first.engine.unlock(VAULT_ID, PASSWORD);
    server.online = false;
    await first.engine.add({
      title: 'Old key edit',
      url: 'https://o.example.com',
      userName: 'o',
      password: 'o',
      notes: '',
    });
    await first.engine.lock('manual');
    // Another device re-encrypts the vault with a new master password.
    const db = await server.latest();
    db.credentials = makeCredentials('a brand new master password 2026');
    server.revisions.push(await saveVault(db));
    server.online = true;

    const second = await harness(server, cache);
    engines.push(second.engine);
    const status = await second.engine.unlock(VAULT_ID, 'a brand new master password 2026');
    expect(status).toMatchObject({ unlocked: true, pending: true, pendingUnreadable: true });
    const file = await second.engine.exportPending();
    expect(file?.name).toMatch(/\.kdbx$/);
    const reopened = await openVault(
      Uint8Array.from(atob(file!.base64), (c) => c.charCodeAt(0)).buffer,
      makeCredentials(PASSWORD),
    );
    expect(findEntryByTitle(reopened, 'Old key edit')).toBeDefined();
    expect(cache.pending.has(VAULT_ID)).toBe(true);
  });
});

describe('key files (PARITY A: "remember in this browser")', () => {
  const keyFileBytes = async (): Promise<ArrayBuffer> => {
    const bytes = await generateKeyFile();
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  };

  async function keyFileServer(keyFile: ArrayBuffer): Promise<FakeServer> {
    const db = createVault({ name: 'Family', password: PASSWORD, keyFile, kdf: FAST_KDF });
    addEntry(db, { title: 'Example Shop', url: 'https://shop.example.com', userName: 'u' });
    const server = new FakeServer();
    server.revisions.push(await saveVault(db));
    return server;
  }

  it('needs the key file and remembers it only when asked, after it opened the vault', async () => {
    const keyFile = await keyFileBytes();
    const h = await harness(await keyFileServer(keyFile));
    engines.push(h.engine);
    await expect(h.engine.unlock(VAULT_ID, PASSWORD)).rejects.toMatchObject({
      code: 'wrong_password',
    });

    // Chosen for one unlock only.
    expect((await h.engine.unlock(VAULT_ID, PASSWORD, keyFile)).unlocked).toBe(true);
    expect(await h.engine.keyFiles()).toEqual([]);
    await h.engine.lock('manual');

    // A wrong password does not get the key file remembered.
    await expect(h.engine.unlock(VAULT_ID, 'wrong', keyFile, true)).rejects.toMatchObject({
      code: 'wrong_password',
    });
    expect(await h.engine.keyFiles()).toEqual([]);

    expect((await h.engine.unlock(VAULT_ID, PASSWORD, keyFile, true)).unlocked).toBe(true);
    expect(await h.engine.keyFiles()).toEqual([VAULT_ID]);
    // Kept: the 32-byte key-file part of the composite key, not the file.
    expect(h.cache.keyFiles.get(VAULT_ID)?.byteLength).toBe(32);
    expect(keyFile.byteLength).toBeGreaterThan(32);
    await h.engine.lock('manual');

    // The remembered key file opens it online and from the offline cache.
    expect((await h.engine.unlock(VAULT_ID, PASSWORD)).unlocked).toBe(true);
    await h.engine.lock('manual');
    h.server.online = false;
    expect(await h.engine.unlock(VAULT_ID, PASSWORD)).toMatchObject({
      unlocked: true,
      offline: true,
    });
    await h.engine.lock('manual');
    h.server.online = true;

    expect(await h.engine.forgetKeyFile(VAULT_ID)).toEqual([]);
    await expect(h.engine.unlock(VAULT_ID, PASSWORD)).rejects.toMatchObject({
      code: 'wrong_password',
    });
  });

  it('remembers a key file chosen in the options page and forgets all at sign-out', async () => {
    const keyFile = await keyFileBytes();
    const h = await harness(await keyFileServer(keyFile));
    engines.push(h.engine);
    expect(await h.engine.setKeyFile(VAULT_ID, keyFile)).toEqual([VAULT_ID]);
    expect((await h.engine.unlock(VAULT_ID, PASSWORD)).unlocked).toBe(true);
    await h.engine.forget();
    expect(await h.engine.keyFiles()).toEqual([]);
    expect(h.cache.keyFiles.size).toBe(0);
  });

  it('reports a malformed key file instead of a wrong password', async () => {
    const h = await harness();
    const malformed = new TextEncoder().encode(
      '<?xml version="1.0"?><KeyFile><Key><Data>AAAA</Data></Key></KeyFile>',
    );
    await expect(
      h.engine.unlock(VAULT_ID, PASSWORD, malformed.buffer as ArrayBuffer, true),
    ).rejects.toMatchObject({ code: 'key_file_invalid' });
    await expect(
      h.engine.setKeyFile(VAULT_ID, malformed.buffer as ArrayBuffer),
    ).rejects.toMatchObject({ code: 'key_file_invalid' });
    expect(await h.engine.keyFiles()).toEqual([]);
  });

  it('any file works as a key file, as in KeePassXC (SHA-256 of its bytes)', async () => {
    const photo = new Uint8Array(5000).map((_, i) => (i * 7) % 256).buffer as ArrayBuffer;
    const h = await harness(await keyFileServer(photo));
    engines.push(h.engine);
    expect((await h.engine.unlock(VAULT_ID, PASSWORD, photo, true)).unlocked).toBe(true);
    await h.engine.lock('manual');
    expect((await h.engine.unlock(VAULT_ID, PASSWORD)).unlocked).toBe(true);
  });
});

describe('filling and copying (I3, I4)', () => {
  it('gives one entry’s values only for a page it belongs to', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    const [shop] = h.engine.logins('https://shop.example.com/login');
    expect(shop).toMatchObject({
      title: 'Example Shop',
      userName: 'user@example.com',
      priority: 85,
    });
    expect(JSON.stringify(h.engine.logins('https://shop.example.com/login'))).not.toContain(
      'shop-pass-0',
    );
    expect(h.engine.fillValues(shop!.id, 'https://shop.example.com/login')).toEqual({
      userName: 'user@example.com',
      password: 'shop-pass-0',
      stringFields: [],
    });
    for (const url of [
      'https://evil.example.org/',
      'https://shop.example.com.evil.org/',
      'http://shop.example.com/',
    ]) {
      expect(() => h.engine.fillValues(shop!.id, url)).toThrow(/not_matching/);
    }
  });

  it('copies through the offscreen clipboard and clears passwords later', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    const [shop] = h.engine.search('shop');
    h.engine.copy(shop!.id, 'Password', 10);
    h.engine.copy(shop!.id, 'UserName', 10);
    expect(h.copied).toEqual([
      { text: 'shop-pass-0', seconds: 10 },
      { text: 'user@example.com', seconds: 0 },
    ]);
  });

  it('refuses everything while locked', async () => {
    const h = await harness();
    expect(() => h.engine.logins('https://shop.example.com')).toThrow(/locked/);
    expect(() => h.engine.fillValues('x', 'https://shop.example.com')).toThrow(/locked/);
    await expect(
      h.engine.add({ title: 'x', url: '', userName: '', password: '', notes: '' }),
    ).rejects.toMatchObject({ code: 'locked' });
  });
});

describe('quick unlock with a passkey (M5, PLAN.md §4.10)', () => {
  const CREDENTIAL = 'Q'.repeat(22);
  const prf = (seed: number) => new Uint8Array(32).fill(seed);

  it('seals the open vault’s key for a passkey and opens it with the PRF output', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    const output = prf(7);
    const list = await h.engine.quickRegister(VAULT_ID, CREDENTIAL, 'salt', output, 'Laptop');
    expect(list).toEqual([
      expect.objectContaining({ vaultId: VAULT_ID, credentialId: CREDENTIAL, label: 'Laptop' }),
    ]);
    // The PRF output is wiped after use; the record holds only the sealed bundle.
    expect(output.every((byte) => byte === 0)).toBe(true);
    const record = await h.cache.getQuick(VAULT_ID, CREDENTIAL);
    expect(record?.bundle).toMatchObject({ v: 1, kind: 'prf', vault_id: VAULT_ID, epoch: 0 });
    expect(JSON.stringify(record)).not.toContain(PASSWORD);

    await h.engine.lock('manual');
    expect(await h.engine.quickUnlock(VAULT_ID, CREDENTIAL, prf(7))).toMatchObject({
      unlocked: true,
      vaultId: VAULT_ID,
      offline: false,
    });
    expect(h.engine.search('shop').map((login) => login.title)).toEqual(['Example Shop']);
  });

  it('opens the cached copy with a passkey while Home Assistant is off', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.quickRegister(VAULT_ID, CREDENTIAL, 'salt', prf(7), 'Laptop');
    await h.engine.lock('manual');
    h.server.online = false;
    expect(await h.engine.quickUnlock(VAULT_ID, CREDENTIAL, prf(7))).toMatchObject({
      unlocked: true,
      offline: true,
    });
  });

  it('refuses a wrong PRF output, an unknown passkey and a locked vault', async () => {
    const h = await harness();
    engines.push(h.engine);
    await expect(
      h.engine.quickRegister(VAULT_ID, CREDENTIAL, 'salt', prf(7), 'Laptop'),
    ).rejects.toMatchObject({ code: 'locked' });
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.quickRegister(VAULT_ID, CREDENTIAL, 'salt', prf(7), 'Laptop');
    await h.engine.lock('manual');
    await expect(h.engine.quickUnlock(VAULT_ID, CREDENTIAL, prf(8))).rejects.toMatchObject({
      code: 'quick_failed',
    });
    await expect(h.engine.quickUnlock(VAULT_ID, 'R'.repeat(22), prf(7))).rejects.toMatchObject({
      code: 'quick_unknown',
    });
    // A wrong output does not cost the passkey.
    expect(await h.engine.quickList()).toHaveLength(1);
    expect(h.engine.status().unlocked).toBe(false);
  });

  it('keeps at most ten passkeys per vault and replaces a re-registered one', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    for (let i = 0; i < 10; i++) {
      await h.engine.quickRegister(VAULT_ID, `${'K'.repeat(20)}${i}0`, 's', prf(i + 1), `#${i}`);
    }
    await expect(
      h.engine.quickRegister(VAULT_ID, 'L'.repeat(22), 's', prf(99), 'eleventh'),
    ).rejects.toMatchObject({ code: 'quick_limit' });
    const again = await h.engine.quickRegister(VAULT_ID, `${'K'.repeat(20)}00`, 's', prf(1), 'new');
    expect(again).toHaveLength(10);
    expect(await h.engine.quickRemove(VAULT_ID, `${'K'.repeat(20)}00`)).toHaveLength(9);
  });

  it('forgets every passkey when the browser signs out', async () => {
    const h = await harness();
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.quickRegister(VAULT_ID, CREDENTIAL, 'salt', prf(7), 'Laptop');
    await h.engine.forget();
    expect(await h.engine.quickList()).toEqual([]);
  });
});

describe('quick unlock ends with the master key (M5 acceptance)', () => {
  const CREDENTIAL = 'Q'.repeat(22);
  const NEW_PASSWORD = 'a brand new master password 2026';
  const prf = (seed: number) => new Uint8Array(32).fill(seed);

  async function registered(): Promise<Harness> {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.quickRegister(VAULT_ID, CREDENTIAL, 'salt', prf(7), 'Laptop');
    return h;
  }

  it('drops the passkey bundle as soon as the vault list shows a new epoch', async () => {
    const h = await registered();
    await h.engine.lock('manual');
    await h.server.otherClientChangesMasterKey(NEW_PASSWORD);
    expect(await h.engine.quickList()).toHaveLength(1);
    await h.engine.vaults();
    expect(await h.engine.quickList()).toEqual([]);
    expect(await h.cache.listQuick()).toEqual([]);
  });

  it('refuses a passkey sealed under the old master key and deletes it', async () => {
    const h = await registered();
    await h.engine.lock('manual');
    await h.server.otherClientChangesMasterKey(NEW_PASSWORD);
    await expect(h.engine.quickUnlock(VAULT_ID, CREDENTIAL, prf(7))).rejects.toMatchObject({
      code: 'quick_stale',
    });
    expect(await h.engine.quickList()).toEqual([]);
    expect(h.engine.status().unlocked).toBe(false);
  });

  it('voids passkeys and the session PIN when the open vault is re-encrypted elsewhere', async () => {
    const h = await registered();
    await h.server.otherClientChangesMasterKey(NEW_PASSWORD);
    h.events[0]!.handlers.onEvent({ event: 'vault_updated', vault_id: VAULT_ID, revision: 2 });
    await until(() => !h.engine.status().unlocked);
    expect(h.engine.status().notices.map((notice) => notice.key)).toContain(
      'sync.credentials_changed',
    );
    expect(await h.engine.quickList()).toEqual([]);
    expect(h.pinVoids).toContain(VAULT_ID);
  });

  it('voids the bundle when the master key changed without a new epoch', async () => {
    // An older client changed the key without telling Home Assistant.
    const h = await registered();
    await h.engine.lock('manual');
    await h.server.otherClientChangesMasterKey(NEW_PASSWORD, false);
    await expect(h.engine.quickUnlock(VAULT_ID, CREDENTIAL, prf(7))).rejects.toMatchObject({
      code: 'quick_stale',
    });
    expect(await h.engine.quickList()).toEqual([]);
    expect(h.pinVoids).toContain(VAULT_ID);
  });

  it('refuses a session PIN sealed under the old master key', async () => {
    const h = await registered();
    const { bundle, lockSeq } = await h.engine.pinSeal('2468');
    await h.engine.lock('manual');
    await h.server.otherClientChangesMasterKey(NEW_PASSWORD);
    await expect(h.engine.pinUnlock(VAULT_ID, '2468', bundle, lockSeq)).rejects.toMatchObject({
      code: 'quick_stale',
    });
  });
});

describe('session PIN (M5, PLAN.md §4.10)', () => {
  it('seals the open vault with a PIN and opens it again; a wrong PIN fails', async () => {
    const h = await harness();
    engines.push(h.engine);
    await expect(h.engine.pinSeal('2468')).rejects.toMatchObject({ code: 'locked' });
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await expect(h.engine.pinSeal('12')).rejects.toMatchObject({ code: 'pin_invalid' });
    const { bundle, lockSeq } = await h.engine.pinSeal('2468');
    expect(bundle).toMatchObject({ v: 1, kind: 'pin', vault_id: VAULT_ID, epoch: 0 });
    expect(lockSeq).toBe(0);
    expect(JSON.stringify(bundle)).not.toContain('2468');
    await h.engine.lock('manual');

    await expect(h.engine.pinUnlock(VAULT_ID, '1357', bundle, lockSeq)).rejects.toMatchObject({
      code: 'pin_wrong',
    });
    await expect(h.engine.pinUnlock(VAULT_ID, '', bundle, lockSeq)).rejects.toMatchObject({
      code: 'pin_wrong',
    });
    expect(h.engine.status().unlocked).toBe(false);
    expect(await h.engine.pinUnlock(VAULT_ID, '2468', bundle, lockSeq)).toMatchObject({
      unlocked: true,
    });
  });

  it('accepts only a PIN bundle of the vault it is asked to open', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    const { bundle, lockSeq } = await h.engine.pinSeal('2468');
    await h.engine.lock('manual');
    const other = 'b'.repeat(32);
    await expect(h.engine.pinUnlock(other, '2468', bundle, lockSeq)).rejects.toMatchObject({
      code: 'pin_unavailable',
    });
    await expect(
      h.engine.pinUnlock(VAULT_ID, '2468', { ...bundle, kind: 'prf' }, lockSeq),
    ).rejects.toMatchObject({ code: 'pin_unavailable' });
    await expect(
      h.engine.pinUnlock(VAULT_ID, '2468', { ...bundle, epoch: 1 } as typeof bundle, lockSeq),
    ).rejects.toMatchObject({ code: 'quick_stale' });
  });

  it('tells the service worker to drop the PIN on "lock all"', async () => {
    const h = await harness();
    await h.engine.unlock(VAULT_ID, PASSWORD);
    h.events[0]!.handlers.onEvent({ event: 'lock_requested' });
    await until(() => !h.engine.status().unlocked);
    expect(h.pinVoids).toEqual([null]);
  });

  it('drops passkeys and the PIN of a vault deleted elsewhere', async () => {
    const h = await harness();
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.quickRegister(VAULT_ID, 'Q'.repeat(22), 'salt', new Uint8Array(32), 'x');
    h.events[0]!.handlers.onEvent({ event: 'vault_deleted', vault_id: VAULT_ID });
    await until(() => !h.engine.status().unlocked);
    expect(await h.engine.quickList()).toEqual([]);
    expect(h.pinVoids).toContain(VAULT_ID);
  });
});

describe('"lock all" missed while not listening (M5)', () => {
  it('locks when the new subscription shows a "lock all" it missed', async () => {
    const h = await harness();
    await h.engine.unlock(VAULT_ID, PASSWORD);
    // Unlocked at count 0; the request ran before the subscription was up.
    h.server.lockSeq = 1;
    h.events[0]!.handlers.onEvent({ event: 'lock_state', lock_seq: 1 });
    await until(() => !h.engine.status().unlocked);
    expect(h.pinVoids).toContain(null);
    expect(h.cache.lockSeq).toBe(1);
  });

  it('stays open when the count is the one it was unlocked with', async () => {
    const h = await harness();
    engines.push(h.engine);
    // Requests before the unlock do not matter: the password came after them.
    h.server.lockSeq = 4;
    await h.engine.unlock(VAULT_ID, PASSWORD);
    h.events[0]!.handlers.onEvent({ event: 'lock_state', lock_seq: 4 });
    // Reconnected later: the same count again.
    h.events[0]!.handlers.onEvent({ event: 'lock_state', lock_seq: 4 });
    await h.engine.sync();
    expect(h.engine.status().unlocked).toBe(true);
    expect(h.pinVoids).toEqual([]);
  });

  it('locks when a sync shows the count moved, without the event stream', async () => {
    const h = await harness();
    await h.engine.unlock(VAULT_ID, PASSWORD);
    h.server.lockSeq = 1;
    await h.engine.sync();
    await until(() => !h.engine.status().unlocked);
    expect(h.pinVoids).toContain(null);
  });

  it('opened offline after a restart, it locks on reconnect if "lock all" ran meanwhile', async () => {
    const server = await seededServer();
    const cache = new MemoryCache();
    const first = await harness(server, cache);
    await first.engine.unlock(VAULT_ID, PASSWORD);
    await first.engine.lock('manual');
    // A new offscreen document with Home Assistant out of reach: only the cache is left.
    server.online = false;
    const h = await harness(server, cache);
    expect(await h.engine.unlock(VAULT_ID, PASSWORD)).toMatchObject({
      unlocked: true,
      offline: true,
    });
    server.lockSeq = 1;
    server.online = true;
    h.events[0]!.handlers.onEvent({ event: 'lock_state', lock_seq: 1 });
    await until(() => !h.engine.status().unlocked);
  });

  it('refuses the session PIN after a "lock all" while the vault was locked', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    const { bundle, lockSeq } = await h.engine.pinSeal('2468');
    // Locked: no event stream to hear the request.
    await h.engine.lock('manual');
    h.server.lockSeq = 1;
    await expect(h.engine.pinUnlock(VAULT_ID, '2468', bundle, lockSeq)).rejects.toMatchObject({
      code: 'pin_lock_all',
    });
    expect(h.engine.status().unlocked).toBe(false);
    // The master password still opens it, and a PIN set now works again.
    await h.engine.unlock(VAULT_ID, PASSWORD);
    const again = await h.engine.pinSeal('2468');
    expect(again.lockSeq).toBe(1);
    await h.engine.lock('manual');
    expect(await h.engine.pinUnlock(VAULT_ID, '2468', again.bundle, again.lockSeq)).toMatchObject({
      unlocked: true,
    });
  });

  it('refuses the PIN offline once it has seen the count move', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    const { bundle, lockSeq } = await h.engine.pinSeal('2468');
    await h.engine.lock('manual');
    h.server.lockSeq = 1;
    // Any vault list will do (the popup and the options page refresh it).
    await h.engine.vaults();
    // The PIN stays until it is tried: the refusal then says why.
    expect(h.pinVoids).toEqual([]);
    h.server.online = false;
    await expect(h.engine.pinUnlock(VAULT_ID, '2468', bundle, lockSeq)).rejects.toMatchObject({
      code: 'pin_lock_all',
    });
  });

  it('keeps the count of a live "lock all", so the next unlock stays open', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    h.server.lockSeq = 1;
    h.events[0]!.handlers.onEvent({ event: 'lock_requested', lock_seq: 1 });
    await until(() => !h.engine.status().unlocked);
    expect(h.cache.lockSeq).toBe(1);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    h.events[1]!.handlers.onEvent({ event: 'lock_state', lock_seq: 1 });
    await h.engine.sync();
    expect(h.engine.status().unlocked).toBe(true);
  });

  it('works as before with an older integration that does not count', async () => {
    const server = await seededServer();
    server.lockSeq = null;
    const h = await harness(server);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    const { bundle, lockSeq } = await h.engine.pinSeal('2468');
    expect(lockSeq).toBeNull();
    await h.engine.lock('manual');
    expect(await h.engine.pinUnlock(VAULT_ID, '2468', bundle, lockSeq)).toMatchObject({
      unlocked: true,
    });
    h.events[1]!.handlers.onEvent({ event: 'lock_requested' });
    await until(() => !h.engine.status().unlocked);
  });

  it('forgets the count at sign-out (it is per Home Assistant user)', async () => {
    const h = await harness();
    await h.engine.unlock(VAULT_ID, PASSWORD);
    expect(h.cache.lockSeq).toBe(0);
    await h.engine.forget();
    expect(h.cache.lockSeq).toBeUndefined();
  });
});

describe('rollback: the server has an older copy (M5)', () => {
  it('opens the newer cached copy and asks before taking the older server copy', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.add({
      title: 'Newer entry',
      url: 'https://newer.example.com',
      userName: 'n',
      password: 'n',
      notes: '',
    });
    await until(() => h.server.revision === 2 && !h.cache.pending.has(VAULT_ID));
    await h.engine.lock('manual');

    // Home Assistant restored from a backup made before that save.
    h.server.rollBack();
    const status = await h.engine.unlock(VAULT_ID, PASSWORD);
    expect(status).toMatchObject({ unlocked: true, offline: false, sync: 'rolled_back' });
    expect(status.notices.find((notice) => notice.key === 'sync.rolled_back')).toMatchObject({
      params: { server: 1, seen: 2 },
    });
    // The cached copy (revision 2) was not replaced by the older one.
    expect((await h.cache.getVault(VAULT_ID))?.revision).toBe(2);
    expect(h.engine.search('newer').map((login) => login.title)).toEqual(['Newer entry']);
    // Nothing is uploaded until the user chooses.
    await h.engine.sync();
    expect(h.server.revision).toBe(1);

    const kept = await h.engine.rollback('keep_mine');
    expect(kept.notices.map((notice) => notice.key)).not.toContain('sync.rolled_back');
    await until(() => h.server.revision === 2 && !h.cache.pending.has(VAULT_ID));
    expect(await titles(h.server)).toContain('Newer entry');
  });

  it('takes the server copy when the user chooses it', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.add({
      title: 'Lost on purpose',
      url: 'https://lost.example.com',
      userName: 'l',
      password: 'l',
      notes: '',
    });
    await until(() => h.server.revision === 2 && !h.cache.pending.has(VAULT_ID));
    await h.engine.lock('manual');
    h.server.rollBack();
    await h.engine.unlock(VAULT_ID, PASSWORD);
    const status = await h.engine.rollback('use_server');
    expect(status).toMatchObject({ unlocked: true, sync: 'saved' });
    expect(h.engine.search('lost')).toEqual([]);
    expect((await h.cache.getVault(VAULT_ID))?.revision).toBe(1);
  });

  it('stops uploading when an upload meets an older server copy', async () => {
    const h = await harness();
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.add({
      title: 'First',
      url: 'https://first.example.com',
      userName: 'f',
      password: 'f',
      notes: '',
    });
    await until(() => h.server.revision === 2 && !h.cache.pending.has(VAULT_ID));
    h.server.rollBack();
    const uploads = h.server.uploads;
    await h.engine.add({
      title: 'Second',
      url: 'https://second.example.com',
      userName: 's',
      password: 's',
      notes: '',
    });
    await until(() => h.engine.status().sync === 'rolled_back');
    // One refused upload, then it waits for the user instead of retrying.
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(h.server.uploads - uploads).toBe(1);
    expect(h.server.revision).toBe(1);
    expect(h.cache.pending.has(VAULT_ID)).toBe(true);

    await h.engine.rollback('keep_mine');
    await until(() => h.server.revision === 2 && !h.cache.pending.has(VAULT_ID));
    expect(await titles(h.server)).toEqual(expect.arrayContaining(['First', 'Second']));
  });
});
