/**
 * M5 through the frame controller against the fake shell: panel quick unlock
 * with passkeys (register, unlock, remove, limits, errors), the acceptance
 * test that a master key change voids the bundles, rollback warnings across
 * sessions and in a session, and the emergency kit. Also invariant I1 on the
 * client side: no PRF output, key part or password leaves the frame.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as kdbxweb from 'kdbxweb';
import { makeCredentials, openVault, saveVault, summarizeEntries } from '../../core/src/vault';
import { FAST_KDF } from '../../core/test/helpers';
import { ClipboardService } from '../src/clipboard';
import { decodeBundle, FrameController, MAX_PASSKEYS } from '../src/controller';
import { buildKit, kitDocument } from '../src/emergency-kit';
import { ShellLink } from '../src/shell-link';
import { FakeShell, settle } from './fake-shell';

const MASTER = 'violet tractor quietly sings 7 tunes';
const NEW_MASTER = 'amber kettle softly hums 9 songs';
const OTHER_MASTER = 'copper lantern gently glows 4 nights';

interface Harness {
  shell: FakeShell;
  controller: FrameController;
  downloads: { name: string; data: ArrayBuffer; type?: string }[];
}

const harnesses: Harness[] = [];

async function harness(shell = new FakeShell(), withPending = false): Promise<Harness> {
  const downloads: Harness['downloads'] = [];
  const controller = new FrameController({
    link: new ShellLink(shell.framePort),
    init: shell.init(withPending ? [...shell.stashes.values()] : []),
    clipboard: new ClipboardService({ writeText: async () => undefined }),
    kdf: async () => ({ ...FAST_KDF }),
    download: (name, data, type) => downloads.push({ name, data, ...(type ? { type } : {}) }),
  });
  await controller.start();
  const result = { shell, controller, downloads };
  harnesses.push(result);
  return result;
}

afterEach(() => {
  for (const { controller, shell } of harnesses.splice(0)) {
    controller.dispose();
    shell.close();
  }
});

async function created(label = 'Personal', keyFile?: ArrayBuffer): Promise<Harness> {
  const h = await harness();
  expect(await h.controller.createVault(label, MASTER, MASTER, true, keyFile)).toBe(true);
  return h;
}

const vaultIdOf = (h: Harness) => h.controller.state.selectedVaultId!;

async function serverDb(shell: FakeShell, password = MASTER) {
  const [stored] = [...shell.vaults.values()];
  return openVault(stored!.data.slice(0), makeCredentials(password));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Every string the frame sent to the shell, ciphertext buffers left out. */
function sentText(shell: FakeShell): string {
  return JSON.stringify(shell.received, (_key, value: unknown) =>
    value instanceof ArrayBuffer ? `[${value.byteLength} bytes]` : value,
  );
}

async function passwordHashBase64(password: string): Promise<string> {
  const credentials = makeCredentials(password);
  await credentials.ready;
  return bytesToBase64(credentials.passwordHash!.getBinary());
}

