/**
 * Login field detection in a web page (PLAN.md §4.8 "감지"): inputs in the
 * document and in open shadow roots, visibility (size, CSS, opacity, not
 * covered), search fields, one-time-code fields, and login forms built the
 * way KeePassXC-Browser pairs them (content/fields.js getAllCombinations:
 * a password field takes the text field before it as its username).
 *
 * Detection rules adapted from KeePassXC-Browser 1.10.4.1 (content/fields.js,
 * content/totp-field.js, content/observer-helper.js), GPL-3.0-or-later,
 * Copyright (C) KeePassXC Team. See NOTICE.
 *
 * Nothing here talks to the extension or sees a vault value.
 */

export interface LoginForm {
  /** Field for the username, or null (password-only step). */
  username: HTMLInputElement | null;
  /** Field the saved password goes into (the current password on change forms). */
  password: HTMLInputElement | null;
  /** Every password field of the form, in page order. */
  passwords: HTMLInputElement[];
  /** Sign-up or change-password form: the generator fills the new password fields. */
  newPassword: boolean;
  /** One-time-code field, or the boxes of a segmented code. */
  totp: HTMLInputElement[];
  form: HTMLFormElement | null;
}

export interface DetectOptions {
  /** A username field alone is a login (two-step logins, site rule or predefined list). */
  usernameOnly: boolean;
}

/** KeePassXC-Browser observer-helper inputTypes ('' = no type attribute). */
const ACCEPTED_TYPES = new Set(['text', 'email', 'password', 'tel', 'number', 'username', '']);
const MAX_INPUTS = 300;
const MAX_ELEMENTS_SCANNED = 30_000;
const MIN_FIELD_SIZE = 8;
const MIN_OPACITY = 0.7;

/** Marks our own elements so the page scan and the cover check skip them. */
export const OWN_ATTRIBUTE = 'data-haskp-ui';

const OTP_WORDS = [
  '2fa',
  '2fpin',
  'auth',
  'challenge',
  'code',
  'idvpin',
  'mfa',
  'one_time_password',
  'one-time password',
  'otc-confirmation-input',
  'otp',
  'otppw',
  'token',
  'twofa',
  'two-factor',
  'twofactor',
  'verification_pin',
  'mfacode',
  '인증',
  '보안코드',
];
const OTP_IGNORE =
  /(bank|bar|coupon|post(al)?|user|zip|promo).*code|(en|de)code(d|r)*|comment|author|error/i;
const USER_HINT =
  /user|login|log-in|e-?mail|account|ident|\buid\b|\bid\b|signin|sign-in|아이디|이메일|계정|로그인|사용자/i;
const SEARCH_HINT = /search|검색/i;

export function typeOf(input: HTMLInputElement): string {
  return (input.getAttribute('type') ?? '').toLowerCase();
}

function autocompleteOf(input: HTMLInputElement): string {
  return (input.getAttribute('autocomplete') ?? '').toLowerCase();
}

function isOwn(element: Element | null): boolean {
  return Boolean(element?.closest?.(`[${OWN_ATTRIBUTE}]`));
}

/** Every input of the page in document order, including open shadow roots. */
export function collectInputs(root: Document | ShadowRoot = document): HTMLInputElement[] {
  const found: HTMLInputElement[] = [];
  let scanned = 0;
  const walk = (node: Document | ShadowRoot | Element): void => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
      if (++scanned > MAX_ELEMENTS_SCANNED || found.length >= MAX_INPUTS) return;
      const element = current as Element;
      if (element.hasAttribute(OWN_ATTRIBUTE)) continue;
      if (element instanceof HTMLInputElement) found.push(element);
      const shadow = element.shadowRoot;
      if (shadow) walk(shadow);
    }
  };
  walk(root);
  return found;
}

function accepted(input: HTMLInputElement): boolean {
  return ACCEPTED_TYPES.has(typeOf(input)) && !input.disabled && !input.readOnly;
}

function ancestorsTransparent(element: Element): boolean {
  for (let current: Element | null = element; current;) {
    const style = getComputedStyle(current);
    if (style.opacity !== '' && Number(style.opacity) < MIN_OPACITY) return true;
    const parent: Element | null = current.parentElement;
    current = parent ?? (current.getRootNode() as ShadowRoot).host ?? null;
  }
  return false;
}

