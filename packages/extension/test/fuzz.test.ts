/**
 * Message schema fuzzing (M5, PLAN.md §6): every parser on an extension
 * trust boundary gets thousands of seeded random and mutated messages.
 *
 * - It never throws and returns null or the message it was given.
 * - Prototype key names (`constructor`, `__proto__`, `toString`, …) are
 *   never a message kind, op or event.
 * - An unknown extra field makes the message invalid (nothing can be
 *   smuggled next to a valid one; the server event parser rebuilds events
 *   from known fields instead), and so does a missing required field.
 */
import { describe, expect, it } from 'vitest';
import {
  keysOf,
  mutate,
  PROTOTYPE_KEYS,
  randomObject,
  randomValue,
  rng,
  setOwn,
} from '../../core/test/support/fuzz';
import { parseServerEvent } from '../src/offscreen/events';
import { parseMenuResize } from '../src/shared/menu-frame';
import { parseEngineEvent, parseEngineRequest, parseUiRequest } from '../src/shared/messages';
import { parseContentRequest, parsePageRequest } from '../src/shared/page-messages';

const ROUNDS = 3000;
const VAULT = 'a'.repeat(32);
const CREDENTIAL = 'Q'.repeat(22);
const B64_32 = 'A'.repeat(43) + '=';
const TOKEN = '0123abcd-0123-4abc-8abc-0123456789ab';

const BUNDLE = {
  v: 1,
  kind: 'pin',
  vault_id: VAULT,
  epoch: 0,
  iv: 'AAAAAAAAAAAAAAAA',
  data: 'AAAA',
  salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
};

const UI_SAMPLES: Record<string, unknown>[] = [
  { to: 'background', kind: 'state' },
  { to: 'background', kind: 'tab.fill', tabId: 7, entryId: 'entry-1' },
  { to: 'background', kind: 'vault.unlock', vaultId: VAULT, password: 'x' },
  { to: 'background', kind: 'entry.copy', entryId: 'e', field: 'Password' },
  { to: 'background', kind: 'entry.search', query: 'shop' },
  { to: 'background', kind: 'tab.fill_item', tabId: 7, entryId: 'card-1' },
  { to: 'background', kind: 'entry.reveal_field', entryId: 'e', field: 'card_number' },
  { to: 'background', kind: 'entry.copy_field', entryId: 'e', field: 'card_code' },
  {
    to: 'background',
    kind: 'quick.register',
    vaultId: VAULT,
    credentialId: CREDENTIAL,
    prfSalt: B64_32,
    prfOutput: B64_32,
    label: 'Laptop',
  },
  {
    to: 'background',
    kind: 'quick.unlock',
    vaultId: VAULT,
    credentialId: CREDENTIAL,
    prfOutput: B64_32,
  },
  { to: 'background', kind: 'quick.remove', vaultId: VAULT, credentialId: CREDENTIAL },
  { to: 'background', kind: 'pin.set', pin: '2468' },
  { to: 'background', kind: 'pin.unlock', vaultId: VAULT, pin: '2468' },
];

const ENGINE_SAMPLES: Record<string, unknown>[] = [
  { to: 'offscreen', request: { op: 'status' } },
  { to: 'offscreen', request: { op: 'unlock', vaultId: VAULT, password: 'x' } },
  { to: 'offscreen', request: { op: 'fill_values', entryId: 'e', url: 'https://example.com/' } },
  { to: 'offscreen', request: { op: 'item_values', entryId: 'e', tokens: ['cc-number'] } },
  { to: 'offscreen', request: { op: 'reveal_field', entryId: 'e', field: 'card_number' } },
  {
    to: 'offscreen',
    request: { op: 'copy_field', entryId: 'e', field: 'Password', clearAfterSeconds: 30 },
  },
  {
    to: 'offscreen',
    request: { op: 'quick_unlock', vaultId: VAULT, credentialId: CREDENTIAL, prfOutput: B64_32 },
  },
  { to: 'offscreen', request: { op: 'pin_seal', pin: '2468' } },
  {
    to: 'offscreen',
    request: { op: 'pin_unlock', vaultId: VAULT, pin: '2468', bundle: BUNDLE, lockSeq: 3 },
  },
];

const ENGINE_EVENT_SAMPLES: Record<string, unknown>[] = [
  { to: 'background', kind: 'engine.token', force: false },
  { to: 'background', kind: 'engine.unauthorized' },
  { to: 'background', kind: 'engine.revoked', deviceId: VAULT },
  { to: 'background', kind: 'engine.pin_void', vaultId: null },
  { to: 'background', kind: 'engine.pin_void', vaultId: VAULT },
  { to: 'background', kind: 'engine.scheme', dark: true },
];

const CONTENT_SAMPLES: Record<string, unknown>[] = [
  { to: 'background', kind: 'cs.hello' },
  { to: 'background', kind: 'cs.menu', mode: 'login' },
  { to: 'background', kind: 'cs.submitted', userName: 'u', password: 'p' },
  { to: 'background', kind: 'cs.unlock' },
];

const PAGE_SAMPLES: [Record<string, unknown>, 'menu' | 'banner' | 'auth'][] = [
  [{ to: 'background', kind: 'menu.data', token: TOKEN }, 'menu'],
  [{ to: 'background', kind: 'menu.close', token: TOKEN }, 'menu'],
  [{ to: 'background', kind: 'menu.unlock', token: TOKEN }, 'menu'],
  [{ to: 'background', kind: 'menu.resize', token: TOKEN, height: 147 }, 'menu'],
  [{ to: 'background', kind: 'banner.data' }, 'banner'],
  [{ to: 'background', kind: 'auth.data', id: 'a1' }, 'auth'],
];