describe('panel quick unlock (M5)', () => {
  it('registers a passkey and unlocks with it, without a password', async () => {
    const h = await created();
    const c = h.controller;
    c.addEntry({ title: 'Example Bank', userName: 'user@example.com', password: 'S3cret' });
    await c.flush();
    expect(await c.registerPasskey('  Laptop  ')).toBeNull();
    const [record] = c.passkeysFor(vaultIdOf(h));
    expect(record).toMatchObject({ vault_id: vaultIdOf(h), label: 'Laptop', epoch: 0 });
    expect(decodeBundle(record!.bundle)).toMatchObject({ v: 1, kind: 'prf', epoch: 0 });

    expect(await c.lock('manual')).toBe(true);
    expect(await c.unlockWithPasskey(vaultIdOf(h))).toBe(true);
    expect(c.state.screen).toBe('unlocked');
    expect(c.state.entries.map((entry) => entry.title)).toEqual(['Example Bank']);

    // Edits made after a passkey unlock still save with the same key.
    c.addEntry({ title: 'After passkey' });
    await c.flush();
    expect(summarizeEntries(await serverDb(h.shell)).map((e) => e.title)).toContain(
      'After passkey',
    );
  });

  it('never sends a PRF output, key part or password to the shell (I1)', async () => {
    const h = await created();
    expect(await h.controller.registerPasskey('Laptop')).toBeNull();
    await h.controller.lock('manual');
    expect(await h.controller.unlockWithPasskey(vaultIdOf(h))).toBe(true);
    const text = sentText(h.shell);
    expect(h.shell.prfOutputs.length).toBeGreaterThanOrEqual(2);
    for (const output of h.shell.prfOutputs) expect(text).not.toContain(output);
    expect(text).not.toContain(await passwordHashBase64(MASTER));
    expect(text).not.toContain(MASTER);
    expect(h.shell.invalid).toEqual([]);
    // The stored record holds the sealed bundle and public fields only.
    const put = h.shell.received.find(
      (message) => (message as { command?: string }).command === 'quick_unlock/put',
    ) as { payload: Record<string, unknown> };
    expect(Object.keys(put.payload).sort()).toEqual(
      ['bundle', 'credential_id', 'epoch', 'label', 'prf_salt', 'vault_id'].sort(),
    );
  });

  it('acceptance: a new master key voids every passkey bundle', async () => {
    const h = await created();
    const c = h.controller;
    expect(await c.registerPasskey('Laptop')).toBeNull();
    expect(await c.registerPasskey('Security key')).toBeNull();
    expect(c.passkeysFor(vaultIdOf(h))).toHaveLength(2);

    expect(
      await c.changeMasterKey({ password: MASTER }, { password: NEW_MASTER, confirm: NEW_MASTER }),
    ).toBeNull();
    expect(h.shell.vaults.get(vaultIdOf(h))!.meta.credentials_epoch).toBe(1);
    // The server dropped the records with the epoch bump; the list is empty.
    expect(h.shell.quick).toEqual([]);
    await c.loadPasskeys();
    expect(c.passkeysFor(vaultIdOf(h))).toEqual([]);

    // A passkey registered now uses the new key and the new epoch.
    expect(await c.registerPasskey('Laptop')).toBeNull();
    expect(c.passkeysFor(vaultIdOf(h))[0]?.epoch).toBe(1);
    await c.lock('manual');
    expect(await c.unlockWithPasskey(vaultIdOf(h))).toBe(true);
  });

  it('refuses a bundle from an older epoch even if the server still lists it', async () => {
    const h = await created();
    const c = h.controller;
    h.shell.quickServerChecks = false; // A server that forgets to drop and filter.
    expect(await c.registerPasskey('Laptop')).toBeNull();
    expect(
      await c.changeMasterKey({ password: MASTER }, { password: NEW_MASTER, confirm: NEW_MASTER }),
    ).toBeNull();
    await c.lock('manual');
    expect(await c.unlockWithPasskey(vaultIdOf(h))).toBe(false);
    expect(c.state.error).toBe('quick.stale');
    expect(c.state.screen).toBe('unlock');
    // The void bundle is deleted, not offered again.
    expect(h.shell.quick).toEqual([]);
    expect(c.passkeysFor(vaultIdOf(h))).toEqual([]);
    expect(await c.unlock(vaultIdOf(h), NEW_MASTER)).toBe(true);
  });

  it('drops a passkey whose key no longer opens the vault (same epoch)', async () => {
    const h = await created();
    const c = h.controller;
    expect(await c.registerPasskey('Laptop')).toBeNull();
    await c.lock('manual');
    // The file was replaced with one under another key, without a new epoch.
    const db = await serverDb(h.shell);
    db.credentials = new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(OTHER_MASTER));
    h.shell.putRemote(vaultIdOf(h), await saveVault(db));
    expect(await c.unlockWithPasskey(vaultIdOf(h))).toBe(false);
    expect(c.state.error).toBe('quick.stale');
    expect(h.shell.quick).toEqual([]);
  });

  it('reports a cancelled prompt and stays locked', async () => {
    const h = await created();
    const c = h.controller;
    expect(await c.registerPasskey('Laptop')).toBeNull();
    await c.lock('manual');
    h.shell.webauthnError = 'not_allowed';
    expect(await c.unlockWithPasskey(vaultIdOf(h))).toBe(false);
    expect(c.state.error).toBe('quick.cancelled');
    expect(c.state.screen).toBe('unlock');
    expect(h.shell.quick).toHaveLength(1); // A cancel does not remove anything.
    h.shell.webauthnError = 'prf_unsupported';
    await c.unlock(vaultIdOf(h), MASTER);
    expect(await c.registerPasskey('Old key')).toBe('quick.prf_unsupported');
  });

  it('asks to save first while a new master key is not on the server', async () => {
    const h = await created();
    const c = h.controller;
    h.shell.offline = true;
    expect(
      await c.changeMasterKey({ password: MASTER }, { password: NEW_MASTER, confirm: NEW_MASTER }),
    ).toBeNull();
    expect(await c.registerPasskey('Laptop')).toBe('quick.save_first');
    expect(h.shell.authenticator.size).toBe(0); // No ceremony was started.
  });

  it('keeps to the per-vault limit, needs a name and removes passkeys', async () => {
    const h = await created();
    const c = h.controller;
    expect(await c.registerPasskey('   ')).toBe('quick.label_required');
    for (let i = 0; i < MAX_PASSKEYS; i++) expect(await c.registerPasskey(`Key ${i}`)).toBeNull();
    expect(await c.registerPasskey('One too many')).toBe('quick.limit');
    const [first] = c.passkeysFor(vaultIdOf(h));
    expect(await c.removePasskey(vaultIdOf(h), first!.credential_id)).toBe(true);
    expect(c.passkeysFor(vaultIdOf(h))).toHaveLength(MAX_PASSKEYS - 1);
    expect(h.shell.quick).toHaveLength(MAX_PASSKEYS - 1);
  });
});

