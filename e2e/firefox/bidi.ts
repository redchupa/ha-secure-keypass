/**
 * A small WebDriver BiDi client for the Firefox e2e (M10, user decision
 * "새 패키지 없이"): Playwright cannot load extensions into Firefox, so this
 * starts Firefox itself (the build Playwright downloads), talks BiDi over
 * Node's built-in WebSocket and installs the extension as a temporary add-on
 * (`webExtension.install`).
 *
 * - The profile fixes the extension's moz-extension:// UUID
 *   (`extensions.webextensions.uuids`), so its pages have a known address.
 * - MOZ_REMOTE_ALLOW_SYSTEM_ACCESS lets BiDi run scripts in extension pages
 *   (and open them in a tab); web pages need nothing extra.
 * - `call()` runs a function in a page and returns its result through JSON;
 *   the function gets `deep()` first, a querySelector that also looks inside
 *   open shadow roots (the extension's pages are Lit components).
 * - Clicks are the page's own `click()`: BiDi sends no input to extension
 *   pages ("privileged scope"). So nothing that Firefox allows only during a
 *   user's own input (`permissions.request`) can be driven from here.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface ContextInfo {
  context: string;
  url: string;
  children?: ContextInfo[] | null;
}

type Pref = string | number | boolean;
type Deep = (selector: string, all?: boolean) => any;

interface Pending {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Firefox settings for a quiet, local-only test profile. */
const BASE_PREFS: Record<string, Pref> = {
  'browser.shell.checkDefaultBrowser': false,
  'browser.aboutwelcome.enabled': false,
  'browser.startup.page': 0,
  'browser.startup.homepage_override.mstone': 'ignore',
  'datareporting.policy.dataSubmissionEnabled': false,
  'toolkit.telemetry.reportingpolicy.firstRun': false,
  'app.update.disabledForTesting': true,
  // The test servers speak plain HTTP; no https:// attempt first.
  'dom.security.https_first': false,
  'dom.security.https_first_pbm': false,
  'dom.security.https_first_schemeless': false,
  'intl.locale.requested': 'en-US',
  'intl.accept_languages': 'en-US, en',
};

function deepQuery(selector: string, all = false): any {
  const found: Element[] = [];
  const visit = (root: Document | ShadowRoot): void => {
    for (const element of root.querySelectorAll(selector)) found.push(element);
    for (const element of root.querySelectorAll('*')) {
      if (element.shadowRoot) visit(element.shadowRoot);
    }
  };
  visit(document);
  return all ? found : (found[0] ?? null);
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise<void>((done) => server.close(() => done()));
  return port;
}

export class Firefox {
  readonly #process: ChildProcess;
  readonly #socket: WebSocket;
  readonly #profile: string;
  readonly #pending = new Map<number, Pending>();
  #next = 1;
  /** What Firefox printed (for failures). */
  log = '';

