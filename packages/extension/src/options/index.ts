/**
 * Spike options page (S4, S5): server address, host permission, HA login via
 * chrome.identity.launchWebAuthFlow, token refresh and a REST + WebSocket probe.
 */
import { askBackground } from '../shared/messages';
import { normaliseServerUrl } from '../shared/oauth';
import { action, el, output } from '../shared/ui';

const app = document.getElementById('app')!;
const out = output();
const server = el('input', undefined, {
  type: 'url',
  id: 'server',
  placeholder: 'http://homeassistant.local:8123',
});

async function grant(): Promise<unknown> {
  const origin = normaliseServerUrl(server.value);
  // Must run from a user gesture; Chrome shows its own permission prompt.
  const granted: boolean = await chrome.permissions.request({ origins: [`${origin}/*`] });
  return {
    origin,
    granted,
    warning: origin.startsWith('http:')
      ? 'Plain HTTP: tokens and ciphertext travel unencrypted on the network.'
      : undefined,
  };
}

app.append(
  el('h1', 'HA Secure KeyPass — connection (M0 spike)'),
  el('label', 'Home Assistant address ', { for: 'server' }),
  server,
  el('br'),
  action('1. Allow access to this server', grant, out.show),
  action(
    '2. Log in with Home Assistant',
    () => askBackground({ kind: 'ha.login', server: server.value }),
    out.show,
  ),
  action('Refresh token', () => askBackground({ kind: 'ha.refresh' }), out.show),
  action('Probe REST + WebSocket', () => askBackground({ kind: 'ha.probe' }), out.show),
  action('Log out (revoke)', () => askBackground({ kind: 'ha.logout' }), out.show),
  out.node,
);
