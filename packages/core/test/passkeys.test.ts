/**
 * M8 passkeys in the core: KeePassXC's own test vectors
 * (keepassxc/tests/TestPasskeys.cpp, Copyright (C) KeePassXC Team,
 * GPL-3.0-or-later: the attestation of a credential
 * KeePassXC made on webauthn.io, its RSA signature, its RP ID rules), every
 * algorithm verified with WebCrypto against the SPKI public key, the CBOR
 * subset, KPEX_PASSKEY_* storage, `.passkey` files and the passkeys report.
 */
import { unzipSync, zipSync } from 'fflate';
import * as kdbxweb from 'kdbxweb';
import { describe, expect, it } from 'vitest';
import {
  addPasskeyEntry,
  ALG_EDDSA,
  ALG_ES256,
  ALG_RS256,
  allowedCredentialIds,
  assertPasskey,
  attestationObject,
  authenticatorData,
  canonicalId,
  CborError,
  chooseAlgorithm,
  clientDataJson,
  coseKey,
  credentialIdOf,
  decodeCbor,
  derToPem,
  ecdsaSignatureFromDer,
  ecdsaSignatureToDer,
  ed25519Available,
  encodeCbor,
  findPasskeys,
  FLAG_AT,
  FLAG_BE,
  FLAG_BS,
  FLAG_UP,
  FLAG_UV,
  fromBase64Any,
  hasPasskey,
  importCredentialKey,
  importedPasskeysGroup,
  importPasskeyFile,
  isPasskeyAttribute,
  isPasskeyDomain,
  isPasskeyExcluded,
  isPasskeyOriginAllowed,
  isRegistrableDomainSuffix,
  isValidChallenge,
  isValidUserHandle,
  KPEX_PASSKEY_CREDENTIAL_ID,
  KPEX_PASSKEY_FLAG_BE,
  KPEX_PASSKEY_FLAG_BS,
  KPEX_PASSKEY_GENERATED_USER_ID,
  KPEX_PASSKEY_PRIVATE_KEY_PEM,
  KPEX_PASSKEY_RELYING_PARTY,
  KPEX_PASSKEY_USER_HANDLE,
  KPEX_PASSKEY_USERNAME,
  KPXC_PASSKEY_USERNAME,
  MAX_PASSKEY_FILE_BYTES,
  MAX_PASSKEY_ZIP_FILES,
  parseAuthenticatorData,
  parsePasskeyFile,
  passkeyAttributes,
  passkeyFileFromAttributes,
  passkeyFileFromEntry,
  passkeyFileName,
  passkeyForSigning,
  passkeyFromAttributes,
  passkeysForUser,
  passkeyUsernameOf,
  passkeyZip,
  PASSKEY_ICON,
  PASSKEY_TAG,
  PEM_BEGIN,
  PEM_END,
  pemToDer,
  readPasskey,
  readPasskeyFiles,
  registerPasskey,
  relatedOriginsAllow,
  removeEntryPasskey,
  resolveRpId,
  serializePasskeyFile,
  setEntryPasskey,
  sha256,
  signWithKey,
  storedPasskeyFromFile,
  supportedAlgorithms,
  toBase64Url,
  type AttributeLookup,
  type CborValue,
  type CredentialKey,
  type PasskeyFile,
  type StoredPasskey,
} from '../src/passkeys';
import { passkeyReport } from '../src/reports';
import {
  addEntry,
  applyEntryBrowserOptions,
  createVault,
  findAnyEntry,
  makeCredentials,
  openVault,
  recycleEntry,
  rootGroup,
  saveVault,
  type Kdbx,
} from '../src/vault';
import { FAST_KDF, TEST_PASSWORD } from './helpers';

// --- KeePassXC TestPasskeys.cpp vectors ------------------------------------

/** The registration KeePassXC made on webauthn.io (TestPasskeys "PublicKeyCredential"). */
const KPXC_CREDENTIAL_ID = 'yrzFJ5lwcpTwYMOdXSmxF5b5cYQlqBMzbbU_d-oFLO8';
const KPXC_ATTESTATION =
  'o2NmbXRkbm9uZWdhdHRTdG10oGhhdXRoRGF0YVikdKbqkhPJnC90siSSsyDPQCYqlMGpUKA5fyklC2CEHvBdAAAAAP2xQbJdhEQ-ijVGmMIFpQIAIMq8xSeZcHKU8GDDnV0psReW-XGEJagTM221P3fqBSzvpQECAyYgASFYIHK1iVimeR02UYipyiEKrKhhfhJRMew8EbDWGKtMZ2wUIlggbtZ70X11SLx17QFDWVAR3_qqk5OqrRS--Whc7hyw9YU';
const KPXC_CLIENT_DATA =
  'eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIiwiY2hhbGxlbmdlIjoibFZlSHpWeFdzcjhNUXhNa1pGMHRpNkZYaGRnTWxqcUt6Z0EtcV96azJNbmlpM2VKNDdWRjk3c3FVb1lrdFZDODVXQVoxdUlBU20tYV9sREZad3NMZnciLCJvcmlnaW4iOiJodHRwczovL3dlYmF1dGhuLmlvIiwiY3Jvc3NPcmlnaW4iOmZhbHNlfQ';
const KPXC_REGISTER_CHALLENGE =
  'lVeHzVxWsr8MQxMkZF0ti6FXhdgMljqKzgA-q_zk2Mnii3eJ47VF97sqUoYktVC85WAZ1uIASm-a_lDFZwsLfw';
const KPXC_GET_CHALLENGE =
  '9z36vTfQTL95Lf7WnZgyte7ohGeF-XRiLxkL-LuGU1zopRmMIUA1LVwzGpyIm1fOBn1QnRa0QH27ADAaJGHysQ';
/** KeePassXC's AAGUID fdb141b2-5d84-443e-8a35-4698c205a502 (we use zeros; the vectors need it). */
const KPXC_AAGUID = fromHex('fdb141b25d84443e8a354698c205a502');
/** The private scalar of that credential (TestPasskeys::testRegister). */
const KPXC_EC_D = '4B0E8AB07B1E62CCD4CB7B9D5BC9DE7B6EED7A3C8A3D466DB12897755E3D7E6D';
const KPXC_EC_X = 'crWJWKZ5HTZRiKnKIQqsqGF-ElEx7DwRsNYYq0xnbBQ';
const KPXC_EC_Y = 'btZ70X11SLx17QFDWVAR3_qqk5OqrRS--Whc7hyw9YU';
const KPXC_SPKI =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEcrWJWKZ5HTZRiKnKIQqsqGF-ElEx7DwRsNYYq0xnbBRu1nvRfXVIvHXtAUNZUBHf-qqTk6qtFL75aFzuHLD1hQ';
const WEBAUTHN_IO_HASH = 'dKbqkhPJnC90siSSsyDPQCYqlMGpUKA5fyklC2CEHvA';

/** TestPasskeys::testGet's EC key (no line breaks, as KeePassXC writes it there). */
const EC_PKCS8 = [
  'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg5DX2R6I37nMSZqCp',
  'XfHlE3UeitkGGE03FqGsdfxIBoOhRANCAAQG7K80W2KRYW0ZWQOmUCrKMcSVqGnl',
  '8Ifl1LgyzQiF3eLuf+kPDukdB4NKAwnbQiSxC9Ml/xgy4VOZtx1CBOeD',
].join('');
const EC_X = 'BuyvNFtikWFtGVkDplAqyjHElahp5fCH5dS4Ms0Ihd0';
const EC_Y = '4u5_6Q8O6R0Hg0oDCdtCJLEL0yX_GDLhU5m3HUIE54M';
const EC_ATTESTATION_HEX = [
  'a363666d74646e6f6e656761747453746d74a068617574684461746158a474a6ea9213c99c2f74b2',
  '2492b320cf40262a94c1a950a0397f29250b60841ef05d00000000fdb141b25d84443e8a354698c2',
  '05a5020020cabcc52799707294f060c39d5d29b11796f9718425a813336db53f77ea052cefa50102',
  '0326200121582006ecaf345b6291616d195903a6502aca31c495a869e5f087e5d4b832cd0885dd22',
  '5820e2ee7fe90f0ee91d07834a0309db4224b10bd325ff1832e15399b71d4204e783',
].join('');

