/**
 * The M10 card and identity field classifier: `itemFields`, the function
 * the extension injects into pages, run in a plain Chromium on pages of
 * fields named the way shops name them (English and Korean). Synthetic
 * pages served by route, so the origin decides the secure flag.
 *
 * Each field's kind is checked alone (the others hidden), including the
 * traps found so far: an id "ship-address" (contains "ip-address"), a
 * "Postal address" (not a postal code), "Destination" (contains "nation"),
 * hidden, disabled and login fields. The fill builds composite fields: a
 * card number over four boxes, month-name and two-digit-year menus, the
 * expiry formats, a textarea street address, a family-first Korean name,
 * birthday parts; and it refuses another origin.
 */
import { expect, test, type Page } from '@playwright/test';
import { itemFields, type ItemFieldsResult } from '../packages/extension/src/shared/page-functions';

const SECURE = 'http://localhost:9';
const INSECURE = 'http://haskp-insecure.test:9';

/** Runs the page function as the extension would (its source, alone, in the page). */
function run(
  page: Page,
  mode: 'probe' | 'fill',
  origin: string,
  values: Record<string, string> = {},
): Promise<ItemFieldsResult> {
  return page.evaluate(
    ([source, args]) =>
      (new Function(`return (${source})`)() as (...a: unknown[]) => ItemFieldsResult)(...args),
    [itemFields.toString(), [mode, origin, values]] as const,
  );
}

