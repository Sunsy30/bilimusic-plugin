import {deflateSync, inflateSync} from 'fflate'
import {ftsError} from './errors.js'

/** Payload header magic, ASCII `BMPC`. */
export const BMPC_MAGIC = [0x42, 0x4d, 0x50, 0x43] as const

/** Fixed prefix length of a BMPC header. */
export const BMPC_HEADER_LENGTH = 16

/** BMPC payload format version for uncompressed or deflated JSON snapshots. */
export const PAYLOAD_FORMAT_VERSION_JSON = 1

/** BMPC payload format version for FrozenMiniSearch snapshots. */
export const PAYLOAD_FORMAT_VERSION_FROZEN = 3

/** BMPC codec id for an uncompressed body. */
export const CODEC_NONE = 0

/** BMPC codec id for a raw-deflate body. */
export const CODEC_DEFLATE = 1

/** Hard cap applied to declared and actual uncompressed payload sizes. */
export const MAX_UNCOMPRESSED_BYTES = 32 * 1024 * 1024

/** Default deflate level used when a `-deflate` payload codec is selected. */
export const DEFAULT_PAYLOAD_COMPRESSION_LEVEL = 6

/** Default minimum uncompressed size, in bytes, before deflating a payload. */
export const DEFAULT_PAYLOAD_COMPRESSION_THRESHOLD_BYTES = 4096

/** Payload encodings accepted by `CreateIndexOptions.payloadCodec`. */
export type PayloadCodec = 'frozen' | 'frozen-deflate' | 'json' | 'json-deflate'

/** Valid deflate levels; fixed per index instance so output stays deterministic. */
export type PayloadCompressionLevel = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9

/** Optional encoding controls for index payloads. */
export interface BmftsMinisearchPayloadOptions {
  /**
   * Payload encoding. `'frozen-deflate'` (the default) freezes the index into
   * a FrozenMiniSearch snapshot (BMPC v3) and deflates it when it shrinks;
   * `'frozen'` writes that snapshot uncompressed. `'json-deflate'` and
   * `'json'` write the BMPC v1 MiniSearch JSON fallback for development and
   * compatibility. No codec enters `configHash`.
   */
  readonly payloadCodec?: PayloadCodec
  /** Deflate level from 1 to 9; defaults to 6. */
  readonly payloadCompressionLevel?: PayloadCompressionLevel
  /**
   * Uncompressed size, in bytes, below which a `-deflate` codec keeps the
   * payload uncompressed; defaults to 4096. Must be a non-negative safe integer.
   */
  readonly payloadCompressionThresholdBytes?: number
}

/** Validated payload encoding choices fixed for one index instance. */
export interface PayloadOptions {
  /** Selected payload codec. */
  readonly codec: PayloadCodec
  /** Deflate level used when compression is attempted. */
  readonly compressionLevel: PayloadCompressionLevel
  /** Minimum uncompressed size before compression is attempted. */
  readonly thresholdBytes: number
}

const VALID_PAYLOAD_CODECS: readonly PayloadCodec[] = ['frozen', 'frozen-deflate', 'json', 'json-deflate']

/**
 * Validates payload options from `CreateIndexOptions` and fills defaults.
 *
 * @param options - Raw payload options; omitted fields use defaults.
 * @returns Normalized options for one index instance.
 * @throws FtsError with code `invalid_config` when a value is out of range.
 */
export function normalizePayloadOptions(options: BmftsMinisearchPayloadOptions): PayloadOptions {
  const codec = options.payloadCodec ?? 'frozen-deflate'
  if (!VALID_PAYLOAD_CODECS.includes(codec)) {
    throw ftsError('invalid_config', "payloadCodec must be 'frozen', 'frozen-deflate', 'json' or 'json-deflate'")
  }
  const compressionLevel = options.payloadCompressionLevel ?? DEFAULT_PAYLOAD_COMPRESSION_LEVEL
  if (!Number.isInteger(compressionLevel) || compressionLevel < 1 || compressionLevel > 9) {
    throw ftsError('invalid_config', 'payloadCompressionLevel must be an integer from 1 to 9')
  }
  const thresholdBytes = options.payloadCompressionThresholdBytes ?? DEFAULT_PAYLOAD_COMPRESSION_THRESHOLD_BYTES
  if (!Number.isSafeInteger(thresholdBytes) || thresholdBytes < 0) {
    throw ftsError('invalid_config', 'payloadCompressionThresholdBytes must be a non-negative safe integer')
  }
  return {
    codec,
    compressionLevel,
    thresholdBytes
  }
}

