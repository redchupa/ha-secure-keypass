/**
 * Frame controller against a fake shell: create, unlock, edit, sync, lock,
 * offline stash, remote changes, and invariant I2 (no plaintext leaves the
 * frame; shell messages cannot reveal, copy or export).
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as kdbxweb from 'kdbxweb';
import {
  addEntry,
  createVault,
  fieldText,
  findEntryByTitle,
  makeCredentials,
  openVault,
  saveVault,
  summarizeEntries,
} from '../../core/src/vault';
import { SHELL_TO_FRAME, parseFrameMessage } from '../../core/src/frame-protocol';
import { FAST_KDF } from '../../core/test/helpers';
import { ClipboardService } from '../src/clipboard';
import { FrameController } from '../src/controller';
import { ShellLink } from '../src/shell-link';
import { FakeShell, settle } from './fake-shell';

const MASTER = 'violet tractor quietly sings 7 tunes';
const SECRETS = {
  title: 'Example Bank',
  userName: 'user@example.com',
  password: 'S3cret-Pa55-여기',
  url: 'https://bank.example.com/login',
  notes: 'pin is 4321',
};

interface Harness {
  shell: FakeShell;
  controller: FrameController;
  clipboard: string[];
  downloads: { name: string; data: ArrayBuffer }[];
  clock: { now: number };
}

const harnesses: Harness[] = [];

async function harness(shell = new FakeShell(), pendingFromShell = false): Promise<Harness> {
  const clipboard: string[] = [];
  const downloads: { name: string; data: ArrayBuffer }[] = [];
  const clock = { now: Date.now() };
  const pending = pendingFromShell ? [...shell.stashes.values()] : [];
  const controller = new FrameController({
    link: new ShellLink(shell.framePort),
    init: shell.init(pending),
    clipboard: new ClipboardService({
      writeText: async (text) => {
        clipboard.push(text);
      },
    }),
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

async function createWithEntry(h: Harness): Promise<string> {
  expect(await h.controller.createVault('Personal', MASTER, MASTER, true)).toBe(true);
  const id = h.controller.addEntry(SECRETS)!;
  await h.controller.flush();
  return id;
}

async function serverDb(shell: FakeShell, password = MASTER) {
  const [stored] = [...shell.vaults.values()];
  return openVault(stored!.data.slice(0), makeCredentials(password));
}

function textOf(buffer: ArrayBuffer): string[] {
  const bytes = new Uint8Array(buffer);
  return [
    new TextDecoder().decode(bytes),
    Array.from(bytes, (b) => String.fromCharCode(b)).join(''),
  ];
}

describe('create and unlock', () => {
  it('creates a vault, uploads ciphertext and shows the table', async () => {
    const h = await harness();
    expect(h.controller.state.screen).toBe('create');
    const id = await createWithEntry(h);
    expect(h.controller.state.screen).toBe('unlocked');
    expect(h.controller.state.sync).toBe('saved');
    expect(h.controller.state.entries.map((e) => e.id)).toEqual([id]);

    const [stored] = [...h.shell.vaults.values()];
    expect(stored!.meta.label).toBe('Personal');
    expect(stored!.meta.revision).toBe(2);
    const db = await serverDb(h.shell);
    const entry = findEntryByTitle(db, SECRETS.title)!;
    expect(fieldText(entry, 'Password')).toBe(SECRETS.password);
    expect(fieldText(entry, 'URL')).toBe(SECRETS.url);
  });

  it('refuses weak, mismatched or unconfirmed master passwords', async () => {
    const h = await harness();
    expect(await h.controller.createVault('V', 'password1', 'password1', true)).toBe(false);
    expect(h.controller.state.error).toBe('create.too_weak');
    expect(await h.controller.createVault('V', MASTER, `${MASTER}x`, true)).toBe(false);
    expect(h.controller.state.error).toBe('create.mismatch');
    expect(await h.controller.createVault('V', MASTER, MASTER, false)).toBe(false);
    expect(h.controller.state.error).toBe('create.understand_required');
    expect(await h.controller.createVault('   ', MASTER, MASTER, true)).toBe(false);
    expect(h.controller.state.error).toBe('create.name_required');
    expect(h.shell.vaults.size).toBe(0);
  });

  it('locks, rejects a wrong password and unlocks again', async () => {
    const h = await harness();
    await createWithEntry(h);
    expect(await h.controller.lock('manual')).toBe(true);
    expect(h.controller.state.screen).toBe('unlock');
    expect(h.controller.state.entries).toEqual([]);
    expect(() => h.controller.readField('x', 'Password')).toThrow();

    const vaultId = h.controller.state.selectedVaultId!;
    expect(await h.controller.unlock(vaultId, 'wrong password')).toBe(false);
    expect(h.controller.state.error).toBe('unlock.wrong_password');
    expect(await h.controller.unlock(vaultId, MASTER)).toBe(true);
    expect(h.controller.state.entries.map((e) => e.title)).toEqual([SECRETS.title]);
  });

  it('opens a vault written by another KeePass client', async () => {
    const shell = new FakeShell();
    const db = createVault({ name: 'External', password: MASTER, kdf: FAST_KDF });
    addEntry(db, { title: 'From KeePassXC', userName: 'kx', password: 'kx-pass' });
    shell.addVault('External', await saveVault(db));
    const h = await harness(shell);
    expect(h.controller.state.screen).toBe('unlock');
    expect(await h.controller.unlock(h.controller.state.selectedVaultId!, MASTER)).toBe(true);
    expect(h.controller.state.entries.map((e) => e.title)).toEqual(['From KeePassXC']);
  });
});

describe('editing', () => {
  it('updates and deletes entries and syncs each change', async () => {
    const h = await harness();
    const id = await createWithEntry(h);
    h.controller.updateEntry(id, { password: 'changed-pass', userName: 'new-user' });
    await h.controller.flush();
    let db = await serverDb(h.shell);
    expect(fieldText(findEntryByTitle(db, SECRETS.title)!, 'Password')).toBe('changed-pass');

    h.controller.deleteEntry(id);
    await h.controller.flush();
    // Listed only in the recycle bin view now.
    expect(h.controller.state.entries.filter((e) => !e.inRecycleBin)).toEqual([]);
    expect(h.controller.state.entries.find((e) => e.id === id)?.inRecycleBin).toBe(true);
    db = await serverDb(h.shell);
    expect(summarizeEntries(db)).toEqual([]);
    // Moved to the recycle bin, so KeePassXC can restore it.
    expect(findEntryByTitle(db, SECRETS.title)).toBeDefined();
  });

  it('requires a title or an address', async () => {
    const h = await harness();
    await createWithEntry(h);
    expect(h.controller.addEntry({ title: ' ', url: '' })).toBeNull();
    expect(h.controller.validateEntry({ url: 'https://example.com' })).toBeNull();
  });

  it('copies inside the frame and clears the clipboard later', async () => {
    const h = await harness();
    const id = await createWithEntry(h);
    h.shell.prefs = { ...h.shell.prefs, clipboard_clear_seconds: 1 };
    await h.controller.savePrefs({ clipboard_clear_seconds: 1 });
    expect(await h.controller.copyField(id, 'Password')).toBe(true);
    expect(h.clipboard).toEqual([SECRETS.password]);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(h.clipboard).toEqual([SECRETS.password, '']);
    expect(await h.controller.copyField(id, 'UserName')).toBe(true);
    expect(h.clipboard.at(-1)).toBe(SECRETS.userName);
  });

  it('opens only http(s) addresses, and only on request', async () => {
    const h = await harness();
    const id = await createWithEntry(h);
    expect(h.shell.opened).toEqual([]);
    expect(h.controller.openUrl(id)).toBe(true);
    const bad = h.controller.addEntry({ title: 'Bad', url: 'javascript:alert(1)' })!;
    expect(h.controller.openUrl(bad)).toBe(false);
    await settle();
    expect(h.shell.opened).toEqual([SECRETS.url]);
  });
});

describe('invariant I2', () => {
  it('sends no plaintext to the shell', async () => {
    const h = await harness();
    const id = await createWithEntry(h);
    h.controller.updateEntry(id, { notes: 'second note: 0000' });
    h.controller.readField(id, 'Password');
    await h.controller.copyField(id, 'Password');
    await h.controller.flush();
    await h.controller.savePrefs({ language: 'ko' });
    await h.controller.lock('manual');
    await h.controller.unlock(h.controller.state.selectedVaultId!, MASTER);
    await settle();

    const secrets = [
      MASTER,
      ...Object.values(SECRETS).filter((v) => v !== SECRETS.url),
      'second note: 0000',
    ];
    expect(h.shell.invalid).toEqual([]);
    expect(h.shell.received.length).toBeGreaterThan(5);
    for (const raw of h.shell.received) {
      const message = parseFrameMessage(raw);
      expect(message).not.toBeNull();
      const { data, ...rest } = raw as { data?: ArrayBuffer };
      const visible = [JSON.stringify(rest), ...(data ? textOf(data) : [])];
      for (const secret of secrets) {
        for (const text of visible) expect(text.includes(secret), `${secret} leaked`).toBe(false);
      }
      // The address only travels in open_url, which this test never triggers.
      expect(JSON.stringify(rest)).not.toContain('bank.example.com');
    }
    for (const raw of h.shell.received) {
      const data = (raw as { data?: ArrayBuffer }).data;
      if (data) expect(new DataView(data).getUint32(0, true)).toBe(0x9aa2d903);
    }
  });

  it('cannot be made to reveal, copy or export by shell messages', async () => {
    const h = await harness();
    await createWithEntry(h);
    const junk: unknown[] = [
      { type: 'reveal', id: 'x' },
      { type: 'copy', field: 'Password' },
      { type: 'export' },
      { type: 'download' },
      { type: 'blob', req: 999, ok: true, revision: 1, data: new ArrayBuffer(3) },
      { type: 'ws_result', req: 999, ok: true, result: { prefs: { clipboard_clear_seconds: 0 } } },
      { type: 'theme_changed', theme: { dark: true, vars: { '--primary-color': 'url(x)' } } },
      { type: 'language_changed', language: 'ko' },
      { type: 'event', data: { event: 'vault_updated', vault_id: 'zz', revision: 5 } },
      { type: 'ping' },
      ...SHELL_TO_FRAME.map((type) => ({ type, junk: true })),
      'string message',
      null,
      42,
    ];
    for (const message of junk) h.shell.post(message as Record<string, unknown>);
    await settle(5);
    expect(h.clipboard).toEqual([]);
    expect(h.downloads).toEqual([]);
    expect(h.controller.state.screen).toBe('unlocked');
    expect(h.controller.state.entries).toHaveLength(1);
  });
});

describe('sync', () => {
  it('pulls a change made on another device', async () => {
    const h = await harness();
    await createWithEntry(h);
    const db = await serverDb(h.shell);
    addEntry(db, { title: 'Added elsewhere', password: 'elsewhere' });
    const vaultId = h.controller.state.selectedVaultId!;
    const revision = h.shell.putRemote(vaultId, await saveVault(db));
    h.shell.event({ event: 'vault_updated', vault_id: vaultId, revision });
    await settle(10);
    await h.controller.flush();
    expect(h.controller.state.entries.map((e) => e.title).sort()).toEqual([
      'Added elsewhere',
      SECRETS.title,
    ]);
    expect(h.controller.state.notices.some((n) => n.key === 'sync.merged')).toBe(true);
  });

  it('merges a concurrent remote change on 412 and keeps both', async () => {
    const h = await harness();
    await createWithEntry(h);
    const vaultId = h.controller.state.selectedVaultId!;
    const remote = await serverDb(h.shell);
    addEntry(remote, { title: 'Remote', password: 'r' });
    h.shell.putRemote(vaultId, await saveVault(remote));
    // Local edit without having seen the remote revision.
    h.controller.addEntry({ title: 'Local', password: 'l' });
    await h.controller.flush();
    const titles = summarizeEntries(await serverDb(h.shell))
      .map((e) => e.title)
      .sort();
    expect(titles).toEqual(['Example Bank', 'Local', 'Remote']);
    expect(h.controller.state.sync).toBe('saved');
  });

  it('keeps unsent changes in the shell stash while offline and merges them later', async () => {
    const shell = new FakeShell();
    const first = await harness(shell);
    await createWithEntry(first);
    shell.offline = true;
    first.controller.addEntry({ title: 'Offline entry', password: 'o' });
    await first.controller.flush();
    expect(first.controller.state.sync).toBe('stashed');
    expect(shell.stashes.size).toBe(1);
    expect(await first.controller.lock('manual')).toBe(true);
    first.controller.dispose();

    // A later panel session gets the stash in its init message.
    shell.offline = false;
    const second = await harness(shell, true);
    expect(second.controller.state.pending).toHaveLength(1);
    expect(await second.controller.unlock(second.controller.state.selectedVaultId!, MASTER)).toBe(
      true,
    );
    await second.controller.flush();
    await settle();
    expect(second.controller.state.pending).toEqual([]);
    expect(shell.stashes.size).toBe(0);
    const titles = summarizeEntries(await serverDb(shell))
      .map((e) => e.title)
      .sort();
    expect(titles).toEqual(['Example Bank', 'Offline entry']);
  });

  it('asks before a manual lock would drop unsaved changes', async () => {
    const h = await harness();
    await createWithEntry(h);
    h.shell.offline = true;
    h.shell.stashOnOffline = false;
    h.controller.addEntry({ title: 'Unsaved', password: 'u' });
    expect(await h.controller.lock('manual')).toBe(false);
    expect(h.controller.state.unsavedPrompt).toBe(true);
    expect(h.controller.state.screen).toBe('unlocked');

    await h.controller.downloadCopy();
    expect(h.downloads).toHaveLength(1);
    expect(h.downloads[0]!.name).toMatch(/^Personal \(\d{4}-\d{2}-\d{2}\)\.kdbx$/);
    const copy = await openVault(h.downloads[0]!.data, makeCredentials(MASTER));
    expect(findEntryByTitle(copy, 'Unsaved')).toBeDefined();
    h.controller.cancelLock();
    expect(h.controller.state.unsavedPrompt).toBe(false);
  });

  it('keeps unsaved changes in memory when locking automatically', async () => {
    const h = await harness();
    await createWithEntry(h);
    h.shell.offline = true;
    h.shell.stashOnOffline = false;
    h.controller.addEntry({ title: 'Kept in memory', password: 'k' });
    expect(await h.controller.lock('idle')).toBe(true);
    expect(h.controller.state.pending).toHaveLength(1);
    h.shell.offline = false;
    expect(await h.controller.unlock(h.controller.state.selectedVaultId!, MASTER)).toBe(true);
    await h.controller.flush();
    const titles = summarizeEntries(await serverDb(h.shell))
      .map((e) => e.title)
      .sort();
    expect(titles).toEqual(['Example Bank', 'Kept in memory']);
  });

  it('warns when the server went back to an older revision', async () => {
    const h = await harness();
    await createWithEntry(h);
    const vaultId = h.controller.state.selectedVaultId!;
    h.shell.setRevision(vaultId, 1);
    h.shell.event({ event: 'vault_updated', vault_id: vaultId, revision: 1 });
    await settle(10);
    expect(h.controller.state.rolledBack).toEqual({ server: 1, seen: 2 });
    await h.controller.keepMine();
    expect(h.controller.state.rolledBack).toBeNull();
    expect(h.shell.vaults.get(vaultId)!.meta.revision).toBe(2);
  });

  it('locks when the master key changed on another device and keeps local edits', async () => {
    const h = await harness();
    await createWithEntry(h);
    const vaultId = h.controller.state.selectedVaultId!;
    const db = await serverDb(h.shell);
    db.credentials = new kdbxweb.KdbxCredentials(
      kdbxweb.ProtectedValue.fromString('a brand new master password 99'),
    );
    h.shell.putRemote(vaultId, await saveVault(db));
    h.controller.addEntry({ title: 'Local before rekey', password: 'x' });
    await h.controller.flush();
    await settle(10);
    expect(h.controller.state.screen).toBe('unlock');
    expect(h.controller.state.notices.some((n) => n.key === 'sync.credentials_changed')).toBe(true);
    expect(h.controller.state.pending).toHaveLength(1);
  });
});

describe('locking', () => {
  it('locks after the idle limit', async () => {
    const h = await harness();
    await createWithEntry(h);
    h.controller.checkIdle();
    expect(h.controller.unlocked).toBe(true);
    h.clock.now += 15 * 60_000;
    h.controller.checkIdle();
    await settle();
    expect(h.controller.unlocked).toBe(false);
  });

  it('locks immediately when hidden if configured', async () => {
    const h = await harness();
    await createWithEntry(h);
    await h.controller.savePrefs({ lock_on_hidden_minutes: 0 });
    h.controller.setHidden(true);
    await settle();
    expect(h.controller.unlocked).toBe(false);
  });

  it('follows lock_requested and vault_deleted events', async () => {
    const h = await harness();
    await createWithEntry(h);
    h.shell.event({ event: 'lock_requested' });
    await settle();
    expect(h.controller.unlocked).toBe(false);

    const vaultId = h.controller.state.selectedVaultId!;
    await h.controller.unlock(vaultId, MASTER);
    h.shell.vaults.delete(vaultId);
    h.shell.event({ event: 'vault_deleted', vault_id: vaultId });
    await settle();
    expect(h.controller.unlocked).toBe(false);
    expect(h.controller.state.screen).toBe('create');
  });

  it('lock everywhere asks the server and locks locally', async () => {
    const h = await harness();
    await createWithEntry(h);
    await h.controller.lockEverywhere();
    expect(h.shell.lockAllCalls).toBe(1);
    expect(h.controller.unlocked).toBe(false);
  });
});

describe('language', () => {
  it('follows Home Assistant unless a language is chosen', async () => {
    const h = await harness();
    expect(h.controller.language).toBe('en');
    h.shell.post({ type: 'language_changed', language: 'ko' });
    await settle();
    expect(h.controller.language).toBe('ko');
    await h.controller.savePrefs({ language: 'en' });
    expect(h.controller.language).toBe('en');
  });
});