/** TestPasskeys::testLoadingRSAPrivateKeyFromPem. */
const RSA_PKCS8 = [
  'MIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIBAQC5OHjBHQaRfxxX',
  '4WHRmqq7e7JgTFRs1bd4dIOFAOZnhNE3vAg2IF5VurmeB+9ye9xh7frw8ubrL0cv',
  'sBWiJfN5CY3SYGRLbGTtBC0fZ6OhhhjwvVM1GW6nVeRU66atzuo4NBfYXJWIYECd',
  'pRBU4+xsDL4vJnn1mj05+v/Tqp6Uo1HrEPx9+DcoYJD+cw7+OQ83XeGmjD+Dtm5z',
  'NIyYdweaafVR4PEUlB3CYZuOq9xcpxay3ps2MuYT1zGoiQqk6flad+0tBWGY8Lwp',
  'CVulXCv7ljNJ4gxgQtOqWX8j2hC0hBxeqNYDYbrkECid3TsMTEMcV5uaVJXULg4t',
  'n6UItA11AgMBAAECggEAC3B0WBxHuieIfllOOOC4H9/7S7fDH2f7+W2cFtQ6pqo9',
  'Cq0WBmkYMmwXx9hpHoq4TnhhHyL9WzPzuKYD0Vx4gvacV/ckkppFScnQKJ2hF+99',
  'Lax1DbU+UImSknfDDFPYbYldb1CD2rpJG1i6X2fRQ6NuK+F7jE05mqcIyE+ZajK+',
  'Ipx8XFmE+tI1EEWsn3CzxMLiTQfXyFt/drM9iGYfcDjYY+q5vzGU3Kxj68gjc96A',
  'Ora79DGOmwX+4zIwo5sSzI3noHnhWPLsaRtE5jWu21Qkb+1BvBjPmbQfN274OQfy',
  '8/BNNR/NZM1mJm/8x4Mt+h5d946XlIo0AkyYZXY/UQKBgQDYI3G3BCwaYk6MDMeT',
  'IamRZo25phPtr3if47dhT2xFWJplIt35sW+6KjD6c1Qpb2aGOUh7JPmb57H54OgJ',
  'mojkS5tv9YEQZFfgCCZoeuqBx+ArqtJdkXOiNEFS0dpt44I+eO3Do5pnwKRemH+Y',
  'cqJ/eMH96UMzYDO7WNsyOyo5UQKBgQDbYU0KbGbTrMEV4T9Q41rZ2TnWzs5moqn2',
  'CRtB8LOdKAZUG7FRsw5KgC1CvFn3Xuk+qphYGUQeJvv7FjxMRUv4BktNpXju6eUj',
  '3tWHzI2QOkHaeq/XibwbNomfkdyTjtLX2+v8DBHcZnCSlukxcJISyPqZ6CnTjXGE',
  'EGB+itBI5QKBgQCA+gWttOusguVkZWvivL+3aH9CPXy+5WsR3o1boE13xDu+BmR3',
  '0A5gBTVc/t1GLJf9mMlL0vCwvD5UYoWU1YbC1OtYkCQIaBiYM8TXrCGseF2pMTJ/',
  'a4CZVp10ko3J7W2XYgpgKIzHRQnQ+SeLDT0y3BjHMB9N1SaJsah7/RphQQKBgQCr',
  'L+4yKAzFOJUjQbVqpT8Lp5qeqJofNOdzef+vIOjHxafKkiF4I0UPlZ276cY6ZfGU',
  'WQKwHGcvMDSI5fz/d0OksySn3mvT4uhPaV8urMv6s7sXhY0Zn/0NLy2NOwDolBar',
  'Io2vDKwTVEyb1u75CWKzDemfl66ryj++Uhk6JZAKkQKBgQCcNYVe7m648DzD0nu9',
  '3lgetBTaAS1zZmMs8Cinj44v0ksfqxrRBzBZcO9kCQqiJZ7uCAaVYcQ+PwkY+05C',
  '+w1+KvdGcKM+8TQYTQM3s2B9IyKExRS/dbQf9F7stJL+k5vbt6OUerwfmbNI9R3t',
  'gDZ4DEfopPivs9dnequ9wfaPOw==',
].join('');
const RSA_SIGNATURE = [
  'MOGw6KrerCgPf2mPig7FOTFIUDXYAU1v2uZj89_NgQTg2UddWnAB3JId3pa4zXghj8CkjjadVOI_Lvwe',
  'JGCEpmPQnRby71yFXnja6jY3woX2b2klG2fB2alGZHHrVg6yVEmnAii4kYSdmoWxI7SmzLftoZfCJNFP',
  'FHujx2Pbr-6dIB02sZhtncetT0cpyWobtj9r7C5dIGfmJ5n-LccP-F9gXGqtbN605VrIkC2WNztjdk3d',
  'At5FGM_dlIwSe-vP1dKfIuNqAEbgr2IVZAUFn_ZfzUo-XbXTysksuz9JZfEopJBiUi9tjQDNvrYQFqB6',
  'wDPqkZAomkbRCohUb3TzCg',
].join('');
const RSA_MODULUS = [
  'vUhOZnyn8yn7U-nuHlsXZ6WDWLuYvevWWnwtoHxDEQq27vlp7yAfeVvAPkcvhxRcwoCEUespoa55IDbk',
  'pp2Ypd6b15KbB4C-_4gM4r2FK9gfXghLPAXsMhstYv4keNFb4ghdlY5oUU3JCqUSMyOpmdHeX-RikLL0',
  'wgGv_tLT2DaDiWeyQCAtiDblr6COuTAU2kTpLc3Bn35geV9Iqw4iT8DwBQ-f8vjnIEDANXKUiRPojfy1',
  'q7WwEl-zMv6Ke2jFHxf68u82BSy3u9DOQaa24FAHoCm8Yd0n5IazMyoxyttltRt8un8myVOGxcXMiR9_',
  'kQb9pu1RRLQMQLd-icE1Qw',
].join('');
/** The get request's authenticator data and client data (TestPasskeys::testGet). */
const GET_AUTH_DATA = 'dKbqkhPJnC90siSSsyDPQCYqlMGpUKA5fyklC2CEHvAdAAAAAA';
const GET_CLIENT_DATA = [
  'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0IiwiY2hhbGxlbmdlIjoiOXozNnZUZlFUTDk1TGY3V25aZ3l0ZTdvaEdlRi1YUmlMeGtML',
  'Ux1R1Uxem9wUm1NSVVBMUxWd3pHcHlJbTFmT0JuMVFuUmEwUUgyN0FEQWFKR0h5c1EiLCJvcmlnaW4iOiJodHRwczovL3dlYm',
  'F1dGhuLmlvIiwiY3Jvc3NPcmlnaW4iOmZhbHNlfQ',
].join('');

// --- helpers -----------------------------------------------------------------

function fromHex(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(text.match(/../g)!.map((pair) => Number.parseInt(pair, 16)));
}

function b64u(text: string): Uint8Array<ArrayBuffer> {
  const bytes = fromBase64Any(text);
  if (!bytes) throw new Error(`not base64: ${text}`);
  return bytes;
}

/** A PEM from a Base64 body, the way Botan writes it. */
function pem(body: string): string {
  return derToPem(b64u(body));
}

function mapOf(value: CborValue): Map<number | string, CborValue> {
  if (!(value instanceof Map)) throw new Error('not a map');
  return value;
}

/** The webauthn.io credential's key, from KeePassXC's fixed private scalar. */
async function keepassxcCredentialKey(): Promise<CredentialKey> {
  const jwk = { kty: 'EC', crv: 'P-256', x: KPXC_EC_X, y: KPXC_EC_Y, ext: true };
  const params = { name: 'ECDSA', namedCurve: 'P-256' } as const;
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    { ...jwk, d: toBase64Url(fromHex(KPXC_EC_D)) },
    params,
    true,
    ['sign'],
  );
  const publicKey = await crypto.subtle.importKey('jwk', jwk, params, true, ['verify']);
  return {
    alg: ALG_ES256,
    privateKeyPem: derToPem(new Uint8Array(await crypto.subtle.exportKey('pkcs8', privateKey))),
    cosePublicKey: coseKey(ALG_ES256, b64u(KPXC_EC_X), b64u(KPXC_EC_Y)),
    spki: new Uint8Array(await crypto.subtle.exportKey('spki', publicKey)),
  };
}

