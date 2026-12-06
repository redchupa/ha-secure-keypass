/**
 * Builds the Firefox version of the extension (Manifest V2, M10) into
 * dist-firefox/ (or HASKP_EXT_OUT_DIR). Only the main build: the Firefox
 * version has no page scripts (build/firefox.mjs).
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const extension = resolve(import.meta.dirname, '..');
const vite = resolve(extension, '..', '..', 'node_modules', 'vite', 'bin', 'vite.js');

execFileSync(process.execPath, [vite, 'build', '--logLevel', 'warn'], {
  cwd: extension,
  env: {
    ...process.env,
    HASKP_EXT_TARGET: 'firefox',
    HASKP_EXT_OUT_DIR: process.env.HASKP_EXT_OUT_DIR ?? 'dist-firefox',
  },
  stdio: 'inherit',
});
