/**
 * M10 item types: the `HASKP_TYPE` key, card helpers, Wi-Fi codes, the values
 * a page gets, typed items kept out of page logins, and typed imports.
 */
import { zipSync } from 'fflate';
import * as kdbxweb from 'kdbxweb';
import { describe, expect, it } from 'vitest';
import { importBitwarden, importOnePux, importProtonPass } from '../src/io';
import { qrMatrixText } from '../src/totp/qr';
import {
  baseTokens,
  cardBrand,
  cardExpiryEnd,
  cardLast4,
  createFullEntry,
  createVault,
  entryHistory,
  entrySubtitle,
  entryType,
  findAnyEntry,
  findSameLogin,
  formatCardNumber,
  fullName,
  isItemType,
  itemFillValues,
  loginCandidates,
  loginDetail,
  loginsForPage,
  luhnValid,
  makeCredentials,
  normalizeMonth,
  normalizeYear,
  openVault,
  parseExpiry,
  readEntry,
  readHistoryItem,
  saveEntry,
  saveVault,
  searchLogins,
  setEntryType,
  summarizeEntries,
  tokenType,
  TYPE_ICONS,
  TYPE_KEY,
  typedAttributeNames,
  typedFieldValue,
  typeFields,
  typeFromStored,
  usesStandardField,
  wifiQrText,
  withCardExpiry,
  type EntryEdit,
  type Kdbx,
} from '../src/vault';
import { FAST_KDF, TEST_PASSWORD } from './helpers';

const blank: EntryEdit = {
  title: '',
  userName: '',
  password: '',
  url: '',
  notes: '',
  tags: [],
  expires: false,
  expiryTime: null,
  icon: 0,
  customIconId: null,
  fgColor: '',
  bgColor: '',
  attributes: [],
};

function vault(): Kdbx {
  return createVault({ name: 'Types', password: TEST_PASSWORD, kdf: FAST_KDF });
}

async function reopen(db: Kdbx): Promise<Kdbx> {
  return openVault(await saveVault(db), makeCredentials(TEST_PASSWORD));
}

const attr = (name: string, value: string, isProtected = false) => ({
  name,
  value,
  protected: isProtected,
});

async function addCard(db: Kdbx, extra: Partial<EntryEdit> = {}): Promise<string> {
  return createFullEntry(db, null, {
    ...blank,
    title: 'Everyday card',
    type: 'card',
    icon: TYPE_ICONS.card,
    attributes: [
      attr('card_cardholderName', 'Test User'),
      attr('card_number', '4111 1111 1111 1111', true),
      attr('card_expMonth', '9'),
      attr('card_expYear', '27'),
      attr('card_code', '123', true),
    ],
    ...extra,
  });
}

async function addIdentity(db: Kdbx): Promise<string> {
  return createFullEntry(db, null, {
    ...blank,
    title: 'Me',
    type: 'identity',
    attributes: [
      attr('identity_firstName', 'Jane'),
      attr('identity_lastName', 'Doe'),
      attr('identity_email', 'user@example.com'),
      attr('identity_address1', '1 Example Street'),
      attr('identity_postalCode', '12345'),
      attr('identity_ssn', '000-00-0000', true),
    ],
  });
}

