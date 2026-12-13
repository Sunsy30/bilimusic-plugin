/**
 * UTF-8 helpers for the plugin backend. Embedded runtimes may not provide
 * `TextEncoder` or `TextDecoder`, so both directions are spelled out; lone
 * surrogates encode as three bytes, matching the rest of the workspace.
 */

import {bmknowError} from '../contracts/errors.ts'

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

function invalidDocument(message: string): never {
  throw bmknowError('invalid_document', `text: ${message}`)
}

interface Lead {
  code: number
  continuation: number
  minimum: number
}

function leadByte(first: number): Lead | undefined {
  if (first < 0x80) return {code: first, continuation: 0, minimum: 0}
  if (first >= 0xc2 && first <= 0xdf) return {code: first & 0x1f, continuation: 1, minimum: 0x80}
  if (first >= 0xe0 && first <= 0xef) return {code: first & 0x0f, continuation: 2, minimum: 0x800}
  if (first >= 0xf0 && first <= 0xf4) return {code: first & 0x07, continuation: 3, minimum: 0x10000}
  return undefined
}

function decodeScalar(bytes: Uint8Array, index: number): {code: number; width: number} {
  const lead = leadByte(bytes[index] ?? 0)
  if (lead === undefined) invalidDocument('invalid UTF-8 leading byte')
  let code = lead.code
  for (let offset = 1; offset <= lead.continuation; offset += 1) {
    const byte = bytes[index + offset]
    if (byte === undefined) invalidDocument('truncated UTF-8 sequence')
    if ((byte & 0xc0) !== 0x80) invalidDocument('invalid UTF-8 continuation byte')
    code = (code << 6) | (byte & 0x3f)
  }
  if (code < lead.minimum) invalidDocument('overlong UTF-8 sequence')
  if (code >= 0xd800 && code <= 0xdfff) invalidDocument('UTF-8 sequence encodes a surrogate')
  if (code > 0x10ffff) invalidDocument('UTF-8 sequence is out of range')
  return {code, width: lead.continuation + 1}
}

/**
 * Decodes canonical UTF-8 bytes, rejecting truncated sequences, overlong forms,
 * surrogate code points and values above U+10FFFF. Round-tripping through
 * {@link utf8Encode} reproduces the input exactly, which keeps chunk byte
 * ranges and hashes stable.
 *
 * @param bytes - UTF-8 bytes.
 * @returns Decoded text.
 * @throws FtsError with code `invalid_document` when the bytes are not UTF-8.
 */
export function utf8Decode(bytes: Uint8Array): string {
  const parts: string[] = []
  let text = ''
  let index = 0
  while (index < bytes.length) {
    const {code, width} = decodeScalar(bytes, index)
    text += String.fromCodePoint(code)
    index += width
    if (text.length >= 8192) {
      parts.push(text)
      text = ''
    }
  }
  parts.push(text)
  return parts.join('')
}