  private constructor(process: ChildProcess, socket: WebSocket, profile: string, log: string) {
    this.#process = process;
    this.#socket = socket;
    this.#profile = profile;
    this.log = log;
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        type?: string;
        result?: unknown;
        error?: string;
        message?: string;
      };
      const pending = message.id === undefined ? undefined : this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id!);
      clearTimeout(pending.timer);
      if (message.type === 'error') {
        pending.reject(new Error(`${message.error}: ${message.message}`));
      } else {
        pending.resolve(message.result);
      }
    });
  }

  static async launch(options: {
    executable: string;
    prefs?: Record<string, Pref>;
    headless?: boolean;
  }): Promise<Firefox> {
    const profile = mkdtempSync(join(tmpdir(), 'haskp-firefox-'));
    const prefs = { ...BASE_PREFS, ...options.prefs };
    writeFileSync(
      join(profile, 'user.js'),
      Object.entries(prefs)
        .map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`)
        .join('\n'),
    );
    const port = await freePort();
    const args = [
      ...(options.headless === false ? [] : ['-headless']),
      '-no-remote',
      '-profile',
      profile,
      '--remote-debugging-port',
      String(port),
    ];
    const child = spawn(options.executable, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
    });
    let log = '';
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Firefox did not start BiDi:\n${log.slice(-2000)}`)),
        60_000,
      );
      const onData = (chunk: Buffer): void => {
        log += chunk.toString();
        const match = log.match(/WebDriver BiDi listening on (ws:\/\/\S+)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]!);
        }
      };
      child.stdout!.on('data', onData);
      child.stderr!.on('data', onData);
      child.on('exit', (code) => reject(new Error(`Firefox exited (${code}):\n${log}`)));
    });
    const socket = new WebSocket(`${url.replace(/\/$/, '')}/session`);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('BiDi WebSocket failed')), {
        once: true,
      });
    });
    const firefox = new Firefox(child, socket, profile, log);
    child.stdout!.on('data', (chunk: Buffer) => (firefox.log += chunk.toString()));
    child.stderr!.on('data', (chunk: Buffer) => (firefox.log += chunk.toString()));
    await firefox.send('session.new', { capabilities: {} });
    return firefox;
  }

  send<T = any>(method: string, params: object = {}, timeoutMs = 30_000): Promise<T> {
    const id = this.#next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method}: no answer in ${timeoutMs} ms`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Installs an unpacked extension as a temporary add-on; returns its id. */
  async install(path: string): Promise<string> {
    const result = await this.send<{ extension: string }>('webExtension.install', {
      extensionData: { type: 'path', path },
    });
    return result.extension;
  }

  /** Every browsing context (tabs, windows and their frames), flattened. */
  async contexts(): Promise<ContextInfo[]> {
    const { contexts } = await this.send<{ contexts: ContextInfo[] }>(
      'browsingContext.getTree',
      {},
    );
    const all: ContextInfo[] = [];
    const visit = (items: ContextInfo[] | null | undefined): void => {
      for (const item of items ?? []) {
        all.push(item);
        visit(item.children);
      }
    };
    visit(contexts);
    return all;
  }

  /** Top-level contexts only. */
  async tabs(): Promise<ContextInfo[]> {
    const { contexts } = await this.send<{ contexts: ContextInfo[] }>('browsingContext.getTree', {
      maxDepth: 0,
    });
    return contexts;
  }

  /** Waits for a context whose address passes `test`; returns its id. */
  async waitForContext(test: (url: string) => boolean, timeoutMs = 20_000): Promise<string> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const match = (await this.contexts()).find((item) => test(item.url));
      if (match) return match.context;
      if (Date.now() > until) {
        const urls = (await this.contexts()).map((item) => item.url).join(', ');
        throw new Error(`no browsing context matched (open: ${urls})`);
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  async navigate(context: string, url: string): Promise<void> {
    await this.send('browsingContext.navigate', { context, url, wait: 'complete' });
  }

  /**
   * Runs `fn(deep, ...args)` in the context's page and returns its result
   * (through JSON). `fn` must not use anything from outside its own body.
   */
  async call<T = unknown>(
    context: string,
    fn: (deep: Deep, ...args: any[]) => unknown,
    ...args: unknown[]
  ): Promise<T> {
    const expression = `(async () => {
      const deep = ${deepQuery.toString()};
      const result = await (${fn.toString()})(deep, ...${JSON.stringify(args)});
      return result === undefined ? '__undefined__' : JSON.stringify(result);
    })()`;
    const reply = await this.send<{
      type: string;
      result?: { type: string; value?: string };
      exceptionDetails?: { text?: string };
    }>('script.evaluate', {
      expression,
      target: { context },
      awaitPromise: true,
      resultOwnership: 'none',
    });
    if (reply.type === 'exception') {
      throw new Error(`in page: ${reply.exceptionDetails?.text ?? 'exception'}`);
    }
    const value = reply.result?.value;
    return (value === undefined || value === '__undefined__' ? undefined : JSON.parse(value)) as T;
  }

  /** The text a page shows, shadow roots included (for failure reports). */
  async text(context: string): Promise<string> {
    return this.call<string>(context, () => {
      const walk = (node: Node): string => {
        if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
        if (node.nodeName === 'STYLE' || node.nodeName === 'SCRIPT') return '';
        const inner = [...node.childNodes].map(walk).join(' ');
        const shadow = (node as Element).shadowRoot;
        return shadow ? `${walk(shadow)} ${inner}` : inner;
      };
      return walk(document.body ?? document.documentElement)
        .replace(/\s+/g, ' ')
        .trim();
    });
  }

  /** Calls `fn` until it returns something truthy (or `timeoutMs` passes). */
  async waitFor<T>(
    context: string,
    fn: (deep: Deep, ...args: any[]) => unknown,
    args: unknown[] = [],
    timeoutMs = 20_000,
    what = 'condition',
  ): Promise<T> {
    const until = Date.now() + timeoutMs;
    let last: unknown;
    for (;;) {
      try {
        last = await this.call(context, fn, ...args);
        if (last) return last as T;
      } catch (error) {
        last = error instanceof Error ? error.message : error;
      }
      if (Date.now() > until)
        throw new Error(`timed out waiting for ${what} (last: ${String(last)})`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  async close(): Promise<void> {
    await this.send('session.end', {}, 5_000).catch(() => undefined);
    this.#socket.close();
    this.#process.kill();
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    rmSync(this.#profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}
