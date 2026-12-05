/**
 * Passkey key pairs with WebCrypto only (I7): ES256 (ECDSA P-256 with
 * SHA-256), RS256 (RSASSA-PKCS1-v1_5, 2048 bits, e = 65537, SHA-256) and EdDSA
 * (Ed25519, where the browser has it).
 *
 * Private keys are kept the way KeePassXC keeps them: PKCS #8 in PEM with
 * 64-character lines (`KPEX_PASSKEY_PRIVATE_KEY_PEM`), so a passkey made here
 * signs in KeePassXC and one made there signs here. Public keys go to the
 * relying party as a COSE_Key laid out like KeePassXC's.
 *
 * Port of parts of KeePassXC src/browser/BrowserPasskeys.cpp and
 * src/browser/BrowserCbor.cpp, Copyright (C) KeePassXC Team,
 * GPL-3.0-or-later.
 */
import { fromBase64Any, toBase64 } from './bytes';
import { encodeCbor, type CborKey, type CborValue } from './cbor';

/** COSE algorithm identifiers (IANA "COSE Algorithms"). */
export const ALG_ES256 = -7;
export const ALG_EDDSA = -8;
export const ALG_RS256 = -257;
export type PasskeyAlgorithm = typeof ALG_ES256 | typeof ALG_EDDSA | typeof ALG_RS256;

export function isPasskeyAlgorithm(value: unknown): value is PasskeyAlgorithm {
  return value === ALG_ES256 || value === ALG_EDDSA || value === ALG_RS256;
}

/** COSE key types and curves (RFC 9053). */
const KTY_OKP = 1;
const KTY_EC2 = 2;
const KTY_RSA = 3;
const CRV_P256 = 1;
const CRV_ED25519 = 6;

const RSA_BITS = 2048;
const RSA_EXPONENT = new Uint8Array([0x01, 0x00, 0x01]);

const EC_KEY = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const EC_SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const;
const RSA_KEY = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;
const ED_KEY = { name: 'Ed25519' } as const;

const PEM_LABEL = 'PRIVATE KEY';
/** The PKCS#8 PEM header line (BEGIN + PEM_LABEL), KeePassXC KPEX_PASSKEY_PRIVATE_KEY_START. */
export const PEM_BEGIN = `-----BEGIN ${PEM_LABEL}-----`;
/** The matching footer line (END + PEM_LABEL), KeePassXC KPEX_PASSKEY_PRIVATE_KEY_END. */
export const PEM_END = `-----END ${PEM_LABEL}-----`;

export class PasskeyKeyError extends Error {
  constructor(readonly code: 'malformed_pem' | 'unsupported_key' | 'unsupported_algorithm') {
    super(code);
    this.name = 'PasskeyKeyError';
  }
}

let ed25519: Promise<boolean> | undefined;

/** Whether this browser's WebCrypto signs with Ed25519 (Chrome 137 and later). */
export function ed25519Available(): Promise<boolean> {
  ed25519 ??= Promise.resolve()
    .then(() => crypto.subtle.generateKey(ED_KEY, false, ['sign', 'verify']))
    .then(
      () => true,
      () => false,
    );
  return ed25519;
}

/** The algorithms this browser can make passkeys with, in KeePassXC's order of preference. */
export async function supportedAlgorithms(): Promise<PasskeyAlgorithm[]> {
  return (await ed25519Available()) ? [ALG_ES256, ALG_RS256, ALG_EDDSA] : [ALG_ES256, ALG_RS256];
}

/** A new credential key pair. */
export interface CredentialKey {
  alg: PasskeyAlgorithm;
  /** PKCS #8 PEM in KeePassXC's layout; goes into the vault. */
  privateKeyPem: string;
  /** COSE_Key for the attested credential data. */
  cosePublicKey: Uint8Array<ArrayBuffer>;
  /** SubjectPublicKeyInfo DER, for `AuthenticatorAttestationResponse.getPublicKey()`. */
  spki: Uint8Array<ArrayBuffer>;
}

