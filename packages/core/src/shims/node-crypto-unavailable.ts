/**
 * Browser builds alias Node's `crypto` module to this stub. kdbxweb only
 * reaches for Node crypto when WebCrypto is missing; in our clients that means
 * an insecure context, so failing loudly is the safe behaviour (PLAN.md D7).
 */
function unavailable(): never {
  throw new Error('WebCrypto is unavailable: refusing to fall back to Node crypto');
}

export const createHash = unavailable;
export const createHmac = unavailable;
export const createCipheriv = unavailable;
export const createDecipheriv = unavailable;
export const randomBytes = unavailable;
export default { createHash, createHmac, createCipheriv, createDecipheriv, randomBytes };
