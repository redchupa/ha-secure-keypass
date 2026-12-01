/**
 * Writes the synthetic KDBX fixtures used by the Python tests
 * (tests/fixtures/*.kdbx). Fast KDF settings, fake data only.
 *
 *   node scripts/make-fixtures.mjs
 *
 * Password of every fixture: "fixture-password".
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { argon2d, argon2id } from 'hash-wasm';
import * as kdbxweb from 'kdbxweb';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'tests', 'fixtures');
const PASSWORD = 'fixture-password';

kdbxweb.CryptoEngine.setArgon2Impl(
  async (password, salt, memory, iterations, length, parallelism, type) => {
    const options = {
      password: new Uint8Array(password),
      salt: new Uint8Array(salt),
      memorySize: memory,
      iterations,
      hashLength: length,
      parallelism,
      outputType: 'binary',
    };
    const hash =
      type === kdbxweb.CryptoEngine.Argon2TypeArgon2id
        ? await argon2id(options)
        : await argon2d(options);
    return hash.buffer.slice(hash.byteOffset, hash.byteOffset + hash.byteLength);
  },
);

function create({ version, cipher, kdf }) {
  const credentials = new kdbxweb.KdbxCredentials(kdbxweb.ProtectedValue.fromString(PASSWORD));
  const db = kdbxweb.Kdbx.create(credentials, 'Fixture');
  db.setVersion(version);
  db.header.dataCipherUuid = new kdbxweb.KdbxUuid(kdbxweb.Consts.CipherId[cipher]);
  if (version === 4) {
    db.setKdf(kdbxweb.Consts.KdfId[kdf]);
    const params = db.header.kdfParameters;
    const { ValueType } = kdbxweb.VarDictionary;
    if (kdf === 'Aes') {
      params.set('R', ValueType.UInt64, kdbxweb.Int64.from(1000));
    } else {
      params.set('M', ValueType.UInt64, kdbxweb.Int64.from(1024 * 1024));
      params.set('I', ValueType.UInt64, kdbxweb.Int64.from(2));
      params.set('P', ValueType.UInt32, 1);
    }
  } else {
    db.header.keyEncryptionRounds = 1000;
  }
  const entry = db.createEntry(db.getDefaultGroup());
  entry.fields.set('Title', 'Example');
  entry.fields.set('UserName', 'user@example.com');
  entry.fields.set('Password', kdbxweb.ProtectedValue.fromString('fixture-secret'));
  entry.fields.set('URL', 'https://example.com/login');
  return db;
}

const fixtures = {
  'kdbx4-chacha20-argon2id.kdbx': { version: 4, cipher: 'ChaCha20', kdf: 'Argon2id' },
  'kdbx4-aes-argon2d.kdbx': { version: 4, cipher: 'Aes', kdf: 'Argon2d' },
  'kdbx4-aes-aeskdf.kdbx': { version: 4, cipher: 'Aes', kdf: 'Aes' },
  'kdbx31-aes.kdbx': { version: 3, cipher: 'Aes', kdf: 'Aes' },
};

mkdirSync(OUT, { recursive: true });
for (const [name, options] of Object.entries(fixtures)) {
  const data = await create(options).save();
  writeFileSync(resolve(OUT, name), new Uint8Array(data));
  console.info(`${name}: ${data.byteLength} bytes`);
}
