/**
 * Store images for the Chrome Web Store, Microsoft Edge Add-ons and AMO,
 * made from the README screenshots (synthetic data only, example.com sites):
 *
 *   node scripts/make-screenshots.mjs <raw>
 *   HASKP_SCREENSHOTS=<raw> npm run e2e -- e2e/extension.spec.ts e2e/extension-m4.spec.ts
 *   node scripts/make-store-images.mjs <raw> [folder]       (default dist/store)
 *
 * The e2e files run in serial mode, so run them whole: the screenshot tests
 * need the sign-in the earlier tests do. Writes:
 *
 * - screenshot-1-vault.png … screenshot-5-reports.png   1280x800 (all stores)
 * - promo-440x280.png    small promo tile (Chrome Web Store, Edge)
 * - logo-300.png         extension logo (Edge)
 * - icon-128.png         store icon (Chrome Web Store), the package's own
 *
 * The screenshots keep the UI at its real size under a caption band; the
 * brand glyph is drawn from the same shapes as scripts/make_brand_icons.py.
 */
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const REPO = resolve(import.meta.dirname, '..');
const raw = resolve(process.argv[2] ?? 'docs/images');
const out = resolve(REPO, process.argv[3] ?? 'dist/store');
mkdirSync(out, { recursive: true });

const BLUE_TOP = '#2f86f0';
const BLUE_BOTTOM = '#1555b5';
const FONT = `'Segoe UI', system-ui, -apple-system, 'Helvetica Neue', Arial, sans-serif`;

const image = (name) =>
  `data:image/png;base64,${readFileSync(resolve(raw, name)).toString('base64')}`;
const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The house with a keyhole in the unit square (make_brand_icons.py). */
function glyph(fill, id) {
  return `<defs><mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="1" height="1">
      <rect width="1" height="1" fill="white"/>
      <circle cx="0.5" cy="0.6" r="0.115" fill="black"/>
      <polygon points="0.455,0.62 0.545,0.62 0.585,0.86 0.415,0.86" fill="black"/>
    </mask></defs>
    <g mask="url(#${id})" fill="${fill}">
      <polygon points="0.5,0.04 0.98,0.47 0.02,0.47"/>
      <rect x="0.15" y="0.4" width="0.7" height="0.56" rx="0.07"/>
    </g>`;
}

/** The brand tile: the white glyph on a rounded square with a vertical gradient. */
function tile(size, id) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 1 1" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="${id}-g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${BLUE_TOP}"/><stop offset="1" stop-color="${BLUE_BOTTOM}"/>
    </linearGradient></defs>
    <rect width="1" height="1" rx="0.22" fill="url(#${id}-g)"/>
    <g transform="translate(0.18 0.21) scale(0.64)">${glyph('white', `${id}-m`)}</g>
  </svg>`;
}

const page = (body, width, height, extraCss = '') => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><style>
  html, body { margin: 0; width: ${width}px; height: ${height}px; overflow: hidden; }
  body { font-family: ${FONT}; -webkit-font-smoothing: antialiased; }
  header { box-sizing: border-box; height: 40px; display: flex; align-items: center; gap: 10px;
    padding: 0 18px; color: white; font-size: 18px; font-weight: 600;
    background: linear-gradient(90deg, ${BLUE_BOTTOM}, ${BLUE_TOP}); }
  header svg { flex: none; }
  ${extraCss}
</style></head><body>${body}</body></html>`;

const band = (caption, id) => `<header>${tile(24, id)}<span>${escape(caption)}</span></header>`;

/** A 1280x760 panel screenshot at its real size under the caption. */
const panelShot = (file, caption) =>
  page(
    `${band(caption, 'b')}<img src="${image(file)}" width="1280" height="760" alt="">`,
    1280,
    800,
    'img { display: block; }',
  );

const extensionShot = (caption) =>
  page(
    `${band(caption, 'b')}<main>
      <figure><img src="${image('extension-popup.png')}" width="380" height="420" alt="">
        <figcaption>Toolbar popup: the logins for this site</figcaption></figure>
      <figure><img src="${image('extension-menu.png')}" width="640" height="420" alt="">
        <figcaption>Optional: field icons and an account menu in the page</figcaption></figure>
    </main>`,
    1280,
    800,
    `main { height: 760px; display: flex; justify-content: center; align-items: center; gap: 48px;
        background: #eef2f7; }
      figure { margin: 0; }
      img { display: block; border-radius: 10px; box-shadow: 0 10px 30px rgba(16, 40, 80, 0.2); }
      figcaption { margin-top: 16px; text-align: center; font-size: 16px; color: #2b3445; }`,
  );