/** Verifies an assertion signature with the SPKI key, independently of our signing code. */
async function verifyAssertion(
  alg: number,
  spki: Uint8Array,
  authData: Uint8Array,
  clientDataJSON: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  const signed = new Uint8Array([...authData, ...(await sha256(clientDataJSON))]);
  if (alg === ALG_ES256) {
    const key = await crypto.subtle.importKey(
      'spki',
      new Uint8Array(spki),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    return crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      ecdsaSignatureFromDer(signature),
      signed,
    );
  }
  if (alg === ALG_RS256) {
    const params = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    const key = await crypto.subtle.importKey('spki', new Uint8Array(spki), params, false, [
      'verify',
    ]);
    return crypto.subtle.verify(params, key, new Uint8Array(signature), signed);
  }
  const key = await crypto.subtle.importKey(
    'spki',
    new Uint8Array(spki),
    { name: 'Ed25519' },
    false,
    ['verify'],
  );
  return crypto.subtle.verify({ name: 'Ed25519' }, key, new Uint8Array(signature), signed);
}

function vault(): Kdbx {
  return createVault({ name: 'Passkeys', password: TEST_PASSWORD, kdf: FAST_KDF });
}

function storedPasskey(overrides: Partial<StoredPasskey> = {}): StoredPasskey {
  return {
    rpId: 'example.com',
    username: 'user@example.com',
    credentialId: KPXC_CREDENTIAL_ID,
    userHandle: 'VkdWemRDQlZjMlZ5',
    privateKeyPem: pem(EC_PKCS8),
    backupEligible: true,
    backupState: true,
    ...overrides,
  };
}

// --- tests -------------------------------------------------------------------

