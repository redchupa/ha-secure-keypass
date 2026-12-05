/**
 * Shell side of M6: the HIBP range proxy (only a five-digit prefix goes out,
 * with padding, no cookies, no referrer, no redirects), the Lovelace card's
 * policy (what a card frame may ask for, refused at once otherwise) and the
 * card configuration check.
 */
import { describe, expect, it } from 'vitest';
import {
  FRAME_WS_COMMANDS,
  parseShellMessage,
  type FrameToShell,
} from '@haskp/core/frame-protocol';
import { checkConfig } from '../src/card-config';
import { allowedInMode, CARD_WS_COMMANDS, refusal } from '../src/card-policy';
import { fetchHibpRange } from '../src/hibp-proxy';

const SUFFIX = '1E4C9B93F3F0682250B6CF8331B7EE68FD8';

interface Call {
  url: string;
  init: RequestInit;
}

function fetcher(response: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return response();
  };
  return { calls, fetch };
}

describe('HIBP range proxy (M6 acceptance: k-anonymity)', () => {
  it('asks for the prefix alone, padded, without cookies, referrer or redirects', async () => {
    const { calls, fetch } = fetcher(
      () => new Response(`${SUFFIX}:3861493\r\nffffffffffffffffffffffffffffffffff0:0\r\n`),
    );
    const result = await fetchHibpRange('5BAA6', fetch);
    expect(result).toEqual({
      ok: true,
      body: `${SUFFIX}:3861493\nFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF0:0`,
    });
    expect(calls).toHaveLength(1);
    const [{ url, init }] = calls as [Call];
    expect(url).toBe('https://api.pwnedpasswords.com/range/5BAA6');
    expect(init).toMatchObject({
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
    expect(init.headers).toEqual({ 'Add-Padding': 'true' });
    expect(init.body).toBeUndefined();
  });

  it('refuses anything but five upper-case hex digits, without a request', async () => {
    const { calls, fetch } = fetcher(() => new Response(`${SUFFIX}:1`));
    for (const prefix of ['5baa6', '5BAA', '5BAA61', `5BAA6${SUFFIX}`, '5BAA6/../x', 'GHIJK', '']) {
      expect(await fetchHibpRange(prefix, fetch)).toEqual({ ok: false, code: 'bad_prefix' });
    }
    expect(calls).toEqual([]);
  });

  it('turns failures into short codes', async () => {
    const rate = fetcher(() => new Response('slow down', { status: 429 }));
    expect(await fetchHibpRange('5BAA6', rate.fetch)).toEqual({ ok: false, code: 'rate_limited' });
    const status = fetcher(() => new Response('oops', { status: 503 }));
    expect(await fetchHibpRange('5BAA6', status.fetch)).toEqual({ ok: false, code: 'bad_status' });
    const declared = fetcher(
      () => new Response(`${SUFFIX}:1`, { headers: { 'Content-Length': String(3 * 1024 * 1024) } }),
    );
    expect(await fetchHibpRange('5BAA6', declared.fetch)).toEqual({ ok: false, code: 'too_large' });
    const huge = fetcher(() => new Response(`${SUFFIX}:1\n`.repeat(60_000)));
    expect(await fetchHibpRange('5BAA6', huge.fetch)).toEqual({ ok: false, code: 'too_large' });
    const junk = fetcher(() => new Response('<html>not a range</html>'));
    expect(await fetchHibpRange('5BAA6', junk.fetch)).toEqual({ ok: false, code: 'bad_response' });
    const offline = fetcher(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await fetchHibpRange('5BAA6', offline.fetch)).toEqual({ ok: false, code: 'network' });
  });

  it('gives up after the timeout', async () => {
    const hang = (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted')));
      });
    expect(await fetchHibpRange('5BAA6', hang, 10)).toEqual({ ok: false, code: 'timeout' });
  });
});

const VAULT = 'a'.repeat(32);

const SAMPLES: FrameToShell[] = [
  { type: 'request_blob', req: 1, vault_id: VAULT },
  { type: 'request_backup', req: 2, vault_id: VAULT, revision: 1 },
  {
    type: 'upload',
    req: 3,
    vault_id: VAULT,
    if_match: 1,
    last_synced_at: 0,
    data: new ArrayBuffer(4),
  } as FrameToShell,
  { type: 'create_vault', req: 4, label: 'Personal', data: new ArrayBuffer(4) } as FrameToShell,
  { type: 'open_url', url: 'https://example.com' },
  { type: 'stash_clear', vault_id: VAULT },
  { type: 'webauthn_create', req: 5, label: 'Personal' } as FrameToShell,
  { type: 'webauthn_get', req: 6, passkeys: [] } as FrameToShell,
  { type: 'hibp_range', req: 7, prefix: '5BAA6' },
  { type: 'accept_revision', vault_id: VAULT, revision: 2 },
  { type: 'focus_check' },
  { type: 'pong' } as FrameToShell,
];

const CARD_TYPES = ['request_blob', 'open_url', 'webauthn_get', 'focus_check', 'pong'];

describe('Lovelace card policy (M6)', () => {
  it('lets the panel ask for everything', () => {
    for (const message of SAMPLES) expect(allowedInMode('panel', message)).toBe(true);
  });

  it('lets a card download, read preferences and passkeys, open a URL and use a passkey', () => {
    for (const message of SAMPLES) {
      expect(allowedInMode('card', message)).toBe(CARD_TYPES.includes(message.type));
    }
    const allowed = FRAME_WS_COMMANDS.filter((command) =>
      allowedInMode('card', { type: 'ws_call', req: 1, command, payload: {} } as FrameToShell),
    );
    expect(allowed).toEqual([
      'vaults/list',
      'prefs/get',
      'quick_unlock/list',
      // M9: a shared vault opens in the card through the vault keeping the sharing key.
      'sharing/identity/get',
    ]);
    expect([...CARD_WS_COMMANDS].sort()).toEqual([...allowed].sort());
  });

  it('lets a card read the sharing key record but change nothing about sharing (M9)', () => {
    const changes = [
      'sharing/identity/set',
      'sharing/identity/delete',
      'sharing/directory',
      'vaults/members/list',
      'vaults/members/add',
      'vaults/members/remove',
    ] as const;
    for (const command of changes) {
      const message = { type: 'ws_call', req: 10, command, payload: {} } as FrameToShell;
      expect(allowedInMode('panel', message), command).toBe(true);
      expect(allowedInMode('card', message), command).toBe(false);
      const reply = refusal(message);
      expect(reply).toMatchObject({ req: 10, ok: false, code: 'not_allowed' });
      expect(parseShellMessage(reply)).not.toBeNull();
    }
    const read = { type: 'ws_call', req: 11, command: 'sharing/identity/get', payload: {} };
    expect(allowedInMode('card', read as FrameToShell)).toBe(true);
  });

  it('answers a refused request at once, with a reply the frame accepts', () => {
    const requests = [
      ...SAMPLES.filter((message) => !CARD_TYPES.includes(message.type)),
      { type: 'ws_call', req: 9, command: 'vaults/update', payload: {} } as FrameToShell,
    ];
    for (const message of requests) {
      const reply = refusal(message);
      if (!('req' in message)) {
        // Fire-and-forget messages (stash_clear, accept_revision) need no answer.
        expect(reply).toBeNull();
        continue;
      }
      expect(reply).toMatchObject({ req: message.req, ok: false, code: 'not_allowed' });
      expect(parseShellMessage(reply)).not.toBeNull();
    }
  });
});

describe('card configuration (M6)', () => {
  it('keeps a title and a vault id, nothing else', () => {
    expect(checkConfig({ type: 'custom:ha-secure-keypass-card' })).toEqual({
      type: 'custom:ha-secure-keypass-card',
    });
    expect(
      checkConfig({
        type: 'custom:ha-secure-keypass-card',
        title: '  Logins ',
        vault_id: VAULT,
        extra: 1,
      }),
    ).toEqual({ type: 'custom:ha-secure-keypass-card', title: 'Logins', vault_id: VAULT });
    expect(checkConfig({ title: '   ', vault_id: '' })).toEqual({
      type: 'custom:ha-secure-keypass-card',
    });
  });

  it('rejects what it cannot use', () => {
    for (const bad of [null, 'x', [], 42]) expect(() => checkConfig(bad)).toThrow('Invalid card');
    expect(() => checkConfig({ title: 5 })).toThrow('Invalid card');
    for (const vault_id of ['A'.repeat(32), 'a'.repeat(31), '../x', 7]) {
      expect(() => checkConfig({ vault_id })).toThrow('vault_id');
    }
  });
});
