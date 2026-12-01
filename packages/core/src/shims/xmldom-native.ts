/**
 * Browser builds alias `@xmldom/xmldom` to this module so kdbxweb uses the
 * browser's native XML parser and the xmldom package is never bundled.
 * kdbxweb already prefers `globalThis.DOMParser` when it exists; this shim
 * only removes the unused fallback code (and its advisories) from bundles.
 */
export const DOMParser = globalThis.DOMParser;
export const XMLSerializer = globalThis.XMLSerializer;
