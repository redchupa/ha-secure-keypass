/**
 * Functions injected into web pages with chrome.scripting.executeScript
 * (PLAN.md §4.8, "입력 흐름"). Chrome serialises each function's source, so
 * every helper lives inside the function body: no imports, no outer names.
 *
 * - probeLoginFields: counts visible login fields; takes and returns no secrets.
 * - fillLoginFields: receives ONE entry's username and password, re-checks
 *   the frame origin first and only touches visible, editable fields (I3).
 * - readLoginFields: reads what the user typed, for "Get from this page".
 * - fillTotpField: one entry's current code into the page's one-time-code field (M4).
 */

export interface ProbeResult {
  origin: string;
  passwordFields: number;
  userFields: number;
}

export interface FillResult {
  filled: number;
  reason?: 'origin' | 'no_fields';
}

export interface ReadResult {
  origin: string;
  userName: string;
  password: string;
}

export function probeLoginFields(): ProbeResult {
  const inputs: HTMLInputElement[] = [];
  const walk = (root: Document | ShadowRoot): void => {
    root.querySelectorAll('input').forEach((input) => inputs.push(input));
    root.querySelectorAll('*').forEach((element) => {
      if (element.shadowRoot) walk(element.shadowRoot);
    });
  };
  walk(document);
  const visible = (input: HTMLInputElement): boolean => {
    if (input.type === 'hidden' || input.disabled || input.readOnly) return false;
    const rect = input.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    if (rect.right + window.scrollX <= 0 || rect.bottom + window.scrollY <= 0) return false;
    const style = getComputedStyle(input);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) < 0.1) {
      return false;
    }
    const check = (input as HTMLInputElement & { checkVisibility?: (o: object) => boolean })
      .checkVisibility;
    return !check || check.call(input, { opacityProperty: true, visibilityProperty: true });
  };
  const userTypes = new Set(['text', 'email', 'tel', 'url', '']);
  const usable = inputs.filter(visible);
  return {
    origin: location.origin,
    passwordFields: usable.filter((input) => input.type === 'password').length,
    userFields: usable.filter((input) => userTypes.has(input.type)).length,
  };
}

export function fillLoginFields(
  expectedOrigin: string,
  userName: string,
  password: string,
  mode: 'both' | 'password' | 'username' = 'both',
): FillResult {
  // The service worker chose this frame by origin; check again right before typing.
  if (location.origin !== expectedOrigin) return { filled: 0, reason: 'origin' };

  const inputs: HTMLInputElement[] = [];
  const walk = (root: Document | ShadowRoot): void => {
    root.querySelectorAll('input').forEach((input) => inputs.push(input));
    root.querySelectorAll('*').forEach((element) => {
      if (element.shadowRoot) walk(element.shadowRoot);
    });
  };
  walk(document);
  const visible = (input: HTMLInputElement): boolean => {
    if (input.type === 'hidden' || input.disabled || input.readOnly) return false;
    const rect = input.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    if (rect.right + window.scrollX <= 0 || rect.bottom + window.scrollY <= 0) return false;
    const style = getComputedStyle(input);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) < 0.1) {
      return false;
    }
    const check = (input as HTMLInputElement & { checkVisibility?: (o: object) => boolean })
      .checkVisibility;
    return !check || check.call(input, { opacityProperty: true, visibilityProperty: true });
  };
  const userTypes = new Set(['text', 'email', 'tel', 'url', '']);
  const isUser = (input: HTMLInputElement): boolean => userTypes.has(input.type);
  const userHint = /user|login|e-?mail|account|ident|\bid\b|아이디|이메일|계정/i;
  const isStrongUser = (input: HTMLInputElement): boolean =>
    isUser(input) &&
    (/username|email/.test(input.autocomplete) ||
      input.type === 'email' ||
      [input.name, input.id, input.placeholder, input.getAttribute('aria-label') ?? ''].some((v) =>
        userHint.test(v),
      ));
  const setValue = (input: HTMLInputElement, value: string): void => {
    input.focus({ preventScroll: true });
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  };

  const usable = inputs.filter(visible);
  const passwordField = usable.find((input) => input.type === 'password');
  let filled = 0;
  if (passwordField) {
    const before = usable.slice(0, usable.indexOf(passwordField)).filter(isUser);
    const sameForm = before.filter((input) => input.form === passwordField.form);
    const userField = (sameForm.length > 0 ? sameForm : before).at(-1);
    if (userField && userName && mode !== 'password') {
      setValue(userField, userName);
      filled++;
    }
    if (password && mode !== 'username') {
      setValue(passwordField, password);
      filled++;
    }
  } else {
    // First step of a two-step login: only a username field is visible.
    const userField = usable.find(isStrongUser);
    if (userField && userName && mode !== 'password') {
      setValue(userField, userName);
      filled++;
    }
  }
  return filled > 0 ? { filled } : { filled: 0, reason: 'no_fields' };
}

