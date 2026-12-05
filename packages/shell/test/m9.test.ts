/**
 * Panel shell, shared vaults (M9): the events that tell the frame a vault
 * was shared with this user or that only its members changed. The shell keeps
 * the known fields; the frame checks them again (I2).
 */
import { describe, expect, it } from 'vitest';
import { parseShellMessage } from '@haskp/core/frame-protocol';
import { cleanEvent } from '../src/frame-host';

const SHARED = 'c'.repeat(32);

const reachesFrame = (raw: unknown): boolean =>
  parseShellMessage({ type: 'event', data: cleanEvent(raw) }) !== null;

describe('sharing events in the panel shell (M9)', () => {
  it('passes a newly shared vault on with its id only', () => {
    const raw = { event: 'vault_added', vault_id: SHARED, label: 'Family', owner: 'someone' };
    expect(cleanEvent(raw)).toEqual({ event: 'vault_added', vault_id: SHARED });
    expect(reachesFrame(raw)).toBe(true);
  });

  it('marks a change of members or envelopes, not of the vault body', () => {
    const raw = { event: 'vault_updated', vault_id: SHARED, revision: 3, meta_only: true };
    expect(cleanEvent({ ...raw, members: ['x'] })).toEqual(raw);
    expect(reachesFrame(raw)).toBe(true);
    // Anything but `true` is an ordinary update (the frame downloads the vault again).
    expect(cleanEvent({ ...raw, meta_only: 'yes' })).toEqual({
      event: 'vault_updated',
      vault_id: SHARED,
      revision: 3,
    });
  });

  it('never lets a malformed vault id reach the frame', () => {
    for (const vaultId of ['../x', SHARED.toUpperCase(), 42, undefined]) {
      expect(reachesFrame({ event: 'vault_added', vault_id: vaultId }), String(vaultId)).toBe(
        false,
      );
    }
  });
});
