/**
 * Passkey relay (M8, `passkeys-relay.js`): a content script that passes the
 * page script's requests to the service worker, one port per create or get,
 * and the answers back. It adds the one thing only it can work out reliably
 * (whether this frame shares its origin with every frame above it) and
 * nothing else; the service worker checks the request again and takes the
 * origin from Chrome (I4).
 *
 * The answer is the public credential the page asked for; the relay never
 * sees vault contents.
 */
import {
  isPasskeyReply,
  PASSKEY_PORT,
  parsePageMessage,
  REQUEST_EVENT,
  RESPONSE_EVENT,
  type PasskeyReply,
  type RelayMessage,
  type WireCreateOptions,
  type WireGetOptions,
} from './wire';

const FALLBACK: PasskeyReply = { result: 'fallback' };

/** WebAuthn "same origin with its ancestors": every frame above has this frame's origin. */
function sameOriginWithAncestors(): boolean {
  try {
    let current: Window = window;
    while (current !== current.parent) {
      const parent = current.parent;
      // Reading another origin's location throws.
      if (parent.location.origin !== location.origin) return false;
      current = parent;
    }
    return location.origin !== 'null';
  } catch {
    return false;
  }
}

function start(): void {
  const scope = globalThis as { __haskpPasskeyRelay?: boolean };
  if (scope.__haskpPasskeyRelay) return;
  scope.__haskpPasskeyRelay = true;

  /** Open requests: closing the port ends the request (and its window). */
  const ports = new Map<string, chrome.runtime.Port>();

  const answer = (message: RelayMessage): void => {
    document.dispatchEvent(new CustomEvent(RESPONSE_EVENT, { detail: JSON.stringify(message) }));
  };

  const status = async (id: string): Promise<void> => {
    let handled = false;
    try {
      const reply: unknown = await chrome.runtime.sendMessage({
        to: 'background',
        kind: 'pk.status',
      });
      handled = (reply as { handled?: unknown } | null)?.handled === true;
    } catch {
      handled = false;
    }
    answer({ id, status: { handled } });
  };

  const request = (id: string, kind: 'create' | 'get', options: unknown): void => {
    if (ports.has(id)) return;
    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connect({ name: PASSKEY_PORT });
    } catch {
      // The extension was updated or turned off since this page loaded.
      answer({ id, reply: FALLBACK });
      return;
    }
    ports.set(id, port);
    let done = false;
    const end = (reply: PasskeyReply): void => {
      if (done) return;
      done = true;
      ports.delete(id);
      answer({ id, reply });
    };
    port.onMessage.addListener((reply: unknown) => {
      port.disconnect();
      end(isPasskeyReply(reply) ? reply : FALLBACK);
    });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      end(FALLBACK);
    });
    port.postMessage({
      to: 'background',
      kind: kind === 'create' ? 'pk.create' : 'pk.get',
      sameOriginWithAncestors: sameOriginWithAncestors(),
      options: options as WireCreateOptions | WireGetOptions,
    });
  };

  document.addEventListener(REQUEST_EVENT, (event) => {
    const message = parsePageMessage((event as CustomEvent).detail);
    if (!message) return;
    const { id } = message;
    if (message.kind === 'abort') {
      ports.get(id)?.disconnect();
      ports.delete(id);
      return;
    }
    answer({ id, ack: true });
    if (message.kind === 'status') void status(id);
    else request(id, message.kind, message.options);
  });
}

start();
