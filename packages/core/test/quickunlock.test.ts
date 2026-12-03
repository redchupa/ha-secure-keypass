/**
 * Quick unlock bundles (PLAN.md §4.10): the sealed key parts open the same
 * vault, a changed master key (newer epoch) voids them, and nothing opens a
 * bundle without the right key and context (I7: WebCrypto + hash-wasm only).
 */
import { describe, expect, it } from 'vitest';
import {
  credentialsFromKeyParts,
  isSealedBundle,
  keyPartsOf,
  newPinSalt,
  openKeyParts,
  pinKey,
  pinSalt,
  prfKey,
  QuickUnlockError,
  randomBytes,
  sealKeyParts,
  type SealedBundle,
} from '../src/quickunlock';
import { addEntry, createVault, makeCredentials, openVault, saveVault } from '../src/vault/kdbx';
import { FAST_KDF, TEST_PASSWORD, toArrayBuffer } from './helpers';

const VAULT_ID = '0123456789abcdef0123456789abcdef';
const OTHER_VAULT = 'fedcba9876543210fedcba9876543210';

async function sampleVault(keyFile?: ArrayBuffer): Promise<ArrayBuffer> {
  const db = createVault({
    name: 'Quick unlock test',
    password: TEST_PASSWORD,
    kdf: FAST_KDF,
    ...(keyFile ? { keyFile } : {}),
  });
  addEntry(db, {
    title: 'Example',
    userName: 'user@example.com',
    password: 'p4ss',
    url: 'https://example.com',
  });
  return saveVault(db);
}

async function expectCode(
  promise: Promise<unknown>,
  code: QuickUnlockError['code'],
): Promise<void> {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) => error instanceof QuickUnlockError && error.code === code,
  );
}