describe('KeePassXC TestPasskeys vectors', () => {
  it('encodes base64url like KeePassXC (testBase64WithHexStrings)', () => {
    const bytes = Uint8Array.from([
      31, 141, 30, 29, 142, 73, 5, 239, 242, 84, 187, 202, 40, 54, 15, 223, 201, 0, 108, 109, 209,
      104, 207, 239, 160, 89, 208, 117, 134, 66, 42, 12, 31, 66, 163, 248, 221, 88, 241, 164, 6, 55,
      182, 97, 186, 243, 162, 162, 81, 220, 55, 60, 93, 207, 170, 222, 56, 234, 227, 45, 115, 175,
      138, 182,
    ]);
    const text = toBase64Url(bytes);
    expect(text).toBe(
      'H40eHY5JBe_yVLvKKDYP38kAbG3RaM_voFnQdYZCKgwfQqP43VjxpAY3tmG686KiUdw3PF3Pqt446uMtc6-Ktg',
    );
    expect([...b64u(text)]).toEqual([...bytes]);
  });

  it('reads the attestation KeePassXC made on webauthn.io (testDecodeResponseData)', () => {
    const attestation = mapOf(decodeCbor(b64u(KPXC_ATTESTATION)));
    expect(attestation.get('fmt')).toBe('none');
    expect(attestation.get('attStmt')).toEqual(new Map());
    const parsed = parseAuthenticatorData(attestation.get('authData') as Uint8Array);
    expect(toBase64Url(parsed.rpIdHash)).toBe(WEBAUTHN_IO_HASH);
    expect(parsed.flags).toBe(FLAG_UP | FLAG_UV | FLAG_BE | FLAG_BS | FLAG_AT);
    expect(parsed.signCount).toBe(0);
    expect(toBase64Url(parsed.attested!.aaguid)).toBe('_bFBsl2ERD6KNUaYwgWlAg');
    expect(toBase64Url(parsed.attested!.credentialId)).toBe(KPXC_CREDENTIAL_ID);
    const key = mapOf(parsed.attested!.publicKey);
    expect(key.get(1)).toBe(2);
    expect(key.get(3)).toBe(-7);
    expect(key.get(-1)).toBe(1);
    expect(toBase64Url(key.get(-2) as Uint8Array)).toBe(KPXC_EC_X);
    expect(toBase64Url(key.get(-3) as Uint8Array)).toBe(KPXC_EC_Y);
    expect(new TextDecoder().decode(b64u(KPXC_CLIENT_DATA))).toBe(
      clientDataJson('webauthn.create', KPXC_REGISTER_CHALLENGE, 'https://webauthn.io'),
    );
  });

  it('hashes the RP ID as KeePassXC does', async () => {
    expect(toBase64Url(await sha256('webauthn.io'))).toBe(WEBAUTHN_IO_HASH);
  });

  it('builds the same EC attestation object byte for byte (testCreatingAttestationObjectWithEC)', async () => {
    const authData = await authenticatorData(
      'webauthn.io',
      FLAG_UP | FLAG_UV | FLAG_BE | FLAG_BS | FLAG_AT,
      {
        aaguid: KPXC_AAGUID,
        credentialId: b64u(KPXC_CREDENTIAL_ID),
        cosePublicKey: coseKey(ALG_ES256, b64u(EC_X), b64u(EC_Y)),
      },
    );
    expect(Buffer.from(attestationObject(authData)).toString('hex')).toBe(EC_ATTESTATION_HEX);
  });

  it('builds an RSA COSE key KeePassXC reads back (testCreatingAttestationObjectWithRSA)', async () => {
    const authData = await authenticatorData('webauthn.io', 0x5d, {
      aaguid: KPXC_AAGUID,
      credentialId: b64u(KPXC_CREDENTIAL_ID),
      cosePublicKey: coseKey(ALG_RS256, b64u(RSA_MODULUS), b64u('AQAB')),
    });
    const parsed = parseAuthenticatorData(authData);
    const key = mapOf(parsed.attested!.publicKey);
    expect([...key.keys()]).toEqual([1, 3, -1, -2]);
    expect(key.get(1)).toBe(3);
    expect(key.get(3)).toBe(-257);
    expect(toBase64Url(key.get(-1) as Uint8Array)).toBe(RSA_MODULUS);
    expect(toBase64Url(key.get(-2) as Uint8Array)).toBe('AQAB');
  });

  it("re-creates KeePassXC's webauthn.io registration from its key (testRegister)", async () => {
    const created = await registerPasskey(
      {
        origin: 'https://webauthn.io',
        rpId: 'webauthn.io',
        challenge: KPXC_REGISTER_CHALLENGE,
        alg: ALG_ES256,
        attachment: 'platform',
        credProps: false,
      },
      {
        credentialId: b64u(KPXC_CREDENTIAL_ID),
        key: await keepassxcCredentialKey(),
        aaguid: KPXC_AAGUID,
      },
    );
    expect(created.response.id).toBe(KPXC_CREDENTIAL_ID);
    expect(created.response.type).toBe('public-key');
    expect(created.response.authenticatorAttachment).toBe('platform');
    expect(created.response.response.publicKey).toBe(KPXC_SPKI);
    expect(created.response.response.attestationObject).toBe(KPXC_ATTESTATION);
    expect(created.response.response.clientDataJSON).toBe(KPXC_CLIENT_DATA);
  });

  it('signs with the EC key stored without line breaks (testLoadingECPrivateKeyFromPem)', async () => {
    const unbroken = `${PEM_BEGIN}${EC_PKCS8}${PEM_END}`;
    const key = await importCredentialKey(unbroken);
    expect(key.alg).toBe(ALG_ES256);
    const authData = b64u('dKbqkhPJnC90siSSsyDPQCYqlMGpUKA5fyklC2CEHvAFAAAAAA');
    const clientData = b64u(GET_CLIENT_DATA);
    const signature = await signWithKey(
      key,
      new Uint8Array([...authData, ...(await sha256(clientData))]),
    );
    const spki = await crypto.subtle.exportKey(
      'spki',
      await crypto.subtle.importKey(
        'jwk',
        { kty: 'EC', crv: 'P-256', x: EC_X, y: EC_Y },
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['verify'],
      ),
    );
    expect(
      await verifyAssertion(ALG_ES256, new Uint8Array(spki), authData, clientData, signature),
    ).toBe(true);
  });

  it('gives the same RSA signature (testLoadingRSAPrivateKeyFromPem)', async () => {
    const key = await importCredentialKey(pem(RSA_PKCS8));
    expect(key.alg).toBe(ALG_RS256);
    const authData = b64u('dKbqkhPJnC90siSSsyDPQCYqlMGpUKA5fyklC2CEHvAFAAAAAA');
    const clientData = b64u(GET_CLIENT_DATA);
    const signature = await signWithKey(
      key,
      new Uint8Array([...authData, ...(await sha256(clientData))]),
    );
    expect(toBase64Url(signature)).toBe(RSA_SIGNATURE);
  });

  it('answers a sign-in like KeePassXC (testGet)', async () => {
    const response = await assertPasskey(
      { origin: 'https://webauthn.io', rpId: 'webauthn.io', challenge: KPXC_GET_CHALLENGE },
      {
        credentialId: KPXC_CREDENTIAL_ID,
        userHandle: '',
        privateKeyPem: pem(EC_PKCS8),
        backupEligible: true,
        backupState: true,
      },
    );
    expect(response.id).toBe(KPXC_CREDENTIAL_ID);
    expect(response.response.authenticatorData).toBe(GET_AUTH_DATA);
    expect(response.response.clientDataJSON).toBe(GET_CLIENT_DATA);
    expect(response.response.userHandle).toBeNull();
    const spki = await crypto.subtle.exportKey(
      'spki',
      await crypto.subtle.importKey(
        'jwk',
        { kty: 'EC', crv: 'P-256', x: EC_X, y: EC_Y },
        { name: 'ECDSA', namedCurve: 'P-256' },
        true,
        ['verify'],
      ),
    );
    expect(
      await verifyAssertion(
        ALG_ES256,
        new Uint8Array(spki),
        b64u(response.response.authenticatorData),
        b64u(response.response.clientDataJSON),
        b64u(response.response.signature),
      ),
    ).toBe(true);
  });

  it('signs in with the credential KeePassXC made on webauthn.io', async () => {
    const key = await keepassxcCredentialKey();
    const response = await assertPasskey(
      { origin: 'https://webauthn.io', rpId: 'webauthn.io', challenge: KPXC_GET_CHALLENGE },
      {
        credentialId: KPXC_CREDENTIAL_ID,
        userHandle: 'VkdWemRDQlZjMlZ5',
        privateKeyPem: key.privateKeyPem,
        backupEligible: true,
        backupState: true,
      },
    );
    expect(response.response.userHandle).toBe('VkdWemRDQlZjMlZ5');
    expect(
      await verifyAssertion(
        ALG_ES256,
        b64u(KPXC_SPKI),
        b64u(response.response.authenticatorData),
        b64u(response.response.clientDataJSON),
        b64u(response.response.signature),
      ),
    ).toBe(true);
  });

  it('accepts the same domains (testIsDomain)', () => {
    expect(isPasskeyDomain('test.example.com')).toBe(true);
    expect(isPasskeyDomain('example.com')).toBe(true);
    expect(isPasskeyDomain('exa[mple.org')).toBe(false);
    expect(isPasskeyDomain('example.com.')).toBe(false);
    expect(isPasskeyDomain('127.0.0.1')).toBe(false);
    expect(isPasskeyDomain('127.0.0.1.')).toBe(false);
    expect(isPasskeyDomain('[::1]')).toBe(false);
    expect(isPasskeyDomain('xn--e1afmkfd.xn--p1ai')).toBe(true);
    expect(isPasskeyDomain('xn--x-zfa.fi')).toBe(true);
  });

  it('applies the registrable domain suffix rules (testRegistrableDomainSuffix)', () => {
    expect(isRegistrableDomainSuffix('example.com', 'example.com')).toBe(true);
    expect(isRegistrableDomainSuffix('example.com', 'example.com.')).toBe(false);
    expect(isRegistrableDomainSuffix('example.com.', 'example.com')).toBe(false);
    expect(isRegistrableDomainSuffix('example.com', 'www.example.com')).toBe(true);
    expect(isRegistrableDomainSuffix('com', 'example.com')).toBe(false);
    expect(isRegistrableDomainSuffix('example', 'example')).toBe(true);
    expect(isRegistrableDomainSuffix('s3.amazonaws.com', 'example.s3.amazonaws.com')).toBe(false);
    expect(
      isRegistrableDomainSuffix(
        'example.compute.amazonaws.com',
        'www.example.compute.amazonaws.com',
      ),
    ).toBe(false);
    expect(isRegistrableDomainSuffix('amazonaws.com', 'www.example.compute.amazonaws.com')).toBe(
      false,
    );
    expect(isRegistrableDomainSuffix('amazonaws.com', 'test.amazonaws.com')).toBe(true);
  });

  it('validates the RP ID (testRpIdValidation)', () => {
    expect(resolveRpId('example.com', 'https://example.com')).toEqual({
      ok: true,
      rpId: 'example.com',
    });
    expect(resolveRpId('example.com', 'https://www.example.com')).toEqual({
      ok: true,
      rpId: 'example.com',
    });
    expect(resolveRpId(undefined, 'https://example.com')).toEqual({
      ok: true,
      rpId: 'example.com',
    });
    expect(resolveRpId('127.0.0.1', 'https://example.com')).toEqual({
      ok: false,
      reason: 'rp_id_mismatch',
    });
    expect(resolveRpId('example.com', 'https://127.0.0.1')).toEqual({
      ok: false,
      reason: 'origin_not_allowed',
    });
    expect(resolveRpId('.com', 'https://example.com').ok).toBe(false);
    expect(resolveRpId('example.com.', 'https://example.com.').ok).toBe(false);
    expect(resolveRpId('...com.', 'https://example...com').ok).toBe(false);
    expect(resolveRpId('another.com', 'https://example.com').ok).toBe(false);
    // Our addition: the RP ID comes back in canonical form.
    expect(resolveRpId('Example.COM', 'https://www.example.com')).toEqual({
      ok: true,
      rpId: 'example.com',
    });
  });

  it('picks the algorithm like parseCredentialTypes (testParseCredentialTypes)', () => {
    const all = [ALG_ES256, ALG_RS256, ALG_EDDSA] as const;
    const valid = [
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -257 },
    ];
    expect(chooseAlgorithm(valid, all)).toBe(ALG_ES256);
    expect(
      chooseAlgorithm(
        [
          { type: 'private-key', alg: -7 },
          { type: 'private-key', alg: -257 },
        ],
        all,
      ),
    ).toBeNull();
    expect(
      chooseAlgorithm(
        [
          { type: 'private-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        all,
      ),
    ).toBe(ALG_RS256);
    expect(chooseAlgorithm([], all)).toBe(ALG_ES256);
    // The page's order wins, and an algorithm this browser lacks is skipped.
    expect(chooseAlgorithm([{ type: 'public-key', alg: -8 }, ...valid], all)).toBe(ALG_EDDSA);
    expect(chooseAlgorithm([{ type: 'public-key', alg: -8 }, ...valid], [ALG_ES256])).toBe(
      ALG_ES256,
    );
    expect(chooseAlgorithm([{ type: 'public-key', alg: -35 }], all)).toBeNull();
  });

  it('allows localhost only with the setting (testAllowLocalhostWithPasskeys)', () => {
    expect(isPasskeyOriginAllowed('https://example.com', false)).toBe(true);
    expect(isPasskeyOriginAllowed('http://example.com', false)).toBe(false);
    expect(isPasskeyOriginAllowed('https://example.com', true)).toBe(true);
    expect(isPasskeyOriginAllowed('http://example.com', true)).toBe(false);
    expect(isPasskeyOriginAllowed('http://localhost', false)).toBe(false);
    expect(isPasskeyOriginAllowed('http://localhost', true)).toBe(true);
    expect(isPasskeyOriginAllowed('http://localhosting', true)).toBe(false);
    expect(isPasskeyOriginAllowed('http://test.localhost', true)).toBe(true);
    expect(isPasskeyOriginAllowed('http://test.localhost', false)).toBe(false);
    expect(isPasskeyOriginAllowed('http://localhost.example.com', true)).toBe(false);
    // Our addition: only serialized origins, never a URL with a path.
    expect(isPasskeyOriginAllowed('https://example.com/login', false)).toBe(false);
  });

  it('filters allowed credentials by type and transport', () => {
    expect(
      allowedCredentialIds([
        { type: 'public-key', id: 'a', transports: ['internal'] },
        { type: 'public-key', id: 'b', transports: ['hybrid'] },
        { type: 'public-key', id: 'c' },
        { type: 'public-key', id: 'd', transports: ['usb', 'ble'] },
        { type: 'other', id: 'e' },
        { type: 'public-key', id: '' },
      ]),
    ).toEqual(['a', 'c', 'd']);
  });

  it('checks the request limits (checkLimits)', () => {
    expect(isValidChallenge(KPXC_GET_CHALLENGE)).toBe(true);
    expect(isValidChallenge('short')).toBe(false);
    expect(isValidChallenge('not base64url but long enough!')).toBe(false);
    expect(isValidUserHandle('VkdWemRDQlZjMlZ5')).toBe(true);
    expect(isValidUserHandle('')).toBe(false);
    expect(isValidUserHandle(toBase64Url(new Uint8Array(64)))).toBe(true);
    expect(isValidUserHandle(toBase64Url(new Uint8Array(65)))).toBe(false);
  });
});

describe('related origins (WebAuthn §5.11.1)', () => {
  it('accepts a listed origin', () => {
    const document = { origins: ['https://example.co.uk', 'https://example.de'] };
    expect(relatedOriginsAllow('https://example.de', document)).toBe(true);
    expect(relatedOriginsAllow('https://example.fr', document)).toBe(false);
    expect(relatedOriginsAllow('https://www.example.de', document)).toBe(false);
  });

  it('counts at most five registrable origin labels', () => {
    const labels = ['a', 'b', 'c', 'd', 'e'].map((label) => `https://${label}.example`);
    expect(
      relatedOriginsAllow('https://f.example', { origins: [...labels, 'https://f.example'] }),
    ).toBe(false);
    // More origins with a label already seen still count.
    expect(
      relatedOriginsAllow('https://a.co.uk', { origins: [...labels, 'https://a.co.uk'] }),
    ).toBe(true);
  });

  it('rejects malformed documents', () => {
    expect(relatedOriginsAllow('https://example.de', null)).toBe(false);
    expect(relatedOriginsAllow('https://example.de', { origins: 'https://example.de' })).toBe(
      false,
    );
    expect(relatedOriginsAllow('https://example.de', { origins: [1, 'not a url'] })).toBe(false);
    // An IP address has no registrable domain (documentation range, RFC 5737).
    expect(relatedOriginsAllow('https://192.0.2.1', { origins: ['https://192.0.2.1'] })).toBe(
      false,
    );
  });
});

describe('CBOR subset', () => {
  it('round-trips every supported type', () => {
    const value: CborValue = new Map<number | string, CborValue>([
      [1, 2],
      [-1, -300],
      ['bytes', new Uint8Array([1, 2, 3])],
      ['text', 'passkey 패스키'],
      ['list', [true, false, null, 23, 24, 255, 256, 65535, 65536, 2 ** 32, -(2 ** 32) - 1]],
      ['empty', new Map()],
    ]);
    expect(decodeCbor(encodeCbor(value))).toEqual(value);
  });

  it('writes canonical heads', () => {
    expect([...encodeCbor(23)]).toEqual([0x17]);
    expect([...encodeCbor(24)]).toEqual([0x18, 0x18]);
    expect([...encodeCbor(-1)]).toEqual([0x20]);
    expect([...encodeCbor(-257)]).toEqual([0x39, 0x01, 0x00]);
    expect([...encodeCbor(new Uint8Array(32))].slice(0, 2)).toEqual([0x58, 0x20]);
  });

  it('rejects what it does not write', () => {
    const bad: Array<[string, number[]]> = [
      ['trailing bytes', [0x01, 0x02]],
      ['duplicate key', [0xa2, 0x01, 0x01, 0x01, 0x02]],
      ['indefinite length', [0x5f, 0x41, 0x00, 0xff]],
      ['tag', [0xc0, 0x60]],
      ['float', [0xf9, 0x3c, 0x00]],
      ['huge array', [0x9a, 0xff, 0xff, 0xff, 0xff]],
      ['truncated', [0x58, 0x20, 0x00]],
      ['array key', [0xa1, 0x80, 0x01]],
      ['invalid UTF-8', [0x61, 0xff]],
    ];
    for (const [label, bytes] of bad) {
      expect(() => decodeCbor(Uint8Array.from(bytes)), label).toThrow();
    }
    expect(() => encodeCbor(1.5)).toThrow(CborError);
    let deep: CborValue = 1;
    for (let i = 0; i < 20; i++) deep = [deep];
    expect(() => encodeCbor(deep)).toThrow(CborError);
  });
});

describe('keys', () => {
  it('writes PEM the way Botan does and reads it back leniently', () => {
    const text = pem(RSA_PKCS8);
    const lines = text.split('\n');
    expect(lines[0]).toBe(PEM_BEGIN);
    expect(lines.at(-2)).toBe(PEM_END);
    expect(lines.at(-1)).toBe('');
    expect(lines.slice(1, -2).every((line) => line.length <= 64)).toBe(true);
    expect(lines.slice(1, -3).every((line) => line.length === 64)).toBe(true);
    expect(toBase64Url(pemToDer(text))).toBe(toBase64Url(b64u(RSA_PKCS8)));
    expect(toBase64Url(pemToDer(`  ${PEM_BEGIN}${RSA_PKCS8}${PEM_END}\n`))).toBe(
      toBase64Url(b64u(RSA_PKCS8)),
    );
    expect(() => pemToDer('not a key')).toThrow();
    expect(() => pemToDer(`${PEM_BEGIN}@@@${PEM_END}`)).toThrow();
  });

  it('converts ECDSA signatures between r‖s and DER', () => {
    const raw = new Uint8Array(64);
    raw[0] = 0x80; // r needs a leading zero
    raw[63] = 0x01; // s is almost all zeros
    const der = ecdsaSignatureToDer(raw);
    expect([...der.slice(0, 4)]).toEqual([0x30, der.length - 2, 0x02, 33]);
    expect([...ecdsaSignatureFromDer(der)]).toEqual([...raw]);
  });

  it('refuses keys it cannot use', async () => {
    const p384 = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, true, [
      'sign',
    ]);
    const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', p384.privateKey));
    await expect(importCredentialKey(derToPem(der))).rejects.toThrow('unsupported_key');
  });

  it('knows which algorithms this runtime supports', async () => {
    const supported = await supportedAlgorithms();
    expect(supported).toContain(ALG_ES256);
    expect(supported).toContain(ALG_RS256);
    expect(supported.includes(ALG_EDDSA)).toBe(await ed25519Available());
  });
});

