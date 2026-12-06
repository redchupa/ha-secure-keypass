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
 * - itemFields: card and identity fields (M10). "probe" names the kinds of
 *   field a frame shows, with no values; "fill" receives only the values of
 *   the kinds that frame asked for, re-checks the frame origin first and
 *   only touches visible, editable fields (I3).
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

/** What `itemFields` reports for one frame (M10). */
export interface ItemFieldsResult {
  origin: string;
  /** The frame is a secure context (HTTPS or localhost, and so are its parents). */
  secure: boolean;
  /**
   * Autocomplete tokens (WHATWG autofill detail tokens) of the visible
   * fields a card or identity can fill, composites included (`cc-exp`,
   * `name`, `street-address`, `bday-day`, …). Probe only.
   */
  tokens: string[];
  /** Fields filled (fill only). */
  filled: number;
  reason?: 'origin' | 'no_fields';
}

/**
 * M10 card and identity fields. A field's kind comes from its
 * `autocomplete` attribute, else from its name, id, label, placeholder and
 * accessible name (English and Korean words). "probe" returns the kinds
 * only; "fill" gets `values` keyed by stored token (`cc-exp-month`,
 * `given-name`, …) and builds composite fields from them.
 */
export function itemFields(
  mode: 'probe' | 'fill',
  expectedOrigin: string,
  values: Record<string, string>,
): ItemFieldsResult {
  const base = { origin: location.origin, secure: window.isSecureContext, tokens: [] as string[] };
  if (mode === 'fill' && location.origin !== expectedOrigin) {
    return { ...base, filled: 0, reason: 'origin' };
  }
  type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  const fields: Field[] = [];
  const walk = (root: Document | ShadowRoot): void => {
    root.querySelectorAll('input, select, textarea').forEach((element) => {
      fields.push(element as Field);
    });
    root.querySelectorAll('*').forEach((element) => {
      if (element.shadowRoot) walk(element.shadowRoot);
    });
  };
  walk(document);
  const skipTypes = new Set([
    'hidden',
    'submit',
    'button',
    'reset',
    'image',
    'file',
    'checkbox',
    'radio',
    'range',
    'color',
  ]);
  const visible = (field: Field): boolean => {
    if (field.disabled) return false;
    if (field instanceof HTMLInputElement && (skipTypes.has(field.type) || field.readOnly)) {
      return false;
    }
    if (field instanceof HTMLTextAreaElement && field.readOnly) return false;
    const rect = field.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    if (rect.right + window.scrollX <= 0 || rect.bottom + window.scrollY <= 0) return false;
    const style = getComputedStyle(field);
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) < 0.1) {
      return false;
    }
    const check = (field as Field & { checkVisibility?: (o: object) => boolean }).checkVisibility;
    return !check || check.call(field, { opacityProperty: true, visibilityProperty: true });
  };

  const known = new Set([
    'cc-name',
    'cc-given-name',
    'cc-family-name',
    'cc-number',
    'cc-exp',
    'cc-exp-month',
    'cc-exp-year',
    'cc-csc',
    'cc-type',
    'honorific-prefix',
    'name',
    'given-name',
    'additional-name',
    'family-name',
    'organization',
    'email',
    'tel',
    'street-address',
    'address-line1',
    'address-line2',
    'address-line3',
    'address-level1',
    'address-level2',
    'postal-code',
    'country',
    'country-name',
    'bday',
    'bday-day',
    'bday-month',
    'bday-year',
  ]);
  // Tokens that mark a field as something else (a login, a code): never an item field.
  const other = new Set([
    'username',
    'current-password',
    'new-password',
    'one-time-code',
    'webauthn',
    'url',
    'photo',
    'sex',
    'language',
    'transaction-amount',
    'transaction-currency',
  ]);
  const describe = (field: Field): string => {
    const parts = [
      field.getAttribute('name') ?? '',
      field.id,
      field.getAttribute('placeholder') ?? '',
      field.getAttribute('aria-label') ?? '',
      field.getAttribute('title') ?? '',
    ];
    if ('labels' in field && field.labels) {
      field.labels.forEach((label) => parts.push(label.textContent ?? ''));
    }
    for (const id of (field.getAttribute('aria-labelledby') ?? '').split(/\s+/)) {
      if (id) parts.push(document.getElementById(id)?.textContent ?? '');
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim().toLowerCase();
  };
  // Whole words, where `_`, `-`, digits and spaces all separate words (`card_cvc`, `exp_mm`).
  const word = (pattern: string): RegExp => new RegExp(`(?<![a-z])(?:${pattern})(?![a-z])`);
  const month = /month|월/;
  const year = /year|년|연도/;
  const expiry =
    /exp(iry|iration|ires?)?(?![a-z])|exp.?(month|year|date|mm|yy)|valid.?(thru|through|until)|유효|만료/;
  const kindOf = (field: Field): string | null => {
    const auto = (field.getAttribute('autocomplete') ?? '').toLowerCase().trim().split(/\s+/);
    for (let i = auto.length - 1; i >= 0; i--) {
      const token = auto[i] === 'tel-national' ? 'tel' : auto[i]!;
      if (known.has(token)) return token;
      if (other.has(token)) return null;
    }
    const type = field instanceof HTMLInputElement ? field.type : '';
    const text = describe(field);
    if (!text && type !== 'email' && type !== 'tel') return null;
    const isMonth = month.test(text) || word('mm').test(text);
    const isYear = year.test(text) || word('yy|yyyy').test(text);
    // Cards first: their labels also say "name", "number", "date" or "credit card".
    if (
      /(card|cc).?holder|name.?on.?(the.?)?card|holder.?name|cc.?name|카드.?(소유자|명의)|명의자/.test(
        text,
      )
    ) {
      return 'cc-name';
    }
    if (
      word('cvc2?|cvv2?|cvn|csc').test(text) ||
      /security.?code|card.?verification|card.?code|보안.?코드/.test(text)
    ) {
      return 'cc-csc';
    }
    const cardDate = expiry.test(text) || /(card|cc).?(month|year)/.test(text);
    // A month input holds month and year together, whatever its name says.
    if (cardDate && type === 'month') return 'cc-exp';
    if (cardDate && isMonth && !isYear) return 'cc-exp-month';
    if (cardDate && isYear && !isMonth) return 'cc-exp-year';
    if (cardDate || /mm\s*\/\s*yy/.test(text)) return 'cc-exp';
    if (/card.?(type|brand)|cc.?type|카드.?종류/.test(text)) return 'cc-type';
    if (
      /card.?(num|no(?![a-z])|#)|cc.?num|cardnum|ccnum|credit.?card|debit.?card|카드.?번호/.test(
        text,
      )
    ) {
      return 'cc-number';
    }
    if (type === 'password') return null;
    // Identities.
    if (/birth|생년월일|생일/.test(text) || word('dob').test(text)) {
      if (type === 'date') return 'bday';
      const parts = text.replace(/birthday|생년월일/g, 'birth');
      if (month.test(parts) || word('mm').test(parts)) return 'bday-month';
      if (year.test(parts) || word('yy|yyyy').test(parts)) return 'bday-year';
      if (word('day|dd').test(parts) || /일/.test(parts)) return 'bday-day';
      return 'bday';
    }
    if (type === 'email' || /e-?mail|이메일|메일.?주소/.test(text)) return 'email';
    if (
      type === 'tel' ||
      /phone|mobile|휴대(폰|전화)|전화.?번호|연락처/.test(text) ||
      word('tel').test(text)
    ) {
      return 'tel';
    }
    if (word('zip|postcode|plz').test(text) || /zip.?code|post(al)?.?code|우편.?번호/.test(text))
      return 'postal-code';
    if (/company|organi[sz]ation|business.?name|회사|소속/.test(text)) return 'organization';
    if (/address.?(line)?.?3|addr.?3/.test(text)) return 'address-line3';
    if (
      /address.?(line)?.?2|addr.?2|apartment|suite|상세.?주소|나머지.?주소/.test(text) ||
      word('apt').test(text)
    ) {
      return 'address-line2';
    }
    if (
      (/address.?(line)?.?1|addr.?1|street|도로명|주소/.test(text) || word('address').test(text)) &&
      !word('(ip|web).?address|website').test(text)
    ) {
      return field instanceof HTMLTextAreaElement ? 'street-address' : 'address-line1';
    }
    if (word('city|town|locality|suburb').test(text) || /시.?군.?구|도시/.test(text))
      return 'address-level2';
    if (word('country|nation').test(text) || /국가|나라/.test(text)) return 'country';
    if (word('state|province|region|county|prefecture').test(text) || /시.?도/.test(text)) {
      return 'address-level1';
    }
    if (/middle.?(name|initial)/.test(text) || word('mname').test(text)) return 'additional-name';
    if (/first.?name|given.?name|forename/.test(text) || word('fname').test(text))
      return 'given-name';
    // "성" as a word of its own (not 성명 "full name" or 성별 "gender").
    if (
      /last.?name|family.?name|surname|성씨|(?<![가-힣])성(?![가-힣])/.test(text) ||
      word('lname').test(text)
    ) {
      return 'family-name';
    }
    if (/user|login|account|nick|아이디/.test(text)) return null;
    if (/full.?name|your.?name|성명|이름|氏名|姓名|お名前/.test(text) || word('name').test(text))
      return 'name';
    return null;
  };

  const found: { field: Field; kind: string }[] = [];
  for (const field of fields) {
    if (!visible(field)) continue;
    const kind = kindOf(field);
    if (kind) found.push({ field, kind });
  }
  // "이름" next to a separate "성" field is the given name, not the full name.
  if (
    found.some((item) => item.kind === 'family-name') &&
    !found.some((item) => item.kind === 'given-name')
  ) {
    for (const item of found) {
      if (
        item.kind === 'name' &&
        !(item.field.getAttribute('autocomplete') ?? '').includes('name')
      ) {
        item.kind = 'given-name';
      }
    }
  }
  if (mode === 'probe') {
    return { ...base, tokens: [...new Set(found.map((item) => item.kind))], filled: 0 };
  }

  const v = (token: string): string => values[token] ?? '';
  const cjk = /[ᄀ-ᇿ぀-ヿ㄰-㆏㐀-鿿가-힯]/;
  const fullName = (): string => {
    const parts = [v('given-name'), v('additional-name'), v('family-name')].map((part) =>
      part.trim(),
    );
    if (parts.some((part) => cjk.test(part))) return [parts[2], parts[0], parts[1]].join('');
    return parts.filter(Boolean).join(' ');
  };
  const splitName = (name: string): [string, string] => {
    const text = name.trim();
    const at = text.lastIndexOf(' ');
    return at < 0 ? [text, ''] : [text.slice(0, at), text.slice(at + 1)];
  };
  const months = [
    'jan',
    'feb',
    'mar',
    'apr',
    'may',
    'jun',
    'jul',
    'aug',
    'sep',
    'oct',
    'nov',
    'dec',
  ];
  const numberOf = (text: string): number => {
    const match = /\d+/.exec(text);
    return match ? Number(match[0]) : NaN;
  };
  /** The option that stands for `wanted`: same value or text, else the same number, else a month name. */
  const pickOption = (
    select: HTMLSelectElement,
    wanted: string,
    kind: 'text' | 'number' | 'month',
  ): string | null => {
    const options = [...select.options].filter((option) => !option.disabled);
    const lower = wanted.trim().toLowerCase();
    if (!lower) return null;
    const exact = options.find(
      (option) =>
        option.value.toLowerCase() === lower || option.text.trim().toLowerCase() === lower,
    );
    if (exact) return exact.value;
    if (kind === 'number' || kind === 'month') {
      const n = Number(lower);
      const byNumber = options.find(
        (option) => numberOf(option.value) === n || numberOf(option.text) === n,
      );
      if (byNumber && Number.isFinite(n)) return byNumber.value;
      // Two-digit years ("31" for 2031).
      if (lower.length === 4) {
        const short = Number(lower.slice(2));
        const byShort = options.find(
          (option) => option.value === lower.slice(2) || numberOf(option.text) === short,
        );
        if (byShort) return byShort.value;
      }
    }
    if (kind === 'month') {
      const name = months[Number(lower) - 1];
      const byName =
        name && options.find((option) => option.text.trim().toLowerCase().startsWith(name));
      if (byName) return byName.value;
    }
    if (kind === 'text') {
      const partial = options.find(
        (option) => option.value && option.text.trim().toLowerCase().includes(lower),
      );
      if (partial) return partial.value;
    }
    return null;
  };
  const year2 = (year: string): string => year.slice(-2);
  const placeholderOf = (field: Field): string =>
    (field.getAttribute('placeholder') ?? '').toLowerCase();
  const expiryText = (field: Field): string => {
    const month = v('cc-exp-month');
    const year = v('cc-exp-year');
    if (!month || !year) return '';
    if (field instanceof HTMLInputElement && field.type === 'month') return `${year}-${month}`;
    const hint = placeholderOf(field);
    const max = 'maxLength' in field ? field.maxLength : -1;
    if (/yyyy/.test(hint) || max >= 7)
      return /\s\/\s/.test(hint) ? `${month} / ${year}` : `${month}/${year}`;
    if (max === 4 || /^mmyy$/.test(hint)) return `${month}${year2(year)}`;
    return /\s\/\s/.test(hint) ? `${month} / ${year2(year)}` : `${month}/${year2(year)}`;
  };
  const birth = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v('bday'));
  const valueFor = (field: Field, kind: string): string => {
    switch (kind) {
      case 'cc-exp':
        return expiryText(field);
      case 'cc-exp-year': {
        const year = v('cc-exp-year');
        const max = 'maxLength' in field ? field.maxLength : -1;
        return max === 2 || /^yy$/.test(placeholderOf(field)) ? year2(year) : year;
      }
      case 'cc-given-name':
        return splitName(v('cc-name'))[0];
      case 'cc-family-name':
        return splitName(v('cc-name'))[1];
      case 'name':
        return fullName();
      case 'street-address':
        return [v('address-line1'), v('address-line2'), v('address-line3')]
          .filter(Boolean)
          .join(field instanceof HTMLTextAreaElement ? '\n' : ', ');
      case 'country-name':
        return v('country');
      case 'bday':
        return v('bday');
      case 'bday-year':
        return birth ? birth[1]! : '';
      case 'bday-month':
        return birth ? birth[2]! : '';
      case 'bday-day':
        return birth ? birth[3]! : '';
      default:
        return v(kind);
    }
  };
  /** Sets the value as typing would; false when the field does not take it (a format it rejects). */
  const setValue = (field: Field, value: string): boolean => {
    if (field instanceof HTMLSelectElement) {
      if (field.value === value) return true;
      field.value = value;
    } else {
      field.focus({ preventScroll: true });
      const proto =
        field instanceof HTMLTextAreaElement
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(field, value);
      else field.value = value;
    }
    if (field.value !== value) return false;
    field.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    field.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    return true;
  };

  // A card number split over several boxes gets one piece each.
  const numberBoxes = found.filter((item) => item.kind === 'cc-number');
  const digits = v('cc-number');
  const pieces = new Map<Field, string>();
  if (numberBoxes.length > 1 && digits) {
    let at = 0;
    for (const { field } of numberBoxes) {
      const size = 'maxLength' in field && field.maxLength > 0 ? field.maxLength : 4;
      pieces.set(field, digits.slice(at, at + size));
      at += size;
    }
  }

  let filled = 0;
  for (const { field, kind } of found) {
    let value = pieces.get(field) ?? valueFor(field, kind);
    if (!value) continue;
    if (field instanceof HTMLSelectElement) {
      const how =
        kind === 'cc-exp-month' || kind === 'bday-month'
          ? 'month'
          : /year|day/.test(kind)
            ? 'number'
            : 'text';
      const brand =
        kind === 'cc-type' ? value.toLowerCase().replace('american express', 'amex') : value;
      const option =
        pickOption(field, brand, how) ??
        (kind === 'cc-type' && brand === 'mastercard' ? pickOption(field, 'master', 'text') : null);
      if (option === null) continue;
      value = option;
    }
    if (setValue(field, value)) filled++;
  }
  return filled > 0 ? { ...base, filled } : { ...base, filled: 0, reason: 'no_fields' };
}