/** Inputs for framing a raw payload body in a BMPC header. */
export interface EncodePayloadOptions {
  /** Value written to the header's `payloadFormatVersion` byte. */
  readonly formatVersion: number
  /** Whether deflate is allowed for this payload. */
  readonly compress: boolean
  /** Deflate level used when compression is attempted. */
  readonly compressionLevel: PayloadCompressionLevel
  /**
   * Minimum raw size before deflating; defaults to 0. A payload smaller than
   * this stays uncompressed, and compression is skipped when it does not make
   * the body strictly smaller.
   */
  readonly compressionThresholdBytes?: number
}

/**
 * Frames a raw body in a 16-byte BMPC header and optional raw deflate.
 * Output depends only on the raw bytes and options, so equal inputs produce
 * equal `serialize()` bytes across calls and platforms.
 *
 * @param raw - Uncompressed body bytes.
 * @param options - Format version and compression choices.
 * @returns BMPC payload bytes accepted by {@link decodePayload}.
 * @throws FtsError with code `index_too_large` when the raw body exceeds
 * {@link MAX_UNCOMPRESSED_BYTES}.
 */
export function encodePayload(raw: Uint8Array, options: EncodePayloadOptions): Uint8Array {
  if (raw.byteLength > MAX_UNCOMPRESSED_BYTES) {
    throw ftsError('index_too_large', `payload length ${raw.byteLength} exceeds the limit ${MAX_UNCOMPRESSED_BYTES}`)
  }
  const threshold = options.compressionThresholdBytes ?? 0
  let body = raw
  let codec: typeof CODEC_NONE | typeof CODEC_DEFLATE = CODEC_NONE
  if (options.compress && raw.byteLength >= threshold) {
    const compressed = deflateSync(raw, {level: options.compressionLevel})
    if (compressed.byteLength < raw.byteLength) {
      body = compressed
      codec = CODEC_DEFLATE
    }
  }
  const bytes = new Uint8Array(BMPC_HEADER_LENGTH + body.byteLength)
  bytes.set(BMPC_MAGIC, 0)
  bytes[4] = options.formatVersion
  bytes[5] = codec
  bytes[6] = 0
  bytes[7] = BMPC_HEADER_LENGTH
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  view.setUint32(8, raw.byteLength, true)
  view.setUint32(12, body.byteLength, true)
  bytes.set(body, BMPC_HEADER_LENGTH)
  return bytes
}

/** Inputs for decoding a payload body in `open()`. */
export interface DecodePayloadOptions {
  /** `payloadFormatVersion` values accepted from a BMPC header. */
  readonly allowedFormatVersions: readonly number[]
  /**
   * Whether payloads without BMPC magic are read as the legacy uncompressed
   * UTF-8 JSON format. Kept for development and tests only; with the current
   * engine version exact-match rule, production readers reject older
   * envelopes before payload decoding.
   */
  readonly acceptLegacyJson: boolean
}

/** Decoded payload body and framing details. */
export interface DecodedPayload {
  /** Payload format version read from the header, or 1 for legacy JSON. */
  readonly formatVersion: number
  /** Codec id; legacy uncompressed JSON reports {@link CODEC_NONE}. */
  readonly codec: typeof CODEC_NONE | typeof CODEC_DEFLATE
  /** Header flags; always 0 for accepted BMPC payloads. */
  readonly flags: number
  /** Declared header length, or 0 for legacy headerless JSON. */
  readonly headerLength: number
  /** Declared uncompressed body length in bytes. */
  readonly uncompressedLength: number
  /** Stored body length in bytes. */
  readonly compressedLength: number
  /** Inflated body bytes. */
  readonly raw: Uint8Array
  /** True when the payload predates the BMPC header. */
  readonly legacy: boolean
}

function hasBmpcMagic(payload: Uint8Array): boolean {
  return (
    payload.byteLength >= BMPC_MAGIC.length &&
    payload[0] === BMPC_MAGIC[0] &&
    payload[1] === BMPC_MAGIC[1] &&
    payload[2] === BMPC_MAGIC[2] &&
    payload[3] === BMPC_MAGIC[3]
  )
}

/**
 * Classifies a payload body for engine-id matching before full decoding.
 * Returns `'frozen'` for BMPC v3 and `'json'` for BMPC v1, or `undefined`
 * when the header is incomplete or uses an unsupported version so the caller
 * lets {@link decodePayload} report the stable framing error. Headerless
 * bytes also return `undefined`: they may be legacy JSON or corrupt input,
 * which full decoding distinguishes later.
 *
 * @param payload - Envelope payload bytes.
 * @returns The payload body kind when the header identifies it.
 */
export function payloadBodyKind(payload: Uint8Array): 'frozen' | 'json' | undefined {
  if (payload.byteLength < BMPC_HEADER_LENGTH || !hasBmpcMagic(payload)) return undefined
  const formatVersion = payload[4]
  if (formatVersion === PAYLOAD_FORMAT_VERSION_FROZEN) return 'frozen'
  if (formatVersion === PAYLOAD_FORMAT_VERSION_JSON) return 'json'
  return undefined
}

