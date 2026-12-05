/**
 * Passkeys in the page's own world (M8, `passkeys-page.js`): wraps
 * `navigator.credentials.create` and `.get` for public-key requests and hands
 * them to the relay content script (`passkeys-relay.js`), as
 * KeePassXC-Browser passkeys-inject.js does. Whatever the extension does not
 * answer (not set up for this page, the user picks another device, a request
 * it cannot take) goes to the browser unchanged.
 *
 * This runs with the page's privileges and holds nothing secret: the request
 * is the page's own and the answer is the public credential the page gets
 * anyway. A page that tampers with this script only changes its own
 * requests; the service worker checks everything again, takes the origin
 * from Chrome (I4) and asks the user in a window of its own.
 */
import { credentialFrom, isModalPublicKeyRequest, toWireCreate, toWireGet } from './convert';
import {
  isPasskeyReply,
  REQUEST_EVENT,
  RESPONSE_EVENT,
  type PageMessage,
  type PasskeyErrorName,
  type PasskeyReply,
  type RelayMessage,
  type WireCreateOptions,
  type WireGetOptions,
} from './wire';

/** The relay answers at once; a page script without one leaves requests alone. */
const ACK_TIMEOUT_MS = 1_000;
/** The service worker gives up after at most 270 s; this is only a backstop (NotAllowedError). */
const REPLY_TIMEOUT_MS = 300_000;
/** The browser's own passkey dialog needs the page focused again. */
const FOCUS_WAIT_MS = 3_000;
const STATUS_CACHE_MS = 2_000;

const ERROR_MESSAGES: Record<PasskeyErrorName, string> = {
  NotAllowedError: 'The operation either timed out or was not allowed.',
  InvalidStateError: 'The authenticator already holds a credential for this account.',
  SecurityError:
    'The relying party ID is not a registrable domain suffix of, nor equal to the current domain.',
  NotSupportedError: 'None of the requested algorithms are supported.',
  AbortError: 'The operation was aborted.',
  TypeError: 'The request is not valid.',
};

type Container = CredentialsContainer;
type CreateMethod = (
  this: Container,
  options?: CredentialCreationOptions,
) => Promise<Credential | null>;
type GetMethod = (
  this: Container,
  options?: CredentialRequestOptions,
) => Promise<Credential | null>;

