/**
 * Entry point of the sandboxed panel frame (PLAN.md §4.7).
 *
 * Runs in an opaque origin with `connect-src 'none'`: it cannot reach the
 * network, storage or the parent page. It talks to the shell only through
 * the MessagePort handed over in `haskp:init`.
 */
import { ClipboardService, browserClipboard } from './clipboard';
import { FrameController } from './controller';
import { saveFile } from './download';
import { translator } from './i18n';
import { connectToShell } from './shell-link';
import { appearance } from './appearance';
import { FrameApp } from './ui/app';

const app = document.getElementById('app')!;

function message(titleKey: string, bodyKey?: string): void {
  const box = document.createElement('section');
  box.className = 'boot';
  const title = document.createElement('h1');
  title.textContent = translator.t(titleKey);
  box.append(title);
  if (bodyKey) {
    const body = document.createElement('p');
    body.textContent = translator.t(bodyKey);
    box.append(body);
  }
  app.replaceChildren(box);
}

async function boot(): Promise<void> {
  translator.setLanguage(navigator.language);
  // D7: no unlock screen without a secure context and WebCrypto.
  if (!window.isSecureContext || !globalThis.crypto?.subtle) {
    message('frame.insecure_title', 'frame.insecure_body');
    return;
  }
  message('frame.waiting_for_shell');

  const { init, link } = await connectToShell(window);
  appearance.setHaTheme(init.theme);
  if (init.mode === 'card') appearance.setOverride(init.look);
  link.listen({ theme: (theme) => appearance.setHaTheme(theme) });

  const controller = new FrameController({
    link,
    init,
    clipboard: new ClipboardService(browserClipboard(document)),
    download: (name, data, type) => saveFile(name, data, type),
  });
  await controller.start();

  const root = document.createElement('haskp-app') as FrameApp;
  root.controller = controller;
  root.translator = translator;
  app.replaceChildren(root);
  window.addEventListener('pagehide', () => controller.dispose());
}

void boot();
