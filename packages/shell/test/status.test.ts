/**
 * M11 status card: it reads the vault's statistics sensors through the
 * entity registry (entity ids may be renamed), shows nothing it cannot read,
 * and finds the "Lock all vaults" button the same way.
 */
import { describe, expect, it } from 'vitest';
import { scoreBand as coreScoreBand } from '@haskp/core/reports';
import {
  checkStatusConfig,
  findStatus,
  scoreBand,
  statusEntities,
  type StatusHass,
} from '../src/status-model';

const PLATFORM = 'ha_secure_keypass';

function hass(states: Record<string, string>, extra: Record<string, unknown> = {}): StatusHass {
  const entity = (entity_id: string, translation_key: string, device_id: string | null) => ({
    entity_id,
    translation_key,
    device_id,
    platform: PLATFORM,
  });
  return {
    connection: { subscribeMessage: async () => async () => {} },
    callWS: async () => ({}) as never,
    fetchWithAuth: async () => new Response(),
    entities: {
      'button.lock_everything': entity('button.lock_everything', 'lock_all', 'service'),
      'sensor.vaults': entity('sensor.vaults', 'vault_count', 'service'),
      // Renamed by the user: found by device and translation key.
      'sensor.family_score': entity('sensor.family_score', 'score', 'family'),
      'sensor.family_weak_pw': entity('sensor.family_weak_pw', 'weak', 'family'),
      'sensor.family_reused': entity('sensor.family_reused', 'reused', 'family'),
      'sensor.family_expired': entity('sensor.family_expired', 'expired', 'family'),
      'sensor.family_next_expiry': entity('sensor.family_next_expiry', 'next_expiry', 'family'),
      'sensor.work_score': entity('sensor.work_score', 'score', 'work'),
      'sensor.work_weak': entity('sensor.work_weak', 'weak', 'work'),
      // Another integration's sensor with the same key is not ours.
      'sensor.other_score': {
        entity_id: 'sensor.other_score',
        translation_key: 'score',
        platform: 'other',
      },
      ...extra,
    } as StatusHass['entities'],
    states: Object.fromEntries(Object.entries(states).map(([id, state]) => [id, { state }])),
  };
}

const STATES = {
  'sensor.family_score': '72',
  'sensor.family_weak_pw': '2',
  'sensor.family_reused': '0',
  'sensor.family_expired': '1',
  'sensor.family_next_expiry': '2027-01-02T03:00:00+00:00',
  'sensor.work_score': '95',
  'sensor.work_weak': '0',
  'sensor.other_score': '10',
  'button.lock_everything': 'unknown',
};

describe('status card (M11)', () => {
  it("reads a vault's sensors by device and translation key", () => {
    const view = findStatus(hass(STATES), { type: 'x', entity: 'sensor.family_score' });
    expect(view).toEqual({
      score: 72,
      weak: 2,
      reused: 0,
      expired: 1,
      nextExpiry: Date.parse('2027-01-02T03:00:00Z'),
      lockEntity: 'button.lock_everything',
    });
  });

  it('takes the first published vault when none is set; never another integration', () => {
    expect(statusEntities(hass(STATES))).toEqual(['sensor.family_score', 'sensor.work_score']);
    expect(findStatus(hass(STATES), { type: 'x' }).score).toBe(72);
    expect(
      findStatus(hass(STATES), { type: 'x', entity: 'sensor.other_score' }).score,
    ).toBeUndefined();
  });

  it('shows what it cannot read as unknown, not zero', () => {
    const view = findStatus(hass({ ...STATES, 'sensor.work_score': 'unknown' }), {
      type: 'x',
      entity: 'sensor.work_score',
    });
    expect(view).toMatchObject({
      score: null,
      weak: 0,
      reused: null,
      expired: null,
      nextExpiry: null,
    });
    const odd = findStatus(
      hass({ ...STATES, 'sensor.family_score': '250', 'sensor.family_weak_pw': '-3' }),
      {
        type: 'x',
      },
    );
    expect(odd.score).toBe(100);
    expect(odd.weak).toBeNull();
  });

  it('without statistics sensors: setup guidance, still the lock button', () => {
    const view = findStatus(hass({ 'button.lock_everything': 'unknown' }), { type: 'x' });
    expect(view.score).toBeUndefined();
    expect(view.lockEntity).toBe('button.lock_everything');
  });

  it('checks its configuration', () => {
    expect(
      checkStatusConfig({ type: 'custom:x', title: ' Home ', entity: 'sensor.family_score' }),
    ).toEqual({
      type: 'custom:x',
      title: 'Home',
      entity: 'sensor.family_score',
    });
    expect(checkStatusConfig({ type: 'custom:x', entity: '' })).toEqual({ type: 'custom:x' });
    expect(() => checkStatusConfig({ entity: 'light.kitchen' })).toThrow();
    expect(() => checkStatusConfig({ entity: '<img>' })).toThrow();
    expect(() => checkStatusConfig({ title: 3 })).toThrow();
    expect(() => checkStatusConfig(null)).toThrow();
  });

  it('colours the ring as the header band does', () => {
    for (const score of [null, 0, 49, 50, 74, 75, 100]) {
      expect(scoreBand(score), String(score)).toBe(coreScoreBand(score));
    }
  });
});
