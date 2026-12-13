/**
 * UTF-8 helpers for the plugin backend. Embedded runtimes may not provide
 * `TextEncoder`, so encoding is spelled out; lone surrogates encode as three
 * bytes, matching the rest of the workspace.
 */

/**
 * Counts the UTF-8 bytes of a string.
 *
 * @param text - Text to measure.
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
 * Encodes a string as UTF-8.
 *
 * @param text - Text to encode.
 * @returns UTF-8 bytes.
 */
export function utf8Encode(text: string): Uint8Array {
  const bytes = new Uint8Array(utf8Length(text))
  let offset = 0
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x80) {
      bytes[offset] = code
      offset += 1
    } else if (code < 0x800) {
      bytes[offset] = 0xc0 | (code >> 6)
      bytes[offset + 1] = 0x80 | (code & 0x3f)
      offset += 2
    } else if (code < 0x10000) {
      bytes[offset] = 0xe0 | (code >> 12)
      bytes[offset + 1] = 0x80 | ((code >> 6) & 0x3f)
      bytes[offset + 2] = 0x80 | (code & 0x3f)
      offset += 3
    } else {
      bytes[offset] = 0xf0 | (code >> 18)
      bytes[offset + 1] = 0x80 | ((code >> 12) & 0x3f)
      bytes[offset + 2] = 0x80 | ((code >> 6) & 0x3f)
      bytes[offset + 3] = 0x80 | (code & 0x3f)
      offset += 4
    }
  }
  return bytes
}
