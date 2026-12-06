/**
 * Offscreen vault engine (PLAN.md §4.6, §4.8): unlock online and from the
 * encrypted cache, edits saved as pending and uploaded, offline edits kept
 * and merged later, concurrent edits from another client, events, and the
 * page checks behind filling (I3, I4), quick unlock with a passkey or a
 * session PIN and its end when the master key changes (M5), a server
 * that went back to an older copy (rollback, M5), and several open vaults:
 * linked (AutoOpen), shared with the user, kept for one browser (M9).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { UploadResult } from '@haskp/core/sync';
import {
  createIdentity,
  newVaultKey,
  publicInfo,
  readTrust,
  sealVaultKey,
  vaultKeyPassword,
  writeIdentity,
  writeTrust,
  type Identity,
} from '@haskp/core/sharing';
import {
  addEntry,
  allEntries,
  AUTO_OPEN_GROUP,
  createFullEntry,
  autoOpenGroup,
  createVault,
  editEntry,
  fieldText,
  findEntryByTitle,
  generateKeyFile,
  makeCredentials,
  openVault,
  saveVault,
  setGroupRestrictKey,
  vaultUrl,
  type Kdbx,
} from '@haskp/core/vault';
import { MemoryCache } from '../src/offscreen/cache';
import { VaultEngine, type EventControl } from '../src/offscreen/engine';
import type { ServerEvent } from '../src/offscreen/events';
import {
  ApiError,
  type SharingKeyInfo,
  type VaultApi,
  type VaultList,
} from '../src/offscreen/ha-api';
import {
  entryRef,
  ExtensionError,
  parseEntryRef,
  type EngineStatus,
  type VaultShare,
  type VaultSummary,
} from '../src/shared/messages';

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

interface Harness<S extends VaultApi = FakeServer> {
  server: S;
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
  return engineHarness(server ?? (await seededServer()), cache);
}

function engineHarness<S extends VaultApi>(server: S, cache: MemoryCache): Harness<S> {
  const h: Partial<Harness<S>> = {
    server,
    cache,
    statuses: [],
    events: [],
    revoked: [],
    copied: [],
    pinVoids: [],
  };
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
  return h as Harness<S>;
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
    // Entries are named with their vault (M9): two open vaults may share uuids.
    expect(entryId).toBe(entryRef(VAULT_ID, saved.uuid.id));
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
    await h.engine.copy(shop!.id, 'Password', 10);
    await h.engine.copy(shop!.id, 'UserName', 10);
    expect(h.copied).toEqual([
      { text: 'shop-pass-0', seconds: 10 },
      { text: 'user@example.com', seconds: 0 },
    ]);
  });

  it('M10: gives a card only the values asked for, its type first; reveals and copies typed fields', async () => {
    const db = createVault({ name: 'Family', password: PASSWORD, kdf: FAST_KDF });
    const blank = {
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
    const attr = (name: string, value: string, isProtected = false) => ({
      name,
      value,
      protected: isProtected,
    });
    await createFullEntry(db, null, {
      ...blank,
      title: 'Everyday card',
      type: 'card',
      attributes: [
        attr('card_cardholderName', 'Test User'),
        attr('card_number', '4111 1111 1111 1111', true),
        attr('card_expMonth', '9'),
        attr('card_expYear', '31'),
        attr('card_code', '123', true),
      ],
    });
    await createFullEntry(db, null, {
      ...blank,
      title: 'Home Wi-Fi',
      type: 'wifi',
      userName: 'Example-Net',
      password: 'wifi-pass-0',
    });
    addEntry(db, { title: 'Example Shop', url: 'https://shop.example.com', password: 'pw' });
    const server = new FakeServer();
    server.revisions.push(await saveVault(db));
    const h = await harness(server);
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);

    const [card] = h.engine.search('', 'card');
    expect(card).toMatchObject({
      title: 'Everyday card',
      type: 'card',
      subtitle: 'Visa •••• 1111',
    });
    expect(h.engine.search('', 'card')).toHaveLength(1);
    expect(h.engine.search('', 'login').map((row) => row.title)).toEqual(['Example Shop']);
    // No tokens: only the type, no values (the service worker decides on frames first).
    expect(h.engine.itemValues(card!.id, [])).toEqual({ type: 'card', values: {} });
    expect(h.engine.itemValues(card!.id, ['cc-number', 'cc-exp-month', 'cc-exp-year'])).toEqual({
      type: 'card',
      values: { 'cc-number': '4111111111111111', 'cc-exp-month': '09', 'cc-exp-year': '2031' },
    });
    // Logins, notes and Wi-Fi are not filled into page forms this way.
    const [wifi] = h.engine.search('', 'wifi');
    const [shop] = h.engine.search('shop');
    expect(() => h.engine.itemValues(wifi!.id, ['cc-number'])).toThrow(/not_fillable/);
    expect(() => h.engine.itemValues(shop!.id, ['email'])).toThrow(/not_fillable/);
    expect(h.engine.itemValues(shop!.id, [])).toEqual({ type: 'login', values: {} });

    // The popup reads one field of the item's own type, never other attributes or login fields.
    expect(h.engine.revealField(card!.id, 'card_code')).toBe('123');
    expect(h.engine.revealField(wifi!.id, 'Password')).toBe('wifi-pass-0');
    expect(() => h.engine.revealField(shop!.id, 'Password')).toThrow(/not_found/);
    expect(() => h.engine.revealField(card!.id, 'identity_ssn')).toThrow(/not_found/);
    await h.engine.copyField(card!.id, 'card_number', 10);
    await h.engine.copyField(card!.id, 'card_cardholderName', 10);
    await h.engine.copyField(wifi!.id, 'Password', 10);
    expect(h.copied).toEqual([
      { text: '4111 1111 1111 1111', seconds: 10 },
      { text: 'Test User', seconds: 0 },
      { text: 'wifi-pass-0', seconds: 10 },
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

describe('several vaults (M9)', () => {
  const USER_ID = '1'.repeat(32);
  const OWNER_ID = '2'.repeat(32);
  const WORK_ID = 'b'.repeat(32);
  const SHARED_ID = 'c'.repeat(32);
  const KEYED_ID = 'e'.repeat(32);
  const MISSING_ID = 'f'.repeat(32);
  const WORK_PASSWORD = 'work password 2';
  const KEYED_PASSWORD = 'keyed password 3';
  /** The harness's device id: this browser. */
  const THIS_BROWSER = 'd'.repeat(32);
  const OTHER_BROWSER = '9'.repeat(32);

  interface ServerVault {
    label: string;
    revisions: ArrayBuffer[];
    epoch: number;
    owner: string;
    share?: VaultShare;
  }

  /** Home Assistant with several vaults of one user, some shared with them. */
  class MultiServer implements VaultApi {
    online = true;
    lockSeq: number | null = 0;
    identity: SharingKeyInfo | null = null;
    readonly vaults = new Map<string, ServerVault>();
    /** Shared vaults the user was taken out of: no longer listed, 403. */
    readonly removed = new Set<string>();
    readonly uploads: string[] = [];

    #check(): void {
      if (!this.online) throw new ApiError('offline', 0);
    }

    #vault(vaultId: string): ServerVault {
      if (this.removed.has(vaultId)) throw new ApiError('forbidden', 403);
      const vault = this.vaults.get(vaultId);
      if (!vault) throw new ApiError('not_found', 404);
      return vault;
    }

    async listVaults(): Promise<VaultList> {
      this.#check();
      const vaults: VaultSummary[] = [];
      for (const [vaultId, vault] of this.vaults) {
        if (this.removed.has(vaultId)) continue;
        vaults.push({
          vault_id: vaultId,
          label: vault.label,
          revision: vault.revisions.length,
          credentials_epoch: vault.epoch,
          owner_user_id: vault.owner,
          ...(vault.share ? { share: structuredClone(vault.share) } : {}),
        });
      }
      return { vaults, lockSeq: this.lockSeq, userId: USER_ID, identity: this.identity };
    }

    async download(vaultId: string, known?: number) {
      this.#check();
      const vault = this.#vault(vaultId);
      if (known === vault.revisions.length) return null;
      return { revision: vault.revisions.length, data: vault.revisions.at(-1)!.slice(0) };
    }

    async upload(vaultId: string, data: ArrayBuffer, ifMatch: number): Promise<UploadResult> {
      this.#check();
      const vault = this.#vault(vaultId);
      this.uploads.push(vaultId);
      if (ifMatch !== vault.revisions.length) {
        return { ok: false, reason: 'revision_conflict', currentRevision: vault.revisions.length };
      }
      vault.revisions.push(data.slice(0));
      return { ok: true, revision: vault.revisions.length };
    }

    async put(vaultId: string, label: string, db: Kdbx, extra: Partial<ServerVault> = {}) {
      this.vaults.set(vaultId, {
        label,
        revisions: [await saveVault(db)],
        epoch: 0,
        owner: USER_ID,
        ...extra,
      });
    }

    async latest(vaultId: string, password = PASSWORD) {
      const data = this.vaults.get(vaultId)!.revisions.at(-1)!.slice(0);
      return openVault(data, makeCredentials(password));
    }

    /** Another client (the panel, the owner) changes a vault and uploads it. */
    async edit(vaultId: string, password: string, change: (db: Kdbx) => void) {
      const db = await this.latest(vaultId, password);
      change(db);
      this.vaults.get(vaultId)!.revisions.push(await saveVault(db));
    }
  }

  const newVault = (password: string, keyFile?: ArrayBuffer): Kdbx =>
    createVault({ name: 'Vault', password, kdf: FAST_KDF, ...(keyFile ? { keyFile } : {}) });

  /** An AutoOpen entry: the vault opens with `password` (and the key file the user name names). */
  function linkTo(db: Kdbx, vaultId: string, password: string, keyFilePath = ''): void {
    const group = autoOpenGroup(db) ?? db.createGroup(db.getDefaultGroup(), AUTO_OPEN_GROUP);
    addEntry(
      db,
      {
        title: `Open ${vaultId.slice(0, 4)}`,
        url: vaultUrl(vaultId),
        password,
        userName: keyFilePath,
      },
      group,
    );
  }

  const keyFileBytes = async (): Promise<ArrayBuffer> => {
    const bytes = await generateKeyFile();
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  };

  interface Family {
    server: MultiServer;
    /** The user's sharing key, kept in their own vault. */
    identity: Identity;
    owner: Identity;
    vaultKey: Uint8Array;
    /** The owner shares their "Family" vault with the user. */
    share(): Promise<void>;
  }

  /**
   * The user's own vault (unlocked with the master password, keeps their
   * sharing key), a work vault it links to, and the owner's family vault.
   */
  async function family(options: { linked?: boolean; shared?: boolean } = {}): Promise<Family> {
    const server = new MultiServer();
    const identity = await createIdentity();
    const owner = await createIdentity();
    const vaultKey = newVaultKey();

    const own = newVault(PASSWORD);
    addEntry(own, {
      title: 'Example Shop',
      url: 'https://shop.example.com',
      userName: 'user@example.com',
      password: 'shop-pass-0',
    });
    writeIdentity(own, identity);
    if (options.linked !== false) linkTo(own, WORK_ID, WORK_PASSWORD);
    await server.put(VAULT_ID, 'Personal', own);
    server.identity = { ...publicInfo(identity), vault_id: VAULT_ID };

    const work = newVault(WORK_PASSWORD);
    addEntry(work, {
      title: 'Work Mail',
      url: 'https://mail.example.org',
      userName: 'me@example.org',
      password: 'mail-pass',
    });
    addEntry(work, {
      title: 'Example Shop (work)',
      url: 'https://shop.example.com',
      userName: 'work@example.com',
      password: 'work-shop-pass',
    });
    await server.put(WORK_ID, 'Work', work);

    const share = async () => {
      const shared = newVault(vaultKeyPassword(vaultKey));
      addEntry(shared, {
        title: 'Streaming',
        url: 'https://tv.example.net',
        userName: 'family@example.net',
        password: 'tv-pass',
      });
      const envelope = await sealVaultKey({
        vaultKey,
        vaultId: SHARED_ID,
        epoch: 0,
        recipient: { user_id: USER_ID, ...publicInfo(identity) },
        sender: owner,
      });
      await server.put(SHARED_ID, 'Family', shared, {
        owner: OWNER_ID,
        share: { role: 'member', envelope },
      });
    };
    if (options.shared) await share();
    return { server, identity, owner, vaultKey, share };
  }

  async function opened(server: MultiServer, cache = new MemoryCache()) {
    const h = engineHarness(server, cache);
    engines.push(h.engine);
    const status = await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.whenIdle();
    return { h, status };
  }

  const vaultOf = (ref: string) => parseEntryRef(ref).vaultId;

  it('opens linked vaults after the unlocked one and finds logins in all of them', async () => {
    const { server } = await family();
    const { h, status } = await opened(server);
    // The unlock answers first; linked vaults open in the background.
    expect(status).toMatchObject({ unlocked: true, vaultId: VAULT_ID, openVaultIds: [VAULT_ID] });
    const entries =
      allEntries(await server.latest(VAULT_ID)).length +
      allEntries(await server.latest(WORK_ID, WORK_PASSWORD)).length;
    expect(h.engine.status()).toMatchObject({
      unlocked: true,
      vaultId: VAULT_ID,
      openVaultIds: [VAULT_ID, WORK_ID],
      sync: 'saved',
      entries,
    });
    expect(h.engine.status().notices).toEqual([]);

    const logins = h.engine.logins('https://shop.example.com/login');
    expect(logins.map((login) => [vaultOf(login.id), login.userName]).sort()).toEqual([
      [VAULT_ID, 'user@example.com'],
      [WORK_ID, 'work@example.com'],
    ]);
    const work = logins.find((login) => vaultOf(login.id) === WORK_ID)!;
    expect(h.engine.fillValues(work.id, 'https://shop.example.com/login').password).toBe(
      'work-shop-pass',
    );
    expect(h.engine.detail(work.id)).toMatchObject({ id: work.id, title: 'Example Shop (work)' });
    expect(h.engine.search('mail').map((login) => [login.title, vaultOf(login.id)])).toEqual([
      ['Work Mail', WORK_ID],
    ]);
    // Values are still checked against the page (I3, I4).
    expect(() => h.engine.fillValues(work.id, 'https://evil.example.org/')).toThrow(/not_matching/);
  });

  it('saves new logins to the unlocked vault and changes to the vault holding the entry', async () => {
    const { server } = await family();
    const { h } = await opened(server);
    const { entryId } = await h.engine.add({
      title: 'New site',
      url: 'https://new.example.com',
      userName: 'n',
      password: 'p',
      notes: '',
    });
    expect(vaultOf(entryId)).toBe(VAULT_ID);
    const [mail] = h.engine.search('work mail');
    expect((await h.engine.update(mail!.id, { password: 'mail-pass-2' })).entryId).toBe(mail!.id);
    await until(() => !h.cache.pending.has(VAULT_ID) && !h.cache.pending.has(WORK_ID));

    const work = await server.latest(WORK_ID, WORK_PASSWORD);
    expect(fieldText(findEntryByTitle(work, 'Work Mail')!, 'Password')).toBe('mail-pass-2');
    expect(findEntryByTitle(work, 'New site')).toBeUndefined();
    const own = await server.latest(VAULT_ID);
    expect(findEntryByTitle(own, 'New site')).toBeDefined();
    expect(findEntryByTitle(own, 'Work Mail')).toBeUndefined();
    expect(h.engine.status()).toMatchObject({ sync: 'saved', pending: false });

    // Deleting moves the entry to its own vault's recycle bin.
    await h.engine.delete(mail!.id);
    await until(async () => {
      const db = await server.latest(WORK_ID, WORK_PASSWORD);
      return (
        findEntryByTitle(db, 'Work Mail')?.parentGroup?.uuid.equals(db.meta.recycleBinUuid) ?? false
      );
    });
    expect(h.engine.search('work mail')).toEqual([]);
  });

  it('keeps entries apart when two vaults hold the same entry uuid', async () => {
    const server = new MultiServer();
    const own = newVault(PASSWORD);
    addEntry(own, {
      title: 'Example Shop',
      url: 'https://shop.example.com',
      userName: 'user@example.com',
      password: 'own-pass',
    });
    linkTo(own, WORK_ID, WORK_PASSWORD);
    await server.put(VAULT_ID, 'Personal', own);
    // The work vault began as a copy: the same uuids, its own key. Its
    // AutoOpen entry names itself, which must not loop.
    const copy = await openVault(await saveVault(own), makeCredentials(PASSWORD));
    copy.credentials = makeCredentials(WORK_PASSWORD);
    editEntry(findEntryByTitle(copy, 'Example Shop')!, { password: 'work-pass' });
    await server.put(WORK_ID, 'Work', copy);

    const { h } = await opened(server);
    expect(h.engine.status().openVaultIds).toEqual([VAULT_ID, WORK_ID]);
    const logins = h.engine.logins('https://shop.example.com');
    expect(logins).toHaveLength(2);
    const [first, second] = logins.map((login) => parseEntryRef(login.id));
    expect(first!.entryId).toBe(second!.entryId);
    expect(new Set(logins.map((login) => vaultOf(login.id)))).toEqual(new Set([VAULT_ID, WORK_ID]));
    const uuid = first!.entryId;
    expect(h.engine.fillValues(entryRef(VAULT_ID, uuid), 'https://shop.example.com').password).toBe(
      'own-pass',
    );
    expect(h.engine.fillValues(entryRef(WORK_ID, uuid), 'https://shop.example.com').password).toBe(
      'work-pass',
    );
    // A bare uuid (an older caller) names the unlocked vault.
    expect(h.engine.fillValues(uuid, 'https://shop.example.com').password).toBe('own-pass');

    await h.engine.update(entryRef(WORK_ID, uuid), { userName: 'work@example.com' });
    await until(() => !h.cache.pending.has(WORK_ID));
    const work = await server.latest(WORK_ID, WORK_PASSWORD);
    expect(fieldText(findEntryByTitle(work, 'Example Shop')!, 'UserName')).toBe('work@example.com');
    const mine = await server.latest(VAULT_ID);
    expect(fieldText(findEntryByTitle(mine, 'Example Shop')!, 'UserName')).toBe('user@example.com');
    expect(server.uploads).toEqual([WORK_ID]);
  });

  it('looks in the unlocked vault only when "search all open vaults" is off', async () => {
    const { server } = await family();
    const { h } = await opened(server);
    const [mail] = h.engine.search('work mail');
    h.engine.configure(true, undefined, undefined, false);
    expect(h.engine.logins('https://shop.example.com').map((login) => vaultOf(login.id))).toEqual([
      VAULT_ID,
    ]);
    expect(h.engine.search('mail')).toEqual([]);
    expect(() => h.engine.fillValues(mail!.id, 'https://mail.example.org')).toThrow(/not_found/);
    expect(h.engine.same('https://mail.example.org', 'me@example.org')).toEqual({ entryId: null });
    // The vault stays open: switched back on, its logins are there again.
    expect(h.engine.status().openVaultIds).toEqual([VAULT_ID, WORK_ID]);
    h.engine.configure(true, undefined, undefined, true);
    expect(h.engine.same('https://mail.example.org', 'me@example.org')).toEqual({
      entryId: mail!.id,
    });
  });

  it('says which linked vaults did not open and opens one with a remembered key file', async () => {
    const keyFile = await keyFileBytes();
    const server = new MultiServer();
    const own = newVault(PASSWORD);
    linkTo(own, MISSING_ID, 'not on this Home Assistant');
    linkTo(own, WORK_ID, 'a wrong password');
    linkTo(own, KEYED_ID, KEYED_PASSWORD, 'keys/keyed.keyx');
    await server.put(VAULT_ID, 'Personal', own);
    await server.put(WORK_ID, 'Work', newVault(WORK_PASSWORD));
    await server.put(KEYED_ID, 'Keyed', newVault(KEYED_PASSWORD, keyFile));

    const { h } = await opened(server);
    expect(h.engine.status().openVaultIds).toEqual([VAULT_ID]);
    expect(h.engine.status().notices).toEqual(
      expect.arrayContaining([
        { key: 'autoopen.failed', params: { count: 2 }, tone: 'warning' },
        { key: 'autoopen.key_file', params: { count: 1 }, tone: 'warning' },
      ]),
    );

    await h.engine.lock('manual');
    await h.engine.setKeyFile(KEYED_ID, keyFile);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.whenIdle();
    expect(h.engine.status().openVaultIds).toEqual([VAULT_ID, KEYED_ID]);
    expect(h.engine.status().notices.map((notice) => notice.key)).toEqual(['autoopen.failed']);
  });

  it('hides groups kept for another browser (KeePassXC BrowserRestrictKey)', async () => {
    const server = new MultiServer();
    const own = newVault(PASSWORD);
    const mine = own.createGroup(own.getDefaultGroup(), 'This browser');
    setGroupRestrictKey(mine, THIS_BROWSER);
    const theirs = own.createGroup(own.getDefaultGroup(), 'Other browser');
    setGroupRestrictKey(theirs, OTHER_BROWSER);
    const nested = own.createGroup(theirs, 'Nested');
    addEntry(own, { title: 'Mine', url: 'https://shop.example.com', userName: 'mine' }, mine);
    const hidden = addEntry(
      own,
      { title: 'Theirs', url: 'https://shop.example.com', userName: 'theirs', password: 'secret' },
      nested,
    );
    await server.put(VAULT_ID, 'Personal', own);

    const { h } = await opened(server);
    expect(h.engine.logins('https://shop.example.com').map((login) => login.userName)).toEqual([
      'mine',
    ]);
    expect(h.engine.search('theirs')).toEqual([]);
    expect(h.engine.same('https://shop.example.com', 'theirs')).toEqual({ entryId: null });
    const ref = entryRef(VAULT_ID, hidden.uuid.id);
    expect(() => h.engine.fillValues(ref, 'https://shop.example.com')).toThrow(/not_found/);
    expect(() => h.engine.reveal(ref)).toThrow(/not_found/);
    await expect(h.engine.update(ref, { password: 'x' })).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('opens a vault shared with the user with their sharing key and pins the owner key', async () => {
    const { server, owner } = await family({ linked: false, shared: true });
    const { h } = await opened(server);
    expect(h.engine.status().openVaultIds).toEqual([VAULT_ID, SHARED_ID]);
    const [tv] = h.engine.logins('https://tv.example.net');
    expect(vaultOf(tv!.id)).toBe(SHARED_ID);
    expect(h.engine.fillValues(tv!.id, 'https://tv.example.net').password).toBe('tv-pass');
    expect(h.engine.status().notices).toEqual([]);

    // Trust on first use: the owner key is kept in the vault holding the sharing key.
    await until(
      async () => readTrust(await server.latest(VAULT_ID))[OWNER_ID]?.key_id === owner.keyId,
    );
    expect(server.uploads).not.toContain(SHARED_ID);

    // A shared vault never opens with a password.
    await h.engine.lock('manual');
    await expect(h.engine.unlock(SHARED_ID, 'anything')).rejects.toMatchObject({
      code: 'shared_vault',
    });
  });

  it('refuses a shared vault sealed by another key than the owner key accepted before', async () => {
    const { server } = await family({ linked: false, shared: true });
    const impostor = await createIdentity();
    await server.edit(VAULT_ID, PASSWORD, (db) =>
      writeTrust(db, { [OWNER_ID]: publicInfo(impostor) }),
    );

    const { h } = await opened(server);
    expect(h.engine.status().openVaultIds).toEqual([VAULT_ID]);
    expect(h.engine.status().notices).toContainEqual({
      key: 'sharing.owner_changed_card',
      vaultId: SHARED_ID,
      params: { vault: 'Family' },
      tone: 'warning',
    });
    expect(h.engine.logins('https://tv.example.net')).toEqual([]);
    // The extension never accepts the new key itself (the panel asks the user).
    expect(readTrust(await server.latest(VAULT_ID))[OWNER_ID]?.key_id).toBe(impostor.keyId);
  });

  it('says why shared vaults stay closed: no sharing key, its vault not open, or not its key', async () => {
    const { server, identity } = await family({ linked: false, shared: true });
    server.identity = null;
    const { h } = await opened(server);
    expect(h.engine.status().notices).toEqual([{ key: 'sharing.needs_key', tone: 'info' }]);
    await h.engine.lock('manual');

    // Kept in the work vault, which this unlock does not open.
    server.identity = { ...publicInfo(identity), vault_id: WORK_ID };
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.whenIdle();
    expect(h.engine.status().notices).toEqual([
      { key: 'sharing.open_holder', params: { label: 'Work' }, tone: 'info' },
    ]);
    await h.engine.lock('manual');

    // Home Assistant lists another key than the one the vault keeps.
    server.identity = { ...publicInfo(await createIdentity()), vault_id: VAULT_ID };
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.whenIdle();
    expect(h.engine.status().notices).toEqual([{ key: 'sharing.key_broken', tone: 'warning' }]);
    expect(h.engine.status().openVaultIds).toEqual([VAULT_ID]);
  });

  it('opens a vault shared while the vaults are open (vault_added)', async () => {
    const { server, share } = await family({ linked: false });
    const { h } = await opened(server);
    expect(h.engine.status().openVaultIds).toEqual([VAULT_ID]);
    await share();
    h.events[0]!.handlers.onEvent({ event: 'vault_added', vault_id: SHARED_ID });
    await until(() => h.engine.status().openVaultIds.includes(SHARED_ID));
    expect(h.engine.status().notices).toContainEqual({
      key: 'sharing.vault_added',
      params: { label: 'Family' },
      tone: 'info',
    });
    expect(h.engine.logins('https://tv.example.net')).toHaveLength(1);
  });

  it('closes a shared vault the user was taken out of and says unsynced changes are lost', async () => {
    const { server } = await family({ linked: false, shared: true });
    const { h } = await opened(server);
    await until(() => !h.cache.pending.has(VAULT_ID));
    server.online = false;
    const [tv] = h.engine.logins('https://tv.example.net');
    await h.engine.update(tv!.id, { password: 'changed offline' });
    expect(h.cache.pending.has(SHARED_ID)).toBe(true);

    server.removed.add(SHARED_ID);
    server.online = true;
    h.events[0]!.handlers.onEvent({ event: 'vault_deleted', vault_id: SHARED_ID });
    await until(() => !h.engine.status().openVaultIds.includes(SHARED_ID));
    expect(h.engine.status()).toMatchObject({ unlocked: true, openVaultIds: [VAULT_ID] });
    expect(h.engine.status().notices).toEqual(
      expect.arrayContaining([
        {
          key: 'sharing.access_ended',
          tone: 'warning',
          vaultId: SHARED_ID,
          params: { vault: 'Family' },
        },
        {
          key: 'sync.unsaved_lost',
          tone: 'warning',
          vaultId: SHARED_ID,
          params: { vault: 'Family' },
        },
      ]),
    );
    // Nothing of it stays in this browser.
    expect(h.cache.pending.has(SHARED_ID)).toBe(false);
    expect(await h.cache.getVault(SHARED_ID)).toBeUndefined();
    expect(h.engine.logins('https://tv.example.net')).toEqual([]);
    expect(() => h.engine.fillValues(tv!.id, 'https://tv.example.net')).toThrow(/not_found/);
  });

  it('notices a removal while syncing, without the event', async () => {
    const { server } = await family({ linked: false, shared: true });
    const { h } = await opened(server);
    server.removed.add(SHARED_ID);
    await h.engine.sync();
    await until(() => !h.engine.status().openVaultIds.includes(SHARED_ID));
    expect(h.engine.status().notices.map((notice) => notice.key)).toEqual(['sharing.access_ended']);
    expect(await h.cache.getVault(SHARED_ID)).toBeUndefined();
  });

  it('follows the owner to a new vault key: the envelope gives it again', async () => {
    const { server, identity, owner, vaultKey } = await family({ linked: false, shared: true });
    const { h } = await opened(server);
    await until(() => !h.cache.pending.has(VAULT_ID));

    // The owner took someone out: a new key, the vault encrypted with it, envelopes again.
    const newKey = newVaultKey();
    await server.edit(SHARED_ID, vaultKeyPassword(vaultKey), (db) => {
      db.credentials = makeCredentials(vaultKeyPassword(newKey));
      addEntry(db, { title: 'After rotation', url: 'https://new.example.net', userName: 'owner' });
    });
    const vault = server.vaults.get(SHARED_ID)!;
    vault.epoch = 1;
    vault.share = {
      role: 'member',
      envelope: await sealVaultKey({
        vaultKey: newKey,
        vaultId: SHARED_ID,
        epoch: 1,
        recipient: { user_id: USER_ID, ...publicInfo(identity) },
        sender: owner,
      }),
    };
    h.events[0]!.handlers.onEvent({ event: 'vault_updated', vault_id: SHARED_ID, revision: 2 });
    await until(() => h.engine.search('after rotation').length === 1);
    expect(h.engine.status().openVaultIds).toEqual([VAULT_ID, SHARED_ID]);
    expect(h.engine.status().notices.map((notice) => notice.key)).not.toContain(
      'sync.credentials_changed',
    );

    // The next change goes up under the new key.
    const [entry] = h.engine.search('after rotation');
    await h.engine.update(entry!.id, { userName: 'member' });
    await until(() => !h.cache.pending.has(SHARED_ID));
    const db = await server.latest(SHARED_ID, vaultKeyPassword(newKey));
    expect(fieldText(findEntryByTitle(db, 'After rotation')!, 'UserName')).toBe('member');
  });

  it('closes a shared vault whose new key comes from an owner key never accepted', async () => {
    const { server, identity, vaultKey } = await family({ linked: false, shared: true });
    const { h } = await opened(server);
    await until(() => !h.cache.pending.has(VAULT_ID));
    const impostor = await createIdentity();
    const newKey = newVaultKey();
    await server.edit(SHARED_ID, vaultKeyPassword(vaultKey), (db) => {
      db.credentials = makeCredentials(vaultKeyPassword(newKey));
    });
    server.vaults.get(SHARED_ID)!.share = {
      role: 'member',
      envelope: await sealVaultKey({
        vaultKey: newKey,
        vaultId: SHARED_ID,
        epoch: 0,
        recipient: { user_id: USER_ID, ...publicInfo(identity) },
        sender: impostor,
      }),
    };
    h.events[0]!.handlers.onEvent({ event: 'vault_updated', vault_id: SHARED_ID, revision: 2 });
    await until(() => !h.engine.status().openVaultIds.includes(SHARED_ID));
    expect(h.engine.status()).toMatchObject({ unlocked: true, openVaultIds: [VAULT_ID] });
    expect(h.engine.status().notices).toContainEqual({
      key: 'sharing.owner_changed_card',
      tone: 'warning',
      vaultId: SHARED_ID,
      params: { vault: 'Family' },
    });
  });

  it('opens linked and shared vaults from this browser’s copies while Home Assistant is off', async () => {
    const { server } = await family({ shared: true });
    const cache = new MemoryCache();
    const first = await opened(server, cache);
    expect(first.h.engine.status().openVaultIds).toEqual([VAULT_ID, WORK_ID, SHARED_ID]);
    // The owner key pinned on the first open is uploaded.
    await until(() => !cache.pending.has(VAULT_ID));
    await first.h.engine.lock('manual');

    // A restart: the vault list and the user's sharing key record come from the cache.
    server.online = false;
    const { h, status } = await opened(server, cache);
    expect(status).toMatchObject({ unlocked: true, offline: true });
    expect(h.engine.status().openVaultIds).toEqual([VAULT_ID, WORK_ID, SHARED_ID]);
    expect(h.engine.logins('https://tv.example.net')).toHaveLength(1);
    expect(h.engine.search('work mail')).toHaveLength(1);
  });

  it('names the vault in notices about a vault other than the unlocked one', async () => {
    const { server } = await family();
    const { h } = await opened(server);
    await server.edit(WORK_ID, WORK_PASSWORD, (db) => {
      addEntry(db, { title: 'Added elsewhere', url: 'https://changed.example.org' });
    });
    h.events[0]!.handlers.onEvent({ event: 'vault_updated', vault_id: WORK_ID, revision: 2 });
    await until(() => h.engine.search('changed').length === 1);
    expect(h.engine.status().notices).toContainEqual({
      key: 'sync.merged',
      tone: 'info',
      vaultId: WORK_ID,
      params: { count: 1, vault: 'Work' },
    });
    h.engine.dismiss('sync.merged');
    expect(h.engine.status().notices).toHaveLength(1);
    h.engine.dismiss('sync.merged', WORK_ID);
    expect(h.engine.status().notices).toEqual([]);
  });

  it('closes a linked vault deleted elsewhere and keeps the others open', async () => {
    const { server } = await family({ shared: true });
    const { h } = await opened(server);
    server.vaults.delete(WORK_ID);
    h.events[0]!.handlers.onEvent({ event: 'vault_deleted', vault_id: WORK_ID });
    await until(() => !h.engine.status().openVaultIds.includes(WORK_ID));
    expect(h.engine.status()).toMatchObject({
      unlocked: true,
      openVaultIds: [VAULT_ID, SHARED_ID],
    });
    expect(h.engine.status().notices).toContainEqual({
      key: 'errors.vault_deleted',
      tone: 'warning',
      vaultId: WORK_ID,
      params: { vault: 'Work' },
    });
    expect(await h.cache.getVault(WORK_ID)).toBeUndefined();
  });

  it('locks every open vault on "lock all", live or seen later in the count', async () => {
    const { server } = await family({ shared: true });
    const { h } = await opened(server);
    expect(h.engine.status().openVaultIds).toHaveLength(3);
    h.events[0]!.handlers.onEvent({ event: 'lock_state', lock_seq: 0 });
    expect(h.engine.status().openVaultIds).toHaveLength(3);
    h.events[0]!.handlers.onEvent({ event: 'lock_state', lock_seq: 1 });
    await until(() => !h.engine.status().unlocked);
    expect(h.engine.status()).toMatchObject({ unlocked: false, openVaultIds: [], entries: 0 });
    expect(() => h.engine.logins('https://tv.example.net')).toThrow(/locked/);

    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.whenIdle();
    expect(h.engine.status().openVaultIds).toHaveLength(3);
    h.events.at(-1)!.handlers.onEvent({ event: 'lock_requested', lock_seq: 2 });
    await until(() => !h.engine.status().unlocked);
    expect(h.engine.status().openVaultIds).toEqual([]);
    expect(h.pinVoids).toContain(null);
  });

  it('a lock while linked vaults are still opening leaves none of them open', async () => {
    const { server } = await family({ shared: true });
    const h = engineHarness(server, new MemoryCache());
    engines.push(h.engine);
    await h.engine.unlock(VAULT_ID, PASSWORD);
    await h.engine.lock('manual');
    await h.engine.whenIdle();
    expect(h.engine.status()).toMatchObject({ unlocked: false, openVaultIds: [] });
  });
});