describe('rollback warnings (M5)', () => {
  it('warns across sessions when the server serves an older revision, until accepted', async () => {
    const h = await created();
    const c = h.controller;
    const vaultId = vaultIdOf(h);
    c.addEntry({ title: 'Added in revision 2' });
    await c.flush();
    expect(h.shell.seen.get(vaultId)).toBe(2);
    await c.lock('manual');

    // Home Assistant restored from a backup: revision 1 is back.
    const stored = h.shell.vaults.get(vaultId)!;
    const old = h.shell.backups.get(vaultId)!.find((backup) => backup.revision === 1)!;
    stored.data = old.data.slice(0);
    stored.meta = { ...stored.meta, revision: 1 };

    expect(await c.unlock(vaultId, MASTER)).toBe(true);
    expect(c.state.olderServerCopy).toEqual({ server: 1, seen: 2 });
    expect(c.state.entries).toEqual([]);
    await c.lock('manual');
    expect(await c.unlock(vaultId, MASTER)).toBe(true);
    expect(c.state.olderServerCopy).toEqual({ server: 1, seen: 2 }); // Still warned.

    c.acceptOlderCopy();
    await settle();
    expect(c.state.olderServerCopy).toBeNull();
    expect(h.shell.accepted).toEqual([{ vault_id: vaultId, revision: 1 }]);
    await c.lock('manual');
    expect(await c.unlock(vaultId, MASTER)).toBe(true);
    expect(c.state.olderServerCopy).toBeNull();
  });

  it('pauses an upload that meets an older server copy until the user chooses', async () => {
    const h = await created();
    const c = h.controller;
    const vaultId = vaultIdOf(h);
    c.addEntry({ title: 'First' });
    await c.flush();
    h.shell.setRevision(vaultId, 1); // No event: found by the next upload.
    c.addEntry({ title: 'Second' });
    await c.flush();
    expect(c.state.rolledBack).toEqual({ server: 1, seen: 2 });
    expect(c.state.sync).toBe('paused');
    c.addEntry({ title: 'Third' });
    await c.flush();
    expect(h.shell.vaults.get(vaultId)!.meta.revision).toBe(1); // Nothing overwritten.

    await c.keepMine();
    await settle();
    expect(c.state.rolledBack).toBeNull();
    expect(c.state.sync).toBe('saved');
    expect(h.shell.vaults.get(vaultId)!.meta.revision).toBe(2);
    expect(h.shell.accepted).toEqual([{ vault_id: vaultId, revision: 2 }]);
    expect(
      summarizeEntries(await serverDb(h.shell))
        .map((e) => e.title)
        .sort(),
    ).toEqual(['First', 'Second', 'Third']);
  });

  it('keeps changes from an earlier session that are newer than the server for the user to choose', async () => {
    const shell = new FakeShell();
    const first = await harness(shell);
    expect(await first.controller.createVault('Personal', MASTER, MASTER, true)).toBe(true);
    const vaultId = vaultIdOf(first);
    first.controller.addEntry({ title: 'Saved' });
    await first.controller.flush();
    shell.offline = true;
    first.controller.addEntry({ title: 'Kept offline' });
    await first.controller.flush();
    expect(await first.controller.lock('idle')).toBe(true);
    expect(shell.stashes.get(vaultId)?.base_revision).toBe(2);

    shell.offline = false;
    shell.setRevision(vaultId, 1);
    const second = await harness(shell, true);
    expect(await second.controller.unlock(vaultId, MASTER)).toBe(true);
    await settle(10);
    expect(second.controller.state.rolledBack).toEqual({ server: 1, seen: 2 });
    expect(second.controller.state.sync).toBe('paused');
    expect(shell.vaults.get(vaultId)!.meta.revision).toBe(1);

    await second.controller.keepMine();
    expect(shell.vaults.get(vaultId)!.meta.revision).toBe(2);
    expect(second.controller.state.olderServerCopy).toBeNull();
    expect(summarizeEntries(await serverDb(shell)).map((e) => e.title)).toContain('Kept offline');
  });
});

