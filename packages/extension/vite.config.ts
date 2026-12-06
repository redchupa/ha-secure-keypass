/**
 * MV3 build: one ES module service worker (background.js), the extension
 * pages (popup, options, offscreen; M4: the login menu and save banner shown
 * in web pages, the HTTP authentication window), icons, the manifest and
 * `_locales` (generated from locales/ for the manifest name, description and
 * shortcut names only). The content script is a separate classic-script build
 * (vite.content.config.ts). M5: the passkey quick unlock window. M8: the
 * passkey consent window (the two passkey page scripts are classic-script
 * builds too, vite.passkeys.config.ts). Everything is bundled; nothing is
 * fetched at run time (invariant I5).
 *
 * HASKP_EXT_TEST_HOSTS=origin/*,... makes a TEST build for Playwright: the
 * listed host permissions are granted up front (no permission prompt) and the
 * popup accepts `?tab=<id>`. HASKP_EXT_PAGE_HOSTS=origin/*,... makes those
 * origins count as "every site" for page integration (tier 2), so a test
 * build can run the content script without the all-sites prompt, and
 * HASKP_EXT_TEST_PERMISSIONS=a,b grants optional permissions up front (HTTP
 * authentication). Release builds never contain any of this.
 *
 * HASKP_EXT_TARGET=firefox (M10, `npm run build:firefox`) builds the Firefox
 * version into dist-firefox/: a Manifest V2 manifest made from this one and a
 * background page holding the engine's frame (build/firefox.mjs).
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { browserAliases, forbiddenBundleMarkers } from '../core/build/browser-aliases.mjs';
import { backgroundPage, firefoxManifest, SHIM_FILE, withShim } from './build/firefox.mjs';

const root = resolve(import.meta.dirname, 'src');
const repo = resolve(import.meta.dirname, '../..');
const isFirefox = process.env.HASKP_EXT_TARGET === 'firefox';
// Test builds go to a separate folder so dist/ always holds a clean build.
const outDir = resolve(
  import.meta.dirname,
  process.env.HASKP_EXT_OUT_DIR ?? (isFirefox ? 'dist-firefox' : 'dist'),
);
const testHosts = process.env.HASKP_EXT_TEST_HOSTS?.split(',').filter(Boolean) ?? [];
const isTestBuild = testHosts.length > 0;
const pageHosts = process.env.HASKP_EXT_PAGE_HOSTS?.split(',').filter(Boolean) ?? [];
/** Commands with a name in `_locales` (manifest `commands`). */
const COMMANDS = [
  'fill-username-password',
  'fill-password',
  'fill-totp',
  'show-password-generator',
  'save-credentials',
  'redetect-fields',
  'choose-credential-fields',
  'lock-database',
];

/**
 * Chrome `_locales` folder names for each catalog in locales/ (A-7). Chrome
 * knows no plain "pt" or "zh-Hans": the Portuguese catalog serves Brazil and
 * Portugal, the Simplified Chinese one zh_CN.
 */
const CHROME_LOCALES: Record<string, string[]> = {
  en: ['en'],
  ko: ['ko'],
  de: ['de'],
  es: ['es'],
  fr: ['fr'],
  it: ['it'],
  ja: ['ja'],
  nl: ['nl'],
  pt: ['pt_BR', 'pt_PT'],
  'zh-Hans': ['zh_CN'],
};

