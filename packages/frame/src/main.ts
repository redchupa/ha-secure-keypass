/**
 * Spike S2 harness that runs inside the sandboxed frame. Every check reports
 * pass / fail / info; results are shown in the frame and sent to the shell
 * over the MessagePort so the panel (and Playwright) can read them.
 * M1 replaces this file with the real vault UI.
 *
 * All text is rendered with textContent only (invariant I9).
 */
import {
  FRAME_TO_SHELL,
  SHELL_TO_FRAME,
  isAllowed,
  isInitMessage,
  PROTOCOL_VERSION,
  type FrameToShellType,
} from '@haskp/core/frame-protocol';
import {
  addEntry,
  argon2idKnownAnswer,
  createVault,
  fieldText,
  findEntryByTitle,
  makeCredentials,
  openVault,
  saveVault,
} from '@haskp/core/vault';

type Status = 'pass' | 'fail' | 'info';
interface Result {
  id: string;
  status: Status;
  detail: string;
}

const results = new Map<string, Result>();
let port: MessagePort | undefined;
let ignoredWindowMessages = 0;
const outbox: Result[] = [];

// ---------------------------------------------------------------- rendering

const app = document.getElementById('app')!;
const heading = document.createElement('h1');
heading.textContent = 'HA Secure KeyPass — S2 frame checks';
const table = document.createElement('table');
const tbody = document.createElement('tbody');
table.append(tbody);
const controls = document.createElement('section');
app.append(heading, controls, table);

function render(): void {
  tbody.replaceChildren(
    ...[...results.values()].map((r) => {
      const row = document.createElement('tr');
      row.dataset.check = r.id;
      for (const [text, cls] of [
        [r.id, ''],
        [r.status, r.status],
        [r.detail, 'info'],
      ] as const) {
        const cell = document.createElement('td');
        cell.textContent = text;
        if (cls) cell.className = cls;
        row.append(cell);
      }
      return row;
    }),
  );
}

function send(type: FrameToShellType, payload: Record<string, unknown>): void {
  if (!(FRAME_TO_SHELL as readonly string[]).includes(type)) throw new Error(`blocked ${type}`);
  port?.postMessage({ type, ...payload });
}

function report(id: string, status: Status, detail = ''): void {
  const result = { id, status, detail };
  results.set(id, result);
  render();
  if (port) send('spike_result', { result });
  else outbox.push(result);
}

async function check(id: string, fn: () => Promise<[Status, string]> | [Status, string]) {
  try {
    const [status, detail] = await fn();
    report(id, status, detail);
  } catch (error) {
    report(
      id,
      'fail',
      `threw: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`,
    );
  }
}

const expectThrow = (fn: () => unknown): [Status, string] => {
  try {
    fn();
    return ['fail', 'did not throw'];
  } catch (error) {
    return ['pass', `blocked (${error instanceof Error ? error.name : 'error'})`];
  }
};

// ---------------------------------------------------------- automatic checks

async function runAutomaticChecks(): Promise<void> {
  await check('secure_context', () => [
    window.isSecureContext ? 'pass' : 'fail',
    `isSecureContext=${window.isSecureContext}`,
  ]);
  await check('opaque_origin', () => [
    self.origin === 'null' ? 'pass' : 'fail',
    `origin=${self.origin}`,
  ]);
  await check('webcrypto_aes_gcm', async () => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = new TextEncoder().encode('frame');
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
    const opened = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, sealed);
    return [
      new TextDecoder().decode(opened) === 'frame' ? 'pass' : 'fail',
      'AES-256-GCM round trip',
    ];
  });
  await check('wasm_argon2id_kat', async () => {
    const t0 = performance.now();
    const ok = await argon2idKnownAnswer();
    return [
      ok ? 'pass' : 'fail',
      `hash-wasm Argon2id 64 MiB in ${(performance.now() - t0).toFixed(0)} ms`,
    ];
  });
  await check('kdbx_roundtrip', async () => {
    const kdf = { memoryKiB: 1024, iterations: 1, parallelism: 1 };
    const db = createVault({ name: 'frame', password: 'spike', kdf });
    addEntry(db, {
      title: 'Frame entry',
      userName: 'user@example.com',
      password: 'secret-in-frame',
    });
    const bytes = await saveVault(db);
    const again = await openVault(bytes, makeCredentials('spike'));
    const entry = findEntryByTitle(again, 'Frame entry');
    const ok = entry !== undefined && fieldText(entry, 'Password') === 'secret-in-frame';
    return [ok ? 'pass' : 'fail', `kdbxweb with native DOMParser (${typeof DOMParser})`];
  });
  await check('parent_dom_blocked', () => expectThrow(() => window.parent.document.title));
  await check('storage_blocked', () => expectThrow(() => window.localStorage.length));
  await check('cookie_blocked', () => expectThrow(() => document.cookie));
  await check('eval_blocked', () => expectThrow(() => (0, eval)('1 + 1')));
  await check('function_ctor_blocked', () => expectThrow(() => new Function('return 1')()));
  await check('network_blocked', async () => {
    try {
      await fetch('/api/', { cache: 'no-store' });
      return ['fail', 'fetch succeeded'];
    } catch (error) {
      return ['pass', `fetch rejected (${error instanceof Error ? error.name : 'error'})`];
    }
  });
  await check('style_attribute_blocked', () => {
    const el = document.createElement('div');
    el.setAttribute('style', 'outline: 7px solid');
    document.body.append(el);
    const width = getComputedStyle(el).outlineWidth;
    el.remove();
    return [
      width !== '7px' ? 'pass' : 'fail',
      `outlineWidth=${width} (CSP should drop style attributes)`,
    ];
  });
  await check('cssom_style_allowed', () => {
    const el = document.createElement('div');
    el.style.outline = '7px solid';
    document.body.append(el);
    const width = getComputedStyle(el).outlineWidth;
    el.remove();
    return [width === '7px' ? 'pass' : 'fail', `outlineWidth=${width}`];
  });
  await check('constructable_stylesheet', () => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('.haskp-cs { outline: 5px solid }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    const el = document.createElement('div');
    el.className = 'haskp-cs';
    document.body.append(el);
    const width = getComputedStyle(el).outlineWidth;
    el.remove();
    return [
      width === '5px' ? 'pass' : 'fail',
      `outlineWidth=${width} (Lit uses adoptedStyleSheets)`,
    ];
  });
  await check('data_image', () => {
    return new Promise<[Status, string]>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(['pass', 'img-src data: loads']);
      img.onerror = () => resolve(['fail', 'data: image blocked']);
      img.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
    });
  });
  await check('blob_worker', () => {
    return new Promise<[Status, string]>((resolve) => {
      const url = URL.createObjectURL(
        new Blob(['postMessage(21 * 2)'], { type: 'text/javascript' }),
      );
      try {
        const worker = new Worker(url);
        const timer = setTimeout(() => resolve(['fail', 'no message in 3 s']), 3000);
        worker.onmessage = (event) => {
          clearTimeout(timer);
          worker.terminate();
          resolve([event.data === 42 ? 'pass' : 'fail', 'worker-src blob: works']);
        };
        worker.onerror = (event) => {
          clearTimeout(timer);
          resolve(['fail', `worker error: ${event.message}`]);
        };
      } catch (error) {
        resolve(['fail', `Worker threw ${(error as Error).name}`]);
      }
    });
  });
}