describe('emergency kit (M5)', () => {
  const t = (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key;

  it('is offered after creating a vault and holds no secret', async () => {
    const h = await created();
    const c = h.controller;
    expect(c.state.kitOffer).toBe(true);
    const facts = c.emergencyKitFacts();
    expect(facts).toMatchObject({ vaultLabel: 'Personal', vaultId: vaultIdOf(h), keyFile: false });
    expect(facts.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const sheet = buildKit(facts, t, 'en');
    expect(sheet.blanks).toEqual(['kit.ha_address', 'kit.master_password']);
    const documentHtml = kitDocument(sheet);
    expect(documentHtml).toContain(vaultIdOf(h));
    expect(documentHtml).toContain(`ha_secure_keypass/vaults/${vaultIdOf(h)}/current.kdbx`);
    expect(documentHtml).not.toContain(MASTER);

    c.downloadEmergencyKit(documentHtml);
    const [file] = h.downloads;
    expect(file).toMatchObject({ name: 'Personal - emergency kit.html', type: 'text/html' });
    expect(new TextDecoder().decode(file!.data)).toBe(documentHtml);
    c.dismissKitOffer();
    expect(c.state.kitOffer).toBe(false);
  });

  it('asks where the key file is kept when the key has one', async () => {
    const keyFile = new TextEncoder().encode('my-key-file-bytes').buffer as ArrayBuffer;
    const h = await created('Family', keyFile);
    const sheet = buildKit(h.controller.emergencyKitFacts(), t, 'en');
    expect(sheet.facts).toContainEqual(['kit.key_file', 'kit.key_file_yes']);
    expect(sheet.blanks).toContain('kit.key_file_location');
  });

  it('escapes a hostile vault name in the saved document', () => {
    const sheet = buildKit(
      {
        vaultLabel: '<img src=x onerror=alert(1)>"\'&',
        vaultId: 'a'.repeat(32),
        date: '2026-12-03',
        keyFile: false,
      },
      t,
      'en" onload="x',
    );
    const documentHtml = kitDocument(sheet);
    expect(documentHtml).not.toContain('<img');
    expect(documentHtml).toContain('&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;');
    expect(documentHtml).toContain('lang="en&quot; onload=&quot;x"');
    // The saved file cannot run or load anything.
    expect(documentHtml).toContain("default-src 'none'");
  });
});