/** Service worker → content script: the one command it checks itself (M7 follow-up). */
const MENU_RESIZE_SAMPLES: Record<string, unknown>[] = [
  { kind: 'menu_resize', token: TOKEN, height: 147 },
  { kind: 'menu_resize', token: TOKEN, height: 300 },
];

const SERVER_EVENT_SAMPLES: Record<string, unknown>[] = [
  { event: 'vault_updated', vault_id: VAULT, revision: 3 },
  { event: 'vault_deleted', vault_id: VAULT },
  { event: 'lock_requested' },
  { event: 'lock_state', lock_seq: 3 },
  { event: 'device_revoked', device_id: VAULT },
];

interface Parser {
  name: string;
  parse: (message: unknown) => unknown;
  samples: Record<string, unknown>[];
  /** The field that names the message. */
  nameField: 'kind' | 'op' | 'event';
  /** Parsers that rebuild the message (and drop `to`) instead of passing it through. */
  rebuilds?: boolean;
}

const PARSERS: Parser[] = [
  { name: 'parseUiRequest', parse: parseUiRequest, samples: UI_SAMPLES, nameField: 'kind' },
  {
    name: 'parseEngineRequest',
    parse: parseEngineRequest,
    samples: ENGINE_SAMPLES,
    nameField: 'op',
  },
  {
    name: 'parseEngineEvent',
    parse: parseEngineEvent,
    samples: ENGINE_EVENT_SAMPLES,
    nameField: 'kind',
    rebuilds: true,
  },
  {
    name: 'parseContentRequest',
    parse: parseContentRequest,
    samples: CONTENT_SAMPLES,
    nameField: 'kind',
  },
  ...(['menu', 'banner', 'auth'] as const).map((page): Parser => ({
    name: `parsePageRequest(${page})`,
    parse: (message) => parsePageRequest(message, page),
    samples: PAGE_SAMPLES.filter(([, kind]) => kind === page).map(([sample]) => sample),
    nameField: 'kind',
  })),
  {
    name: 'parseMenuResize',
    parse: parseMenuResize,
    samples: MENU_RESIZE_SAMPLES,
    nameField: 'kind',
  },
  {
    name: 'parseServerEvent',
    parse: parseServerEvent,
    samples: SERVER_EVENT_SAMPLES,
    nameField: 'event',
    rebuilds: true,
  },
];

/** The parsed value, compared with what was sent (minus the routing field `to`). */
function withoutTo(message: Record<string, unknown>): Record<string, unknown> {
  const { to: _to, ...rest } = message;
  return rest;
}

describe('message schema fuzzing (M5)', () => {
  it.each(PARSERS)('$name accepts its valid samples', ({ parse, samples }) => {
    for (const sample of samples) expect(parse(sample), JSON.stringify(sample)).not.toBeNull();
  });

  it.each(PARSERS)(
    '$name never treats a prototype key as a message name',
    ({ parse, samples, nameField }) => {
      for (const sample of samples) {
        for (const name of PROTOTYPE_KEYS) {
          const copy = structuredClone(sample);
          const target = nameField === 'op' ? (copy.request as Record<string, unknown>) : copy;
          setOwn(target, nameField, name);
          expect(parse(copy), `${nameField}=${name}`).toBeNull();
        }
      }
    },
  );

  it.each(PARSERS)('$name survives random messages', ({ name, parse, samples }) => {
    const keys = [...keysOf(samples), 'to', 'kind', 'op', 'request', 'event'];
    const random = rng(0x5eed + name.length);
    for (let round = 0; round < ROUNDS; round++) {
      const message =
        round % 3 === 0
          ? randomValue(random, keys)
          : { ...randomObject(random, keys), to: random() < 0.8 ? 'background' : 'offscreen' };
      let result: unknown;
      expect(() => (result = parse(message)), `round ${round}`).not.toThrow();
      expect(result === null || (typeof result === 'object' && !Array.isArray(result))).toBe(true);
    }
  });

  it.each(PARSERS)(
    '$name refuses mutated messages with an extra or missing field',
    ({ name, parse, samples, rebuilds }) => {
      const keys = keysOf(samples);
      const random = rng(0xf00d + name.length);
      for (let round = 0; round < ROUNDS; round++) {
        const sample = samples[round % samples.length]!;
        // Mutate the request itself for engine requests, the message otherwise.
        const nested = typeof sample.request === 'object' && sample.request !== null;
        const base = nested ? (sample.request as Record<string, unknown>) : sample;
        const mutation = mutate(random, base, keys);
        const message = nested ? { ...sample, request: mutation.value } : mutation.value;
        let result: unknown;
        expect(() => (result = parse(message)), `round ${round}`).not.toThrow();
        if (mutation.kind === 'extra' && !rebuilds) {
          expect(result, `extra ${mutation.key} in round ${round}`).toBeNull();
        }
        if (mutation.kind === 'extra' && rebuilds && result !== null) {
          // Rebuilt from known fields only: the extra one is gone.
          expect(Object.keys(result as object)).not.toContain(mutation.key);
        }
        // Every field of the samples is required.
        if (mutation.kind === 'drop') expect(result, `drop ${mutation.key}`).toBeNull();
        if (result !== null && !rebuilds) {
          // Passed through unchanged: nothing added, nothing coerced.
          const expected = nested ? mutation.value : withoutTo(mutation.value);
          expect(result).toEqual(expected);
        }
      }
    },
  );
});
