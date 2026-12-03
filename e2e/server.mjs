/**
 * Static server for the e2e harness. Serves the built shell, card and frame the
 * way the integration does: frame.html with a fresh CSP nonce per response.
 *
 *   node e2e/server.mjs [port]
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND = resolve(ROOT, 'custom_components', 'ha_secure_keypass', 'frontend');

// Must match custom_components/ha_secure_keypass/http_views.py frame_csp().
export function frameCsp(nonce) {
  return (
    "default-src 'none'; " +
    `script-src 'nonce-${nonce}' 'wasm-unsafe-eval'; ` +
    `style-src 'nonce-${nonce}'; ` +
    'img-src data: blob:; font-src data:; worker-src blob:; ' +
    "connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; " +
    "form-action 'none'"
  );
}

export function startServer(port = 0) {
  const frame = readFileSync(resolve(FRONTEND, 'frame.html'), 'utf8');
  const shell = readFileSync(resolve(FRONTEND, 'shell.js'));
  const card = readFileSync(resolve(FRONTEND, 'card.js'));
  const files = {
    '/': ['text/html', readFileSync(resolve(ROOT, 'e2e', 'harness', 'index.html'))],
    '/harness.js': ['text/javascript', readFileSync(resolve(ROOT, 'e2e', 'harness', 'harness.js'))],
    '/shell.js': ['text/javascript', shell],
    '/card.js': ['text/javascript', card],
  };
  const server = createServer((request, response) => {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (path === '/ha_secure_keypass/frame.html') {
      const nonce = randomBytes(18).toString('base64url');
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': frameCsp(nonce),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      });
      response.end(frame.replaceAll('__HASKP_NONCE__', nonce));
      return;
    }
    const file = files[path];
    if (!file) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': file[0], 'Cache-Control': 'no-store' });
    response.end(file[1]);
  });
  return new Promise((resolveStart) => {
    server.listen(port, '127.0.0.1', () => resolveStart(server));
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = await startServer(Number(process.argv[2] ?? 8765));
  console.info(`e2e harness on http://127.0.0.1:${server.address().port}/`);
}