/**
 * The COSE_Key KeePassXC writes (BrowserCbor::cborEncodePublicKey): EC2 with
 * x and y, RSA with n and e, OKP with the raw Ed25519 public key.
 */
export function coseKey(
  alg: PasskeyAlgorithm,
  first: Uint8Array,
  second?: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const map = new Map<CborKey, CborValue>();
  if (alg === ALG_ES256) {
    if (!second) throw new PasskeyKeyError('unsupported_key');
    map.set(1, KTY_EC2).set(3, alg).set(-1, CRV_P256).set(-2, first).set(-3, second);
  } else if (alg === ALG_RS256) {
    if (!second) throw new PasskeyKeyError('unsupported_key');
    map.set(1, KTY_RSA).set(3, alg).set(-1, first).set(-2, second);
  } else {
    map.set(1, KTY_OKP).set(3, alg).set(-1, CRV_ED25519).set(-2, first);
  }
  return encodeCbor(map);
}

async function generatePair(alg: PasskeyAlgorithm): Promise<CryptoKeyPair> {
  const usages: KeyUsage[] = ['sign', 'verify'];
  if (alg === ALG_ES256) return crypto.subtle.generateKey(EC_KEY, true, usages);
  if (alg === ALG_RS256) {
    return crypto.subtle.generateKey(
      { ...RSA_KEY, modulusLength: RSA_BITS, publicExponent: RSA_EXPONENT },
      true,
      usages,
    );
  }
  if (!(await ed25519Available())) throw new PasskeyKeyError('unsupported_algorithm');
  return (await crypto.subtle.generateKey(ED_KEY, true, usages)) as CryptoKeyPair;
}

function jwkBytes(value: string | undefined): Uint8Array {
  const bytes = value === undefined ? null : fromBase64Any(value);
  if (!bytes) throw new PasskeyKeyError('unsupported_key');
  return bytes;
}

async function cosePublicKeyOf(
  alg: PasskeyAlgorithm,
  publicKey: CryptoKey,
): Promise<Uint8Array<ArrayBuffer>> {
  if (alg === ALG_EDDSA) {
    return coseKey(alg, new Uint8Array(await crypto.subtle.exportKey('raw', publicKey)));
  }
  const jwk = await crypto.subtle.exportKey('jwk', publicKey);
  return alg === ALG_ES256
    ? coseKey(alg, jwkBytes(jwk.x), jwkBytes(jwk.y))
    : coseKey(alg, jwkBytes(jwk.n), jwkBytes(jwk.e));
}

/** Makes a key pair (BrowserPasskeys::buildCredentialPrivateKey). */
export async function generateCredentialKey(alg: PasskeyAlgorithm): Promise<CredentialKey> {
  const pair = await generatePair(alg);
  const [pkcs8, spki, cosePublicKey] = await Promise.all([
    crypto.subtle.exportKey('pkcs8', pair.privateKey),
    crypto.subtle.exportKey('spki', pair.publicKey),
    cosePublicKeyOf(alg, pair.publicKey),
  ]);
  return {
    alg,
    privateKeyPem: derToPem(new Uint8Array(pkcs8)),
    cosePublicKey,
    spki: new Uint8Array(spki),
  };
}

/** PKCS #8 DER as PEM the way Botan writes it: 64-character lines, final newline. */
export function derToPem(der: Uint8Array): string {
  const lines = toBase64(der).match(/.{1,64}/g) ?? [];
  return `${PEM_BEGIN}\n${lines.join('\n')}\n${PEM_END}\n`;
}

/**
 * PEM to DER. Line breaks are optional (KeePassXC's own test keys have none)
 * and surrounding whitespace is ignored.
 */