/** A picture smaller than the screenshot, centred on a light background. */
const framedShot = (file, width, height, caption, note) =>
  page(
    `${band(caption, 'b')}<main>
      <figure><img src="${image(file)}" width="${width}" height="${height}" alt="">
        ${note ? `<figcaption>${escape(note)}</figcaption>` : ''}</figure>
    </main>`,
    1280,
    800,
    `main { height: 760px; display: flex; justify-content: center; align-items: center;
        background: #eef2f7; }
      figure { margin: 0; }
      img { display: block; border-radius: 10px; box-shadow: 0 10px 30px rgba(16, 40, 80, 0.2); }
      figcaption { margin-top: 18px; text-align: center; font-size: 17px; color: #2b3445; }`,
  );

/** What Home Assistant adds (M11 step 3): the dashboard card and a list. */
const homeAssistantShot = (caption) =>
  page(
    `${band(caption, 'b')}<main>
      <figure><img src="${image('card.png')}" width="540" height="300" alt="">
        <figcaption>A dashboard card that opens the vault</figcaption></figure>
      <ul>
        <li>Lock every vault when everyone leaves or the alarm arms</li>
        <li>“Lock my passwords” by voice, or with an NFC tag</li>
        <li>A new browser signed in? Confirm or disconnect it from your phone</li>
        <li>Sensors for the security score and the next expiry, for your automations</li>
        <li>Ready-made blueprints: import, pick, done</li>
      </ul>
    </main>`,
    1280,
    800,
    `main { height: 760px; display: flex; justify-content: center; align-items: center; gap: 56px;
        background: #eef2f7; }
      figure { margin: 0; }
      img { display: block; border-radius: 10px; box-shadow: 0 10px 30px rgba(16, 40, 80, 0.2); }
      figcaption { margin-top: 16px; text-align: center; font-size: 16px; color: #2b3445; }
      ul { margin: 0; padding: 0; list-style: none; max-width: 520px; }
      li { position: relative; padding: 0 0 22px 34px; font-size: 21px; line-height: 1.35;
        color: #1d2633; }
      li::before { content: ''; position: absolute; left: 0; top: 7px; width: 14px; height: 14px;
        border-radius: 4px; background: linear-gradient(180deg, ${BLUE_TOP}, ${BLUE_BOTTOM}); }`,
  );

const SHOTS = [
  [
    'screenshot-1-vault.png',
    panelShot(
      'panel-vault.png',
      'Your KeePass vault in Home Assistant: security score, quick find, opened only in your browser',
    ),
  ],
  [
    'screenshot-2-themes.png',
    framedShot(
      'themes.png',
      1200,
      527,
      'Ten themes, or make your own: colours, corners, spacing, glass',
      'Every theme keeps text readable (WCAG AA); yours are checked before they are saved',
    ),
  ],
  [
    'screenshot-3-extension.png',
    extensionShot('Fill logins from the toolbar, or from a menu in the page if you turn it on'),
  ],
  [
    'screenshot-4-home-assistant.png',
    homeAssistantShot('What only Home Assistant can do: lock when you leave, by voice or NFC'),
  ],
  [
    'screenshot-5-reports.png',
    panelShot('panel-reports.png', 'Health check: weak, reused, expiring and breached passwords'),
  ],
];

const PROMO = page(
  `<div class="promo">
    <svg width="96" height="96" viewBox="0 0 1 1" xmlns="http://www.w3.org/2000/svg">${glyph('white', 'p')}</svg>
    <div class="name">HA Secure KeyPass</div>
    <div class="tag">Your KeePass vault, kept in Home Assistant</div>
  </div>`,
  440,
  280,
  `.promo { height: 280px; display: flex; flex-direction: column; align-items: center;
      justify-content: center; color: white;
      background: linear-gradient(180deg, ${BLUE_TOP}, ${BLUE_BOTTOM}); }
    .name { margin-top: 14px; font-size: 32px; font-weight: 700; letter-spacing: 0.2px; }
    .tag { margin-top: 6px; font-size: 16px; opacity: 0.95; }`,
);

const browser = await chromium.launch();
try {
  const shot = async (name, html, width, height, transparent = false) => {
    const tab = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await tab.setContent(html, { waitUntil: 'load' });
    await tab.screenshot({ path: resolve(out, name), omitBackground: transparent });
    await tab.close();
    console.info(name);
  };
  for (const [name, html] of SHOTS) await shot(name, html, 1280, 800);
  await shot('promo-440x280.png', PROMO, 440, 280);
  await shot(
    'logo-300.png',
    page(tile(300, 'l'), 300, 300, 'svg { display: block; }'),
    300,
    300,
    true,
  );
  copyFileSync(
    resolve(REPO, 'packages/extension/public/icons/icon-128.png'),
    resolve(out, 'icon-128.png'),
  );
  console.info('icon-128.png');
} finally {
  await browser.close();
}