export function readLoginFields(): ReadResult {
  const inputs: HTMLInputElement[] = [];
  const walk = (root: Document | ShadowRoot): void => {
    root.querySelectorAll('input').forEach((input) => inputs.push(input));
    root.querySelectorAll('*').forEach((element) => {
      if (element.shadowRoot) walk(element.shadowRoot);
    });
  };
  walk(document);
  const userTypes = new Set(['text', 'email', 'tel', 'url', '']);
  const isUser = (input: HTMLInputElement): boolean =>
    userTypes.has(input.type) && input.type !== 'hidden';
  const userHint = /user|login|e-?mail|account|ident|\bid\b|아이디|이메일|계정/i;
  const isStrongUser = (input: HTMLInputElement): boolean =>
    isUser(input) &&
    (/username|email/.test(input.autocomplete) ||
      input.type === 'email' ||
      [input.name, input.id, input.placeholder].some((v) => userHint.test(v)));

  const passwordField = inputs.find((input) => input.type === 'password' && input.value !== '');
  let userName = '';
  if (passwordField) {
    const before = inputs
      .slice(0, inputs.indexOf(passwordField))
      .filter((input) => isUser(input) && input.value !== '');
    const sameForm = before.filter((input) => input.form === passwordField.form);
    userName = (sameForm.length > 0 ? sameForm : before).at(-1)?.value ?? '';
  } else {
    userName = inputs.find((input) => isStrongUser(input) && input.value !== '')?.value ?? '';
  }
  return {
    origin: location.origin,
    userName: userName.slice(0, 500),
    password: (passwordField?.value ?? '').slice(0, 4096),
  };
}

/** M4: the code of the picked entry into the page's one-time-code field(s). */
export function fillTotpField(expectedOrigin: string, code: string): FillResult {
  if (location.origin !== expectedOrigin) return { filled: 0, reason: 'origin' };
  const inputs: HTMLInputElement[] = [];
  const walk = (root: Document | ShadowRoot): void => {
    root.querySelectorAll('input').forEach((input) => inputs.push(input));
    root.querySelectorAll('*').forEach((element) => {
      if (element.shadowRoot) walk(element.shadowRoot);
    });
  };
  walk(document);
  const visible = (input: HTMLInputElement): boolean => {
    if (input.type === 'hidden' || input.disabled || input.readOnly) return false;
    const rect = input.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const style = getComputedStyle(input);
    return (
      style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) >= 0.1
    );
  };
  const setValue = (input: HTMLInputElement, value: string): void => {
    input.focus({ preventScroll: true });
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(input, value);
    else input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  };
  const words = /otp|totp|2fa|mfa|one.?time|token|code|verification|인증/i;
  const usable = inputs.filter(visible);
  const single = usable.find(
    (input) =>
      input.autocomplete === 'one-time-code' ||
      [input.name, input.id, input.placeholder].some((value) => words.test(value)),
  );
  if (single && single.maxLength !== 1) {
    setValue(single, code);
    return { filled: 1 };
  }
  const boxes = usable.filter((input) => input.maxLength === 1 && input.type !== 'password');
  if (boxes.length >= 4 && boxes.length <= 8) {
    [...code].slice(0, boxes.length).forEach((digit, index) => setValue(boxes[index]!, digit));
    return { filled: boxes.length };
  }
  return { filled: 0, reason: 'no_fields' };
}
