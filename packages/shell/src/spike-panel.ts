/**
 * Spike S2 panel shell. Runs in the Home Assistant origin (next to third-party
 * cards), so it holds no plaintext: it only hosts the sandboxed frame and
 * performs the handshake from PLAN.md §4.7.
 *
 * Results are mirrored on `window.__haskpSpike` for Playwright.
 */
import {
  FRAME_TO_SHELL,
  isAllowed,
  isReadyMessage,
  PROTOCOL_VERSION,
  type InitMessage,
} from '@haskp/core/frame-protocol';

interface Hass {
  language?: string;
  themes?: { darkMode?: boolean };
}

interface SpikeState {
  shell: Record<string, string>;
  frame: Record<string, { status: string; detail: string }>;
}

declare global {
  interface Window {
    __haskpSpike?: SpikeState;
  }
}

const FRAME_URL = '/haskp_spike/frame.html';

class HaskpSpikePanel extends HTMLElement {
  #hass: Hass | undefined;
  #frame: HTMLIFrameElement | undefined;
  #port: MessagePort | undefined;
  #state: SpikeState = { shell: {}, frame: {} };
  #onMessage = (event: MessageEvent): void => this.#handleWindowMessage(event);

  set hass(hass: Hass) {
    this.#hass = hass;
  }

  connectedCallback(): void {
    window.__haskpSpike = this.#state;
    this.style.display = 'block';
    this.style.height = '100%';
    const header = document.createElement('h2');
    header.textContent = 'HA Secure KeyPass — S2 spike shell';
    header.style.margin = '8px 16px';
    this.replaceChildren(header);

    this.#note('shell_secure_context', String(window.isSecureContext));
    if (!window.isSecureContext) {
      // D7: never start the frame over plain HTTP.
      const notice = document.createElement('p');
      notice.textContent =
        'This panel needs HTTPS (or localhost). The vault frame was not started.';
      notice.style.margin = '16px';
      this.append(notice);
      return;
    }

    window.addEventListener('message', this.#onMessage);
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-downloads allow-modals');
    frame.setAttribute('allow', 'clipboard-write');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.title = 'HA Secure KeyPass vault';
    frame.src = `${FRAME_URL}?v=${Date.now()}`;
    frame.style.width = '100%';
    frame.style.height = 'calc(100% - 60px)';
    frame.style.border = '0';
    this.append(frame);
    this.#frame = frame;
  }

  disconnectedCallback(): void {
    window.removeEventListener('message', this.#onMessage);
    this.#port?.close();
  }

  #note(key: string, value: string): void {
    this.#state.shell[key] = value;
  }

  #handleWindowMessage(event: MessageEvent): void {
    const frame = this.#frame;
    if (!frame || event.source !== frame.contentWindow) return;
    if (event.origin !== 'null' || !isReadyMessage(event.data) || this.#port) {
      this.#note('rejected_window_message', `origin=${event.origin}`);
      return;
    }
    // Isolation check from the shell side: the frame document must be unreachable.
    this.#note('frame_document_unreachable', String(frame.contentDocument === null));

    const channel = new MessageChannel();
    this.#port = channel.port1;
    channel.port1.onmessage = (portEvent: MessageEvent) => {
      if (!isAllowed(FRAME_TO_SHELL, portEvent.data)) {
        this.#note('dropped_port_message', String((portEvent.data as { type?: unknown })?.type));
        return;
      }
      if (portEvent.data.type === 'spike_result') {
        const result = portEvent.data.result as { id: string; status: string; detail: string };
        this.#state.frame[result.id] = { status: result.status, detail: result.detail };
      } else if (portEvent.data.type === 'pong') {
        this.#note('pong_received', 'true');
      }
    };

    const init: InitMessage = {
      type: 'haskp:init',
      v: PROTOCOL_VERSION,
      language: this.#hass?.language ?? 'en',
      theme: this.#hass?.themes?.darkMode ? 'dark' : 'light',
    };
    frame.contentWindow!.postMessage(init, '*', [channel.port2]);
    this.#note('handshake_sent', 'true');

    // The frame must ignore window messages after init, and drop port types
    // outside the allowlist.
    setTimeout(() => {
      frame.contentWindow?.postMessage({ ...init, language: 'xx' }, '*');
      channel.port1.postMessage({ type: 'reveal_secret' });
      channel.port1.postMessage({ type: 'ping' });
    }, 500);
  }
}

if (!customElements.get('haskp-spike-panel')) {
  customElements.define('haskp-spike-panel', HaskpSpikePanel);
}
