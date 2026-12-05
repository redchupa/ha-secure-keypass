/**
 * What the Lovelace card's frame may ask the shell for (M6). The card is a
 * read-only view of one vault: it downloads ciphertext, reads preferences
 * and passkeys, opens a URL on a click and runs a passkey quick unlock; it
 * may also ask whether the window is active (`hide_when_inactive`, M7).
 * It reads the user's sharing key record too (M9): a shared vault opens
 * through the vault keeping that key. Uploads, new vaults, backups,
 * settings, stashes, members and HIBP are panel-only, enforced here as well
 * as in the frame.
 */
import type { FrameMode, FrameToShell, FrameWsCommand } from '@haskp/core/frame-protocol';

export const CARD_FRAME_TYPES: ReadonlySet<FrameToShell['type']> = new Set([
  'request_blob',
  'ws_call',
  'open_url',
  'webauthn_get',
  'focus_check',
  'pong',
]);

export const CARD_WS_COMMANDS: ReadonlySet<FrameWsCommand> = new Set([
  'vaults/list',
  'prefs/get',
  'quick_unlock/list',
  'sharing/identity/get',
]);

export function allowedInMode(mode: FrameMode, message: FrameToShell): boolean {
  if (mode === 'panel') return true;
  if (!CARD_FRAME_TYPES.has(message.type)) return false;
  return message.type !== 'ws_call' || CARD_WS_COMMANDS.has(message.command);
}

/** The reply that ends a refused request at once (the frame would wait otherwise). */
export function refusal(message: FrameToShell): Record<string, unknown> | null {
  const code = 'not_allowed';
  switch (message.type) {
    case 'upload':
    case 'create_vault':
      return { type: 'upload_result', req: message.req, ok: false, status: 403, code };
    case 'request_blob':
    case 'request_backup':
      return { type: 'blob', req: message.req, ok: false, status: 403, code };
    case 'ws_call':
      return { type: 'ws_result', req: message.req, ok: false, code };
    case 'webauthn_create':
    case 'webauthn_get':
      return { type: 'webauthn_result', req: message.req, ok: false, code };
    case 'hibp_range':
      return { type: 'hibp_range_result', req: message.req, ok: false, code };
    default:
      return null;
  }
}