export function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
  const text = pem.trim();
  if (!text.startsWith(PEM_BEGIN) || !text.endsWith(PEM_END)) {
    throw new PasskeyKeyError('malformed_pem');
  }
  const body = text.slice(PEM_BEGIN.length, text.length - PEM_END.length).replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) throw new PasskeyKeyError('malformed_pem');
  const der = fromBase64Any(body);
  if (!der || der.length === 0) throw new PasskeyKeyError('malformed_pem');
  return der;
}

/** Whether text looks like a stored key, as KeePassXC's importer checks it. */
export function looksLikePrivateKeyPem(text: string): boolean {
  return text.startsWith(PEM_BEGIN) && text.trim().endsWith(PEM_END);
}

/** A stored private key, ready to sign. */
export interface SigningKey {
  alg: PasskeyAlgorithm;
  key: CryptoKey;
}

const IMPORTS: ReadonlyArray<
  readonly [PasskeyAlgorithm, EcKeyImportParams | RsaHashedImportParams | Algorithm]
> = [
  [ALG_ES256, EC_KEY],
  [ALG_EDDSA, ED_KEY],
  [ALG_RS256, RSA_KEY],
];

/**
 * Reads a stored private key. The algorithm is whichever WebCrypto accepts
 * the PKCS #8 data as: P-256 first, then Ed25519, then RSA.
 */
export async function importCredentialKey(pem: string): Promise<SigningKey> {
  const der = pemToDer(pem);
  for (const [alg, params] of IMPORTS) {
    try {
      return { alg, key: await crypto.subtle.importKey('pkcs8', der, params, false, ['sign']) };
    } catch {
      // Not this algorithm (or not supported here); try the next one.
    }
  }
  throw new PasskeyKeyError('unsupported_key');
}

/**
 * Signs `data` (BrowserPasskeys::buildSignature): ES256 signatures are DER
 * as WebAuthn requires, RS256 and EdDSA are raw.
 */
export async function signWithKey(
  signingKey: SigningKey,
  data: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
  const input = new Uint8Array(data);
  if (signingKey.alg === ALG_ES256) {
    const raw = new Uint8Array(await crypto.subtle.sign(EC_SIGN, signingKey.key, input));
    return ecdsaSignatureToDer(raw);
  }
  const params = signingKey.alg === ALG_RS256 ? RSA_KEY : ED_KEY;
  return new Uint8Array(await crypto.subtle.sign(params, signingKey.key, input));
}

function derInteger(half: Uint8Array): number[] {
  let start = 0;
  while (start < half.length - 1 && half[start] === 0) start++;
  const bytes = [...half.subarray(start)];
  if (bytes[0]! & 0x80) bytes.unshift(0);
  return [0x02, bytes.length, ...bytes];
}

/** WebCrypto's r‖s ECDSA signature as the DER `Ecdsa-Sig-Value` WebAuthn uses. */
export function ecdsaSignatureToDer(raw: Uint8Array): Uint8Array<ArrayBuffer> {
  if (raw.length !== 64) throw new PasskeyKeyError('unsupported_key');
  const r = derInteger(raw.subarray(0, 32));
  const s = derInteger(raw.subarray(32));
  return Uint8Array.from([0x30, r.length + s.length, ...r, ...s]);
}

/** The DER `Ecdsa-Sig-Value` back to r‖s (for verifying with WebCrypto). */
export function ecdsaSignatureFromDer(der: Uint8Array): Uint8Array<ArrayBuffer> {
  const fail = (): never => {
    throw new PasskeyKeyError('unsupported_key');
  };
  if (der[0] !== 0x30 || der[1] !== der.length - 2) fail();
  const out = new Uint8Array(64);
  let pos = 2;
  for (const target of [0, 32]) {
    if (der[pos] !== 0x02) fail();
    const length = der[pos + 1]!;
    let value = der.subarray(pos + 2, pos + 2 + length);
    if (value.length !== length) fail();
    while (value.length > 32 && value[0] === 0) value = value.subarray(1);
    if (value.length > 32) fail();
    out.set(value, target + 32 - value.length);
    pos += 2 + length;
  }
  if (pos !== der.length) fail();
  return out;
}