describe('the type key', () => {
  it('knows the five types and treats unknown stored values as logins', () => {
    expect(['login', 'card', 'identity', 'note', 'wifi'].every(isItemType)).toBe(true);
    expect(isItemType('passport')).toBe(false);
    expect(typeFromStored(undefined)).toBe('login');
    expect(typeFromStored('passport')).toBe('login');
    expect(typeFromStored('wifi')).toBe('wifi');
  });

  it('stores HASKP_TYPE in entry custom data; a login has none; it survives the file', async () => {
    const db = vault();
    const id = await addCard(db);
    const entry = findAnyEntry(db, id)!;
    expect(entry.customData?.get(TYPE_KEY)?.value).toBe('card');
    expect(entryType(entry)).toBe('card');
    expect(setEntryType(entry, 'card')).toBe(false);
    expect(setEntryType(entry, 'login')).toBe(true);
    expect(entry.customData?.has(TYPE_KEY)).toBe(false);
    expect(setEntryType(entry, 'login')).toBe(false);
    setEntryType(entry, 'identity');

    const again = await reopen(db);
    expect(readEntry(again, id)!.type).toBe('identity');
    expect(readEntry(again, id)!.attributes.find((a) => a.name === 'card_number')).toEqual(
      attr('card_number', '4111 1111 1111 1111', true),
    );
  });

  it('keeps the previous type in history and an unknown later type on other edits', async () => {
    const db = vault();
    const id = await addCard(db);
    await saveEntry(db, id, { type: 'note' });
    expect(readEntry(db, id)!.type).toBe('note');
    const [item] = entryHistory(db, id);
    expect(readHistoryItem(db, id, item!.index)!.type).toBe('card');

    const entry = findAnyEntry(db, id)!;
    entry.customData!.set(TYPE_KEY, { value: 'passport' });
    const read = readEntry(db, id)!;
    expect(read.type).toBe('login');
    await saveEntry(db, id, { ...read, title: 'Renamed' });
    expect(findAnyEntry(db, id)!.customData!.get(TYPE_KEY)!.value).toBe('passport');
  });

  it('lists the type and a subtitle in the panel summaries', async () => {
    const db = vault();
    await addCard(db);
    await addIdentity(db);
    const note = await createFullEntry(db, null, { ...blank, title: 'Safe', type: 'note' });
    const wifi = await createFullEntry(db, null, {
      ...blank,
      title: 'Home',
      type: 'wifi',
      userName: 'example-net',
      password: 'wifi-secret',
    });
    const rows = summarizeEntries(db);
    expect(rows.map((row) => [row.title, row.type, row.subtitle])).toEqual([
      ['Everyday card', 'card', 'Visa •••• 1111'],
      ['Me', 'identity', 'Jane Doe'],
      ['Safe', 'note', ''],
      ['Home', 'wifi', 'example-net'],
    ]);
    expect(entrySubtitle(findAnyEntry(db, note)!)).toBe('');
    expect(entrySubtitle(findAnyEntry(db, wifi)!)).toBe('example-net');
  });

  it('describes each type: fields, standard fields it uses, attributes its form owns', () => {
    expect(typeFields('login')).toEqual([]);
    expect(typeFields('card').map((f) => f.name)).toContain('card_number');
    expect(typeFields('card').find((f) => f.name === 'card_code')).toMatchObject({
      kind: 'concealed',
      protect: true,
      fill: 'cc-csc',
    });
    expect(usesStandardField('wifi', 'Password')).toBe(true);
    expect(usesStandardField('card', 'Password')).toBe(false);
    expect(typedAttributeNames('wifi')).toEqual(new Set(['wifi_security', 'wifi_hidden']));
    expect(typedAttributeNames('identity').has('identity_ssn')).toBe(true);
  });
});

describe('cards', () => {
  it('checks numbers with Luhn and names the network', () => {
    expect(luhnValid('4111 1111 1111 1111')).toBe(true);
    expect(luhnValid('4111 1111 1111 1112')).toBe(false);
    expect(luhnValid('1234')).toBe(false);
    const brands: [string, string][] = [
      ['4111111111111111', 'Visa'],
      ['5555555555554444', 'Mastercard'],
      ['2223003122003222', 'Mastercard'],
      ['378282246310005', 'Amex'],
      ['6011111111111117', 'Discover'],
      ['30569309025904', 'Diners Club'],
      ['3530111333300000', 'JCB'],
      ['6759649826438453', 'Maestro'],
      ['6200000000000005', 'UnionPay'],
    ];
    for (const [number, brand] of brands) {
      expect(cardBrand(number), number).toBe(brand);
      expect(luhnValid(number), number).toBe(true);
    }
    expect(cardBrand('9999 0000')).toBeNull();
    expect(cardBrand('')).toBeNull();
  });

  it('formats and shortens numbers for display', () => {
    expect(formatCardNumber('4111111111111111')).toBe('4111 1111 1111 1111');
    expect(formatCardNumber('378282246310005')).toBe('3782 822463 10005');
    expect(formatCardNumber('30569309025904')).toBe('3056 930902 5904');
    expect(formatCardNumber('not a number')).toBe('not a number');
    expect(cardLast4('4111-1111-1111-1111')).toBe('1111');
    expect(cardLast4('123')).toBe('');
  });

  it('reads and normalises expiry dates', () => {
    expect(normalizeMonth('9')).toBe('09');
    expect(normalizeMonth('13')).toBe('13');
    expect(normalizeYear('27')).toBe('2027');
    expect(normalizeYear('2031')).toBe('2031');
    expect(parseExpiry('09/27')).toEqual({ month: '09', year: '2027' });
    expect(parseExpiry('9/2027')).toEqual({ month: '09', year: '2027' });
    expect(parseExpiry('2027-09')).toEqual({ month: '09', year: '2027' });
    expect(parseExpiry('0927')).toEqual({ month: '09', year: '2027' });
    expect(parseExpiry('13/27')).toBeNull();
    expect(parseExpiry('soon')).toBeNull();
  });

  it('makes the card expiry the entry expiry: the last second of the month, local time', () => {
    const end = cardExpiryEnd('02', '2028')!;
    expect(new Date(end)).toEqual(new Date(2028, 1, 29, 23, 59, 59));
    expect(cardExpiryEnd('', '2028')).toBeNull();
    expect(cardExpiryEnd('12', '1999')).toBeNull();
    const edit = withCardExpiry({
      ...blank,
      attributes: [attr('card_expMonth', '12'), attr('card_expYear', '30')],
    });
    expect(edit.expires).toBe(true);
    expect(new Date(edit.expiryTime!)).toEqual(new Date(2030, 11, 31, 23, 59, 59));
    const untouched = { ...blank, attributes: [attr('card_expMonth', 'x')] };
    expect(withCardExpiry(untouched)).toBe(untouched);
  });
});

