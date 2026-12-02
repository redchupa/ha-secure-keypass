/**
 * Spike S1 — kdbxweb + hash-wasm Argon2id: create, open and save KDBX 4,
 * and read a database written by KeePassXC (keepassxc/share/demo.kdbx).
 * Results: docs/spikes/S1.md
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_KDF,
  ErrorCodes,
  addEntry,
  allEntries,
  createVault,
  editEntry,
  fieldText,
  findEntryByTitle,
  hashWasmArgon2,
  isKdbxError,
  keyFileKey,
  makeCredentials,
  openVault,
  saveVault,
  vaultInfo,
} from '../src/vault';
import { FAST_KDF, REPO_ROOT, TEST_PASSWORD, hex, readFixture } from './helpers';

const OUT_DIR = resolve(REPO_ROOT, 'packages/core/test/.out');

function writeOut(name: string, data: ArrayBuffer): string {
  mkdirSync(OUT_DIR, { recursive: true });
  const path = resolve(OUT_DIR, name);
  writeFileSync(path, new Uint8Array(data));
  return path;
}

describe('S1 Argon2 via hash-wasm', () => {
  it('matches the reference Argon2id v1.3 test vector (phc-winner-argon2 test.c)', async () => {
    const tag = await argon2id({
      password: 'password',
      salt: 'somesalt',
      iterations: 2,
      memorySize: 65536,
      parallelism: 1,
      hashLength: 32,
      outputType: 'hex',
    });
    expect(tag).toBe('09316115d5cf24ed5a15a31a3ba326e5cf32edc24702987c02b6566f61913cf7');
  });

  it('passes KiB memory, lanes and type through the kdbxweb hook unchanged', async () => {
    const enc = new TextEncoder();
    const password = enc.encode('pw').buffer;
    const salt = enc.encode('0123456789abcdef').buffer;
    const viaHook = await hashWasmArgon2(password, salt, 256, 2, 32, 2, 2, 0x13);
    const direct = await argon2id({
      password: 'pw',
      salt: '0123456789abcdef',
      memorySize: 256,
      iterations: 2,
      parallelism: 2,
      hashLength: 32,
      outputType: 'binary',
    });
    expect(hex(viaHook)).toBe(hex(direct));
    const viaHookD = await hashWasmArgon2(password, salt, 256, 2, 32, 2, 0, 0x13);
    const directD = await argon2d({
      password: 'pw',
      salt: '0123456789abcdef',
      memorySize: 256,
      iterations: 2,
      parallelism: 2,
      hashLength: 32,
      outputType: 'binary',
    });
    expect(hex(viaHookD)).toBe(hex(directD));
  });

  it('rejects Argon2 v1.0, which hash-wasm does not implement', async () => {
    const buf = new Uint8Array(16).buffer;
    await expect(hashWasmArgon2(buf, buf, 64, 1, 32, 1, 2, 0x10)).rejects.toMatchObject({
      code: ErrorCodes.Unsupported,
    });
  });
});

describe('S1 create, save and open KDBX 4', () => {
  it('round-trips with the production defaults (ChaCha20, Argon2id 64 MiB, p=2)', async () => {
    const db = createVault({ name: 'S1 vault', password: TEST_PASSWORD });
    addEntry(db, {
      title: 'Example',
      userName: 'user@example.com',
      password: 'hunter2-예시-🔑',
      url: 'https://example.com/login',
      notes: '여러 줄\n메모',
    });

    const t0 = performance.now();
    const bytes = await saveVault(db);
    const saveMs = performance.now() - t0;

    // Outer header: KDBX signatures and major version 4 (what the server checks in M1).
    const view = new DataView(bytes);
    expect(view.getUint32(0, true)).toBe(0x9aa2d903);
    expect(view.getUint32(4, true)).toBe(0xb54bfb67);
    expect(view.getUint16(10, true)).toBe(4);

    const t1 = performance.now();
    const reopened = await openVault(bytes, makeCredentials(TEST_PASSWORD));
    const openMs = performance.now() - t1;

    expect(vaultInfo(reopened)).toMatchObject({
      versionMajor: 4,
      cipher: 'chacha20',
      kdf: 'argon2id',
      kdfMemoryKiB: DEFAULT_KDF.memoryKiB,
      kdfIterations: DEFAULT_KDF.iterations,
      kdfParallelism: DEFAULT_KDF.parallelism,
    });
    const entry = findEntryByTitle(reopened, 'Example');
    expect(entry).toBeDefined();
    expect(fieldText(entry!, 'UserName')).toBe('user@example.com');
    expect(fieldText(entry!, 'Password')).toBe('hunter2-예시-🔑');
    expect(entry!.fields.get('Password')).toBeInstanceOf(kdbxweb.ProtectedValue);
    expect(fieldText(entry!, 'URL')).toBe('https://example.com/login');
    expect(fieldText(entry!, 'Notes')).toBe('여러 줄\n메모');

    writeOut('s1-kdbxweb-created.kdbx', bytes);
    console.info(
      `[S1] default KDF: save ${saveMs.toFixed(0)} ms, open ${openMs.toFixed(0)} ms, ${bytes.byteLength} bytes`,
    );
  });

  it('fails with InvalidKey for a wrong password', async () => {
    const db = createVault({ name: 'S1', password: TEST_PASSWORD, kdf: FAST_KDF });
    const bytes = await saveVault(db);
    const attempt = openVault(bytes, makeCredentials('wrong password'));
    await expect(attempt).rejects.toSatisfy((e: unknown) => isKdbxError(e, ErrorCodes.InvalidKey));
  });

  it('opens with password + key file and refuses the password alone', async () => {
    const keyFile = new TextEncoder().encode('synthetic key file content for tests').buffer;
    const db = createVault({ name: 'S1', password: TEST_PASSWORD, keyFile, kdf: FAST_KDF });
    addEntry(db, { title: 'K', password: 'x' });
    const bytes = await saveVault(db);
    const ok = await openVault(bytes, makeCredentials(TEST_PASSWORD, keyFile));
    expect(findEntryByTitle(ok, 'K')).toBeDefined();
    await expect(openVault(bytes, makeCredentials(TEST_PASSWORD))).rejects.toSatisfy((e: unknown) =>
      isKdbxError(e, ErrorCodes.InvalidKey),
    );
  });

  it('a key file is reduced to 32 bytes that open the vault the same way', async () => {
    const keyFile = new TextEncoder().encode('synthetic key file content for tests').buffer;
    const db = createVault({ name: 'S1', password: TEST_PASSWORD, keyFile, kdf: FAST_KDF });
    const bytes = await saveVault(db);
    const key = await keyFileKey(keyFile);
    expect(key.byteLength).toBe(32);
    const copy = new Uint8Array(key.slice(0));
    // kdbxweb XORs a 32-byte key file in place; makeCredentials must hand it a copy.
    expect(await openVault(bytes.slice(0), makeCredentials(TEST_PASSWORD, key))).toBeDefined();
    expect(new Uint8Array(key)).toEqual(copy);
    expect(await openVault(bytes.slice(0), makeCredentials(TEST_PASSWORD, key))).toBeDefined();
    await expect(
      keyFileKey(new TextEncoder().encode('<KeyFile></KeyFile>').buffer),
    ).rejects.toSatisfy((e: unknown) => isKdbxError(e));
  });

  it('reads KDBX 3.1 (AES-KDF), the format keepassxc-cli db-create still writes', async () => {
    const db = createVault({ name: 'S1 v3', password: TEST_PASSWORD });
    db.setVersion(3);
    db.header.keyEncryptionRounds = 1000;
    addEntry(db, { title: 'Legacy', password: 'kdbx3' });
    const reopened = await openVault(await saveVault(db), makeCredentials(TEST_PASSWORD));
    expect(vaultInfo(reopened)).toMatchObject({
      versionMajor: 3,
      kdf: 'aes-kdf',
      kdfIterations: 1000,
    });
    expect(fieldText(findEntryByTitle(reopened, 'Legacy')!, 'Password')).toBe('kdbx3');
  });

  it('preserves KeePassXC conventions, custom data, history and tags', async () => {
    const db = createVault({ name: 'S1', password: TEST_PASSWORD, kdf: FAST_KDF });
    db.meta.customData.set('HASKP_SCHEMA', { value: '1' });
    db.meta.customData.set('HASKP_SETTINGS', { value: '{"autoLockMinutes":15}' });

    const entry = addEntry(db, {
      title: 'Router',
      userName: 'admin',
      password: 'old-password',
      url: 'http://router.example.com',
    });
    entry.fields.set(
      'otp',
      kdbxweb.ProtectedValue.fromString(
        'otpauth://totp/Example:user?secret=JBSWY3DPEHPK3PXP&issuer=Example',
      ),
    );
    entry.fields.set('KP2A_URL', 'https://*.example.com');
    entry.fields.set('KP2A_URL_1', '"https://exact.example.com/path"');
    entry.fields.set('KPH: username_field', 'login-id');
    entry.tags = ['home', '공유'];
    entry.customData = new Map([
      ['KeePassXC-Browser Settings', { value: '{"Allow":[],"Deny":[],"Realm":""}' }],
      ['BrowserHideEntry', { value: 'false' }],
    ]);
    editEntry(entry, { password: 'new-password' });

    const reopened = await openVault(await saveVault(db), makeCredentials(TEST_PASSWORD));
    const r = findEntryByTitle(reopened, 'Router')!;
    expect(reopened.meta.customData.get('HASKP_SCHEMA')?.value).toBe('1');
    expect(reopened.meta.customData.get('HASKP_SETTINGS')?.value).toBe('{"autoLockMinutes":15}');
    expect(fieldText(r, 'Password')).toBe('new-password');
    expect(r.history).toHaveLength(1);
    expect(fieldText(r.history[0]!, 'Password')).toBe('old-password');
    expect(fieldText(r, 'otp')).toContain('otpauth://totp/');
    expect(r.fields.get('otp')).toBeInstanceOf(kdbxweb.ProtectedValue);
    expect(fieldText(r, 'KP2A_URL')).toBe('https://*.example.com');
    expect(fieldText(r, 'KP2A_URL_1')).toBe('"https://exact.example.com/path"');
    expect(fieldText(r, 'KPH: username_field')).toBe('login-id');
    expect(r.tags).toEqual(['home', '공유']);
    expect(r.customData?.get('KeePassXC-Browser Settings')?.value).toBe(
      '{"Allow":[],"Deny":[],"Realm":""}',
    );
  });

  it('stores protected fields encrypted inside the payload (no plaintext in the file)', async () => {
    const db = createVault({ name: 'S1', password: TEST_PASSWORD, kdf: FAST_KDF });
    addEntry(db, { title: 'Needle', password: 'PLAINTEXT-NEEDLE-12345' });
    const bytes = new Uint8Array(await saveVault(db));
    const text = new TextDecoder('latin1').decode(bytes);
    expect(text).not.toContain('PLAINTEXT-NEEDLE-12345');
    expect(text).not.toContain('Needle');
  });
});

describe('S1 interoperability with a KeePassXC database (keepassxc/share/demo.kdbx)', () => {
  const demo = readFixture('keepassxc/share/demo.kdbx');

  it.skipIf(!demo)('opens, edits and re-saves demo.kdbx (password "secret")', async () => {
    const credentials = makeCredentials('secret');
    const db = await openVault(demo!, credentials);
    const info = vaultInfo(db);
    const entries = allEntries(db);
    const titles = entries.map((e) => fieldText(e, 'Title'));
    const withOtp = entries.filter((e) => e.fields.has('otp') || e.fields.has('TOTP Seed'));
    const withPasskey = entries.filter((e) => e.fields.has('KPEX_PASSKEY_PRIVATE_KEY_PEM'));
    const withAttachments = entries.filter((e) => e.binaries.size > 0);
    expect(info.versionMajor).toBe(4);
    expect(entries.length).toBeGreaterThan(0);
    console.info(
      `[S1] demo.kdbx: KDBX ${info.versionMajor}.${info.versionMinor}, ${info.cipher}, ${info.kdf} ` +
        `(${info.kdfMemoryKiB} KiB, it=${info.kdfIterations}, p=${info.kdfParallelism}); ` +
        `${entries.length} entries, ${withOtp.length} TOTP, ${withPasskey.length} passkey, ` +
        `${withAttachments.length} with attachments; groups: ${db
          .getDefaultGroup()
          .groups.map((g) => g.name)
          .join(', ')}`,
    );
    console.info(`[S1] demo.kdbx titles: ${titles.join(' | ')}`);

    addEntry(db, { title: 'Added by kdbxweb', userName: 'user@example.com', password: 'p@ss' });
    const saved = await saveVault(db);
    const again = await openVault(saved, makeCredentials('secret'));
    expect(allEntries(again)).toHaveLength(entries.length + 1);
    expect(vaultInfo(again)).toMatchObject({ cipher: info.cipher, kdf: info.kdf });
    const byUuid = new Map(allEntries(again).map((e) => [e.uuid.id, e]));
    for (const original of entries) {
      const copy = byUuid.get(original.uuid.id);
      expect(copy, fieldText(original, 'Title')).toBeDefined();
      for (const [name] of original.fields) {
        expect(fieldText(copy!, name), `${fieldText(original, 'Title')}.${name}`).toBe(
          fieldText(original, name),
        );
      }
      expect(copy!.binaries.size).toBe(original.binaries.size);
      expect(copy!.history.length).toBe(original.history.length);
      expect(copy!.tags).toEqual(original.tags);
    }
    writeOut('s1-demo-modified-by-kdbxweb.kdbx', saved);
  });
});
