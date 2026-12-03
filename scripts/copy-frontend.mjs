/**
 * Copies the built frame, shell and card into the integration's frontend/ folder
 * (git-ignored; CI puts it into the release zip, PLAN.md D10).
 */
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = resolve(ROOT, 'custom_components', 'ha_secure_keypass', 'frontend');
const FILES = [
  ['packages/frame/dist/frame.html', 'frame.html'],
  ['packages/shell/dist/shell.js', 'shell.js'],
  ['packages/shell/dist/card.js', 'card.js'],
];

mkdirSync(TARGET, { recursive: true });
for (const [source, name] of FILES) {
  const from = resolve(ROOT, source);
  copyFileSync(from, resolve(TARGET, name));
  console.info(`${name}: ${(statSync(from).size / 1024).toFixed(0)} KiB`);
}