/** The topmost element at a point is the input itself (or its label / child). */
function notCovered(input: HTMLInputElement, rect: DOMRect): boolean {
  const root = input.getRootNode() as Document | ShadowRoot;
  const y = rect.top + rect.height / 2;
  for (const x of [rect.left + rect.width / 4, rect.left + rect.width / 2]) {
    if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) continue; // off screen: no verdict
    const top = root.elementFromPoint(x, y);
    if (!top || top === input || input.contains(top) || isOwn(top)) continue;
    if (top instanceof HTMLLabelElement && top.control === input) continue;
    if (input.labels && [...input.labels].some((label) => label.contains(top))) continue;
    // A host element covering the point may hold the input in its shadow root.
    if (top.shadowRoot && top.shadowRoot.contains(input)) continue;
    return false;
  }
  return true;
}

/** KeePassXC-Browser kpxcFields.isVisible, without its page-size limits. */
export function isVisible(input: HTMLInputElement): boolean {
  if (typeOf(input) === 'hidden') return false;
  const rect = input.getBoundingClientRect();
  if (rect.width < MIN_FIELD_SIZE || rect.height < MIN_FIELD_SIZE) return false;
  if (rect.right + scrollX <= 0 || rect.bottom + scrollY <= 0) return false;
  const style = getComputedStyle(input);
  if (
    style.visibility === 'hidden' ||
    style.visibility === 'collapse' ||
    style.display === 'none'
  ) {
    return false;
  }
  if (ancestorsTransparent(input)) return false;
  const check = (input as HTMLInputElement & { checkVisibility?: (o: object) => boolean })
    .checkVisibility;
  if (check && !check.call(input, { opacityProperty: true, visibilityProperty: true })) {
    return false;
  }
  return notCovered(input, rect);
}

/** KeePassXC-Browser isSearchField: attributes, the form, role="search". */
export function isSearchField(input: HTMLInputElement): boolean {
  if (typeOf(input) === 'password') return false;
  for (const attribute of input.attributes) {
    if (attribute.name === 'value') continue;
    const value = attribute.value.toLowerCase();
    if (SEARCH_HINT.test(value) && !value.includes('research')) return true;
    if (value === 'q') return true;
  }
  const form = input.form;
  if (form) {
    const action = (form.getAttribute('action') ?? '').toLowerCase();
    const id = (form.id ?? '').toLowerCase();
    if (
      (action.includes('search') && !action.includes('research')) ||
      (id.includes('search') && !id.includes('research')) ||
      (typeof form.className === 'string' && form.className.includes('search'))
    ) {
      return true;
    }
  }
  return Boolean(input.closest('[role~="search"]'));
}

/** KeePassXC-Browser kpxcTOTPIcons.isValid. */
export function isTotpField(input: HTMLInputElement): boolean {
  if (autocompleteOf(input) === 'one-time-code') return true;
  const type = typeOf(input);
  if (!['number', 'password', 'tel', 'text', ''].includes(type)) return false;
  const id = (input.id ?? '').toLowerCase();
  const name = (input.name ?? '').toLowerCase();
  const placeholder = (input.placeholder ?? '').toLowerCase();
  const includes = (word: string) =>
    id.includes(word) || name.includes(word) || placeholder.includes(word);
  if (!OTP_WORDS.some(includes)) return false;
  if (['email', 'username'].some(includes)) return false;
  if (['email', 'username'].includes(autocompleteOf(input))) return false;
  if (OTP_IGNORE.test(id) || OTP_IGNORE.test(name) || OTP_IGNORE.test(placeholder)) return false;
  if (input.maxLength > 0 && (input.maxLength < 6 || input.maxLength > 10)) return false;
  return input.inputMode !== 'email';
}

/** A text field that clearly asks for a username or email. */
export function isUsernameLike(input: HTMLInputElement): boolean {
  const autocomplete = autocompleteOf(input);
  if (autocomplete.includes('username') || autocomplete.includes('email')) return true;
  if (typeOf(input) === 'email') return true;
  return [
    input.name,
    input.id,
    input.placeholder,
    input.getAttribute('aria-label') ?? '',
    ...[...(input.labels ?? [])].map((label) => label.textContent ?? ''),
  ].some((value) => USER_HINT.test(value));
}

/** The boxes of a code split into one-character inputs (KeePassXC segmented TOTP). */
function segmentedTotp(inputs: readonly HTMLInputElement[]): HTMLInputElement[][] {
  const groups: HTMLInputElement[][] = [];
  let run: HTMLInputElement[] = [];
  const flush = () => {
    if (run.length >= 4 && run.length <= 8) groups.push(run);
    run = [];
  };
  for (const input of inputs) {
    const single = input.maxLength === 1 && typeOf(input) !== 'password';
    if (
      single &&
      (run.length === 0 ||
        run[0]!.parentElement?.parentElement === input.parentElement?.parentElement)
    ) {
      run.push(input);
    } else {
      flush();
      if (single) run.push(input);
    }
  }
  flush();
  return groups;
}

