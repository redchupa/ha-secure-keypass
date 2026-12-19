/**
 * Panel shell answers to the frame (HACS review): a successful upload whose
 * answer is not JSON still gets an answer ("bad_response"), so the frame does
 * not wait until its own timeout.
 */
import { describe, expect, it } from 'vitest';
import { readJson } from '../src/frame-host';

describe('reading answers from Home Assistant', () => {
  it('reads a body that is not JSON as null instead of throwing', async () => {
    expect(await readJson(new Response('<html>Bad gateway</html>', { status: 200 }))).toBeNull();
    expect(await readJson(new Response('', { status: 200 }))).toBeNull();
    expect(await readJson(new Response('{"revision":', { status: 200 }))).toBeNull();
  });

  it('reads JSON as it is', async () => {
    expect(await readJson(new Response('{"revision":2}', { status: 200 }))).toEqual({
      revision: 2,
    });
  });
});
