/**
 * A synthetic website for the extension e2e tests, served for the host names
 * shop.example.com and ads.example.net (mapped to 127.0.0.1 by the browser).
 *
 * /login: username + password form, a hidden "honeypot" password field and a
 * cross-origin iframe with its own password field. The extension must fill
 * only the visible fields of the page's own origin (I3).
 *
 * M10 checkout pages, for cards and identities (also served for localhost,
 * a secure context over http, and 127.0.0.1):
 *   /checkout: address and card fields named the way shops name them (some
 *     with autocomplete attributes, most only with labels or names, a joined
 *     "MM / YY" expiry, a country menu) and a hidden card number honeypot;
 *   /checkout-frame: the address and the name on the card in the page, the
 *     rest of the card in a payment frame of another site (127.0.0.1/pay).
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

const CHECKOUT = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Example Shop — Checkout</title></head>
  <body>
    <h1>Checkout</h1>
    <form id="checkout" action="/checkout" method="post" onsubmit="return false">
      <fieldset>
        <legend>Shipping</legend>
        <label>Full name <input id="ship-name" name="ship-name"></label>
        <label>Email <input id="ship-email" name="email" type="email"></label>
        <label>Phone <input id="ship-tel" name="phone" type="tel"></label>
        <label>Street address <input id="ship-address" name="address1"></label>
        <label>Apartment, suite <input id="ship-address2" name="address2"></label>
        <label>City <input id="ship-city" name="city"></label>
        <label>State <input id="ship-state" name="state"></label>
        <label>ZIP code <input id="ship-zip" name="zip"></label>
        <label>Country
          <select id="ship-country" name="country">
            <option value="">Choose…</option>
            <option value="CA">Canada</option>
            <option value="US">United States</option>
          </select>
        </label>
      </fieldset>
      <fieldset>
        <legend>Card</legend>
        <label>Name on card <input id="cc-name" name="ccname"></label>
        <label>Card number <input id="cc-number" name="cardnumber" inputmode="numeric"></label>
        <label>Expiry <input id="cc-exp" name="exp" placeholder="MM / YY"></label>
        <label>CVC <input id="cc-csc" name="cvc" inputmode="numeric"></label>
        <input id="cc-honeypot" name="card-number-2" autocomplete="cc-number" style="display:none">
      </fieldset>
      <button type="submit">Pay</button>
    </form>
  </body>
</html>`;

const CHECKOUT_FRAME = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Example Shop — Checkout</title></head>
  <body>
    <h1>Checkout</h1>
    <form id="checkout" action="/checkout" method="post" onsubmit="return false">
      <label>First name <input id="ship-given" name="fname" autocomplete="shipping given-name"></label>
      <label>Last name <input id="ship-family" name="lname" autocomplete="shipping family-name"></label>
      <label>Email <input id="ship-email" name="email" autocomplete="email"></label>
      <label>Name on card <input id="cc-name" name="holder" autocomplete="cc-name"></label>
      <iframe id="pay" title="Card details" width="420" height="220" src="PAY_URL"></iframe>
      <button type="submit">Pay</button>
    </form>
  </body>
</html>`;

const PAY = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Card details</title></head>
  <body>
    <form id="pay">
      <label>Card number <input id="pan" autocomplete="cc-number" inputmode="numeric"></label>
      <label>Month
        <select id="exp-month" autocomplete="cc-exp-month">
          <option value="">MM</option>
          ${Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'))
            .map((m) => `<option value="${m}">${m}</option>`)
            .join('')}
        </select>
      </label>
      <label>Year
        <select id="exp-year" autocomplete="cc-exp-year">
          <option value="">YYYY</option>
          <option>2030</option><option>2031</option><option>2032</option>
        </select>
      </label>
      <label>Security code <input id="csc" autocomplete="cc-csc" inputmode="numeric"></label>
    </form>
  </body>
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
    const page =
      (host === 'localhost' || host === 'shop.example.com') && path === '/checkout'
        ? CHECKOUT
        : host === 'localhost' && path === '/checkout-frame'
          ? CHECKOUT_FRAME.replace('PAY_URL', `http://127.0.0.1:${self}/pay`)
          : host === '127.0.0.1' && path === '/pay'
            ? PAY
            : null;
    if (page) {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(page);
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
