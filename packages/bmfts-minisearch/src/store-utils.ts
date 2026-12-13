/** Largest key accepted by both stores, in UTF-8 bytes. */
export const MAX_KEY_BYTES = 180

const KEY_TYPE_ERROR = 'index store key must be a string'
const VALUE_TYPE_ERROR = 'index store value must be a Uint8Array'

/**
 * Counts the UTF-8 bytes of a string without relying on `TextEncoder`, which
 * embedded runtimes may not provide. Lone surrogates count as three bytes,
 * matching `Buffer.byteLength` and the encoder in `envelope.ts`.
 *
 * @param text - String to measure.
 * @returns Byte length when encoded as UTF-8.
 */
export function utf8Length(text: string): number {
  let bytes = 0
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code < 0x10000) bytes += 3
    else bytes += 4
  }
  return bytes
}

/**
 * Validates a key for both stores. The byte limit keeps base64url file names
 * under the file-system name limit on every platform, so the memory store
 * rejects exactly the keys the file store cannot persist.
 *
 * @param key - Candidate key.
 * @returns The key unchanged.
 * @throws {TypeError} If the key is not a string or exceeds {@link MAX_KEY_BYTES}.
 */
export function expectStoreKey(key: unknown): string {
  if (typeof key !== 'string') throw new TypeError(KEY_TYPE_ERROR)
  const bytes = utf8Length(key)
  if (bytes > MAX_KEY_BYTES) {
    throw new TypeError(`index store key must be at most ${MAX_KEY_BYTES} UTF-8 bytes (got ${bytes})`)
  }
  return key
}

/**
 * Validates stored bytes at the boundary of a store implementation.
 *
 * @param bytes - Candidate value.
 * @returns The value unchanged.
 * @throws {TypeError} If the value is not a `Uint8Array`.
 */
export function expectStoreBytes(bytes: unknown): Uint8Array {
  if (!(bytes instanceof Uint8Array)) throw new TypeError(VALUE_TYPE_ERROR)
  return bytes
}

/**
 * Orders keys by UTF-16 code unit so both stores produce the same listing
 * order independent of the platform locale.
 *
 * @param left - First key.
 * @param right - Second key.
 * @returns Negative, zero, or positive comparison result.
 */
export function compareKeys(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}
