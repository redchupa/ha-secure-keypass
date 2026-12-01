/** Spike popup (S3): drives the offscreen engine through the service worker. */
import { askBackground, type EngineRequest, type EngineStatus } from '../shared/messages';
import { action, el, output } from '../shared/ui';

const app = document.getElementById('app')!;
const out = output();
const password = el('input', undefined, {
  type: 'password',
  placeholder: 'Spike vault password',
  id: 'pw',
});

const engine = (request: EngineRequest) => askBackground<EngineStatus>({ kind: 'engine', request });

app.append(
  el('h1', 'HA Secure KeyPass (M0 spike)'),
  password,
  el('br'),
  action(
    'Create vault',
    () => engine({ op: 'create', password: password.value, fast: true }),
    out.show,
  ),
  action('Unlock', () => engine({ op: 'unlock', password: password.value }), out.show),
  action('Status', () => engine({ op: 'status' }), out.show),
  action(
    'Add entry',
    () =>
      engine({
        op: 'add',
        title: 'Example',
        userName: 'user@example.com',
        password: 'spike',
        url: 'https://example.com',
      }),
    out.show,
  ),
  action('Lock', () => engine({ op: 'lock' }), out.show),
  action('Service worker info', () => askBackground({ kind: 'sw.info' }), out.show),
  out.node,
);
