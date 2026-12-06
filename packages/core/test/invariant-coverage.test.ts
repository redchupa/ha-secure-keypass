/**
 * Every invariant of PLAN.md §4.3 has automated tests (M5 acceptance:
 * "불변식 I1–I10 자동 테스트"). This table names them across the three test
 * suites (pytest, vitest, Playwright); the check fails when a listed test is
 * renamed or removed, so dropping coverage of an invariant is never silent.
 * When a test moves, update its row here in the same change.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from './helpers';

type Row = [file: string, contains: string];

const COVERAGE: Record<string, { rule: string; tests: Row[] }> = {
  I1: {
    rule: 'The server API has no field for plaintext secrets, master passwords or derived keys.',
    tests: [
      ['tests/test_invariants.py', 'def test_ws_schemas_have_no_secret_fields'],
      ['tests/test_invariants.py', 'def test_public_webauthn_fields_are_fixed_shapes'],
      ['tests/test_invariants.py', 'def test_http_api_reads_only_known_custom_headers'],
      ['tests/test_invariants.py', 'def test_stored_bytes_are_exactly_the_upload'],
      ['tests/test_http_api.py', 'Plaintext or broken files never reach the disk (I1)'],
      [
        'packages/frame/test/controller-m5.test.ts',
        'never sends a PRF output, key part or password to the shell (I1)',
      ],
      ['tests/test_invariants.py', 'def test_stats_fields_accept_counts_and_times_only'],
    ],
  },
  I2: {
    rule: 'No plaintext in frame → shell messages; shell → frame commands cannot reveal secrets.',
    tests: [
      ['packages/frame/test/controller.test.ts', "describe('invariant I2'"],
      ['packages/core/test/frame-protocol.test.ts', "describe('frame → shell'"],
      ['packages/core/test/frame-protocol.test.ts', "describe('shell → frame'"],
      ['packages/core/test/frame-protocol-fuzz.test.ts', 'shell ↔ frame schema fuzzing (M5)'],
      ['e2e/panel.spec.ts', 'I2 end to end'],
      [
        'packages/frame/test/controller-m6.test.ts',
        'sends only five-character SHA-1 prefixes and finds the breached passwords',
      ],
      [
        'packages/shell/test/m6.test.ts',
        'asks for the prefix alone, padded, without cookies, referrer or redirects',
      ],
    ],
  },
  I3: {
    rule: 'Content scripts get one chosen entry, at fill time, for its own frame only.',
    tests: [
      ['packages/extension/test/invariants.test.ts', 'I3: one entry, one frame, at fill time'],
      ['packages/extension/test/page-integration.test.ts', 'page messages (I3, I4)'],
      ['packages/extension/test/engine.test.ts', 'filling and copying (I3, I4)'],
      ['e2e/extension.spec.ts', 'cross-origin frame are never filled (I3)'],
      ['packages/extension/test/invariants.test.ts', 'I3 for cards and identities (M10)'],
      ['e2e/extension-m10.spec.ts', 'each frame with its own fields'],
    ],
  },
  I4: {
    rule: 'The fill target origin comes from `sender`, never from page-supplied URLs.',
    tests: [
      ['packages/extension/test/invariants.test.ts', 'I4: the target page comes from chrome.tabs'],
      ['packages/extension/test/page-integration.test.ts', 'page messages (I3, I4)'],
      [
        'packages/extension/test/invariants.test.ts',
        'fill requests name a tab, an entry and allowed page origins only',
      ],
    ],
  },
  I5: {
    rule: 'No remote code, CDN or eval; strict extension and frame CSP.',
    tests: [
      ['packages/extension/test/invariants.test.ts', 'I5: no remote code, no web entry points'],
      ['packages/core/test/source-scan.test.ts', "'eval (I5)'"],
      ['packages/core/test/source-scan.test.ts', "'remote code (I5)'"],
      ['tests/test_frame_and_panel.py', 'def test_frame_served_with_fresh_nonce'],
    ],
  },
  I6: {
    rule: 'Secrets never reach logs, diagnostics, events or entity attributes.',
    tests: [
      ['tests/test_invariants.py', 'def test_nothing_secret_in_logs'],
      ['tests/test_invariants.py', 'def test_entities_and_diagnostics_reviewed_for_i6'],
      ['tests/test_m6_server.py', 'def test_diagnostics_hold_counts_and_versions'],
      ['tests/test_m6_server.py', 'def test_vault_sensors_show_reported_counts'],
      ['tests/test_devices.py', 'I6: the bus event carries ids only.'],
      ['tests/test_m5_server.py', 'def test_quick_unlock_bundles_are_not_logged'],
      ['tests/test_m5_server.py', 'def test_weak_kdf_issue_counts_only'],
      ['packages/core/test/source-scan.test.ts', "'console logging (I6)'"],
    ],
  },
  I7: {
    rule: 'No home-made cryptography: kdbxweb, WebCrypto and hash-wasm only.',
    tests: [
      ['packages/core/test/source-scan.test.ts', 'uses WebCrypto only in reviewed files (I7)'],
      ['packages/core/test/source-scan.test.ts', 'names only standard WebCrypto algorithms (I7)'],
      [
        'packages/core/test/source-scan.test.ts',
        'imports cryptography only from WebCrypto, kdbxweb and hash-wasm (I7)',
      ],
      ['packages/core/test/source-scan.test.ts', 'use crypto.getRandomValues (I7)'],
      [
        'packages/core/test/supply-chain.test.ts',
        'ships exactly the reviewed packages, under their reviewed licences',
      ],
      [
        'packages/core/test/quickunlock.test.ts',
        'does not open with another PRF output, vault or relabelled context',
      ],
    ],
  },
  I8: {
    rule: 'The server backs up the previous revision before every overwrite.',
    tests: [
      ['tests/test_http_api.py', 'I8: every overwrite keeps the previous revision as a backup.'],
      ['tests/test_websocket_api.py', 'backed up before the restore replaced it (I8)'],
    ],
  },
  I9: {
    rule: 'Vault strings render as untrusted text (text bindings, no innerHTML).',
    tests: [
      ['packages/core/test/source-scan.test.ts', "'innerHTML (I9)'"],
      [
        'packages/core/test/source-scan.test.ts',
        'renders frame templates only through Lit bindings',
      ],
      ['e2e/panel.spec.ts', 'renders vault strings as text, never as markup (I9)'],
      ['packages/frame/test/controller-m5.test.ts', 'escapes a hostile vault name'],
    ],
  },
  I10: {
    rule: 'Safe defaults: no fill on page load, no auto-submit, panel blocked over HTTP.',
    tests: [
      [
        'packages/extension/test/page-integration.test.ts',
        'settings defaults (I10: nothing fills or submits on its own)',
      ],
      ['e2e/extension-m4.spec.ts', 'automatic one-time code: off by default (I10)'],
      ['e2e/extension-m10.spec.ts', 'fills nothing itself'],
      ['e2e/panel.spec.ts', 'does not start the vault frame over plain HTTP'],
      ['tests/test_m6_server.py', 'def test_vault_sensors_need_both_switches'],
    ],
  },
};

describe('invariant coverage (PLAN.md §4.3)', () => {
  it('lists I1–I10, each with at least two tests', () => {
    expect(Object.keys(COVERAGE)).toEqual([
      'I1',
      'I2',
      'I3',
      'I4',
      'I5',
      'I6',
      'I7',
      'I8',
      'I9',
      'I10',
    ]);
    for (const [id, { tests }] of Object.entries(COVERAGE)) {
      expect(tests.length, id).toBeGreaterThanOrEqual(2);
    }
  });

  for (const [id, { rule, tests }] of Object.entries(COVERAGE)) {
    it(`${id}: ${rule}`, () => {
      for (const [file, contains] of tests) {
        const path = join(REPO_ROOT, file);
        expect(existsSync(path), `${id}: ${file} exists`).toBe(true);
        expect(readFileSync(path, 'utf8'), `${id}: ${file} has "${contains}"`).toContain(contains);
      }
    });
  }

  it('matches the invariants written in PLAN.md', () => {
    const plan = readFileSync(join(REPO_ROOT, 'PLAN.md'), 'utf8');
    const listed = [...plan.matchAll(/^- \*\*(I\d+)\*\* /gm)].map((match) => match[1]);
    expect(listed).toEqual(Object.keys(COVERAGE));
  });
});
