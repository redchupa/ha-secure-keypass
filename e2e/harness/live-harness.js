/**
 * Panel harness backed by a (fake) Home Assistant over the network: the real
 * shell.js and sandboxed frame, with a `hass` object whose fetchWithAuth,
 * callWS and connection.subscribeMessage use HTTP and WebSocket like the HA
 * frontend does. Used by e2e/extension.spec.ts so the panel and the browser
 * extension share one server.
 */
const TOKEN = 'panel-test-token';

class Connection {
  #socket;
  #nextId = 1;
  #pending = new Map();
  #subscriptions = new Map();
  #ready;

  constructor() {
    this.#ready = this.#connect();
  }

  #connect() {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(`ws://${location.host}/api/websocket`);
      this.#socket = socket;
      socket.onmessage = (message) => {
        const data = JSON.parse(message.data);
        if (data.type === 'auth_required')
          socket.send(JSON.stringify({ type: 'auth', access_token: TOKEN }));
        else if (data.type === 'auth_ok') resolve();
        else if (data.type === 'auth_invalid') reject(new Error('auth_invalid'));
        else if (data.type === 'result') {
          const pending = this.#pending.get(data.id);
          if (!pending) return;
          this.#pending.delete(data.id);
          if (data.success) pending.resolve(data.result);
          else pending.reject(data.error);
        } else if (data.type === 'event') {
          this.#subscriptions.get(data.id)?.(data.event);
        }
      };
      socket.onclose = () => {
        for (const pending of this.#pending.values()) pending.reject({ code: 'not_connected' });
        this.#pending.clear();
      };
    });
  }

  async call(message) {
    await this.#ready;
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#socket.send(JSON.stringify({ ...message, id }));
    });
  }

  async subscribe(callback, message) {
    await this.#ready;
    const id = this.#nextId++;
    this.#subscriptions.set(id, callback);
    await new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#socket.send(JSON.stringify({ ...message, id }));
    });
    return async () => {
      this.#subscriptions.delete(id);
    };
  }
}

const connection = new Connection();

const hass = {
  language: 'en',
  locale: { language: 'en' },
  themes: { darkMode: false },
  connection: {
    subscribeMessage: (callback, message) => connection.subscribe(callback, message),
  },
  callWS: (message) => connection.call(message),
  fetchWithAuth: (path, init = {}) =>
    fetch(path, {
      ...init,
      headers: { ...(init.headers ?? {}), Authorization: `Bearer ${TOKEN}` },
    }),
};

await import('/shell.js');
const panel = document.createElement('ha-secure-keypass-panel');
panel.panel = { config: { frame_url: '/ha_secure_keypass/frame.html' } };
panel.hass = hass;
// Inside <ha-panel-custom> as in Home Assistant (height auto, see live.html).
const container = document.createElement('ha-panel-custom');
container.append(panel);
document.body.append(container);