describe('names, Wi-Fi codes and page tokens', () => {
  it('puts Korean, Japanese and Chinese family names first without spaces', () => {
    expect(fullName('Jane', 'Q', 'Doe')).toBe('Jane Q Doe');
    expect(fullName('Jane', '', 'Doe')).toBe('Jane Doe');
    expect(fullName('길동', '', '홍')).toBe('홍길동');
    expect(fullName('太郎', '', '山田')).toBe('山田太郎');
  });

  it('writes WIFI: codes with escaping, WEP, open and hidden networks', () => {
    expect(wifiQrText('My;Net', 'p:a"ss\\', 'WPA2', false)).toBe(
      'WIFI:T:WPA;S:My\\;Net;P:p\\:a\\"ss\\\\;;',
    );
    expect(wifiQrText('Old', 'abcde', 'WEP', true)).toBe('WIFI:T:WEP;S:Old;P:abcde;H:true;;');
    expect(wifiQrText('Cafe', '', 'None', false)).toBe('WIFI:T:nopass;S:Cafe;;');
    expect(wifiQrText('Cafe', 'pw', 'None', false)).toBe('WIFI:T:nopass;S:Cafe;;');
    expect(wifiQrText('Home', 'pw', 'WPA3', false)).toBe('WIFI:T:WPA;S:Home;P:pw;;');
  });

  it('draws QR codes for non-ASCII text as UTF-8', () => {
    const matrix = qrMatrixText(wifiQrText('우리집 와이파이', '비밀번호', 'WPA2', false));
    expect(matrix.size).toBeGreaterThanOrEqual(21);
    expect(matrix.isDark(0, 0)).toBe(true); // finder pattern corner
  });

  it('asks for the parts of composite page fields', () => {
    expect(
      baseTokens(['cc-exp', 'name', 'street-address', 'country-name', 'bday-year']).sort(),
    ).toEqual([
      'additional-name',
      'address-line1',
      'address-line2',
      'address-line3',
      'bday',
      'cc-exp-month',
      'cc-exp-year',
      'country',
      'family-name',
      'given-name',
    ]);
    expect(baseTokens(['cc-number', 'username', 'nonsense'])).toEqual(['cc-number']);
    expect(tokenType('cc-csc')).toBe('card');
    expect(tokenType('postal-code')).toBe('identity');
    expect(tokenType('current-password')).toBeNull();
  });
});