describe('registering and signing in', () => {
  for (const alg of [ALG_ES256, ALG_RS256, ALG_EDDSA] as const) {
    it(`makes and uses an ${alg} passkey a relying party can verify`, async () => {
      if (alg === ALG_EDDSA && !(await ed25519Available())) return;
      const created = await registerPasskey({
        origin: 'https://login.example.com',
        rpId: 'example.com',
        challenge: toBase64Url(crypto.getRandomValues(new Uint8Array(32))),
        alg,
        attachment: 'platform',
        credProps: true,
      });
      const response = created.response;
      expect(response.response.publicKeyAlgorithm).toBe(alg);
      expect(response.response.transports).toEqual(['internal']);
      expect(response.clientExtensionResults).toEqual({ credProps: { rk: true } });
      expect(b64u(created.credentialId)).toHaveLength(32);
      expect(created.privateKeyPem.startsWith(`${PEM_BEGIN}\n`)).toBe(true);

      const attestation = mapOf(decodeCbor(b64u(response.response.attestationObject)));
      const authData = attestation.get('authData') as Uint8Array;
      expect(toBase64Url(authData)).toBe(response.response.authenticatorData);
      const parsed = parseAuthenticatorData(authData);
      expect(toBase64Url(parsed.rpIdHash)).toBe(toBase64Url(await sha256('example.com')));
      expect(parsed.flags).toBe(0x5d);
      expect([...parsed.attested!.aaguid]).toEqual(new Array(16).fill(0));
      expect(toBase64Url(parsed.attested!.credentialId)).toBe(created.credentialId);
      expect(mapOf(parsed.attested!.publicKey).get(3)).toBe(alg);

      const challenge = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
      const assertion = await assertPasskey(
        { origin: 'https://login.example.com', rpId: 'example.com', challenge },
        {
          credentialId: created.credentialId,
          userHandle: 'dXNlci0x',
          privateKeyPem: created.privateKeyPem,
          backupEligible: true,
          backupState: false,
        },
      );
      const clientData = b64u(assertion.response.clientDataJSON);
      expect(JSON.parse(new TextDecoder().decode(clientData))).toEqual({
        type: 'webauthn.get',
        challenge,
        origin: 'https://login.example.com',
        crossOrigin: false,
      });
      const assertionData = b64u(assertion.response.authenticatorData);
      expect(parseAuthenticatorData(assertionData).flags).toBe(FLAG_UP | FLAG_UV | FLAG_BE);
      expect(
        await verifyAssertion(
          alg,
          b64u(response.response.publicKey),
          assertionData,
          clientData,
          b64u(assertion.response.signature),
        ),
      ).toBe(true);
    });
  }

  it('leaves out credProps when the page did not ask', async () => {
    const created = await registerPasskey({
      origin: 'https://example.com',
      rpId: 'example.com',
      challenge: KPXC_GET_CHALLENGE,
      alg: ALG_ES256,
      attachment: 'cross-platform',
      credProps: false,
    });
    expect(created.response.clientExtensionResults).toEqual({});
    expect(created.response.authenticatorAttachment).toBe('cross-platform');
  });
});

