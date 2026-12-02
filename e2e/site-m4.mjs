/**
 * Synthetic login pages for the M4 page-integration e2e tests, served for
 * shop.example.com (the site), login.example.net (a sign-in provider shown
 * in an iframe) — both mapped to 127.0.0.1 by the browser.
 *
 * Every page is static HTML with inline script; nothing here is real.
 */
import { createServer } from 'node:http';

const page = (title, body, script = '') => `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>${title}</title>
  <style>body{font:16px sans-serif;margin:40px} input{display:block;width:280px;height:32px;margin:8px 0}</style></head>
  <body>${body}${script ? `<script>${script}</script>` : ''}</body>
</html>`;

const LOGIN_FORM = `
  <form id="login" action="/session" method="post">
    <label>Email <input id="username" name="username" type="email" autocomplete="username"></label>
    <label>Password <input id="password" name="password" type="password" autocomplete="current-password"></label>
    <button id="submit" type="submit">Sign in</button>
  </form>`;

const PAGES = {
  '/login': () => page('Shop — Sign in', `<h1>Example Shop</h1>${LOGIN_FORM}`),
  '/welcome': () => page('Shop — Welcome', '<h1 id="welcome">Welcome back</h1>'),
  '/two-step': () =>
    page(
      'Shop — Two-step sign in',
      `<h1>Sign in</h1>
      <div id="step1">
        <input id="username" name="identifier" type="text" autocomplete="username" placeholder="Email">
        <button id="next" type="button">Next</button>
      </div>
      <div id="step2" hidden>
        <input id="password" name="password" type="password" autocomplete="current-password">
        <button id="done" type="button">Sign in</button>
      </div>`,
      `document.getElementById('next').addEventListener('click', () => {
        document.getElementById('step1').hidden = true;
        document.getElementById('step2').hidden = false;
      });`,
    ),
  '/spa': () =>
    page(
      'Shop — App',
      '<h1>App</h1><div id="root">Loading…</div>',
      `setTimeout(() => {
        document.getElementById('root').innerHTML =
          '<input id="username" type="email" autocomplete="username"><input id="password" type="password">';
      }, 600);`,
    ),
  '/shadow': () =>
    page(
      'Shop — Components',
      '<h1>Components</h1><login-box></login-box>',
      `customElements.define('login-box', class extends HTMLElement {
        constructor() {
          super();
          const root = this.attachShadow({ mode: 'open' });
          root.innerHTML = '<input id="username" type="email" autocomplete="username"><input id="password" type="password">';
        }
      });`,
    ),
  '/iframe-same': () =>
    page(
      'Shop — Embedded',
      '<h1>Embedded</h1><iframe id="inner" src="/inner-login" width="420" height="260"></iframe>',
    ),
  '/inner-login': () => page('Inner', LOGIN_FORM),
  '/iframe-cross': (port) =>
    page(
      'Shop — Partner sign in',
      `<h1>Sign in with a partner</h1><iframe id="sso" src="http://login.example.net:${port}/sso" width="420" height="260"></iframe>`,
    ),
  '/sso': () => page('Partner', LOGIN_FORM),
  '/signup': () =>
    page(
      'Shop — Create account',
      `<form id="signup" action="/welcome" method="get">
        <input id="username" name="email" type="email" autocomplete="username">
        <input id="new-password" name="new" type="password" autocomplete="new-password">
        <input id="confirm-password" name="confirm" type="password" autocomplete="new-password">
        <button type="submit">Create account</button>
      </form>`,
    ),
  '/otp': () =>
    page(
      'Shop — Verify',
      '<h1>Verify</h1><input id="otp" name="otp" type="text" autocomplete="one-time-code" maxlength="6">',
    ),
  // Clickjacking: once our menu host appears, the page fades itself out so a
  // click lands on the (invisible) menu. The menu must refuse.
  '/clickjack-opacity': () =>
    page(
      'Shop — Totally normal',
      `<h1>Click the big button</h1>${LOGIN_FORM}`,
      `new MutationObserver(() => {
        if (document.querySelectorAll('haskp-ui').length > 1) document.documentElement.style.opacity = '0.02';
      }).observe(document.documentElement, { childList: true });`,
    ),
  // Clickjacking: a nearly transparent layer over everything once the menu is
  // open (clicks pass through to the menu underneath).
  '/clickjack-overlay': () =>
    page(
      'Shop — Totally normal',
      `<h1>Click the big button</h1>${LOGIN_FORM}`,
      `new MutationObserver(() => {
        if (document.querySelectorAll('haskp-ui').length > 1 && !document.getElementById('cover')) {
          const cover = document.createElement('div');
          cover.id = 'cover';
          cover.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;background:rgba(255,255,255,0.01)';
          document.documentElement.append(cover);
        }
      }).observe(document.documentElement, { childList: true });`,
    ),
};

export function startSite(port = 0) {
  const server = createServer((request, response) => {
    const host = (request.headers.host ?? '').split(':')[0];
    const url = new URL(request.url ?? '/', 'http://localhost');
    const self = server.address().port;
    const known = host === 'shop.example.com' || host === 'login.example.net';
    // HTTP Basic authentication (a router's admin page).
    if (known && url.pathname === '/basic') {
      const expected = `Basic ${Buffer.from('admin:Router-Pass-3').toString('base64')}`;
      if (request.headers.authorization === expected) {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(page('Router', '<h1 id="router">Router admin</h1>'));
      } else {
        response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Router"' });
        response.end('Authorization required');
      }
      return;
    }
    if (known && request.method === 'POST' && url.pathname === '/session') {
      request.resume();
      request.on('end', () => {
        response.writeHead(303, { Location: '/welcome' }).end();
      });
      return;
    }
    const render = known ? PAGES[url.pathname] : undefined;
    if (!render) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(render(self));
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const actual = server.address().port;
      resolve({
        server,
        port: actual,
        origin: `http://shop.example.com:${actual}`,
        partner: `http://login.example.net:${actual}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