describe('typed items and the browser', () => {
  it('keeps cards, identities, notes and Wi-Fi out of page logins and saved-login matches', async () => {
    const db = vault();
    const login = await createFullEntry(db, null, {
      ...blank,
      title: 'Router admin',
      url: 'http://router.example',
      userName: 'admin',
      password: 'pw',
    });
    await createFullEntry(db, null, {
      ...blank,
      title: 'Home Wi-Fi',
      type: 'wifi',
      url: 'http://router.example',
      userName: 'admin',
      password: 'wifi',
    });
    await addCard(db, { url: 'http://router.example' });
    expect(loginCandidates(db).map((c) => c.ref)).toEqual([login]);
    expect(loginsForPage(db, 'http://router.example/').map((l) => l.id)).toEqual([login]);
    expect(findSameLogin(db, 'http://router.example', 'admin')).toBe(login);
    expect(loginsForPage(db, 'http://router.example/')[0]).toMatchObject({
      type: 'login',
      subtitle: '',
    });
  });

  it('finds typed items in the popup search with their type and subtitle', async () => {
    const db = vault();
    const card = await addCard(db);
    const rows = searchLogins(db, 'everyday');
    expect(rows).toEqual([
      expect.objectContaining({ id: card, type: 'card', subtitle: 'Visa •••• 1111', userName: '' }),
    ]);
  });

  it('filters the search by type; an empty query lists that type; the list line is searched', async () => {
    const db = vault();
    const card = await addCard(db);
    const me = await addIdentity(db);
    const login = await createFullEntry(db, null, {
      ...blank,
      title: 'Shop',
      url: 'https://shop.example.com',
      userName: 'user@example.com',
      password: 'pw',
    });
    expect(searchLogins(db, '', 50, undefined, 'card').map((row) => row.id)).toEqual([card]);
    expect(searchLogins(db, '', 50, undefined, 'identity').map((row) => row.id)).toEqual([me]);
    expect(searchLogins(db, '', 50, undefined, 'login').map((row) => row.id)).toEqual([login]);
    expect(searchLogins(db, '', 50, undefined, 'wifi')).toEqual([]);
    // The list line: network and last digits, a person's name; never the full number or code.
    expect(searchLogins(db, 'visa 1111').map((row) => row.id)).toEqual([card]);
    expect(searchLogins(db, 'jane doe').map((row) => row.id)).toEqual([me]);
    expect(searchLogins(db, '4111111111111111')).toEqual([]);
    expect(searchLogins(db, '123', 50, undefined, 'card')).toEqual([]);
    expect(searchLogins(db, '000-00-0000')).toEqual([]);
  });

  it('details list typed fields without concealed values; one field is read on request', async () => {
    const db = vault();
    const id = await addCard(db);
    const detail = loginDetail(db, id)!;
    expect(detail.fields).toEqual([
      {
        name: 'card_cardholderName',
        label: 'cardholder',
        kind: 'text',
        value: 'Test User',
        present: true,
      },
      { name: 'card_number', label: 'card_number', kind: 'concealed', value: null, present: true },
      { name: 'card_expMonth', label: 'exp_month', kind: 'month', value: '9', present: true },
      { name: 'card_expYear', label: 'exp_year', kind: 'year', value: '27', present: true },
      { name: 'card_code', label: 'security_code', kind: 'concealed', value: null, present: true },
    ]);
    const entry = findAnyEntry(db, id)!;
    expect(typedFieldValue(db, entry, 'card_code')).toBe('123');
    expect(typedFieldValue(db, entry, 'Notes')).toBeNull();
    expect(typedFieldValue(db, entry, 'identity_ssn')).toBeNull();
  });

  it('gives a page only the values it asked for, normalised, from cards and identities only', async () => {
    const db = vault();
    const card = findAnyEntry(db, await addCard(db))!;
    expect(
      itemFillValues(db, card, ['cc-number', 'cc-exp-month', 'cc-exp-year', 'cc-type']),
    ).toEqual({
      'cc-number': '4111111111111111',
      'cc-exp-month': '09',
      'cc-exp-year': '2027',
      'cc-type': 'Visa',
    });
    expect(itemFillValues(db, card, ['cc-csc'])).toEqual({ 'cc-csc': '123' });
    expect(itemFillValues(db, card, ['email'])).toEqual({});

    const person = findAnyEntry(db, await addIdentity(db))!;
    expect(itemFillValues(db, person, ['given-name', 'family-name', 'email', 'cc-number'])).toEqual(
      {
        'given-name': 'Jane',
        'family-name': 'Doe',
        email: 'user@example.com',
      },
    );
    const note = findAnyEntry(db, await createFullEntry(db, null, { ...blank, type: 'note' }))!;
    expect(itemFillValues(db, note, ['email'])).toBeNull();
    const login = findAnyEntry(db, await createFullEntry(db, null, { ...blank, title: 'x' }))!;
    expect(itemFillValues(db, login, ['email'])).toBeNull();
  });

  it('resolves references in typed values like login fields', async () => {
    const db = vault();
    const source = findAnyEntry(db, await addIdentity(db))!;
    const hex = Array.from(new Uint8Array(source.uuid.bytes), (b) =>
      b.toString(16).padStart(2, '0'),
    )
      .join('')
      .toUpperCase();
    const copy = await createFullEntry(db, null, {
      ...blank,
      type: 'identity',
      title: 'Copy',
      attributes: [attr('identity_email', `{REF:T@I:${hex}}`)],
    });
    expect(itemFillValues(db, findAnyEntry(db, copy)!, ['email'])).toEqual({ email: 'Me' });
  });
});