/** Dynamic code must never reach the bundle (I5); checked on the built files. */
const FORBIDDEN_CODE: [RegExp, string][] = [
  [/\beval\s*\(/, 'eval('],
  [/\bnew\s+Function\s*\(/, 'new Function('],
  [/\bimportScripts\s*\(/, 'importScripts('],
  [/https?:\/\/[^\s'"`]+\.(m?js|wasm)\b/, 'remote script URL'],
];

function jsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? jsFiles(resolve(dir, entry.name))
      : entry.name.endsWith('.js')
        ? [resolve(dir, entry.name)]
        : [],
  );
}

/** Firefox (M10): the shim, the background page, the shim in every page. */
function writeFirefoxFiles(): void {
  writeFileSync(
    resolve(outDir, SHIM_FILE),
    readFileSync(resolve(import.meta.dirname, 'build', SHIM_FILE)),
  );
  writeFileSync(resolve(outDir, 'background.html'), backgroundPage());
  for (const entry of readdirSync(outDir)) {
    if (!entry.endsWith('.html') || entry === 'background.html') continue;
    const file = resolve(outDir, entry);
    writeFileSync(file, withShim(readFileSync(file, 'utf8')));
  }
}

function manifest(): Plugin {
  return {
    name: 'haskp-manifest',
    apply: 'build',
    closeBundle() {
      const source = JSON.parse(
        readFileSync(resolve(import.meta.dirname, 'manifest.json'), 'utf8'),
      );
      if (isTestBuild) {
        source.host_permissions = testHosts;
        const extra = process.env.HASKP_EXT_TEST_PERMISSIONS?.split(',').filter(Boolean) ?? [];
        source.permissions = [...source.permissions, ...extra];
        source.name = 'HA Secure KeyPass [test build]';
      }
      const built = isFirefox ? firefoxManifest(source) : source;
      writeFileSync(resolve(outDir, 'manifest.json'), JSON.stringify(built, null, 2));
      if (isFirefox) writeFirefoxFiles();

      for (const [language, folders] of Object.entries(CHROME_LOCALES)) {
        const catalog = JSON.parse(
          readFileSync(resolve(repo, 'locales', `${language}.json`), 'utf8'),
        );
        const texts = catalog.ext.manifest as { name: string; description: string };
        const commands = catalog.ext.commands as Record<string, string>;
        const messages = JSON.stringify(
          {
            extName: { message: texts.name },
            extDescription: { message: texts.description },
            ...Object.fromEntries(
              COMMANDS.map((command) => [
                `cmd_${command.replaceAll('-', '_')}`,
                { message: commands[command] ?? command },
              ]),
            ),
          },
          null,
          2,
        );
        for (const name of folders) {
          const folder = resolve(outDir, '_locales', name);
          mkdirSync(folder, { recursive: true });
          writeFileSync(resolve(folder, 'messages.json'), messages);
        }
      }

      for (const file of jsFiles(outDir)) {
        const code = readFileSync(file, 'utf8');
        for (const marker of forbiddenBundleMarkers) {
          if (code.includes(marker)) throw new Error(`xmldom leaked into ${file} (${marker})`);
        }
        for (const [pattern, label] of FORBIDDEN_CODE) {
          if (pattern.test(code)) throw new Error(`${label} in ${file} (invariant I5)`);
        }
      }
    },
  };
}

export { CHROME_LOCALES, FORBIDDEN_CODE, outDir, isFirefox, isTestBuild, pageHosts };

export default defineConfig({
  root,
  base: './',
  publicDir: resolve(import.meta.dirname, 'public'),
  resolve: { alias: browserAliases },
  define: {
    __HASKP_TEST_BUILD__: JSON.stringify(isTestBuild),
    __HASKP_FIREFOX__: JSON.stringify(isFirefox),
    __HASKP_PAGE_HOSTS__: JSON.stringify(
      isTestBuild && pageHosts.length > 0 ? pageHosts : ['http://*/*', 'https://*/*'],
    ),
    __HASKP_VERSION__: JSON.stringify(
      JSON.parse(readFileSync(resolve(import.meta.dirname, 'manifest.json'), 'utf8')).version,
    ),
  },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'es2022',
    modulePreload: false,
    reportCompressedSize: false,
    rolldownOptions: {
      input: {
        background: resolve(root, 'background/index.ts'),
        offscreen: resolve(root, 'offscreen.html'),
        popup: resolve(root, 'popup.html'),
        options: resolve(root, 'options.html'),
        menu: resolve(root, 'menu.html'),
        banner: resolve(root, 'banner.html'),
        httpauth: resolve(root, 'httpauth.html'),
        'quick-unlock': resolve(root, 'quick-unlock.html'),
        passkey: resolve(root, 'passkey.html'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
  plugins: [manifest()],
});