describe('KPEX_PASSKEY_* storage', () => {
  it('stores a new passkey entry the way KeePassXC does and survives a save', async () => {
    const db = vault();
    const id = addPasskeyEntry(db, rootGroup(db), {
      url: 'https://www.example.com',
      rpName: 'Example',
      passkey: storedPasskey(),
    });
    const entry = findAnyEntry(db, id)!;
    expect(entry.fields.get('Title')).toBe('Example (Passkey)');
    expect(entry.fields.get('UserName')).toBe('user@example.com');
    expect(entry.fields.get('URL')).toBe('https://www.example.com');
    expect(entry.icon).toBe(PASSKEY_ICON);
    expect(entry.tags).toEqual([PASSKEY_TAG]);
    expect(entry.history).toHaveLength(0);
    for (const name of [
      KPEX_PASSKEY_CREDENTIAL_ID,
      KPEX_PASSKEY_PRIVATE_KEY_PEM,
      KPEX_PASSKEY_USER_HANDLE,
    ]) {
      expect(entry.fields.get(name), name).toBeInstanceOf(kdbxweb.ProtectedValue);
    }
    expect(entry.fields.get(KPEX_PASSKEY_FLAG_BE)).toBe('1');

    const reopened = await openVault(await saveVault(db), makeCredentials(TEST_PASSWORD));
    expect(readPasskey(findAnyEntry(reopened, id)!)).toEqual(storedPasskey());
  });

  it('uses the RP ID as the title when the page gave no name', () => {
    const db = vault();
    const id = addPasskeyEntry(db, rootGroup(db), {
      url: 'https://example.com',
      rpName: '',
      passkey: storedPasskey(),
    });
    expect(findAnyEntry(db, id)!.fields.get('Title')).toBe('example.com (Passkey)');
  });

  it("reads StrongBox's names first and treats missing flags as set", () => {
    const db = vault();
    const entry = addEntry(db, { title: 'StrongBox' });
    entry.fields.set(KPEX_PASSKEY_CREDENTIAL_ID, 'old-id');
    entry.fields.set(KPEX_PASSKEY_GENERATED_USER_ID, 'generated-id');
    entry.fields.set(KPXC_PASSKEY_USERNAME, 'strongbox user');
    entry.fields.set(KPEX_PASSKEY_PRIVATE_KEY_PEM, pem(EC_PKCS8));
    entry.fields.set('KPEX_PASSKEY_RELYING_PARTY', 'example.com');
    const passkey = readPasskey(entry)!;
    expect(passkey.credentialId).toBe('generated-id');
    expect(passkey.username).toBe('strongbox user');
    expect(passkey.backupEligible).toBe(true);
    expect(passkey.backupState).toBe(true);
    entry.fields.set(KPEX_PASSKEY_FLAG_BE, 'true');
    entry.fields.set('KPEX_PASSKEY_FLAG_BS', '0');
    expect(readPasskey(entry)).toMatchObject({ backupEligible: true, backupState: false });

    // Writing replaces the StrongBox copies, so a stale id cannot win.
    setEntryPasskey(db, entry, storedPasskey({ credentialId: 'new-id' }));
    expect(entry.fields.has(KPEX_PASSKEY_GENERATED_USER_ID)).toBe(false);
    expect(entry.fields.has(KPXC_PASSKEY_USERNAME)).toBe(false);
    expect(readPasskey(entry)!.credentialId).toBe('new-id');
    expect(entry.history).toHaveLength(1);
  });

  it('removes a passkey with its tag and keeps the old state in history', () => {
    const db = vault();
    const entry = addEntry(db, { title: 'Login', userName: 'user@example.com', password: 'pw' });
    entry.tags = ['work'];
    setEntryPasskey(db, entry, storedPasskey());
    expect(entry.tags).toEqual(['work', PASSKEY_TAG]);
    expect(hasPasskey(entry)).toBe(true);
    expect(removeEntryPasskey(db, entry)).toBe(true);
    expect(hasPasskey(entry)).toBe(false);
    expect(entry.tags).toEqual(['work']);
    expect(entry.history).toHaveLength(2);
    expect(readPasskey(entry.history[1]!)).not.toBeNull();
    expect(removeEntryPasskey(db, entry)).toBe(false);
  });

  it('finds passkeys for a sign-in the way getPasskeyAllowedEntries does', () => {
    const db = vault();
    const root = rootGroup(db);
    const a = addPasskeyEntry(db, root, {
      url: 'https://example.com',
      rpName: 'A',
      passkey: storedPasskey({ credentialId: 'a-_A' }),
    });
    const b = addPasskeyEntry(db, root, {
      url: 'https://example.com',
      rpName: 'B',
      passkey: storedPasskey({ credentialId: 'BBBB', username: 'other@example.com' }),
    });
    addPasskeyEntry(db, root, {
      url: 'https://example.org',
      rpName: 'C',
      passkey: storedPasskey({ rpId: 'example.org' }),
    });
    const hidden = addPasskeyEntry(db, root, {
      url: 'https://example.com',
      rpName: 'H',
      passkey: storedPasskey({ credentialId: 'CCCC' }),
    });
    applyEntryBrowserOptions(findAnyEntry(db, hidden)!, { hide: true });
    const recycled = addPasskeyEntry(db, root, {
      url: 'https://example.com',
      rpName: 'R',
      passkey: storedPasskey({ credentialId: 'DDDD' }),
    });
    recycleEntry(db, findAnyEntry(db, recycled)!);
    findAnyEntry(db, b)!.fields.delete(KPEX_PASSKEY_USER_HANDLE);

    expect(findPasskeys(db, 'example.com').map((c) => c.entryId)).toEqual([a]);
    expect(findPasskeys(db, 'example.com', ['BBBB', 'CCCC', 'DDDD']).map((c) => c.entryId)).toEqual(
      [b],
    );
    // The standard Base64 alphabet still matches.
    expect(findPasskeys(db, 'example.com', ['a+/A']).map((c) => c.entryId)).toEqual([a]);
    expect(findPasskeys(db, 'example.com', [])).toEqual([]);
    expect(findPasskeys(db, 'www.example.com')).toEqual([]);
    expect(findPasskeys(db, 'example.com', ['BBBB'])[0]).toEqual({
      entryId: b,
      title: 'B (Passkey)',
      username: 'other@example.com',
      groupName: 'Passkeys',
    });

    expect(isPasskeyExcluded(db, 'example.com', ['ZZZZ'])).toBe(false);
    expect(isPasskeyExcluded(db, 'example.com', ['ZZZZ', 'a-_A'])).toBe(true);
    expect(isPasskeyExcluded(db, 'example.com', ['DDDD'])).toBe(false);
    expect(passkeysForUser(db, 'example.com', 'VkdWemRDQlZjMlZ5').map((c) => c.entryId)).toEqual([
      a,
    ]);
    expect(passkeyForSigning(db, a, 'example.com')?.credentialId).toBe('a-_A');
    expect(passkeyForSigning(db, a, 'example.org')).toBeNull();
    expect(passkeyForSigning(db, recycled, 'example.com')).toBeNull();
  });

  it('normalises ids for comparison only', () => {
    expect(canonicalId('yrzFJ5lwcpTwYMOdXSmxF5b5cYQlqBMzbbU/d+oFLO8=')).toBe(KPXC_CREDENTIAL_ID);
    expect(canonicalId('not base64!')).toBe('not base64!');
  });
});

