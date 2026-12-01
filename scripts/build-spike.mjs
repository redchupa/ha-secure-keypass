// Copies the built frame and spike panel into the dev-only spike component.
//   npm run build:spike
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const www = resolve(root, 'spikes/haskp_spike/www');
mkdirSync(www, { recursive: true });
copyFileSync(resolve(root, 'packages/frame/dist/frame.html'), resolve(www, 'frame.html'));
copyFileSync(resolve(root, 'packages/shell/dist/spike-panel.js'), resolve(www, 'spike-panel.js'));
console.info(`spike assets copied to ${www}`);