async function show(page: Page, origin: string, body: string): Promise<void> {
  await page.route(`${origin}/form`, (route) =>
    route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Form</title></head><body>${body}</body></html>`,
    }),
  );
  await page.goto(`${origin}/form`);
}

const ZOO = `
<form onsubmit="return false">
  <label>Full name <input name="ship-name" data-kind="name"></label>
  <input type="email" name="contact" data-kind="email">
  <input type="tel" name="contact2" data-kind="tel">
  <label>Street address <input id="ship-address" name="address1" data-kind="address-line1"></label>
  <label>Apartment, suite, etc. <input name="address2" data-kind="address-line2"></label>
  <label>Address <textarea name="address" data-kind="street-address"></textarea></label>
  <label>Postal address <input name="postal_address" data-kind="address-line1"></label>
  <label>City <input name="city" data-kind="address-level2"></label>
  <label>State / Province <input name="region" data-kind="address-level1"></label>
  <label>Postcode <input name="postcode" data-kind="postal-code"></label>
  <label>Country <select name="country" data-kind="country"><option>US</option></select></label>
  <label>Destination <input name="destination" data-kind=""></label>
  <label>Company <input name="company" data-kind="organization"></label>
  <input name="fname" aria-label="First" data-kind="given-name">
  <label>Middle initial <input name="mi" data-kind="additional-name"></label>
  <input name="lname" aria-label="Last" data-kind="family-name">
  <label>Date of birth <input type="date" name="dob" data-kind="bday"></label>
  <label>Day <input name="birth_day" data-kind="bday-day"></label>
  <label>Month <select name="birth_month" data-kind="bday-month"><option>1</option></select></label>
  <label>Year <select name="birth_year" data-kind="bday-year"><option>1990</option></select></label>
  <label>IP address <input name="server_ip" data-kind=""></label>
  <label>Website address <input name="site" data-kind=""></label>
  <label>Username <input name="username" data-kind=""></label>
  <label>Password <input type="password" name="password" data-kind=""></label>
  <input name="code" autocomplete="one-time-code" aria-label="Code" data-kind="">
  <input name="phone2" autocomplete="shipping tel-national" data-kind="tel">

  <label>Cardholder name <input name="cardholder" data-kind="cc-name"></label>
  <label>Card number <input name="card_number" data-kind="cc-number"></label>
  <select name="exp_month" aria-label="Expiry month" data-kind="cc-exp-month"><option>01</option></select>
  <select name="exp_year" aria-label="Expiry year" data-kind="cc-exp-year"><option>2031</option></select>
  <input name="expiry" placeholder="MM/YY" data-kind="cc-exp">
  <input name="card_cvc" aria-label="CVC" data-kind="cc-csc">
  <input name="cvv2" data-kind="cc-csc">
  <select name="card_type" aria-label="Card type" data-kind="cc-type"><option>Visa</option></select>
  <input name="pay" autocomplete="section-pay billing cc-exp" data-kind="cc-exp">
  <input name="hidden_number" autocomplete="cc-number" style="display:none" data-kind="">
  <label>Card number <input name="old_number" disabled data-kind=""></label>

  <label>이름 <input name="kname" data-kind="name"></label>
  <label>성 <input name="k_family" data-kind="family-name"></label>
  <label>성별 <input name="k_gender" data-kind=""></label>
  <label>휴대폰 번호 <input name="k_mobile" data-kind="tel"></label>
  <label>우편번호 <input name="k_zip" data-kind="postal-code"></label>
  <label>주소 <input name="k_addr" data-kind="address-line1"></label>
  <label>상세주소 <input name="k_addr2" data-kind="address-line2"></label>
  <label>이메일 <input name="k_mail" data-kind="email"></label>
  <label>생년월일 <input name="k_birth" data-kind="bday"></label>
  <label>카드번호 <input name="k_card" data-kind="cc-number"></label>
  <label>유효기간 (MM/YY) <input name="k_valid" data-kind="cc-exp"></label>
</form>`;

test('each field of the zoo gets its kind (the others hidden)', async ({ page }) => {
  await show(page, SECURE, ZOO);
  const source = itemFields.toString();
  const kinds = await page.evaluate((src) => {
    const probe = new Function(`return (${src})`)() as (...a: unknown[]) => ItemFieldsResult;
    const fields = [...document.querySelectorAll<HTMLElement>('[data-kind]')];
    return fields.map((target) => {
      const others = fields.filter((field) => field !== target);
      const saved = others.map((field) => field.style.display);
      others.forEach((field) => (field.style.display = 'none'));
      const tokens = probe('probe', '', {}).tokens;
      others.forEach((field, i) => (field.style.display = saved[i]!));
      const name = target.getAttribute('name');
      return { name, expected: target.dataset.kind, got: tokens.join(',') };
    });
  }, source);
  const wrong = kinds.filter((item) => item.expected !== item.got);
  expect(wrong, JSON.stringify(wrong)).toEqual([]);
  expect(kinds.length).toBeGreaterThan(45);
});

test('the probe reports the secure context and carries no values', async ({ page }) => {
  await show(page, SECURE, '<input name="card_number" value="4111111111111111">');
  const secure = await run(page, 'probe', '');
  expect(secure).toEqual({
    origin: SECURE,
    secure: true,
    tokens: ['cc-number'],
    filled: 0,
  });
  await show(page, INSECURE, '<input name="card_number">');
  expect(await run(page, 'probe', '')).toMatchObject({ origin: INSECURE, secure: false });
});

test('"이름" next to a "성" field is the given name', async ({ page }) => {
  await show(
    page,
    SECURE,
    '<label>성 <input name="surname"></label><label>이름 <input name="name"></label>',
  );
  expect((await run(page, 'probe', '')).tokens.sort()).toEqual(['family-name', 'given-name']);
});

test('a fill builds composite fields and refuses another origin', async ({ page }) => {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August']
    .concat(['September', 'October', 'November', 'December'])
    .map((name) => `<option value="${name.slice(0, 3).toLowerCase()}">${name}</option>`)
    .join('');
  const years = Array.from({ length: 9 }, (_, i) => `<option>${27 + i}</option>`).join('');
  await show(
    page,
    SECURE,
    `<form>
      <label>Card number
        <input id="n1" name="cc1" maxlength="4">
      </label>
      <input id="n2" name="cc2" maxlength="4" aria-label="Card number, digits 5 to 8">
      <input id="n3" name="cc3" maxlength="4" aria-label="Card number, digits 9 to 12">
      <input id="n4" name="cc4" maxlength="4" aria-label="Card number, digits 13 to 16">
      <select id="month" name="exp_month" aria-label="Expiry month"><option value="">-</option>${months}</select>
      <select id="year" name="exp_year" aria-label="Expiry year"><option value="">-</option>${years}</select>
      <input id="exp-slash" name="expiry" placeholder="MM/YY">
      <input id="exp-long" name="expiry2" placeholder="MM / YYYY">
      <input id="exp-short" name="expiry3" maxlength="4" placeholder="MMYY">
      <input id="exp-month-input" type="month" name="expiry4" aria-label="Expiry date">
      <label>Name <input id="name" name="name"></label>
      <label>Address <textarea id="street" name="address"></textarea></label>
      <label>Birthday day <input id="bd" name="birth_day"></label>
      <select id="bm" name="birth_month" aria-label="Birth month">${Array.from({ length: 12 }, (_, i) => `<option>${i + 1}</option>`).join('')}</select>
      <input id="by" name="birth_year" aria-label="Birth year">
    </form>`,
  );
  const values = {
    'cc-number': '4111111111111111',
    'cc-exp-month': '09',
    'cc-exp-year': '2031',
    'given-name': '길동',
    'family-name': '홍',
    'address-line1': '1 Example Street',
    'address-line2': 'Apt 2',
    bday: '1990-04-15',
  };
  // Another origin than the extension computed: nothing is touched.
  expect(await run(page, 'fill', 'http://evil.example.org', values)).toMatchObject({
    filled: 0,
    reason: 'origin',
  });
  await expect(page.locator('#n1')).toHaveValue('');

  const result = await run(page, 'fill', SECURE, values);
  const expected: Record<string, string> = {
    '#n1': '4111',
    '#n2': '1111',
    '#n3': '1111',
    '#n4': '1111',
    '#month': 'sep',
    '#year': '31',
    '#exp-slash': '09/31',
    '#exp-long': '09 / 2031',
    '#exp-short': '0931',
    '#exp-month-input': '2031-09',
    '#name': '홍길동',
    '#street': '1 Example Street\nApt 2',
    '#bd': '15',
    '#bm': '4',
    '#by': '1990',
  };
  for (const [id, value] of Object.entries(expected)) {
    await expect.soft(page.locator(id), id).toHaveValue(value);
  }
  expect(result.filled).toBe(Object.keys(expected).length);
});
