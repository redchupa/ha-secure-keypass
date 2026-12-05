/**
 * The authenticator side of WebAuthn for a passkey kept in the vault:
 * client data, authenticator data, the "none" attestation object, and the
 * JSON form of the registration and assertion responses the page receives
 * (WebAuthn Level 3 §5.2, §6.1, §6.5; `PublicKeyCredential.toJSON()` shape).
 *
 * Port of parts of KeePassXC src/browser/BrowserPasskeys.cpp and
 * src/browser/PasskeyUtils.cpp, Copyright (C) KeePassXC Team,
 * GPL-3.0-or-later. Differences, on purpose (PLAN.md M8):
 * - the AAGUID is all zeros (an anonymous authenticator), not KeePassXC's;
 * - no extension data in authenticator data and no ED flag; only the
 *   client-side `credProps` result is given;
 * - `authenticatorData` of a registration is the full authenticator data.
 */
import { concatBytes, fromBase64Any, randomBytes, sha256, toBase64Url } from './bytes';
import { decodeCborPrefix, encodeCbor, type CborKey, type CborValue } from './cbor';
import {
  generateCredentialKey,
  importCredentialKey,
  signWithKey,
  type CredentialKey,
  type PasskeyAlgorithm,
} from './keys';

/** Authenticator data flags (WebAuthn §6.1). */
export const FLAG_UP = 0x01;
export const FLAG_UV = 0x04;
export const FLAG_BE = 0x08;
export const FLAG_BS = 0x10;
export const FLAG_AT = 0x40;
export const FLAG_ED = 0x80;

/** A new credential id is 32 random bytes (KeePassXC ID_BYTES). */
export const CREDENTIAL_ID_BYTES = 32;
/** Bytes in an AAGUID; ours is all zeros, an anonymous authenticator. */
const AAGUID_BYTES = 16;

export type Attachment = 'platform' | 'cross-platform';

/**
 * CollectedClientData serialised in the order WebAuthn §5.8.1.1 fixes
 * (PasskeyUtils::buildClientDataJson). Cross-origin frames are not served,
 * so `crossOrigin` is always false.
 */
export function clientDataJson(
  type: 'webauthn.create' | 'webauthn.get',
  challenge: string,
  origin: string,
): string {
  return `{"type":${JSON.stringify(type)},"challenge":${JSON.stringify(challenge)},"origin":${JSON.stringify(origin)},"crossOrigin":false}`;
}

export interface AttestedCredential {
  aaguid: Uint8Array;
  credentialId: Uint8Array;
  cosePublicKey: Uint8Array;
}

/**
 * rpIdHash ‖ flags ‖ signCount (always 0, KeePassXC keeps no counter)
 * ‖ attested credential data when there is one.
 */
export async function authenticatorData(
  rpId: string,
  flags: number,
  attested?: AttestedCredential,
): Promise<Uint8Array<ArrayBuffer>> {
  const header = concatBytes(await sha256(rpId), [flags & 0xff], [0, 0, 0, 0]);
  if (!attested) return header;
  const length = attested.credentialId.length;
  return concatBytes(
    header,
    attested.aaguid,
    [length >> 8, length & 0xff],
    attested.credentialId,
    attested.cosePublicKey,
  );
}

/** The "none" attestation object (BrowserCbor::cborEncodeAttestation). */
export function attestationObject(authData: Uint8Array): Uint8Array<ArrayBuffer> {
  const map = new Map<CborKey, CborValue>();
  map.set('fmt', 'none').set('attStmt', new Map()).set('authData', authData);
  return encodeCbor(map);
}

export interface ParsedAuthenticatorData {
  rpIdHash: Uint8Array;
  flags: number;
  signCount: number;
  attested?: {
    aaguid: Uint8Array;
    credentialId: Uint8Array;
    publicKey: CborValue;
  };
  extensions?: CborValue;
}

/** Reads authenticator data back (BrowserPasskeys::parseAuthData); for tests and checks. */
export function parseAuthenticatorData(bytes: Uint8Array): ParsedAuthenticatorData {
  if (bytes.length < 37) throw new Error('authenticator data too short');
  const flags = bytes[32]!;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parsed: ParsedAuthenticatorData = {
    rpIdHash: bytes.slice(0, 32),
    flags,
    signCount: view.getUint32(33),
  };
  let pos = 37;
  if (flags & FLAG_AT) {
    if (bytes.length < pos + 18) throw new Error('attested credential data too short');
    const aaguid = bytes.slice(pos, pos + 16);
    const idLength = view.getUint16(pos + 16);
    const credentialId = bytes.slice(pos + 18, pos + 18 + idLength);
    if (credentialId.length !== idLength) throw new Error('credential id too short');
    const [publicKey, next] = decodeCborPrefix(bytes, pos + 18 + idLength);
    parsed.attested = { aaguid, credentialId, publicKey };
    pos = next;
  }
  if (flags & FLAG_ED) {
    const [extensions, next] = decodeCborPrefix(bytes, pos);
    parsed.extensions = extensions;
    pos = next;
  }
  if (pos !== bytes.length) throw new Error('trailing bytes after authenticator data');
  return parsed;
}