// --------------------------------------------------------- interactive checks

function button(label: string, onClick: () => void): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.textContent = label;
  el.addEventListener('click', onClick);
  controls.append(el);
  return el;
}

button('Download test file', () => {
  const blob = new Blob(['HA Secure KeyPass spike download test\n'], { type: 'text/plain' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = 'haskp-spike-download.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  report('download', 'info', 'triggered; confirm the browser saved haskp-spike-download.txt');
});

button('Copy (Clipboard API)', () => {
  void check('clipboard_write', async () => {
    await navigator.clipboard.writeText('haskp-spike-clipboard');
    setTimeout(() => {
      void check('clipboard_clear_no_gesture', async () => {
        await navigator.clipboard.writeText('');
        return ['pass', 'cleared 3 s later without a user gesture'];
      });
    }, 3000);
    return ['pass', 'navigator.clipboard.writeText resolved'];
  });
});

button('Copy (execCommand fallback)', () => {
  void check('clipboard_exec_command', () => {
    const area = document.createElement('textarea');
    area.value = 'haskp-spike-exec-command';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return [ok ? 'pass' : 'fail', `execCommand('copy') returned ${ok}`];
  });
});

const picker = document.createElement('input');
picker.type = 'file';
picker.id = 'file-picker';
picker.addEventListener('change', () => {
  void check('file_picker', async () => {
    const file = picker.files?.[0];
    if (!file) return ['fail', 'no file'];
    const head = new DataView(await file.slice(0, 8).arrayBuffer());
    const kdbx = head.byteLength === 8 && head.getUint32(0, true) === 0x9aa2d903;
    return ['pass', `${file.name}: ${file.size} bytes${kdbx ? ', KDBX signature' : ''}`];
  });
});
controls.append(picker);

button('Print (allow-modals)', () => {
  window.print();
  report('print', 'info', 'window.print() called; a print dialog should have opened');
});

// ----------------------------------------------------------------- handshake

window.addEventListener('message', (event: MessageEvent) => {
  if (port || event.source !== window.parent || !isInitMessage(event.data) || !event.ports[0]) {
    ignoredWindowMessages++;
    if (port)
      report('window_messages_ignored_after_init', 'pass', `${ignoredWindowMessages} ignored`);
    return;
  }
  port = event.ports[0];
  port.onmessage = (portEvent: MessageEvent) => {
    if (!isAllowed(SHELL_TO_FRAME, portEvent.data)) {
      report(
        'port_allowlist',
        'pass',
        `dropped type ${String((portEvent.data as { type?: unknown })?.type)}`,
      );
      return;
    }
    if (portEvent.data.type === 'ping') {
      send('pong', { at: Date.now() });
      report('message_channel', 'pass', 'ping/pong over MessagePort');
    }
  };
  document.documentElement.lang = event.data.language;
  report(
    'handshake',
    'pass',
    `init received (language=${event.data.language}, theme=${event.data.theme})`,
  );
  for (const pending of outbox.splice(0)) send('spike_result', { result: pending });
});

window.parent.postMessage({ type: 'haskp:ready', v: PROTOCOL_VERSION }, '*');
void runAutomaticChecks();
