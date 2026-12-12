import type {IndexEnvelope} from '@sunsy30-repo/bmfts/envelope'
import {EngineSchema, IndexEnvelopeSchema, StatsSchema} from '@sunsy30-repo/bmfts/envelope'
import {create, fromBinary, toBinary} from '@bufbuild/protobuf'

/** Registered envelope format written by this engine. */
export const ENVELOPE_FORMAT = 'bmfts/1'

/** Envelope schema version written by this engine. */
export const ENVELOPE_SCHEMA_VERSION = 1

/** Header values needed to encode an envelope; byte size is computed. */
export interface EnvelopeMetadata {
  /** Registered engine id. */
  readonly engineId: string
  /** Exact implementation version. */
  readonly engineVersion: string
  /** Configuration fingerprint from `computeConfigHash`. */
  readonly configHash: string
  /** Tokenizer id recorded in the descriptor. */
  readonly tokenizerId: string
  /** Number of indexed documents. */
  readonly documents: number
  /** Number of indexed terms. */
  readonly terms: number
}

function utf8Encode(text: string): Uint8Array {
  const bytes: number[] = []
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x80) {
      bytes.push(code)
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    } else {
      bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    }
  }
  return new Uint8Array(bytes)
}

function utf8Decode(bytes: Uint8Array): string {
  let text = ''
  let index = 0
  while (index < bytes.length) {
    const first = bytes[index] as number
    index += 1
    let code: number
    let extra: number
    if (first < 0x80) {
      code = first
      extra = 0
    } else if ((first & 0xe0) === 0xc0) {
      code = first & 0x1f
      extra = 1
    } else if ((first & 0xf0) === 0xe0) {
      code = first & 0x0f
      extra = 2
    } else if ((first & 0xf8) === 0xf0) {
      code = first & 0x07
      extra = 3
    } else {
      throw new Error('invalid UTF-8 lead byte')
    }
    for (let offset = 0; offset < extra; offset += 1) {
      const continuation = bytes[index]
      if (continuation === undefined || (continuation & 0xc0) !== 0x80) throw new Error('invalid UTF-8 sequence')
      code = (code << 6) | (continuation & 0x3f)
      index += 1
    }
    if (code > 0x10ffff) throw new Error('invalid UTF-8 code point')
    text += String.fromCodePoint(code)
  }
  return text
}

function encodeAt(metadata: EnvelopeMetadata, payload: Uint8Array, bytes: number): Uint8Array {
  return toBinary(
    IndexEnvelopeSchema,
    create(IndexEnvelopeSchema, {
      format: ENVELOPE_FORMAT,
      schemaVersion: ENVELOPE_SCHEMA_VERSION,
      engine: create(EngineSchema, {id: metadata.engineId, version: metadata.engineVersion}),
      configHash: metadata.configHash,
      tokenizerId: metadata.tokenizerId,
      stats: create(StatsSchema, {
        documents: BigInt(metadata.documents),
        terms: BigInt(metadata.terms),
        bytes: BigInt(bytes)
      }),
      payload
    })
  )
}

/**
 * Encodes a `bmfts/1` envelope. `stats.bytes` is the exact encoded envelope
 * size, including the header, so it is solved to a fixed point before the
 * final encoding.
 *
 * @param metadata - Header values; `bytes` is derived, not supplied.
 * @param payload - Opaque engine snapshot bytes.
 * @returns The encoded Protobuf envelope.
 */
export function encodeEnvelope(metadata: EnvelopeMetadata, payload: Uint8Array): Uint8Array {
  let size = 0
  let encoded = encodeAt(metadata, payload, size)
  for (let attempt = 0; attempt < 4 && encoded.length !== size; attempt += 1) {
    size = encoded.length
    encoded = encodeAt(metadata, payload, size)
  }
  // stats.bytes must describe the bytes it is embedded in; a schema change
  // that breaks the fixed point must fail loudly instead of emitting an
  // envelope that cannot be validated.
  if (encoded.length !== size) throw new Error('bmfts envelope stats.bytes did not converge')
  return encoded
}

/**
 * Decodes a `bmfts/1` envelope without validating its contents. Callers map
 * thrown decoding errors to the contract's `parse_error`.
 *
 * @param bytes - Protobuf envelope bytes.
 * @returns The decoded message; missing messages stay `undefined`.
 */
export function decodeEnvelope(bytes: Uint8Array): IndexEnvelope {
  return fromBinary(IndexEnvelopeSchema, bytes)
}

/**
 * Converts an engine snapshot to UTF-8 bytes without relying on `TextEncoder`,
 * which embedded runtimes may not provide.
 *
 * @param text - Snapshot text, usually `JSON.stringify(mini.toJSON())`.
 * @returns UTF-8 encoded bytes.
 */
export function encodeSnapshot(text: string): Uint8Array {
  return utf8Encode(text)
}

/**
 * Converts UTF-8 snapshot bytes back to text. Invalid or truncated sequences
 * throw, and callers map that to `parse_error`.
 *
 * @param bytes - Snapshot bytes produced by {@link encodeSnapshot}.
 * @returns The decoded text.
 */
export function decodeSnapshot(bytes: Uint8Array): string {
  return utf8Decode(bytes)
}