/** Login forms of the page from its visible inputs (KeePassXC-Browser getAllCombinations). */
export function detectForms(
  inputs: readonly HTMLInputElement[],
  options: DetectOptions,
): LoginForm[] {
  const visible = inputs.filter(
    (input) => accepted(input) && !isSearchField(input) && isVisible(input),
  );
  const segmented = segmentedTotp(visible);
  const inSegment = new Set(segmented.flat());
  const forms: LoginForm[] = [];
  let lastText: HTMLInputElement | null = null;

  for (const input of visible) {
    if (inSegment.has(input)) continue;
    if (typeOf(input) === 'password') {
      // A second password field of the same form: sign-up or change-password form.
      const sameForm = input.form
        ? forms.find((form) => form.form === input.form && form.passwords.length > 0)
        : undefined;
      if (sameForm) {
        sameForm.passwords.push(input);
        sameForm.newPassword = true;
        continue;
      }
      const username =
        lastText && (lastText.form === input.form || !lastText.form || !input.form)
          ? lastText
          : null;
      forms.push({
        username,
        password: input,
        passwords: [input],
        newPassword: autocompleteOf(input) === 'new-password',
        totp: [],
        form: input.form,
      });
      lastText = null;
    } else if (isTotpField(input)) {
      forms.push({
        username: null,
        password: null,
        passwords: [],
        newPassword: false,
        totp: [input],
        form: input.form,
      });
    } else {
      lastText = input;
    }
  }

  for (const boxes of segmented) {
    forms.push({
      username: null,
      password: null,
      passwords: [],
      newPassword: false,
      totp: boxes,
      form: boxes[0]!.form,
    });
  }

  // First step of a two-step login: a username field on its own.
  if (!forms.some((form) => form.password) && lastText) {
    if (options.usernameOnly || isUsernameLike(lastText)) {
      forms.unshift({
        username: lastText,
        password: null,
        passwords: [],
        newPassword: false,
        totp: [],
        form: lastText.form,
      });
    }
  }
  return forms;
}

/** Password fields the generator fills: the new one and its confirmation. */
export function newPasswordFields(form: LoginForm): HTMLInputElement[] {
  const all = form.passwords;
  if (all.length >= 3) return all.slice(1); // current, new, confirm
  const marked = all.filter((input) => autocompleteOf(input) === 'new-password');
  return marked.length > 0 ? marked : all;
}

/**
 * The new password a sign-up or change form sends: the value typed twice,
 * else the last non-empty field (KeePassXC-Browser kpxcForm.getNewPassword).
 */
export function submittedPassword(form: LoginForm): string {
  const values = form.passwords.map((input) => input.value).filter(Boolean);
  if (!form.newPassword) return form.password?.value ?? '';
  const repeated = values.find((value, index) => values.indexOf(value) !== index);
  return repeated ?? values.at(-1) ?? '';
}

// --------------------------------------------------------------- selectors

function escapeIdent(value: string): string {
  return CSS.escape(value);
}

/** A selector for an element chosen by hand (custom login fields), unique in its root. */
export function cssPath(element: Element): string {
  const root = element.getRootNode() as Document | ShadowRoot;
  if (element.id && root.querySelectorAll(`#${escapeIdent(element.id)}`).length === 1) {
    return `#${escapeIdent(element.id)}`;
  }
  const name = element.getAttribute('name');
  if (name) {
    const selector = `${element.localName}[name="${name.replaceAll('"', '\\"')}"]`;
    if (root.querySelectorAll(selector).length === 1) return selector;
  }
  const parts: string[] = [];
  for (let current: Element | null = element; current && current.parentElement;) {
    const parent: Element = current.parentElement;
    const same = [...parent.children].filter((child) => child.localName === current!.localName);
    parts.unshift(
      same.length > 1
        ? `${current.localName}:nth-of-type(${same.indexOf(current) + 1})`
        : current.localName,
    );
    current = parent;
  }
  return parts.join(' > ');
}

/** Finds a chosen field again, in the document or an open shadow root. */
export function findBySelector(selector: string): HTMLInputElement | null {
  const search = (root: Document | ShadowRoot): HTMLInputElement | null => {
    try {
      const found = root.querySelector(selector);
      if (found instanceof HTMLInputElement) return found;
    } catch {
      return null;
    }
    for (const element of root.querySelectorAll('*')) {
      if (element.shadowRoot) {
        const inner = search(element.shadowRoot);
        if (inner) return inner;
      }
    }
    return null;
  };
  return search(document);
}
