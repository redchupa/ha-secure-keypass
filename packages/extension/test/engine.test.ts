/**
 * Offscreen vault engine (PLAN.md §4.6, §4.8): unlock online and from the
 * encrypted cache, edits saved as pending and uploaded, offline edits kept
 * and merged later, concurrent edits from another client, events, and the
 * page checks behind filling (I3, I4).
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
import { ApiError, type VaultApi } from '../src/offscreen/ha-api';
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
  uploads = 0;
  downloads = 0;

  get revision(): number {
    return this.revisions.length;
  }

  #check(): void {
    if (this.signedOut) throw new ExtensionError('not_logged_in');
    if (!this.online) throw new ApiError('offline', 0);
  }

  async listVaults(): Promise<VaultSummary[]> {
    this.#check();
    return this.revisions.length
      ? [{ vault_id: VAULT_ID, label: 'Family', revision: this.revision }]
      : [];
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
}

async function harness(server?: FakeServer, cache = new MemoryCache()): Promise<Harness> {
  const h: Partial<Harness> = { statuses: [], events: [], revoked: [], copied: [] };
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
    expect(await h.engine.vaults()).toEqual([{ vault_id: VAULT_ID, label: 'Family', revision: 1 }]);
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