describe('quick unlock bundles', () => {
  it('reopens a password + key file vault from PRF-sealed key parts', async () => {
    const keyFile = toArrayBuffer(randomBytes(64));
    const data = await sampleVault(keyFile);
    const parts = await keyPartsOf(makeCredentials(TEST_PASSWORD, keyFile));
    expect(parts.passwordHash?.byteLength).toBe(32);
    expect(parts.keyFileHash?.byteLength).toBe(32);

    const prf = randomBytes(32);
    const bundle = await sealKeyParts(parts, await prfKey(prf, VAULT_ID), {
      kind: 'prf',
      vaultId: VAULT_ID,
      epoch: 3,
    });
    expect(isSealedBundle(bundle)).toBe(true);
    // The sealed form carries neither part in the clear.
    const stored = JSON.stringify(bundle);
    expect(stored).not.toContain(btoa(String.fromCharCode(...parts.passwordHash!)));

    const opened = await openKeyParts(bundle, await prfKey(prf, VAULT_ID), VAULT_ID, 3);
    const db = await openVault(data, await credentialsFromKeyParts(opened));
    expect(db.getDefaultGroup().entries).toHaveLength(1);
  });

  it('handles password-only and key-file-only vaults', async () => {
    for (const [password, keyFile] of [
      [TEST_PASSWORD, undefined],
      ['', toArrayBuffer(randomBytes(32))],
    ] as const) {
      const credentials = makeCredentials(password, keyFile);
      const parts = await keyPartsOf(credentials);
      const prf = randomBytes(32);
      const key = await prfKey(prf, VAULT_ID);
      const bundle = await sealKeyParts(parts, key, { kind: 'prf', vaultId: VAULT_ID, epoch: 0 });
      const back = await openKeyParts(bundle, key, VAULT_ID, 0);
      const original = new Uint8Array(await credentials.getHash());
      const rebuilt = new Uint8Array(await (await credentialsFromKeyParts(back)).getHash());
      expect(rebuilt).toEqual(original);
    }
  });

  it('voids a bundle once the master key changed (newer epoch)', async () => {
    const parts = await keyPartsOf(makeCredentials(TEST_PASSWORD));
    const key = await prfKey(randomBytes(32), VAULT_ID);
    const bundle = await sealKeyParts(parts, key, { kind: 'prf', vaultId: VAULT_ID, epoch: 1 });
    await expectCode(openKeyParts(bundle, key, VAULT_ID, 2), 'stale');
  });

  it('does not open with another PRF output, vault or relabelled context', async () => {
    const parts = await keyPartsOf(makeCredentials(TEST_PASSWORD));
    const prf = randomBytes(32);
    const key = await prfKey(prf, VAULT_ID);
    const bundle = await sealKeyParts(parts, key, { kind: 'prf', vaultId: VAULT_ID, epoch: 5 });

    await expectCode(
      openKeyParts(bundle, await prfKey(randomBytes(32), VAULT_ID), VAULT_ID, 5),
      'wrong_key',
    );
    // Same PRF output, other vault: HKDF salt differs.
    const moved: SealedBundle = { ...bundle, vault_id: OTHER_VAULT };
    await expectCode(
      openKeyParts(moved, await prfKey(prf, OTHER_VAULT), OTHER_VAULT, 5),
      'wrong_key',
    );
    // Epoch is bound as additional data: rewriting it does not help.
    const relabelled: SealedBundle = { ...bundle, epoch: 6 };
    await expectCode(openKeyParts(relabelled, key, VAULT_ID, 6), 'wrong_key');
    // A bundle for one vault is refused for another before any decryption.
    await expectCode(openKeyParts(bundle, key, OTHER_VAULT, 5), 'bad_bundle');
  });

  it('PIN bundles open only with the same PIN', async () => {
    const parts = await keyPartsOf(makeCredentials(TEST_PASSWORD));
    const salt = newPinSalt();
    const bundle = await sealKeyParts(parts, await pinKey('2468', salt), {
      kind: 'pin',
      vaultId: VAULT_ID,
      epoch: 0,
      salt,
    });
    expect(isSealedBundle(bundle)).toBe(true);
    const back = await openKeyParts(bundle, await pinKey('2468', pinSalt(bundle)), VAULT_ID, 0);
    expect(back.passwordHash).toEqual(parts.passwordHash);
    await expectCode(
      openKeyParts(bundle, await pinKey('1357', pinSalt(bundle)), VAULT_ID, 0),
      'wrong_key',
    );
    await expectCode(pinKey('12', salt), 'bad_pin');
  });

  it('rejects malformed stored bundles', async () => {
    const parts = await keyPartsOf(makeCredentials(TEST_PASSWORD));
    const key = await prfKey(randomBytes(32), VAULT_ID);
    const good = await sealKeyParts(parts, key, { kind: 'prf', vaultId: VAULT_ID, epoch: 0 });
    const bad: unknown[] = [
      null,
      'bundle',
      { ...good, v: 2 },
      { ...good, kind: 'password' },
      { ...good, vault_id: 'not-an-id' },
      { ...good, epoch: -1 },
      { ...good, epoch: 1.5 },
      { ...good, iv: '<script>' },
      { ...good, data: 'A'.repeat(300) },
      { ...good, salt: 'AAAA' },
      { ...good, kind: 'pin' },
    ];
    for (const value of bad) {
      expect(isSealedBundle(value)).toBe(false);
      await expectCode(openKeyParts(value as SealedBundle, key, VAULT_ID, 0), 'bad_bundle');
    }
  });

  it('refuses empty key parts and PRF outputs of the wrong size', async () => {
    const key = await prfKey(randomBytes(32), VAULT_ID);
    await expectCode(
      sealKeyParts({ passwordHash: null, keyFileHash: null }, key, {
        kind: 'prf',
        vaultId: VAULT_ID,
        epoch: 0,
      }),
      'bad_bundle',
    );
    await expectCode(prfKey(randomBytes(16), VAULT_ID), 'bad_bundle');
  });
});