describe('typed imports', () => {
  it('Bitwarden: cards, identities and notes become typed items', async () => {
    const db = await importBitwarden(
      JSON.stringify({
        encrypted: false,
        folders: [],
        items: [
          {
            id: 'c',
            type: 3,
            name: 'Card',
            card: {
              cardholderName: 'Test User',
              brand: 'Visa',
              number: '4111111111111111',
              expMonth: '3',
              expYear: '2029',
              code: '123',
            },
          },
          {
            id: 'i',
            type: 4,
            name: 'Person',
            identity: {
              title: 'Ms',
              firstName: 'Jane',
              lastName: 'Doe',
              address1: '1 Example Street',
              city: 'Example City',
              postalCode: '12345',
              country: 'KR',
              email: 'user@example.com',
              ssn: '000-00-0000',
            },
          },
          { id: 'n', type: 2, name: 'Secret', notes: 'text', secureNote: { type: 0 } },
        ],
      }),
    );
    const rows = summarizeEntries(db);
    const card = readEntry(db, rows.find((r) => r.title === 'Card')!.id)!;
    expect(card.type).toBe('card');
    expect(card.icon).toBe(TYPE_ICONS.card);
    expect(card.attributes).toEqual(
      expect.arrayContaining([
        attr('card_number', '4111111111111111', true),
        attr('card_code', '123', true),
        attr('card_expMonth', '03'),
        attr('card_expYear', '2029'),
      ]),
    );
    const person = readEntry(db, rows.find((r) => r.title === 'Person')!.id)!;
    expect(person.type).toBe('identity');
    expect(person.attributes).toEqual(
      expect.arrayContaining([
        attr('identity_title', 'Ms'),
        attr('identity_firstName', 'Jane'),
        attr('identity_lastName', 'Doe'),
        attr('identity_address1', '1 Example Street'),
        attr('identity_city', 'Example City'),
        attr('identity_postalCode', '12345'),
        attr('identity_country', 'KR'),
        attr('identity_ssn', '000-00-0000', true),
      ]),
    );
    expect(person.attributes.some((a) => a.name === 'identity_name')).toBe(false);
    expect(rows.find((r) => r.title === 'Secret')).toMatchObject({ type: 'note', notes: 'text' });
  });

  it('Proton Pass: card number and code leave UserName and Password; identities get parts', () => {
    const data = {
      encrypted: false,
      vaults: {
        v: {
          name: 'Personal',
          items: [
            {
              itemId: 'c',
              data: {
                type: 'creditCard',
                metadata: { name: 'Card', note: '' },
                content: {
                  cardholderName: 'Test User',
                  number: '5555555555554444',
                  verificationNumber: '321',
                  expirationDate: '2028-11',
                  pin: '0000',
                },
              },
            },
            {
              itemId: 'i',
              data: {
                type: 'identity',
                metadata: { name: 'Person', note: '' },
                content: {
                  fullName: 'Jane Doe',
                  firstName: 'Jane',
                  lastName: 'Doe',
                  email: 'user@example.com',
                  zipOrPostalCode: '12345',
                  passportNumber: 'X0000000',
                  xHandle: '@example',
                  extraPersonalDetails: [
                    { fieldName: 'Nickname', type: 'text', data: { content: 'JD' } },
                  ],
                },
              },
            },
            {
              itemId: 'n',
              data: { type: 'note', metadata: { name: 'Memo', note: 'secret text' }, content: {} },
            },
          ],
        },
      },
    };
    const db = importProtonPass(new TextEncoder().encode(JSON.stringify(data)));
    const rows = summarizeEntries(db);
    const card = readEntry(db, rows.find((r) => r.title === 'Card')!.id)!;
    expect(card).toMatchObject({ type: 'card', userName: '', password: '' });
    expect(card.attributes).toEqual(
      expect.arrayContaining([
        attr('card_number', '5555555555554444', true),
        attr('card_code', '321', true),
        attr('card_pin', '0000', true),
        attr('card_expMonth', '11'),
        attr('card_expYear', '2028'),
      ]),
    );
    const person = readEntry(db, rows.find((r) => r.title === 'Person')!.id)!;
    expect(person.type).toBe('identity');
    expect(person.attributes).toEqual(
      expect.arrayContaining([
        attr('identity_firstName', 'Jane'),
        attr('identity_postalCode', '12345'),
        attr('identity_passportNumber', 'X0000000', true),
        attr('content_xHandle', '@example'),
        attr('content_fullName', 'Jane Doe'),
        attr('Nickname', 'JD'),
      ]),
    );
    expect(rows.find((r) => r.title === 'Memo')).toMatchObject({ type: 'note' });
  });

  it('1PUX: credit cards, identities, notes and wireless routers become typed items', async () => {
    const field = (id: string, title: string, value: Record<string, unknown>) => ({
      id,
      title,
      value,
    });
    const exportData = {
      accounts: [
        {
          vaults: [
            {
              attrs: { name: 'Private' },
              items: [
                {
                  categoryUuid: '002',
                  overview: { title: 'Card' },
                  details: {
                    sections: [
                      {
                        title: 'Details',
                        fields: [
                          field('cardholder', 'cardholder name', { string: 'Test User' }),
                          field('type', 'type', { creditCardType: 'mc' }),
                          field('ccnum', 'number', { creditCardNumber: '5555555555554444' }),
                          field('cvv', 'verification number', { concealed: '999' }),
                          field('expiry', 'expiry date', { monthYear: 202907 }),
                          field('bank', 'issuing bank', { string: 'Example Bank' }),
                        ],
                      },
                    ],
                  },
                },
                {
                  categoryUuid: '004',
                  overview: { title: 'Person' },
                  details: {
                    sections: [
                      {
                        title: 'Identification',
                        fields: [
                          field('firstname', 'first name', { string: 'Jane' }),
                          field('lastname', 'last name', { string: 'Doe' }),
                          field('birthdate', 'birth date', { date: 946684800 }),
                        ],
                      },
                      {
                        title: 'Address',
                        fields: [
                          field('address', 'address', {
                            address: {
                              street: '1 Example Street',
                              city: 'Example City',
                              state: 'EX',
                              zip: '12345',
                              country: 'kr',
                            },
                          }),
                        ],
                      },
                    ],
                  },
                },
                {
                  categoryUuid: '109',
                  overview: { title: 'Router' },
                  details: {
                    sections: [
                      {
                        title: '',
                        fields: [
                          field('network_name', 'network name', { string: 'example-net' }),
                          field('wireless_password', 'wireless network password', {
                            concealed: 'wifi-pw',
                          }),
                          field('wireless_security', 'wireless security', { menu: 'wpa2p' }),
                        ],
                      },
                    ],
                  },
                },
                {
                  categoryUuid: '003',
                  overview: { title: 'Memo' },
                  details: { notesPlain: 'secret text' },
                },
              ],
            },
          ],
        },
      ],
    };
    const bytes = zipSync({ 'export.data': new TextEncoder().encode(JSON.stringify(exportData)) });
    const db = await importOnePux(bytes);
    const rows = summarizeEntries(db);
    const card = readEntry(db, rows.find((r) => r.title === 'Card')!.id)!;
    expect(card.type).toBe('card');
    expect(card.attributes).toEqual(
      expect.arrayContaining([
        attr('card_cardholderName', 'Test User'),
        attr('card_brand', 'Mastercard'),
        attr('card_number', '5555555555554444', true),
        attr('card_code', '999', true),
        attr('card_expMonth', '07'),
        attr('card_expYear', '2029'),
        attr('Details_issuing bank', 'Example Bank'),
      ]),
    );
    const person = readEntry(db, rows.find((r) => r.title === 'Person')!.id)!;
    expect(person.type).toBe('identity');
    expect(person.attributes).toEqual(
      expect.arrayContaining([
        attr('identity_firstName', 'Jane'),
        attr('identity_birthDate', '2000-01-01'),
        attr('identity_address1', '1 Example Street'),
        attr('identity_postalCode', '12345'),
        attr('identity_country', 'kr'),
      ]),
    );
    const router = readEntry(db, rows.find((r) => r.title === 'Router')!.id)!;
    expect(router).toMatchObject({ type: 'wifi', userName: 'example-net', password: 'wifi-pw' });
    expect(router.attributes).toEqual([attr('wifi_security', 'WPA2')]);
    expect(rows.find((r) => r.title === 'Memo')).toMatchObject({ type: 'note' });
  });
});

it('protected typed values stay protected in the kdbx file', async () => {
  const db = vault();
  const id = await addCard(db);
  const again = await reopen(db);
  const value = findAnyEntry(again, id)!.fields.get('card_code');
  expect(value).toBeInstanceOf(kdbxweb.ProtectedValue);
});