function install(): void {
  const guard = Symbol.for('haskp.passkeys');
  const scope = window as unknown as Record<symbol, unknown>;
  if (scope[guard] || !window.isSecureContext) return;
  if (typeof PublicKeyCredential !== 'function' || typeof CredentialsContainer !== 'function') {
    return;
  }
  Object.defineProperty(scope, guard, { value: true });

  // What this script needs, taken before the page's own scripts run.
  const { stringify, parse } = JSON;
  const dispatch = EventTarget.prototype.dispatchEvent;
  const listen = EventTarget.prototype.addEventListener;
  const unlisten = EventTarget.prototype.removeEventListener;
  const hasFocus = Document.prototype.hasFocus;
  const NativeCustomEvent = CustomEvent;
  const NativeDOMException = DOMException;
  const NativeTypeError = TypeError;
  const later = setTimeout;
  const cancel = clearTimeout;
  const getRandomValues = Crypto.prototype.getRandomValues;
  const nativeCrypto = crypto;
  const prototypes = {
    credential: PublicKeyCredential.prototype,
    attestation: AuthenticatorAttestationResponse.prototype,
    assertion: AuthenticatorAssertionResponse.prototype,
  };
  const containerPrototype = CredentialsContainer.prototype;
  const originalCreate = containerPrototype.create as CreateMethod;
  const originalGet = containerPrototype.get as GetMethod;

  // ------------------------------------------------------------ the relay

  const waiting = new Map<string, (message: RelayMessage) => void>();
  Reflect.apply(listen, document, [
    RESPONSE_EVENT,
    (event: Event) => {
      const detail: unknown = (event as CustomEvent).detail;
      if (typeof detail !== 'string') return;
      let message: RelayMessage;
      try {
        message = parse(detail) as RelayMessage;
      } catch {
        return;
      }
      if (message && typeof message.id === 'string') waiting.get(message.id)?.(message);
    },
  ]);

  function newId(): string {
    const bytes = Reflect.apply(getRandomValues, nativeCrypto, [new Uint8Array(16)]) as Uint8Array;
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  function send(message: PageMessage): void {
    Reflect.apply(dispatch, document, [
      new NativeCustomEvent(REQUEST_EVENT, { detail: stringify(message) }),
    ]);
  }

  /**
   * Sends one request. Resolves with the relay's answer, or null when no
   * relay took it (the browser should handle the request).
   */
  function ask(
    message: PageMessage,
    accept: (answer: RelayMessage) => boolean,
    signal?: AbortSignal | null,
  ): Promise<RelayMessage | null | 'aborted'> {
    return new Promise((resolve) => {
      let acked = false;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = (value: RelayMessage | null | 'aborted'): void => {
        if (settled) return;
        settled = true;
        waiting.delete(message.id);
        if (timer !== undefined) cancel(timer);
        if (signal) Reflect.apply(unlisten, signal, ['abort', onAbort]);
        resolve(value);
      };
      const onAbort = (): void => {
        send({ id: message.id, kind: 'abort' });
        done('aborted');
      };
      waiting.set(message.id, (answer) => {
        if ('ack' in answer) {
          if (!acked) {
            acked = true;
            if (timer !== undefined) cancel(timer);
            timer = later(
              () => done({ id: message.id, reply: { result: 'error', name: 'NotAllowedError' } }),
              REPLY_TIMEOUT_MS,
            );
          }
        } else if (accept(answer)) done(answer);
      });
      if (signal) Reflect.apply(listen, signal, ['abort', onAbort, { once: true }]);
      send(message);
      if (!acked) timer = later(() => done(null), ACK_TIMEOUT_MS);
    });
  }

  async function viaExtension(
    kind: 'create' | 'get',
    options: WireCreateOptions | WireGetOptions,
    signal: AbortSignal | null | undefined,
  ): Promise<PasskeyReply | 'aborted'> {
    const id = newId();
    const message =
      kind === 'create'
        ? ({ id, kind, options: options as WireCreateOptions } satisfies PageMessage)
        : ({ id, kind, options: options as WireGetOptions } satisfies PageMessage);
    const answer = await ask(message, (reply) => 'reply' in reply, signal);
    if (answer === 'aborted') return answer;
    if (answer === null || !('reply' in answer) || !isPasskeyReply(answer.reply)) {
      return { result: 'fallback' };
    }
    return answer.reply;
  }

  let status: { handled: Promise<boolean>; until: number } | null = null;

  /** Whether the extension answers this page's passkey requests (cached briefly). */
  function handled(): Promise<boolean> {
    if (status && status.until > Date.now()) return status.handled;
    const id = newId();
    const result = ask({ id, kind: 'status' }, (answer) => 'status' in answer).then(
      (answer) =>
        answer !== null &&
        answer !== 'aborted' &&
        'status' in answer &&
        answer.status.handled === true,
    );
    status = { handled: result, until: Date.now() + STATUS_CACHE_MS };
    return result;
  }

  // ---------------------------------------------------------- the browser

  /** Waits (a little) until the page has focus back from the extension's window. */
  function pageFocus(): Promise<void> {
    return new Promise((resolve) => {
      const started = Date.now();
      const check = (): void => {
        if (Reflect.apply(hasFocus, document, []) || Date.now() - started >= FOCUS_WAIT_MS) {
          resolve();
        } else later(check, 100);
      };
      check();
    });
  }

  function errorFor(name: PasskeyErrorName, signal: AbortSignal | null | undefined): unknown {
    if (name === 'AbortError' && signal?.aborted) return signal.reason;
    if (name === 'TypeError') return new NativeTypeError(ERROR_MESSAGES.TypeError);
    return new NativeDOMException(ERROR_MESSAGES[name], name);
  }

  async function run<T extends CredentialCreationOptions | CredentialRequestOptions>(
    self: Container,
    options: T | undefined,
    kind: 'create' | 'get',
    original: (this: Container, options?: T) => Promise<Credential | null>,
  ): Promise<Credential | null> {
    const browser = (): Promise<Credential | null> => Reflect.apply(original, self, [options]);
    if (!isModalPublicKeyRequest(options)) return browser();
    const signal = (options as { signal?: AbortSignal | null }).signal;
    if (signal?.aborted) return browser();
    const publicKey = (options as { publicKey?: unknown }).publicKey;
    const wire = kind === 'create' ? toWireCreate(publicKey) : toWireGet(publicKey);
    if (wire === null) return browser();
    const reply = await viaExtension(kind, wire, signal);
    if (reply === 'aborted') throw errorFor('AbortError', signal);
    switch (reply.result) {
      case 'credential':
        return credentialFrom(reply.credential, prototypes) as Credential;
      case 'error':
        throw errorFor(reply.name, signal);
      case 'fallback':
        await pageFocus();
        return browser();
    }
  }

  // ------------------------------------------------------------- patching

  const replacements = {
    create(this: Container, options?: CredentialCreationOptions): Promise<Credential | null> {
      return run(this, options, 'create', originalCreate);
    },
    get(this: Container, options?: CredentialRequestOptions): Promise<Credential | null> {
      return run(this, options, 'get', originalGet);
    },
  };
  for (const name of ['create', 'get'] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(containerPrototype, name);
    if (!descriptor) continue;
    Object.defineProperty(containerPrototype, name, { ...descriptor, value: replacements[name] });
  }

  // Pages ask these before offering passkeys. When the extension answers,
  // it is a platform authenticator that verifies the user, and it has no
  // autofill (conditional) UI, so pages show their passkey buttons instead.
  const credentialClass = PublicKeyCredential as unknown as Record<string, unknown>;
  const wrapStatic = <T>(name: string, body: (original: () => Promise<T>) => Promise<T>): void => {
    const descriptor = Object.getOwnPropertyDescriptor(credentialClass, name);
    if (!descriptor || typeof descriptor.value !== 'function') return;
    const original = descriptor.value as () => Promise<T>;
    const call = (): Promise<T> => Reflect.apply(original, credentialClass, []) as Promise<T>;
    const value = { [name]: () => body(call) }[name];
    Object.defineProperty(credentialClass, name, { ...descriptor, value });
  };
  wrapStatic<boolean>('isUserVerifyingPlatformAuthenticatorAvailable', async (original) =>
    (await handled()) ? true : original(),
  );
  wrapStatic<boolean>('isConditionalMediationAvailable', async (original) =>
    (await handled()) ? false : original(),
  );
  wrapStatic<Record<string, boolean>>('getClientCapabilities', async (original) => {
    const capabilities = await original();
    if (!(await handled())) return capabilities;
    return {
      ...capabilities,
      conditionalCreate: false,
      conditionalGet: false,
      passkeyPlatformAuthenticator: true,
      userVerifyingPlatformAuthenticator: true,
    };
  });
}

install();
