/**
 * Supply chain (PLAN.md D8 and appendix C, M5 security review): every direct
 * dependency is on the allowlist and pinned to an exact version; what ships
 * in a bundle (the non-dev packages of the lockfile) is exactly the reviewed
 * set, under permissive licences, from the npm registry with an integrity
 * hash and without install scripts; CI installs from the lockfile only.
 *
 * Adding or upgrading a package fails here until this file and appendix C
 * are updated together: that is the review step.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './helpers';

interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  overrides?: Record<string, string>;
  scripts?: Record<string, string>;
}

interface LockEntry {
  version?: string;
  resolved?: string;
  integrity?: string;
  license?: string;
  dev?: boolean;
  optional?: boolean;
  link?: boolean;
  hasInstallScript?: boolean;
}

const read = <T>(path: string): T => JSON.parse(readFileSync(join(REPO_ROOT, path), 'utf8')) as T;

const WORKSPACES = ['packages/core', 'packages/frame', 'packages/shell', 'packages/extension'];
const OWN = new Set(['@haskp/core', '@haskp/frame', '@haskp/shell', '@haskp/extension']);

/** Appendix C: packages that may be direct dependencies of shipped code. */
const RUNTIME_ALLOWLIST = new Set([
  'kdbxweb',
  'hash-wasm',
  '@zxcvbn-ts/core',
  '@zxcvbn-ts/language-common',
  'tldts',
  'tldts-core',
  'lit',
  '@mdi/js',
  'fflate',
  'qrcode-generator',
]);

/** Appendix C: build and test tools (never bundled). */
const DEV_ALLOWLIST = new Set([
  'typescript',
  'vite',
  'vite-plugin-singlefile',
  'vitest',
  '@playwright/test',
  'prettier',
  '@types/chrome',
  '@types/node',
]);

/**
 * Everything that may end up in a bundle, with its licence: the allowlist
 * plus the indirect dependencies appendix C records.
 */
const SHIPPED: Record<string, string> = {
  kdbxweb: 'MIT',
  '@xmldom/xmldom': 'MIT', // kdbxweb (pinned by `overrides`)
  fflate: 'MIT', // direct, and 0.7.5 through kdbxweb
  'hash-wasm': 'MIT',
  '@zxcvbn-ts/core': 'MIT',
  '@zxcvbn-ts/language-common': 'MIT',
  '@zxcvbn-ts/dictionary-compression': 'MIT',
  'fastest-levenshtein': 'MIT',
  tldts: 'MIT',
  'tldts-core': 'MIT',
  lit: 'BSD-3-Clause',
  'lit-html': 'BSD-3-Clause',
  'lit-element': 'BSD-3-Clause',
  '@lit/reactive-element': 'BSD-3-Clause',
  '@lit-labs/ssr-dom-shim': 'BSD-3-Clause',
  '@types/trusted-types': 'MIT',
  '@mdi/js': 'Apache-2.0',
  'qrcode-generator': 'MIT',
};

/** Native helpers some tools install on one platform only; never bundled. */
const INSTALL_SCRIPT_ALLOWLIST = new Set(['fsevents']);

const EXACT = /^\d+\.\d+\.\d+$/;

const manifests: [string, Manifest][] = [
  ['package.json', read<Manifest>('package.json')],
  ...WORKSPACES.map((dir): [string, Manifest] => [
    `${dir}/package.json`,
    read<Manifest>(`${dir}/package.json`),
  ]),
];
const lock = read<{ lockfileVersion: number; packages: Record<string, LockEntry> }>(
  'package-lock.json',
);
const installed = Object.entries(lock.packages).filter(
  ([path, entry]) => path.includes('node_modules/') && !entry.link,
);
const nameOf = (path: string) => path.slice(path.lastIndexOf('node_modules/') + 13);

describe('supply chain: direct dependencies (appendix C)', () => {
  it('lists only allowlisted packages', () => {
    for (const [file, manifest] of manifests) {
      for (const name of Object.keys(manifest.dependencies ?? {})) {
        expect(RUNTIME_ALLOWLIST.has(name) || OWN.has(name), `${file}: ${name}`).toBe(true);
      }
      for (const name of Object.keys(manifest.devDependencies ?? {})) {
        expect(DEV_ALLOWLIST.has(name), `${file}: dev ${name}`).toBe(true);
      }
      expect(manifest.optionalDependencies ?? {}, file).toEqual({});
      expect(manifest.peerDependencies ?? {}, file).toEqual({});
    }
  });

  it('pins every version exactly (no ranges, tags or URLs)', () => {
    for (const [file, manifest] of manifests) {
      const all = {
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.overrides,
      };
      for (const [name, version] of Object.entries(all)) {
        expect(version, `${file}: ${name}@${version}`).toMatch(EXACT);
      }
    }
  });

  it('never runs dependency install scripts and saves exact versions (.npmrc)', () => {
    const npmrc = readFileSync(join(REPO_ROOT, '.npmrc'), 'utf8');
    expect(npmrc).toMatch(/^ignore-scripts=true$/m);
    expect(npmrc).toMatch(/^save-exact=true$/m);
  });

  it('runs no lifecycle scripts of its own on install', () => {
    for (const [file, manifest] of manifests) {
      for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
        expect(manifest.scripts?.[hook], `${file}: ${hook}`).toBeUndefined();
      }
    }
  });
});

describe('supply chain: the lockfile', () => {
  it('is a v3 lockfile with registry tarballs and integrity hashes', () => {
    expect(lock.lockfileVersion).toBe(3);
    expect(installed.length).toBeGreaterThan(50);
    for (const [path, entry] of installed) {
      expect(entry.resolved, path).toMatch(/^https:\/\/registry\.npmjs\.org\//);
      expect(entry.integrity, path).toMatch(/^sha512-/);
    }
  });

  it('ships exactly the reviewed packages, under their reviewed licences', () => {
    const shipped = installed.filter(([, entry]) => !entry.dev);
    const names = new Set(shipped.map(([path]) => nameOf(path)));
    expect([...names].sort()).toEqual(Object.keys(SHIPPED).sort());
    for (const [path, entry] of shipped) {
      expect(entry.license, path).toBe(SHIPPED[nameOf(path)]);
      expect(entry.optional ?? false, path).toBe(false);
    }
  });

  it('has no install scripts except platform-only dev helpers', () => {
    for (const [path, entry] of installed) {
      if (!entry.hasInstallScript) continue;
      expect(INSTALL_SCRIPT_ALLOWLIST.has(nameOf(path)), path).toBe(true);
      expect(entry.dev && entry.optional, `${path} must be an optional dev package`).toBe(true);
    }
  });
});

describe('supply chain: CI', () => {
  const workflows = readdirSync(join(REPO_ROOT, '.github', 'workflows'))
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => [name, readFileSync(join(REPO_ROOT, '.github', 'workflows', name), 'utf8')]);

  it('installs from the lockfile with npm ci, never npm install', () => {
    const npmWorkflows = workflows.filter(([, text]) => /\bnpm\s/.test(text!));
    expect(npmWorkflows.length).toBeGreaterThan(0);
    for (const [name, text] of npmWorkflows) {
      expect(text, name).toMatch(/\bnpm ci\b/);
      expect(text, name).not.toMatch(/\bnpm (install|i)\b(?! -g)/);
    }
  });

  it('audits the dependency tree', () => {
    expect(workflows.some(([, text]) => /\bnpm audit\b/.test(text!))).toBe(true);
  });
});
