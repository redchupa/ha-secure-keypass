/**
 * Content script (M4, page integration, tier 2 permission only): finds login
 * forms, draws field icons, opens the login menu, reports sent forms for the
 * save banner and types the values the service worker sends.
 *
 * Trust: this script runs inside web pages. It never receives logins, only
 * counts (`cs.hello`) and, at fill time, the values of the one entry the user
 * picked in the menu, for this document (I3). The service worker decides
 * which page that is from `sender`, not from anything said here (I4).
 */
import { menuHeightEstimate, parseMenuResize } from '../shared/menu-frame';
import type {
  ContentCommand,
  ContentConfig,
  ContentRequest,
  MenuMode,
} from '../shared/page-messages';
import { chooseFields } from './chooser';
import {
  collectInputs,
  detectForms,
  findBySelector,
  submittedPassword,
  type LoginForm,
} from './fields';
import { fillLogin, fillNewPassword, fillTotp, submitForm } from './fill';
import { BannerFrame, IconLayer, MenuFrame } from './ui';

declare global {
  // The content script's own (isolated) global: guards against a second injection.
  var __haskpPage: boolean | undefined;
}

const RESCAN_DELAY_MS = 300;
const SUBMIT_DEDUPE_MS = 3000;
/**
 * A page can send its own forms (`requestSubmit()` fires a trusted submit
 * event): only forms sent shortly after the user typed or clicked count.
 */
const USER_INPUT_WINDOW_MS = 30_000;
const BUTTON_WORDS =
  /log ?in|sign ?in|submit|continue|next|save|register|sign ?up|로그인|확인|다음|계속|가입|저장/i;

async function send<T>(message: ContentRequest): Promise<T | null> {
  try {
    const reply: unknown = await chrome.runtime.sendMessage({ to: 'background', ...message });
    if (reply && typeof reply === 'object' && 'error' in reply) return null;
    return (reply as T) ?? null;
  } catch {
    // The extension was reloaded or the worker is starting: nothing to do.
    return null;
  }
}

/** The element an event really started on, through open shadow roots. */
function origin(event: Event): EventTarget | null {
  return event.composedPath()[0] ?? event.target;
}

class PageIntegration {
  #config: ContentConfig;
  #forms: LoginForm[] = [];
  readonly #icons: IconLayer;
  readonly #menu: MenuFrame;
  readonly #banner = new BannerFrame();
  #active: LoginForm | null = null;
  #lastSubmit = { key: '', time: 0 };
  #scanTimer: ReturnType<typeof setTimeout> | undefined;
  #observer: MutationObserver | null = null;
  #autoFilled = false;
  #lastUserInput = 0;
  #autoFilledTotp = false;

