/**
 * A synthetic website for the extension e2e tests, served for the host names
 * shop.example.com and ads.example.net (mapped to 127.0.0.1 by the browser).
 *
 * /login: username + password form, a hidden "honeypot" password field and a
 * cross-origin iframe with its own password field. The extension must fill
 * only the visible fields of the page's own origin (I3).
 */
import { createServer } from 'node:http';

const LOGIN = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Example Shop — Sign in</title></head>
  <body>
    <h1>Example Shop</h1>
    <form id="login" action="/login" method="post" onsubmit="return false">
      <label>Email <input id="username" name="username" type="email" autocomplete="username"></label>
      <label>Password <input id="password" name="password" type="password" autocomplete="current-password"></label>
      <input id="honeypot" name="honeypot" type="password" style="display:none">
      <button type="submit">Sign in</button>
    </form>
    <iframe id="ad" title="ad" width="320" height="120" src="AD_URL"></iframe>
  </body>
</html>`;

const AD = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Ad</title></head>
  <body><p>Totally an ad</p><input id="ad-user" type="text"><input id="ad-password" type="password"></body>
</html>`;

export function startSite(port = 0) {
  const server = createServer((request, response) => {
    const host = (request.headers.host ?? '').split(':')[0];
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    const self = server.address().port;
    if (host === 'shop.example.com' && path === '/login') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(LOGIN.replace('AD_URL', `http://ads.example.net:${self}/ad`));
      return;
    }
    if (host === 'ads.example.net' && path === '/ad') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(AD);
      return;
    }
    response.writeHead(404).end();
  });
  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const actual = server.address().port;
      resolve({
        server,
        port: actual,
        origin: `http://shop.example.com:${actual}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
