/**
 * The CBOR subset WebAuthn needs (RFC 8949): unsigned and negative integers,
 * byte and text strings, arrays, maps, booleans and null, with definite
 * lengths only. A map keeps the order its entries were added in; callers add
 * keys in CTAP2 canonical order (COSE keys 1, 3, -1, -2, -3; "fmt", "attStmt",
 * "authData"), the same order KeePassXC writes (src/browser/BrowserCbor.cpp).
 *
 * The decoder reads what the encoder writes and rejects the rest (tags,
 * floats, indefinite lengths, duplicate keys, trailing bytes), so a COSE key
 * or an attestation object can be checked byte for byte in tests.
 */

export type CborKey = number | string;
export type CborValue =
  number | string | boolean | null | Uint8Array | CborValue[] | Map<CborKey, CborValue>;

export class CborError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CborError';
  }
}

/** Deep enough for any WebAuthn structure, shallow enough to stop runaway input. */
const MAX_DEPTH = 16;

const MAJOR_UNSIGNED = 0;
const MAJOR_NEGATIVE = 1;
const MAJOR_BYTES = 2;
const MAJOR_TEXT = 3;
const MAJOR_ARRAY = 4;
const MAJOR_MAP = 5;
const MAJOR_TAG = 6;
const MAJOR_SIMPLE = 7;

const FALSE = 0xf4;
const TRUE = 0xf5;
const NULL = 0xf6;

const TWO_32 = 0x1_0000_0000;

export function encodeCbor(value: CborValue): Uint8Array<ArrayBuffer> {
  const out: number[] = [];
  write(out, value, 0);
  return Uint8Array.from(out);
}

function head(out: number[], major: number, length: number): void {
  const type = major << 5;
  if (length < 24) {
    out.push(type | length);
  } else if (length < 0x100) {
    out.push(type | 24, length);
  } else if (length < 0x1_0000) {
    out.push(type | 25, length >> 8, length & 0xff);
  } else if (length < TWO_32) {
    out.push(type | 26, ...uint32(length));
  } else {
    out.push(type | 27, ...uint32(Math.floor(length / TWO_32)), ...uint32(length % TWO_32));
  }
}

function uint32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function write(out: number[], value: CborValue, depth: number): void {
  if (depth > MAX_DEPTH) throw new CborError('nested too deeply');
  if (value === null) {
    out.push(NULL);
  } else if (typeof value === 'boolean') {
    out.push(value ? TRUE : FALSE);
  } else if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new CborError('only safe integers are supported');
    if (value >= 0) head(out, MAJOR_UNSIGNED, value);
    else head(out, MAJOR_NEGATIVE, -1 - value);
  } else if (typeof value === 'string') {
    const bytes = new TextEncoder().encode(value);
    head(out, MAJOR_TEXT, bytes.length);
    for (const byte of bytes) out.push(byte);
  } else if (value instanceof Uint8Array) {
    head(out, MAJOR_BYTES, value.length);
    for (const byte of value) out.push(byte);
  } else if (Array.isArray(value)) {
    head(out, MAJOR_ARRAY, value.length);
    for (const item of value) write(out, item, depth + 1);
  } else if (value instanceof Map) {
    head(out, MAJOR_MAP, value.size);
    for (const [key, item] of value) {
      write(out, key, depth + 1);
      write(out, item, depth + 1);
    }
  } else {
    throw new CborError('unsupported value');
  }
}

/** Decodes exactly one item that fills `bytes`. */
export function decodeCbor(bytes: Uint8Array): CborValue {
  const [value, end] = decodeCborPrefix(bytes, 0);
  if (end !== bytes.length) throw new CborError('trailing bytes');
  return value;
}

/**
 * Decodes one item starting at `offset`; returns it with the offset after it
 * (the credential public key in authenticator data is followed by more data).
 */
export function decodeCborPrefix(bytes: Uint8Array, offset = 0): [CborValue, number] {
  const reader = { bytes, pos: offset };
  const value = read(reader, 0);
  return [value, reader.pos];
}

interface Reader {
  bytes: Uint8Array;
  pos: number;
}

function take(reader: Reader, length: number): Uint8Array {
  if (length > reader.bytes.length - reader.pos) throw new CborError('unexpected end of input');
  const out = reader.bytes.subarray(reader.pos, reader.pos + length);
  reader.pos += length;
  return out;
}

function readUint(reader: Reader, size: number): number {
  let value = 0;
  for (const byte of take(reader, size)) value = value * 256 + byte;
  return value;
}

function readLength(reader: Reader, info: number): number {
  if (info < 24) return info;
  if (info === 24) return readUint(reader, 1);
  if (info === 25) return readUint(reader, 2);
  if (info === 26) return readUint(reader, 4);
  if (info === 27) {
    const value = readUint(reader, 8);
    if (!Number.isSafeInteger(value)) throw new CborError('integer too large');
    return value;
  }
  throw new CborError('indefinite or reserved length');
}

function read(reader: Reader, depth: number): CborValue {
  if (depth > MAX_DEPTH) throw new CborError('nested too deeply');
  const initial = take(reader, 1)[0]!;
  const major = initial >> 5;
  const info = initial & 0x1f;
  switch (major) {
    case MAJOR_UNSIGNED:
      return readLength(reader, info);
    case MAJOR_NEGATIVE:
      return -1 - readLength(reader, info);
    case MAJOR_BYTES:
      return take(reader, readLength(reader, info)).slice();
    case MAJOR_TEXT:
      return new TextDecoder('utf-8', { fatal: true }).decode(
        take(reader, readLength(reader, info)),
      );
    case MAJOR_ARRAY: {
      const count = readLength(reader, info);
      // Every item takes at least one byte: a larger count is a lie.
      if (count > reader.bytes.length - reader.pos) throw new CborError('unexpected end of input');
      const items: CborValue[] = [];
      for (let i = 0; i < count; i++) items.push(read(reader, depth + 1));
      return items;
    }
    case MAJOR_MAP: {
      const count = readLength(reader, info);
      if (count * 2 > reader.bytes.length - reader.pos)
        throw new CborError('unexpected end of input');
      const map = new Map<CborKey, CborValue>();
      for (let i = 0; i < count; i++) {
        const key = read(reader, depth + 1);
        if (typeof key !== 'number' && typeof key !== 'string') {
          throw new CborError('map keys must be integers or text');
        }
        if (map.has(key)) throw new CborError('duplicate map key');
        map.set(key, read(reader, depth + 1));
      }
      return map;
    }
    case MAJOR_TAG:
      throw new CborError('tags are not supported');
    case MAJOR_SIMPLE:
    default:
      if (initial === FALSE) return false;
      if (initial === TRUE) return true;
      if (initial === NULL) return null;
      throw new CborError('floats and other simple values are not supported');
  }
}