describe('.passkey files', () => {
  it('writes the file the way Qt does and reads it back', () => {
    const db = vault();
    const id = addPasskeyEntry(db, rootGroup(db), {
      url: 'https://example.com',
      rpName: 'Example',
      passkey: storedPasskey(),
    });
    const file = passkeyFileFromEntry(findAnyEntry(db, id)!)!;
    const text = serializePasskeyFile(file);
    expect(text.split('\n').slice(0, 2)).toEqual([
      '{',
      `    "credentialId": "${KPXC_CREDENTIAL_ID}",`,
    ]);
    expect(text.endsWith('}\n')).toBe(true);
    expect(Object.keys(JSON.parse(text))).toEqual([
      'credentialId',
      'privateKey',
      'relyingParty',
      'url',
      'userHandle',
      'username',
    ]);
    expect(parsePasskeyFile(text)).toEqual({ ok: true, file });
  });

  it('reports what is wrong with a file', () => {
    expect(parsePasskeyFile('not json')).toEqual({ ok: false, error: 'invalid' });
    expect(parsePasskeyFile('[]')).toEqual({ ok: false, error: 'invalid' });
    expect(parsePasskeyFile('{"url":"https://example.com"}')).toEqual({
      ok: false,
      error: 'missing_fields',
      missing: ['credentialId', 'privateKey', 'relyingParty', 'userHandle', 'username'],
    });
    const file = {
      credentialId: 'AAAA',
      privateKey: 'not a key',
      relyingParty: 'example.com',
      url: 'https://example.com',
      userHandle: 'AA',
      username: 'user@example.com',
    };
    expect(parsePasskeyFile(JSON.stringify(file))).toEqual({ ok: false, error: 'bad_private_key' });
    expect(parsePasskeyFile('x'.repeat(70_000))).toEqual({ ok: false, error: 'invalid' });
  });

  it('imports a file as a new entry or onto an existing one', () => {
    const db = vault();
    const file = {
      credentialId: KPXC_CREDENTIAL_ID,
      privateKey: pem(EC_PKCS8),
      relyingParty: 'webauthn.io',
      url: 'https://webauthn.io',
      userHandle: 'VkdWemRDQlZjMlZ5',
      username: 'Test User',
    };
    const id = importPasskeyFile(db, file, { group: importedPasskeysGroup(db) });
    const entry = findAnyEntry(db, id)!;
    expect(entry.parentGroup?.name).toBe('Imported Passkeys');
    expect(entry.fields.get('Title')).toBe('webauthn.io (Passkey)');
    expect(importedPasskeysGroup(db)).toBe(entry.parentGroup);
    expect(passkeyFileFromEntry(entry)).toEqual(file);

    const login = addEntry(db, { title: 'Existing', userName: 'u', password: 'p' });
    expect(importPasskeyFile(db, file, { entry: login })).toBe(login.uuid.id);
    expect(readPasskey(login)?.rpId).toBe('webauthn.io');
    expect(login.fields.get('Title')).toBe('Existing');
  });

  it('names files safely and zips several', () => {
    expect(passkeyFileName('a/b\\c:d*e?"f<g>h|')).toBe('a_b_cdefgh.passkey');
    expect(passkeyFileName('  ')).toBe('passkey.passkey');
    const file = parsePasskeyFile(
      serializePasskeyFile({
        credentialId: 'AAAA',
        privateKey: pem(EC_PKCS8),
        relyingParty: 'example.com',
        url: '',
        userHandle: '',
        username: '',
      }),
    );
    if (!file.ok) throw new Error('fixture');
    const zip = unzipSync(
      passkeyZip([
        { title: 'Example', file: file.file },
        { title: 'example', file: file.file },
        { title: 'Other', file: file.file },
      ]),
    );
    expect(Object.keys(zip).sort()).toEqual([
      'Example.passkey',
      'Other.passkey',
      'example (2).passkey',
    ]);
  });
});

describe('passkey attributes (the entry editor works on unsaved rows)', () => {
  /** Looks rows up by name, as the editor does with its unsaved attributes. */
  function lookup(rows: ReadonlyArray<{ name: string; value: string }>): AttributeLookup {
    return (name) => rows.find((row) => row.name === name)?.value;
  }

  it('knows which attributes belong to a passkey', () => {
    for (const name of [
      KPEX_PASSKEY_USERNAME,
      KPEX_PASSKEY_CREDENTIAL_ID,
      KPEX_PASSKEY_PRIVATE_KEY_PEM,
      KPEX_PASSKEY_FLAG_BS,
      KPEX_PASSKEY_GENERATED_USER_ID,
      KPXC_PASSKEY_USERNAME,
      'KPEX_PASSKEY_SOMETHING_NEW',
    ]) {
      expect(isPasskeyAttribute(name), name).toBe(true);
    }
    for (const name of ['Title', 'KP2A_URL', 'KPXC_PASSKEY', 'kpex_passkey_username', 'otp']) {
      expect(isPasskeyAttribute(name), name).toBe(false);
    }
  });

  it('writes the rows addPasskeyToEntry writes and reads them back', () => {
    const passkey = storedPasskey({ backupState: false });
    const rows = passkeyAttributes(passkey);
    expect(rows.map((row) => [row.name, row.protected])).toEqual([
      [KPEX_PASSKEY_USERNAME, false],
      [KPEX_PASSKEY_CREDENTIAL_ID, true],
      [KPEX_PASSKEY_PRIVATE_KEY_PEM, true],
      [KPEX_PASSKEY_RELYING_PARTY, false],
      [KPEX_PASSKEY_USER_HANDLE, true],
      [KPEX_PASSKEY_FLAG_BE, false],
      [KPEX_PASSKEY_FLAG_BS, false],
    ]);
    expect(lookup(rows)(KPEX_PASSKEY_FLAG_BE)).toBe('1');
    expect(lookup(rows)(KPEX_PASSKEY_FLAG_BS)).toBe('0');
    expect(passkeyFromAttributes(lookup(rows))).toEqual(passkey);

    // The rows and an entry with them read the same.
    const db = vault();
    const entry = addEntry(db, { title: 'Rows' });
    for (const row of rows) entry.fields.set(row.name, row.value);
    expect(readPasskey(entry)).toEqual(passkey);
  });

  it('needs a credential id, a private key and a relying party to sign', () => {
    const rows = passkeyAttributes(storedPasskey());
    for (const name of [
      KPEX_PASSKEY_CREDENTIAL_ID,
      KPEX_PASSKEY_PRIVATE_KEY_PEM,
      KPEX_PASSKEY_RELYING_PARTY,
    ]) {
      const without = rows.filter((row) => row.name !== name);
      expect(passkeyFromAttributes(lookup(without)), name).toBeNull();
      const empty = rows.map((row) => (row.name === name ? { ...row, value: '' } : row));
      expect(passkeyFromAttributes(lookup(empty)), name).toBeNull();
    }
    // No user handle or user name is still a passkey (KeePassXC allows both).
    const minimal = rows.filter(
      (row) => row.name !== KPEX_PASSKEY_USER_HANDLE && row.name !== KPEX_PASSKEY_USERNAME,
    );
    expect(passkeyFromAttributes(lookup(minimal))).toMatchObject({ userHandle: '', username: '' });
  });

  it("prefers StrongBox's names for the credential id and the user name", () => {
    const rows = [
      { name: KPEX_PASSKEY_CREDENTIAL_ID, value: 'kpex-id' },
      { name: KPEX_PASSKEY_USERNAME, value: 'kpex user' },
    ];
    expect(credentialIdOf(lookup(rows))).toBe('kpex-id');
    expect(passkeyUsernameOf(lookup(rows))).toBe('kpex user');
    const strongbox = [
      ...rows,
      { name: KPEX_PASSKEY_GENERATED_USER_ID, value: 'generated-id' },
      { name: KPXC_PASSKEY_USERNAME, value: 'strongbox user' },
    ];
    expect(credentialIdOf(lookup(strongbox))).toBe('generated-id');
    expect(passkeyUsernameOf(lookup(strongbox))).toBe('strongbox user');
    expect(credentialIdOf(lookup([]))).toBe('');
    expect(passkeyUsernameOf(lookup([]))).toBe('');
  });

  it('makes a .passkey file from rows and the URL being edited', () => {
    const rows = passkeyAttributes(storedPasskey());
    expect(passkeyFileFromAttributes(lookup(rows), 'https://login.example.com')).toEqual({
      credentialId: KPXC_CREDENTIAL_ID,
      privateKey: pem(EC_PKCS8),
      relyingParty: 'example.com',
      url: 'https://login.example.com',
      userHandle: 'VkdWemRDQlZjMlZ5',
      username: 'user@example.com',
    });
    const keyless = rows.filter((row) => row.name !== KPEX_PASSKEY_PRIVATE_KEY_PEM);
    expect(passkeyFileFromAttributes(lookup(keyless), 'https://example.com')).toBeNull();
  });

  it('reads a file as a passkey with both backup flags set, as KeePassXC imports it', () => {
    const file: PasskeyFile = {
      credentialId: 'AAAA',
      privateKey: pem(EC_PKCS8),
      relyingParty: 'example.com',
      url: 'https://example.com',
      userHandle: 'AQID',
      username: 'user@example.com',
    };
    expect(storedPasskeyFromFile(file)).toEqual({
      rpId: 'example.com',
      username: 'user@example.com',
      credentialId: 'AAAA',
      userHandle: 'AQID',
      privateKeyPem: pem(EC_PKCS8),
      backupEligible: true,
      backupState: true,
    });
  });

  it("removes StrongBox's user name too, and nothing from an entry without a passkey", () => {
    const db = vault();
    const plain = addEntry(db, { title: 'Plain', userName: 'u', password: 'p' });
    expect(removeEntryPasskey(db, plain)).toBe(false);
    expect(plain.history).toHaveLength(0);

    const strongbox = addEntry(db, { title: 'StrongBox leftover' });
    strongbox.fields.set(KPXC_PASSKEY_USERNAME, 'strongbox user');
    expect(hasPasskey(strongbox)).toBe(false);
    expect(removeEntryPasskey(db, strongbox)).toBe(true);
    expect(strongbox.fields.has(KPXC_PASSKEY_USERNAME)).toBe(false);
    expect(strongbox.history).toHaveLength(1);
  });
});