interface BmpcHeader {
  formatVersion: number
  codec: typeof CODEC_NONE | typeof CODEC_DEFLATE
  flags: number
  headerLength: number
  uncompressedLength: number
  compressedLength: number
}

function readBmpcHeader(payload: Uint8Array, allowedVersions: readonly number[]): BmpcHeader {
  if (payload.byteLength < BMPC_HEADER_LENGTH) {
    throw ftsError('parse_error', 'index payload is shorter than the BMPC header')
  }
  const formatVersion = payload[4] as number
  const codec = payload[5] as number
  const flags = payload[6] as number
  // Version, codec and flags describe the encoding before any length field is
  // trusted, so an unsupported encoding reports unsupported_format even when
  // its header lengths are malformed.
  if (!allowedVersions.includes(formatVersion)) {
    throw ftsError('unsupported_format', `unsupported payloadFormatVersion ${formatVersion}`)
  }
  if (codec !== CODEC_NONE && codec !== CODEC_DEFLATE) {
    throw ftsError('unsupported_format', `unsupported payload codec ${codec}`)
  }
  if (flags !== 0) throw ftsError('unsupported_format', `unsupported payload header flags ${flags}`)
  const headerLength = payload[7] as number
  if (headerLength < BMPC_HEADER_LENGTH || headerLength > payload.byteLength) {
    throw ftsError('parse_error', 'index payload has an invalid BMPC headerLength')
  }
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  const uncompressedLength = view.getUint32(8, true)
  const compressedLength = view.getUint32(12, true)
  if (compressedLength !== payload.byteLength - headerLength) {
    throw ftsError('parse_error', 'index payload compressedLength does not match its body')
  }
  if (uncompressedLength > MAX_UNCOMPRESSED_BYTES) {
    throw ftsError(
      'parse_error',
      `declared payload length ${uncompressedLength} exceeds the limit ${MAX_UNCOMPRESSED_BYTES}`
    )
  }
  return {formatVersion, codec, flags, headerLength, uncompressedLength, compressedLength}
}

function decodeBmpc(payload: Uint8Array, options: DecodePayloadOptions): DecodedPayload {
  const header = readBmpcHeader(payload, options.allowedFormatVersions)
  const body = payload.subarray(header.headerLength)
  if (header.codec === CODEC_NONE) {
    if (body.byteLength !== header.uncompressedLength) {
      throw ftsError(
        'parse_error',
        `inflated payload length ${body.byteLength} does not match declared length ${header.uncompressedLength}`
      )
    }
    return {...header, raw: new Uint8Array(body), legacy: false}
  }
  // One extra byte bounds allocation while detecting a stream that expands
  // beyond its declared length.
  const bounded = new Uint8Array(header.uncompressedLength + 1)
  let raw: Uint8Array
  try {
    raw = inflateSync(body, {out: bounded})
  } catch {
    throw ftsError('parse_error', 'index payload could not be inflated')
  }
  if (raw.byteLength !== header.uncompressedLength) {
    throw ftsError(
      'parse_error',
      `inflated payload length ${raw.byteLength} does not match declared length ${header.uncompressedLength}`
    )
  }
  return {...header, raw: new Uint8Array(raw), legacy: false}
}

/**
 * Decodes the payload stored in a `bmfts/1` envelope. BMPC payloads are
 * validated before any allocation or inflate; payloads without BMPC magic are
 * accepted as legacy uncompressed UTF-8 JSON when enabled.
 *
 * @param payload - Envelope payload bytes.
 * @param options - Allowed header format versions and legacy fallback switch.
 * @returns Decoded framing and uncompressed body bytes.
 * @throws FtsError with code `parse_error` for malformed, oversized or
 * corrupt payloads, and `unsupported_format` for unknown versions, codecs or
 * header flags.
 */
export function decodePayload(payload: Uint8Array, options: DecodePayloadOptions): DecodedPayload {
  if (!(payload instanceof Uint8Array)) {
    throw ftsError('parse_error', 'index envelope payload must be a Uint8Array')
  }
  if (hasBmpcMagic(payload)) return decodeBmpc(payload, options)
  if (!options.acceptLegacyJson) {
    throw ftsError('parse_error', 'index payload does not start with BMPC magic')
  }
  if (payload.byteLength > MAX_UNCOMPRESSED_BYTES) {
    throw ftsError(
      'parse_error',
      `declared payload length ${payload.byteLength} exceeds the limit ${MAX_UNCOMPRESSED_BYTES}`
    )
  }
  return {
    formatVersion: PAYLOAD_FORMAT_VERSION_JSON,
    codec: CODEC_NONE,
    flags: 0,
    headerLength: 0,
    uncompressedLength: payload.byteLength,
    compressedLength: payload.byteLength,
    raw: new Uint8Array(payload),
    legacy: true
  }
}
