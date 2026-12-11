/**
 * Release files (M7), built from what `npm run build` left behind:
 *
 * - `ha_secure_keypass.zip` — the integration with its built frontend, the
 *   file HACS installs (`hacs.json`: `zip_release`, `filename`)
 * - `ha-secure-keypass-extension-<version>.zip` — the extension to unzip and
 *   load with "Load unpacked"; it keeps the manifest `key`, so every copy has
 *   the same extension id and an update keeps its settings and sign-in
 * - `ha-secure-keypass-extension-<version>-chrome-web-store.zip` — the same
 *   without `key`, which the Chrome Web Store does not accept
 * - `ha-secure-keypass-firefox-<version>.zip` — the Firefox build (Manifest
 *   V2, M10), to load as a temporary add-on until Mozilla signs it; the same
 *   zip is what an AMO upload takes
 * - `SHA256SUMS.txt`
 *
 *   node scripts/make-release.mjs [--tag v1.0.0] [--out dist/release]
 *
 * Every version (integration manifest, extension manifest, package.json, the
 * command-line tool) must agree, and agree with the tag when one is given.
 * The zips are reproducible: sorted entries, a fixed timestamp, no
 * build-machine paths.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { crc32, deflateRawSync } from 'node:zlib';

const REPO = resolve(import.meta.dirname, '..');
const INTEGRATION = resolve(REPO, 'custom_components', 'ha_secure_keypass');
const EXTENSION = resolve(REPO, 'packages', 'extension', 'dist');
const FIREFOX = resolve(REPO, 'packages', 'extension', 'dist-firefox');
const FRONTEND = ['frame.html', 'shell.js', 'card.js'];
/** Never shipped: caches, editor and OS litter. */
const SKIP = [/(^|\/)__pycache__\//, /\.py[cod]$/, /(^|\/)\.DS_Store$/, /(^|\/)Thumbs\.db$/];

const { values: args } = parseArgs({
  options: {
    tag: { type: 'string' },
    out: { type: 'string', default: join('dist', 'release') },
  },
});

function fail(message) {
  console.error(`make-release: ${message}`);
  process.exit(1);
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

// ------------------------------------------------------------------ versions

const versions = {
  'custom_components/ha_secure_keypass/manifest.json': readJson(join(INTEGRATION, 'manifest.json'))
    .version,
  'packages/extension/manifest.json': readJson(resolve(REPO, 'packages/extension/manifest.json'))
    .version,
  'package.json': readJson(resolve(REPO, 'package.json')).version,
  'cli/haskp.py': /^VERSION = "([^"]*)"$/m.exec(
    readFileSync(resolve(REPO, 'cli', 'haskp.py'), 'utf8'),
  )?.[1],
};
const version = versions['package.json'];
for (const [file, value] of Object.entries(versions)) {
  if (value !== version) fail(`${file} has version ${value}, package.json has ${version}`);
}
if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`version ${version} is not MAJOR.MINOR.PATCH`);
if (args.tag !== undefined && args.tag !== `v${version}`) {
  fail(`tag ${args.tag} does not match version ${version} (expected v${version})`);
}

// ------------------------------------------------------------------ inputs

for (const name of FRONTEND) {
  if (!existsSync(join(INTEGRATION, 'frontend', name))) {
    fail(`frontend/${name} is missing: run "npm run build" first`);
  }
}
const extensionManifest = existsSync(join(EXTENSION, 'manifest.json'))
  ? readJson(join(EXTENSION, 'manifest.json'))
  : fail('packages/extension/dist is missing: run "npm run build" first');
if (extensionManifest.version !== version) {
  fail(`the extension build is version ${extensionManifest.version}: run "npm run build" again`);
}
// A test build pre-grants hosts and lets pages pick the target tab: never ship it.
if (extensionManifest.host_permissions || /test build/i.test(extensionManifest.name)) {
  fail('packages/extension/dist is a test build: run "npm run build" again');
}
if (!extensionManifest.key) fail('the extension manifest has no "key"');

const firefoxManifest = existsSync(join(FIREFOX, 'manifest.json'))
  ? readJson(join(FIREFOX, 'manifest.json'))
  : fail('packages/extension/dist-firefox is missing: run "npm run build" first');
if (firefoxManifest.version !== version) {
  fail(`the Firefox build is version ${firefoxManifest.version}: run "npm run build" again`);
}
if (
  firefoxManifest.manifest_version !== 2 ||
  !firefoxManifest.browser_specific_settings?.gecko?.id
) {
  fail('packages/extension/dist-firefox is not the Firefox build');
}
// A test build grants hosts up front (Manifest V2 lists them in permissions).
if (
  /test build/i.test(firefoxManifest.name) ||
  (firefoxManifest.permissions ?? []).some((permission) => /:\/\/|^<all_urls>$/.test(permission))
) {
  fail('packages/extension/dist-firefox is a test build: run "npm run build" again');
}

/** Every file under `root` as [zip path, bytes], sorted by path. */
function filesOf(root) {
  const found = [];
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) {
        const name = relative(root, path).split(sep).join('/');
        if (!SKIP.some((pattern) => pattern.test(name))) found.push([name, readFileSync(path)]);
      } else fail(`${path} is neither a file nor a folder`);
    }
  };
  walk(root);
  return found.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

// ------------------------------------------------------------------ zip

/** 2026-01-01 00:00 in MS-DOS form: the same bytes on every machine. */
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const DOS_TIME = 0;
const UNIX = 3 << 8;
const FILE_MODE = 0o100644;

/** A plain zip (deflate or stored, no zip64): enough for a few MB of files. */
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const path = Buffer.from(name, 'utf8');
    const deflated = deflateRawSync(data, { level: 9 });
    const stored = deflated.length >= data.length;
    const body = stored ? data : deflated;
    const crc = crc32(data);
    const flags = /^[\x20-\x7e]*$/.test(name) ? 0 : 0x0800;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(path.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, path, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(UNIX | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(path.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE((FILE_MODE << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, path);

    offset += local.length + path.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  if (offset > 0xffffffff || entries.length > 0xffff) fail('too large for a plain zip');
  return Buffer.concat([...locals, directory, end]);
}

// ------------------------------------------------------------------ write

const out = resolve(REPO, args.out);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const integration = filesOf(INTEGRATION);
for (const required of ['manifest.json', '__init__.py', ...FRONTEND.map((n) => `frontend/${n}`)]) {
  if (!integration.some(([name]) => name === required)) fail(`${required} is not in the zip`);
}

const extension = filesOf(EXTENSION);
const withoutKey = extension.map(([name, data]) => {
  if (name !== 'manifest.json') return [name, data];
  const { key: _key, ...store } = JSON.parse(data.toString('utf8'));
  return [name, Buffer.from(`${JSON.stringify(store, null, 2)}\n`, 'utf8')];
});

const files = [
  ['ha_secure_keypass.zip', zip(integration)],
  [`ha-secure-keypass-extension-${version}.zip`, zip(extension)],
  [`ha-secure-keypass-extension-${version}-chrome-web-store.zip`, zip(withoutKey)],
  [`ha-secure-keypass-firefox-${version}.zip`, zip(filesOf(FIREFOX))],
];
const sums = [];
for (const [name, data] of files) {
  writeFileSync(join(out, name), data);
  sums.push(`${createHash('sha256').update(data).digest('hex')}  ${name}`);
  console.info(`${name}: ${(data.length / 1024).toFixed(0)} KiB`);
}
writeFileSync(join(out, 'SHA256SUMS.txt'), `${sums.join('\n')}\n`);
console.info(`version ${version} → ${relative(REPO, out).split(sep).join('/')}/`);
