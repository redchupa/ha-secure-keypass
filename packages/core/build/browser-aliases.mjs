/**
 * Vite `resolve.alias` entries shared by every browser bundle (frame and
 * extension). They keep xmldom and Node's crypto module out of client code:
 * kdbxweb uses the native DOMParser and WebCrypto in browsers.
 */
import { fileURLToPath } from 'node:url';

const shim = (name) => fileURLToPath(new URL(`../src/shims/${name}`, import.meta.url));

export const browserAliases = [
  { find: /^@xmldom\/xmldom$/, replacement: shim('xmldom-native.ts') },
  { find: /^crypto$/, replacement: shim('node-crypto-unavailable.ts') },
];

/** Identifiers from xmldom's parser; finding them in a bundle means xmldom leaked in. */
export const forbiddenBundleMarkers = ['XMLReader', 'DOMHandler'];