/** What the page asked for when making a passkey, already checked. */
export interface RegistrationRequest {
  /** From the service worker's `sender` (I4). */
  origin: string;
  rpId: string;
  /** base64url, as it goes into the client data. */
  challenge: string;
  alg: PasskeyAlgorithm;
  attachment: Attachment;
  /** The page asked for the `credProps` extension. */
  credProps: boolean;
}

/** `RegistrationResponseJSON` (WebAuthn §5.1, `toJSON()`); binary fields in base64url. */
export interface RegistrationResponseJSON {
  id: string;
  rawId: string;
  type: 'public-key';
  authenticatorAttachment: Attachment;
  clientExtensionResults: { credProps?: { rk: boolean } };
  response: {
    clientDataJSON: string;
    attestationObject: string;
    authenticatorData: string;
    publicKey: string;
    publicKeyAlgorithm: PasskeyAlgorithm;
    transports: string[];
  };
}

export interface NewPasskey {
  /** base64url, also `response.id`. */
  credentialId: string;
  privateKeyPem: string;
  response: RegistrationResponseJSON;
}

/** Fixed inputs that make a registration reproducible (KeePassXC's TestingVariables). */
export interface RegistrationFixture {
  credentialId?: Uint8Array;
  key?: CredentialKey;
  aaguid?: Uint8Array;
}

/**
 * Makes a passkey (BrowserPasskeys::buildRegisterPublicKeyCredential): a key
 * pair, a random credential id, authenticator data with UP, UV, BE, BS and
 * AT, and a "none" attestation.
 */
export async function registerPasskey(
  request: RegistrationRequest,
  fixture: RegistrationFixture = {},
): Promise<NewPasskey> {
  const key = fixture.key ?? (await generateCredentialKey(request.alg));
  const credentialId = fixture.credentialId ?? randomBytes(CREDENTIAL_ID_BYTES);
  const authData = await authenticatorData(
    request.rpId,
    FLAG_UP | FLAG_UV | FLAG_BE | FLAG_BS | FLAG_AT,
    {
      aaguid: fixture.aaguid ?? new Uint8Array(AAGUID_BYTES),
      credentialId,
      cosePublicKey: key.cosePublicKey,
    },
  );
  const clientData = clientDataJson('webauthn.create', request.challenge, request.origin);
  const id = toBase64Url(credentialId);
  return {
    credentialId: id,
    privateKeyPem: key.privateKeyPem,
    response: {
      id,
      rawId: id,
      type: 'public-key',
      authenticatorAttachment: request.attachment,
      clientExtensionResults: request.credProps ? { credProps: { rk: true } } : {},
      response: {
        clientDataJSON: toBase64Url(new TextEncoder().encode(clientData)),
        attestationObject: toBase64Url(attestationObject(authData)),
        authenticatorData: toBase64Url(authData),
        publicKey: toBase64Url(key.spki),
        publicKeyAlgorithm: key.alg,
        transports: ['internal'],
      },
    },
  };
}

/** What the page asked for when signing in, already checked. */
export interface AssertionRequest {
  origin: string;
  rpId: string;
  challenge: string;
}

/** The parts of a stored passkey an assertion needs. */
export interface AssertionKey {
  credentialId: string;
  userHandle: string;
  privateKeyPem: string;
  backupEligible: boolean;
  backupState: boolean;
}

/** `AuthenticationResponseJSON`; binary fields in base64url. */
export interface AssertionResponseJSON {
  id: string;
  rawId: string;
  type: 'public-key';
  authenticatorAttachment: 'platform';
  clientExtensionResults: Record<string, never>;
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle: string | null;
  };
}

/**
 * Signs in with a stored passkey (BrowserPasskeys::buildGetPublicKeyCredential):
 * authenticator data with UP, UV and the entry's BE and BS flags, signed over
 * authenticatorData ‖ SHA-256(clientDataJSON).
 */
export async function assertPasskey(
  request: AssertionRequest,
  passkey: AssertionKey,
): Promise<AssertionResponseJSON> {
  const signingKey = await importCredentialKey(passkey.privateKeyPem);
  const flags =
    FLAG_UP |
    FLAG_UV |
    (passkey.backupEligible ? FLAG_BE : 0) |
    (passkey.backupState ? FLAG_BS : 0);
  const authData = await authenticatorData(request.rpId, flags);
  const clientData = new TextEncoder().encode(
    clientDataJson('webauthn.get', request.challenge, request.origin),
  );
  const signature = await signWithKey(signingKey, concatBytes(authData, await sha256(clientData)));
  const rawId = fromBase64Any(passkey.credentialId);
  const id = rawId ? toBase64Url(rawId) : passkey.credentialId;
  const userHandle = passkey.userHandle ? fromBase64Any(passkey.userHandle) : null;
  return {
    id,
    rawId: id,
    type: 'public-key',
    authenticatorAttachment: 'platform',
    clientExtensionResults: {},
    response: {
      clientDataJSON: toBase64Url(clientData),
      authenticatorData: toBase64Url(authData),
      signature: toBase64Url(signature),
      userHandle: userHandle && userHandle.length > 0 ? toBase64Url(userHandle) : null,
    },
  };
}
