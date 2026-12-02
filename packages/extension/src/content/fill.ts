/**
 * Typing values into page fields. Only values the service worker sent for
 * this document, right after it checked the page (I3, I4); the caller checks
 * `location.origin` against the expected origin first.
 */
import type { FillMode } from '../shared/page-messages';
import { isVisible, newPasswordFields, type LoginForm } from './fields';

/** Sets a value the way frameworks notice (native setter, then input/change). */
export function setValue(input: HTMLInputElement, value: string): void {
  input.focus({ preventScroll: true });
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
}

const usable = (input: HTMLInputElement | null): input is HTMLInputElement =>
  input !== null && input.isConnected && !input.disabled && !input.readOnly && isVisible(input);

/** Fills a login form; returns the number of fields written. */
export function fillLogin(
  form: LoginForm,
  values: { userName: string; password: string; stringFields: string[] },
  mode: FillMode,
  stringFields: HTMLInputElement[] = [],
): number {
  let filled = 0;
  if (mode !== 'password' && values.userName && usable(form.username)) {
    setValue(form.username, values.userName);
    filled++;
  }
  if (mode !== 'username' && values.password && usable(form.password)) {
    setValue(form.password, values.password);
    filled++;
  }
  stringFields.forEach((field, index) => {
    const value = values.stringFields[index];
    if (value !== undefined && usable(field)) {
      setValue(field, value);
      filled++;
    }
  });
  return filled;
}

/** Fills a one-time code, one character per box for split codes. */
export function fillTotp(form: LoginForm, code: string): number {
  const boxes = form.totp.filter((input) => input.isConnected && !input.disabled);
  if (boxes.length === 0) return 0;
  if (boxes.length === 1) {
    setValue(boxes[0]!, code);
    return 1;
  }
  [...code].slice(0, boxes.length).forEach((digit, index) => setValue(boxes[index]!, digit));
  return boxes.length;
}

/** Puts a generated password into the new-password field(s) of a form. */
export function fillNewPassword(form: LoginForm, password: string): number {
  const targets = newPasswordFields(form).filter((input) => usable(input));
  targets.forEach((input) => setValue(input, password));
  return targets.length;
}

const SUBMIT_WORDS = /log ?in|sign ?in|submit|continue|next|로그인|확인|다음|계속/i;

/** The button that sends the form (KeePassXC-Browser kpxcForm.getFormSubmitButton). */
export function submitButton(form: LoginForm): HTMLElement | null {
  const field = form.password ?? form.username ?? form.totp[0] ?? null;
  const scope: ParentNode | null = form.form ?? field?.closest('div, section, main') ?? null;
  if (!scope) return null;
  const buttons = [
    ...scope.querySelectorAll<HTMLElement>(
      'button[type=submit], input[type=submit], button:not([type]), [role=button], input[type=button]',
    ),
  ];
  return (
    buttons.find((button) => button.matches('[type=submit]')) ??
    buttons.find((button) =>
      SUBMIT_WORDS.test(
        `${button.textContent ?? ''} ${(button as HTMLInputElement).value ?? ''} ${button.getAttribute('aria-label') ?? ''}`,
      ),
    ) ??
    null
  );
}

/** Auto-submit after filling (only when the user turned it on, I10). */
export function submitForm(form: LoginForm): boolean {
  const button = submitButton(form);
  if (button) {
    button.click();
    return true;
  }
  if (form.form) {
    form.form.requestSubmit();
    return true;
  }
  return false;
}
