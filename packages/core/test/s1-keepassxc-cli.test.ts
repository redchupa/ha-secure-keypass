/**
 * Spike S1 interop, both directions, with the real KeePassXC (keepassxc-cli).
 * Runs in CI (the workflow installs keepassxc) and is skipped where the CLI is
 * missing. Set KEEPASSXC_CLI to use a specific binary.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  addEntry,
  createVault,
  editEntry,
  fieldText,
  findEntryByTitle,
  makeCredentials,
  openVault,
  saveVault,
  vaultInfo,
} from '../src/vault';
import { TEST_PASSWORD, toArrayBuffer } from './helpers';

const CLI = process.env.KEEPASSXC_CLI ?? 'keepassxc-cli';
const available = spawnSync(CLI, ['--version'], { encoding: 'utf8' }).status === 0;
const dir = available ? mkdtempSync(join(tmpdir(), 'haskp-kpxc-')) : '';

function cli([command, ...rest]: string[], stdinLines: string[]): string {
  // --quiet is a per-command option: it silences the password prompt text.
  const args = [command!, '-q', ...rest];
  const result = spawnSync(CLI, args, {
    input: `${stdinLines.join('\n')}\n`,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`keepassxc-cli ${args[0]} failed (${result.status}): ${result.stderr}`);
  }
  return result.stdout;
}

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

// CI sets HASKP_REQUIRE_KEEPASSXC=1 so a missing CLI fails instead of skipping.
it.runIf(process.env.HASKP_REQUIRE_KEEPASSXC === '1')('keepassxc-cli is installed', () => {
  expect(available).toBe(true);
});

describe.skipIf(!available)('S1 interop with keepassxc-cli', () => {
  it('KeePassXC opens a vault written by kdbxweb (ChaCha20 + Argon2id)', async () => {
    const db = createVault({ name: 'kdbxweb vault', password: TEST_PASSWORD });
    addEntry(db, {
      title: 'Example',
      userName: 'user@example.com',
      password: 'pw-예시-1',
      url: 'https://example.com',
    });
    const file = join(dir, 'from-kdbxweb.kdbx');
    writeFileSync(file, new Uint8Array(await saveVault(db)));

    const info = cli(['db-info', file], [TEST_PASSWORD]);
    expect(info).toMatch(/ChaCha20/i);
    expect(info).toMatch(/Argon2id/i);
    expect(cli(['ls', '-R', '-f', file], [TEST_PASSWORD])).toContain('Example');
    expect(cli(['show', '-s', '-a', 'Password', file, 'Example'], [TEST_PASSWORD]).trim()).toBe(
      'pw-예시-1',
    );
    expect(cli(['show', '-a', 'UserName', file, 'Example'], [TEST_PASSWORD]).trim()).toBe(
      'user@example.com',
    );
  });

  it('kdbxweb opens, edits and returns a vault created by KeePassXC', async () => {
    const file = join(dir, 'from-keepassxc.kdbx');
    cli(['db-create', '--set-password', '-t', '200', file], [TEST_PASSWORD, TEST_PASSWORD]);
    cli(
      [
        'add',
        '-u',
        'user@example.com',
        '--url',
        'https://example.org',
        '-p',
        file,
        'Created by KeePassXC',
      ],
      [TEST_PASSWORD, 'pw-from-kpxc', 'pw-from-kpxc'],
    );

    const db = await openVault(toArrayBuffer(readFileSync(file)), makeCredentials(TEST_PASSWORD));
    const entry = findEntryByTitle(db, 'Created by KeePassXC');
    expect(entry).toBeDefined();
    expect(fieldText(entry!, 'UserName')).toBe('user@example.com');
    expect(fieldText(entry!, 'Password')).toBe('pw-from-kpxc');
    console.info(`[S1] keepassxc-cli db-create defaults: ${JSON.stringify(vaultInfo(db))}`);

    editEntry(entry!, { password: 'pw-edited-by-kdbxweb' });
    writeFileSync(file, new Uint8Array(await saveVault(db)));
    expect(
      cli(['show', '-s', '-a', 'Password', file, 'Created by KeePassXC'], [TEST_PASSWORD]).trim(),
    ).toBe('pw-edited-by-kdbxweb');
  });
});