  constructor(config: ContentConfig) {
    this.#config = config;
    this.#icons = new IconLayer((field, mode) => void this.#activate(field, mode), {
      login: config.labels.login,
      totp: config.labels.totp,
      generator: config.labels.generator,
    });
    this.#menu = new MenuFrame(() => this.#icons.setHidden(false));
  }

  start(): void {
    this.#apply(this.#config);
    addEventListener('pointerdown', this.#onPointerDown, true);
    addEventListener('input', this.#onInput, true);
    addEventListener('click', this.#onClick, true);
    addEventListener('keydown', this.#onKeyDown, true);
    addEventListener('focusin', this.#onFocusIn, true);
    addEventListener('submit', this.#onSubmit, true);
    this.#observer = new MutationObserver(() => {
      // Icons follow their fields at once; the forms are found again shortly.
      this.#icons.reposition();
      this.#scheduleScan();
    });
    this.#observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'type', 'hidden', 'disabled'],
    });
  }

  #apply(config: ContentConfig): void {
    this.#config = config;
    this.#icons.setState(config.state);
    if (config.banner && window === window.top)
      this.#banner.show(config.banner, config.labels.banner);
    this.#scan();
  }

  async refresh(): Promise<void> {
    const config = await send<ContentConfig>({ kind: 'cs.hello', refresh: true });
    if (!config) return;
    if (!config.active) {
      this.#icons.sync([]);
      this.#menu.close();
      this.#config = config;
      return;
    }
    this.#apply(config);
  }

  // ------------------------------------------------------------- forms

  #scheduleScan(): void {
    clearTimeout(this.#scanTimer);
    this.#scanTimer = setTimeout(() => this.#scan(), RESCAN_DELAY_MS);
  }

  #customForm(): LoginForm | null {
    const custom = this.#config.customFields;
    if (!custom) return null;
    const username = custom.username ? findBySelector(custom.username) : null;
    const password = custom.password ? findBySelector(custom.password) : null;
    const totp = custom.totp ? findBySelector(custom.totp) : null;
    if (!username && !password && !totp) return null;
    return {
      username,
      password,
      passwords: password ? [password] : [],
      newPassword: false,
      totp: totp ? [totp] : [],
      form: password?.form ?? username?.form ?? null,
    };
  }

  #scan(): void {
    if (!this.#config.active) return;
    const custom = this.#customForm();
    this.#forms = custom
      ? [custom]
      : detectForms(collectInputs(), { usernameOnly: this.#config.site.usernameOnly });
    const { state, logins, totp, icons } = this.#config;
    const offerLogins = state === 'locked' || logins > 0;
    const wanted: { field: HTMLInputElement; mode: MenuMode }[] = [];
    for (const form of this.#forms) {
      if (form.newPassword) {
        const target = form.passwords.at(-1);
        if (icons.generator && target) wanted.push({ field: target, mode: 'generator' });
        continue;
      }
      if (icons.login && offerLogins) {
        if (form.username) wanted.push({ field: form.username, mode: 'login' });
        if (form.password) wanted.push({ field: form.password, mode: 'login' });
      }
      if (icons.otp && form.totp[0] && (state === 'locked' || totp > 0)) {
        wanted.push({ field: form.totp[0], mode: 'totp' });
      }
    }
    this.#icons.sync(state === 'signed_out' ? [] : wanted);
    if (this.#config.autoFill && !this.#autoFilled && this.#forms.some((f) => f.password)) {
      this.#autoFilled = true;
      this.#active = this.#forms.find((f) => f.password) ?? null;
      void send({ kind: 'cs.autofill' });
    }
    const totpForm = this.#forms.find((f) => f.totp.length > 0);
    if (this.#config.autoFillTotp && !this.#autoFilledTotp && totpForm) {
      this.#autoFilledTotp = true;
      this.#active = totpForm;
      void send({ kind: 'cs.autofill', totp: true });
    }
  }

  #formOf(field: EventTarget | null): LoginForm | null {
    if (!(field instanceof HTMLInputElement)) return null;
    return (
      this.#forms.find(
        (form) =>
          form.username === field || form.passwords.includes(field) || form.totp.includes(field),
      ) ?? null
    );
  }

  /** Like #formOf, but a field the last scan has not seen yet triggers a scan now. */
  #formOfNow(field: EventTarget | null): LoginForm | null {
    const form = this.#formOf(field);
    if (form || !(field instanceof HTMLInputElement)) return form;
    clearTimeout(this.#scanTimer);
    this.#scan();
    return this.#formOf(field);
  }

  /** The form a fill without a menu applies to (auto-fill, keyboard shortcuts). */
  #bestForm(kind: 'login' | 'totp' | 'generator'): LoginForm | null {
    const focused = this.#formOf(deepActiveElement());
    if (focused) return focused;
    if (kind === 'totp') return this.#forms.find((form) => form.totp.length > 0) ?? null;
    if (kind === 'generator') return this.#forms.find((form) => form.newPassword) ?? null;
    return this.#forms.find((form) => form.password) ?? this.#forms[0] ?? null;
  }

  // -------------------------------------------------------------- menu

  /**
   * The field icon. While the vault is locked it opens the toolbar popup,
   * which unlocks and then lists this page's logins: no menu over the form.
   * Chrome before 127 opens the popup only for extensions installed by
   * policy; then the locked menu says where the toolbar button is.
   */
  async #activate(field: HTMLInputElement, mode: MenuMode): Promise<void> {
    if (this.#config.state === 'locked') {
      const reply = await send<{ opened: boolean }>({ kind: 'cs.unlock' });
      if (reply?.opened) return;
    }
    await this.#openMenu(field, mode);
  }

  /** Clicking the username field (or ↓ in it) lists logins; a locked vault has none to list. */
  #offersMenu(): boolean {
    return this.#config.menuOnClick && this.#config.state === 'ready' && this.#config.logins > 0;
  }

  async #openMenu(field: HTMLInputElement, mode: MenuMode): Promise<void> {
    if (this.#menu.isOpen && this.#menu.field === field) return;
    if (!this.#formOf(field)) this.#scan();
    const form = this.#formOf(field);
    if (!form) return;
    this.#active = form;
    const reply = await send<{ token: string }>({ kind: 'cs.menu', mode });
    if (!reply) return;
    this.#icons.setHidden(true);
    // Opened at the size the menu will have for these counts, so that it
    // usually needs no resize once it has measured itself.
    const { state, logins, totp } = this.#config;
    const height = menuHeightEstimate(mode, state, mode === 'totp' ? totp : logins);
    this.#menu.open(field, reply.token, this.#config.labels.menu, height);
  }

  readonly #onInput = (event: Event): void => {
    if (!event.isTrusted) return;
    this.#lastUserInput = Date.now();
    // Typing by hand: the menu would only cover the next field.
    if (this.#menu.isOpen && origin(event) === this.#menu.field) this.#menu.close();
  };

  /** Focus moved on (Tab to the password field, say): the menu goes. */
  readonly #onFocusIn = (event: FocusEvent): void => {
    if (!event.isTrusted || !this.#menu.isOpen) return;
    if (origin(event) === this.#menu.field) return;
    if (this.#menu.host && event.composedPath().includes(this.#menu.host)) return;
    this.#menu.close();
  };

  readonly #onPointerDown = (event: PointerEvent): void => {
    if (event.isTrusted) this.#lastUserInput = Date.now();
    if (!event.isTrusted || !this.#menu.isOpen) return;
    const target = origin(event);
    if (target === this.#menu.field) return;
    if (this.#menu.host && event.composedPath().includes(this.#menu.host)) return;
    this.#menu.close();
  };

  readonly #onClick = (event: MouseEvent): void => {
    if (!event.isTrusted || !this.#config.active) return;
    const target = origin(event);
    const form = this.#formOfNow(target);
    if (form?.username && target === form.username && this.#offersMenu()) {
      void this.#openMenu(form.username, 'login');
      return;
    }
    // A click on a button that sends a login form.
    if (target instanceof Element) {
      const button = target.closest(
        'button, input[type=submit], input[type=button], [role=button]',
      );
      if (button) this.#maybeSubmitted(button);
    }
  };

  readonly #onKeyDown = (event: KeyboardEvent): void => {
    if (!event.isTrusted) return;
    this.#lastUserInput = Date.now();
    if (event.key === 'Escape' && this.#menu.isOpen) {
      this.#menu.close();
      return;
    }
    const form = this.#formOfNow(origin(event));
    if (!form) return;
    if (
      event.key === 'ArrowDown' &&
      form.username &&
      form.username === origin(event) &&
      this.#offersMenu()
    ) {
      void this.#openMenu(form.username, 'login');
    } else if (event.key === 'Enter') {
      this.#report(form);
    }
  };

  readonly #onSubmit = (event: Event): void => {
    const target = origin(event);
    const form = this.#forms.find((item) => item.form && item.form === target);
    if (form) this.#report(form);
  };

  /** A click on a button that sends a login form (not "show password" and the like). */
  #maybeSubmitted(button: Element): void {
    const sends =
      ((button instanceof HTMLButtonElement || button instanceof HTMLInputElement) &&
        button.type === 'submit') ||
      BUTTON_WORDS.test(
        `${button.textContent ?? ''} ${(button as HTMLInputElement).value ?? ''} ${button.getAttribute('aria-label') ?? ''}`,
      );
    if (!sends) return;
    const form = this.#forms.find((item) => {
      if (item.form) return item.form.contains(button);
      const scope = (item.password ?? item.username)?.closest('div, section, main, article');
      return Boolean(scope?.contains(button));
    });
    if (form) this.#report(form);
  }

  /** Reports what a sent login form held, for the save banner. */
  #report(form: LoginForm): void {
    if (!this.#config.watchSubmit) return;
    if (Date.now() - this.#lastUserInput > USER_INPUT_WINDOW_MS) return;
    const userName = form.username?.value.trim() ?? '';
    const password = submittedPassword(form);
    if (!userName && !password) return;
    const key = `${userName}\n${password}`;
    const now = Date.now();
    if (this.#lastSubmit.key === key && now - this.#lastSubmit.time < SUBMIT_DEDUPE_MS) return;
    this.#lastSubmit = { key, time: now };
    void send({
      kind: 'cs.submitted',
      userName: userName.slice(0, 500),
      password: password.slice(0, 4096),
    });
  }

  // ---------------------------------------------------------- commands

  async handle(command: ContentCommand): Promise<unknown> {
    switch (command.kind) {
      case 'fill': {
        if (location.origin !== command.origin) return { filled: 0, reason: 'origin' };
        const form = this.#active ?? this.#bestForm('login');
        if (!form) return { filled: 0, reason: 'no_fields' };
        const custom = this.#config.customFields;
        const stringFields = (custom?.fields ?? [])
          .map((selector) => findBySelector(selector))
          .filter((field): field is HTMLInputElement => field !== null);
        const filled = fillLogin(form, command, command.mode, stringFields);
        if (filled === 0) return { filled, reason: 'no_fields' };
        this.#menu.close();
        if (command.submit) setTimeout(() => submitForm(form), 200);
        return { filled };
      }
      case 'fill_totp': {
        if (location.origin !== command.origin) return { filled: 0, reason: 'origin' };
        const form =
          this.#active && this.#active.totp.length > 0 ? this.#active : this.#bestForm('totp');
        const filled = form ? fillTotp(form, command.code) : 0;
        if (filled === 0) return { filled, reason: 'no_fields' };
        this.#menu.close();
        return { filled };
      }
      case 'fill_password': {
        if (location.origin !== command.origin) return { filled: 0, reason: 'origin' };
        const form = this.#active?.newPassword ? this.#active : this.#bestForm('generator');
        const filled = form ? fillNewPassword(form, command.password) : 0;
        if (filled === 0) return { filled, reason: 'no_fields' };
        this.#menu.close();
        return { filled };
      }
      case 'menu_close':
        this.#menu.close();
        return { ok: true };
      case 'menu_resize': {
        const resize = parseMenuResize(command);
        return { height: resize ? this.#menu.resize(resize.token, resize.height) : null };
      }
      case 'banner_show':
        if (window === window.top) this.#banner.show(command.position, this.#config.labels.banner);
        return { ok: true };
      case 'banner_close':
        this.#banner.close();
        return { ok: true };
      case 'refresh':
        await this.refresh();
        return { ok: true };
      case 'redetect':
        this.#scan();
        return { forms: this.#forms.length };
      case 'choose_fields': {
        const result = await chooseFields(this.#config.labels.chooser);
        if (result === undefined) return { ok: false };
        await send({ kind: 'cs.custom_fields', fields: result });
        await this.refresh();
        return { ok: true };
      }
      case 'open_menu': {
        const field = deepActiveElement();
        const form =
          this.#formOf(field) ?? this.#bestForm(command.mode === 'totp' ? 'totp' : command.mode);
        const target =
          field instanceof HTMLInputElement && this.#formOf(field)
            ? field
            : command.mode === 'totp'
              ? form?.totp[0]
              : command.mode === 'generator'
                ? form?.passwords.at(-1)
                : (form?.username ?? form?.password);
        if (!target) return { ok: false };
        await this.#openMenu(target, command.mode);
        return { ok: true };
      }
    }
  }
}

/** The focused element, through open shadow roots. */
function deepActiveElement(): Element | null {
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

async function start(): Promise<void> {
  let page: PageIntegration | null = null;
  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    // Only this extension's service worker talks to its content script.
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    const command = message as ContentCommand | null;
    if (!command || typeof command !== 'object' || typeof command.kind !== 'string') return false;
    if (!page) {
      if (command.kind !== 'refresh') return false;
      void boot().then(() => sendResponse({ ok: true }));
      return true;
    }
    page.handle(command).then(
      (reply) => sendResponse(reply ?? null),
      () => sendResponse({ error: 'generic' }),
    );
    return true;
  });

  const boot = async (): Promise<void> => {
    const config = await send<ContentConfig>({ kind: 'cs.hello' });
    if (!config?.active || page) return;
    page = new PageIntegration(config);
    page.start();
  };
  await boot();
}

if (!globalThis.__haskpPage) {
  globalThis.__haskpPage = true;
  void start();
}