describe('reading picked .passkey files and zips', () => {
  const encoder = new TextEncoder();
  const fileText = (overrides: Partial<PasskeyFile> = {}) =>
    serializePasskeyFile({
      credentialId: KPXC_CREDENTIAL_ID,
      privateKey: pem(EC_PKCS8),
      relyingParty: 'example.com',
      url: 'https://example.com',
      userHandle: 'VkdWemRDQlZjMlZ5',
      username: 'user@example.com',
      ...overrides,
    });

  it('reads single files, with what is wrong with each', () => {
    const reads = readPasskeyFiles([
      { name: 'good.passkey', bytes: encoder.encode(fileText()) },
      // A byte order mark from an editor is fine.
      { name: 'bom.passkey', bytes: encoder.encode(`﻿${fileText({ username: 'bom' })}`) },
      { name: 'notes.txt', bytes: encoder.encode('not json') },
      { name: 'partial.passkey', bytes: encoder.encode('{"relyingParty":"example.com"}') },
      { name: 'huge.passkey', bytes: new Uint8Array(MAX_PASSKEY_FILE_BYTES + 1).fill(0x20) },
    ]);
    expect(reads.map((read) => read.name)).toEqual([
      'good.passkey',
      'bom.passkey',
      'notes.txt',
      'partial.passkey',
      'huge.passkey',
    ]);
    expect(reads[0]!.result).toEqual(parsePasskeyFile(fileText()));
    expect(reads[0]!.result.ok).toBe(true);
    expect(reads[1]!.result).toMatchObject({ ok: true, file: { username: 'bom' } });
    expect(reads[2]!.result).toEqual({ ok: false, error: 'invalid' });
    expect(reads[3]!.result).toMatchObject({ ok: false, error: 'missing_fields' });
    expect(reads[4]!.result).toEqual({ ok: false, error: 'invalid' });
  });

  it('reads back the zip this app exports', () => {
    const one = parsePasskeyFile(fileText({ username: 'one@example.com' }));
    const two = parsePasskeyFile(fileText({ username: 'two@example.com' }));
    if (!one.ok || !two.ok) throw new Error('fixture');
    const reads = readPasskeyFiles([
      {
        name: 'Personal passkeys.zip',
        bytes: passkeyZip([
          { title: 'Example', file: one.file },
          { title: 'Example', file: two.file },
        ]),
      },
    ]);
    expect(reads).toEqual([
      { name: 'Example (2).passkey', result: { ok: true, file: two.file } },
      { name: 'Example.passkey', result: { ok: true, file: one.file } },
    ]);
  });

  it('takes only .passkey files of a sensible size from a zip, by name', () => {
    const zip = zipSync({
      'nested/Beta.passkey': encoder.encode(fileText({ username: 'beta' })),
      'Alpha.passkey': encoder.encode(fileText({ username: 'alpha' })),
      'readme.txt': encoder.encode('hello'),
      'big.passkey': new Uint8Array(MAX_PASSKEY_FILE_BYTES + 1).fill(0x20),
      'Broken.passkey': encoder.encode('{'),
    });
    const reads = readPasskeyFiles([{ name: 'export.zip', bytes: zip }]);
    expect(reads.map((read) => read.name)).toEqual([
      'Alpha.passkey',
      'Broken.passkey',
      'Beta.passkey',
    ]);
    expect(reads.map((read) => read.result.ok)).toEqual([true, false, true]);
  });

  it('stops after the most files a zip may hold', () => {
    const contents: Record<string, Uint8Array> = {};
    for (let i = 0; i <= MAX_PASSKEY_ZIP_FILES; i++) {
      contents[`${String(i).padStart(4, '0')}.passkey`] = encoder.encode('{}');
    }
    const reads = readPasskeyFiles([{ name: 'many.zip', bytes: zipSync(contents, { level: 0 }) }]);
    expect(reads).toHaveLength(MAX_PASSKEY_ZIP_FILES);
  });

  it('names an unreadable zip, or one without passkeys, as one invalid file', () => {
    const empty = zipSync({ 'readme.txt': encoder.encode('hello') });
    const corrupt = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(
      readPasskeyFiles([
        { name: 'empty.zip', bytes: empty },
        { name: 'corrupt.zip', bytes: corrupt },
      ]),
    ).toEqual([
      { name: 'empty.zip', result: { ok: false, error: 'invalid' } },
      { name: 'corrupt.zip', result: { ok: false, error: 'invalid' } },
    ]);
  });
});

describe('passkeys report', () => {
  it('lists live entries with a passkey private key (ReportsWidgetPasskeys)', () => {
    const db = vault();
    const id = addPasskeyEntry(db, rootGroup(db), {
      url: 'https://example.com',
      rpName: 'Example',
      passkey: storedPasskey(),
    });
    findAnyEntry(db, id)!.fields.set('KP2A_URL', 'https://login.example.com');
    const gone = addPasskeyEntry(db, rootGroup(db), {
      url: 'https://example.com',
      rpName: 'Gone',
      passkey: storedPasskey(),
    });
    recycleEntry(db, findAnyEntry(db, gone)!);
    addEntry(db, { title: 'Plain login', url: 'https://example.com' });
    expect(passkeyReport(db)).toEqual([
      {
        id,
        title: 'Example (Passkey)',
        path: 'Passkeys',
        groupId: rootGroup(db).uuid.id,
        username: 'user@example.com',
        relyingParty: 'example.com',
        urls: ['https://example.com', 'https://login.example.com'],
        expired: false,
      },
    ]);
  });
});
