import {deflateSync} from 'fflate'
import {describe, expect, it} from 'vitest'
import {
  BMPC_HEADER_LENGTH,
  CODEC_DEFLATE,
  CODEC_NONE,
  decodePayload,
  encodePayload,
  MAX_UNCOMPRESSED_BYTES,
  normalizePayloadOptions,
  PAYLOAD_FORMAT_VERSION_FROZEN,
  PAYLOAD_FORMAT_VERSION_JSON
} from './payload.js'

interface PayloadFields {
  version?: number
  codec?: number
  flags?: number
  headerLength?: number
  uncompressedLength?: number
  compressedLength?: number
  body: Uint8Array
  headerBytes?: number
}

function framedPayload(fields: PayloadFields): Uint8Array {
  const headerLength = fields.headerLength ?? BMPC_HEADER_LENGTH
  const headerBytes = fields.headerBytes ?? BMPC_HEADER_LENGTH
  const body = fields.body
  const bytes = new Uint8Array(Math.max(headerBytes, headerLength) + body.byteLength)
  bytes.set([0x42, 0x4d, 0x50, 0x43], 0)
  bytes[4] = fields.version ?? PAYLOAD_FORMAT_VERSION_JSON
  bytes[5] = fields.codec ?? CODEC_NONE
  bytes[6] = fields.flags ?? 0
  bytes[7] = headerLength
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  view.setUint32(8, fields.uncompressedLength ?? body.byteLength, true)
  view.setUint32(12, fields.compressedLength ?? body.byteLength, true)
  bytes.set(body, Math.max(headerBytes, headerLength))
  return bytes
}

const decodeOptions = {
  allowedFormatVersions: [PAYLOAD_FORMAT_VERSION_JSON],
  acceptLegacyJson: true
} as const

function repeatedBytes(count: number): Uint8Array {
  return new TextEncoder().encode('{"title":"music","body":"listen"}'.repeat(count))
}

describe('normalizePayloadOptions', () => {
  it('fills defaults for payload encoding options', () => {
    expect(normalizePayloadOptions({})).toEqual({
      codec: 'frozen-deflate',
      compressionLevel: 6,
      thresholdBytes: 4096
    })
  })

  it('accepts the documented option range', () => {
    for (const payloadCodec of ['frozen', 'frozen-deflate', 'json', 'json-deflate'] as const) {
      expect(
        normalizePayloadOptions({
          payloadCodec,
          payloadCompressionLevel: 9,
          payloadCompressionThresholdBytes: 0
        })
      ).toEqual({codec: payloadCodec, compressionLevel: 9, thresholdBytes: 0})
    }
  })

  it('rejects invalid codecs, levels and thresholds', () => {
    for (const option of [
      {payloadCodec: 'gzip'},
      {payloadCompressionLevel: 0},
      {payloadCompressionLevel: 10},
      {payloadCompressionLevel: 1.5},
      {payloadCompressionLevel: Number.NaN},
      {payloadCompressionThresholdBytes: -1},
      {payloadCompressionThresholdBytes: 1.5},
      {payloadCompressionThresholdBytes: Number.POSITIVE_INFINITY}
    ]) {
      expect(() => normalizePayloadOptions(option as never)).toThrow(expect.objectContaining({code: 'invalid_config'}))
    }
  })
})

describe('encodePayload', () => {
  it('writes an uncompressed BMPC v1 header around the raw body', () => {
    const raw = new TextEncoder().encode('{"documentCount":0}')
    const payload = encodePayload(raw, {
      formatVersion: PAYLOAD_FORMAT_VERSION_JSON,
      compress: false,
      compressionLevel: 6
    })

    expect([...payload.slice(0, 4)]).toEqual([0x42, 0x4d, 0x50, 0x43])
    expect(payload[4]).toBe(1)
    expect(payload[5]).toBe(CODEC_NONE)
    expect(payload[6]).toBe(0)
    expect(payload[7]).toBe(BMPC_HEADER_LENGTH)
    expect(payload.byteLength).toBe(BMPC_HEADER_LENGTH + raw.byteLength)
    const decoded = decodePayload(payload, decodeOptions)
    expect(decoded.raw).toEqual(raw)
    expect(decoded.legacy).toBe(false)
  })

  it('frames BMPC v3 Frozen bodies with the same header layout', () => {
    const raw = new TextEncoder().encode('MSv5-frozen-body')
    const payload = encodePayload(raw, {
      formatVersion: PAYLOAD_FORMAT_VERSION_FROZEN,
      compress: false,
      compressionLevel: 6
    })

    expect(payload[4]).toBe(PAYLOAD_FORMAT_VERSION_FROZEN)
    expect(payload[5]).toBe(CODEC_NONE)
    const decoded = decodePayload(payload, {
      allowedFormatVersions: [PAYLOAD_FORMAT_VERSION_FROZEN],
      acceptLegacyJson: false
    })
    expect(decoded.formatVersion).toBe(PAYLOAD_FORMAT_VERSION_FROZEN)
    expect(decoded.raw).toEqual(raw)
  })

  it('deflates compressible bodies at or above the threshold', () => {
    const raw = repeatedBytes(200)
    const payload = encodePayload(raw, {
      formatVersion: PAYLOAD_FORMAT_VERSION_JSON,
      compress: true,
      compressionLevel: 6,
      compressionThresholdBytes: 0
    })

    expect(payload[5]).toBe(CODEC_DEFLATE)
    expect(payload.byteLength - BMPC_HEADER_LENGTH).toBeLessThan(raw.byteLength)
    const decoded = decodePayload(payload, decodeOptions)
    expect(decoded.codec).toBe(CODEC_DEFLATE)
    expect(decoded.uncompressedLength).toBe(raw.byteLength)
    expect(decoded.compressedLength).toBe(payload.byteLength - BMPC_HEADER_LENGTH)
    expect(decoded.raw).toEqual(raw)
  })

  it('keeps raw bodies below the compression threshold', () => {
    const raw = repeatedBytes(20)
    const below = encodePayload(raw, {
      formatVersion: PAYLOAD_FORMAT_VERSION_JSON,
      compress: true,
      compressionLevel: 6,
      compressionThresholdBytes: raw.byteLength + 1
    })
    const atThreshold = encodePayload(raw, {
      formatVersion: PAYLOAD_FORMAT_VERSION_JSON,
      compress: true,
      compressionLevel: 6,
      compressionThresholdBytes: raw.byteLength
    })

    expect(below[5]).toBe(CODEC_NONE)
    expect(atThreshold[5]).toBe(CODEC_DEFLATE)
  })

  it('skips deflate when compression does not shrink the body', () => {
    const raw = new Uint8Array([1, 2, 3, 4])
    const payload = encodePayload(raw, {
      formatVersion: PAYLOAD_FORMAT_VERSION_JSON,
      compress: true,
      compressionLevel: 6,
      compressionThresholdBytes: 0
    })

    expect(payload[5]).toBe(CODEC_NONE)
    expect(decodePayload(payload, decodeOptions).raw).toEqual(raw)
  })

  it('is deterministic for equal input and options', () => {
    const raw = repeatedBytes(100)
    const options = {
      formatVersion: PAYLOAD_FORMAT_VERSION_JSON,
      compress: true,
      compressionLevel: 6,
      compressionThresholdBytes: 0
    } as const
    expect(encodePayload(raw, options)).toEqual(encodePayload(raw, options))
  })

  it('rejects raw bodies above the 32 MiB hard limit', () => {
    const raw = new Uint8Array(MAX_UNCOMPRESSED_BYTES + 1)
    expect(() =>
      encodePayload(raw, {
        formatVersion: PAYLOAD_FORMAT_VERSION_JSON,
        compress: false,
        compressionLevel: 6
      })
    ).toThrow(expect.objectContaining({code: 'index_too_large'}))
  })

  it('accepts a raw body at exactly the 32 MiB hard limit', () => {
    const raw = new Uint8Array(MAX_UNCOMPRESSED_BYTES)
    const payload = encodePayload(raw, {
      formatVersion: PAYLOAD_FORMAT_VERSION_JSON,
      compress: false,
      compressionLevel: 6
    })
    expect(payload.byteLength).toBe(BMPC_HEADER_LENGTH + MAX_UNCOMPRESSED_BYTES)
    const decoded = decodePayload(payload, decodeOptions)
    expect(decoded.raw.byteLength).toBe(MAX_UNCOMPRESSED_BYTES)
  })
})

describe('decodePayload', () => {
  it('accepts a header extended beyond the fixed 16 bytes', () => {
    const body = new TextEncoder().encode('{}')
    const payload = framedPayload({body, headerLength: 20, headerBytes: 20})
    const decoded = decodePayload(payload, decodeOptions)

    expect(decoded.headerLength).toBe(20)
    expect(decoded.raw).toEqual(body)
  })

  it('accepts legacy headerless UTF-8 JSON only when enabled', () => {
    const payload = new TextEncoder().encode('{"documentCount":0}')
    const decoded = decodePayload(payload, decodeOptions)

    expect(decoded.legacy).toBe(true)
    expect(decoded.formatVersion).toBe(PAYLOAD_FORMAT_VERSION_JSON)
    expect(decoded.raw).toEqual(payload)
    expect(() =>
      decodePayload(payload, {allowedFormatVersions: [PAYLOAD_FORMAT_VERSION_JSON], acceptLegacyJson: false})
    ).toThrow(expect.objectContaining({code: 'parse_error'}))
  })

  it('rejects malformed BMPC magic, header and lengths as parse_error', () => {
    const body = new TextEncoder().encode('{}')
    const wrongMagic = framedPayload({body})
    wrongMagic[0] = 0x58
    const truncatedHeader = new TextEncoder().encode('BMPC')
    const headerLengthPastEnd = framedPayload({body: new Uint8Array()})
    headerLengthPastEnd[7] = 17
    const cases = [
      truncatedHeader,
      wrongMagic,
      framedPayload({body, headerLength: 15}),
      headerLengthPastEnd,
      framedPayload({body, compressedLength: body.byteLength + 1}),
      framedPayload({body, uncompressedLength: body.byteLength + 1}),
      framedPayload({body, codec: CODEC_DEFLATE, uncompressedLength: body.byteLength + 1}),
      framedPayload({body: new Uint8Array([1, 2, 3]), codec: CODEC_DEFLATE, uncompressedLength: 10}),
      framedPayload({
        body: new TextEncoder().encode('{}'.repeat(100)),
        codec: CODEC_DEFLATE,
        uncompressedLength: 2
      })
    ]
    for (const payload of cases) {
      expect(() =>
        decodePayload(payload, {allowedFormatVersions: [PAYLOAD_FORMAT_VERSION_JSON], acceptLegacyJson: false})
      ).toThrow(expect.objectContaining({code: 'parse_error'}))
    }
    expect(() =>
      decodePayload(new Uint8Array([]), {
        allowedFormatVersions: [PAYLOAD_FORMAT_VERSION_JSON],
        acceptLegacyJson: false
      })
    ).toThrow(expect.objectContaining({code: 'parse_error'}))
  })

  it('rejects unknown versions, codecs and flags as unsupported_format', () => {
    const body = new TextEncoder().encode('{}')
    for (const payload of [
      framedPayload({body, version: 2}),
      framedPayload({body, version: 4}),
      framedPayload({body, codec: 2}),
      framedPayload({body, flags: 1}),
      // Encoding fields take precedence over malformed length fields.
      framedPayload({body, version: 2, headerLength: 15}),
      framedPayload({body, codec: 2, compressedLength: body.byteLength + 1}),
      framedPayload({body, flags: 1, uncompressedLength: MAX_UNCOMPRESSED_BYTES + 1})
    ]) {
      expect(() => decodePayload(payload, decodeOptions)).toThrow(expect.objectContaining({code: 'unsupported_format'}))
    }
  })

  it('ignores trailing bytes after a complete deflate stream', () => {
    const raw = repeatedBytes(50)
    const compressed = deflateSync(raw)
    const body = new Uint8Array(compressed.byteLength + 4)
    body.set(compressed)
    body.set([1, 2, 3, 4], compressed.byteLength)
    const payload = framedPayload({
      body,
      codec: CODEC_DEFLATE,
      compressedLength: body.byteLength,
      uncompressedLength: raw.byteLength
    })
    expect(decodePayload(payload, decodeOptions).raw).toEqual(raw)
  })

  it('rejects oversized declared and actual bodies before inflating or copying', () => {
    const body = deflateSync(new Uint8Array(16))
    const declaredOverLimit = framedPayload({
      body,
      codec: CODEC_DEFLATE,
      compressedLength: body.byteLength,
      uncompressedLength: MAX_UNCOMPRESSED_BYTES + 1
    })
    expect(() => decodePayload(declaredOverLimit, decodeOptions)).toThrow(
      expect.objectContaining({code: 'parse_error'})
    )

    const oversizedLegacy = new Uint8Array(MAX_UNCOMPRESSED_BYTES + 1)
    expect(() => decodePayload(oversizedLegacy, decodeOptions)).toThrow(expect.objectContaining({code: 'parse_error'}))
  })

  it('detects lying uncompressed lengths, corrupt streams and inflate bombs', () => {
    const raw = repeatedBytes(50)
    const compressed = deflateSync(raw)
    for (const declared of [raw.byteLength - 1, raw.byteLength + 1]) {
      const payload = framedPayload({
        body: compressed,
        codec: CODEC_DEFLATE,
        compressedLength: compressed.byteLength,
        uncompressedLength: declared
      })
      expect(() => decodePayload(payload, decodeOptions)).toThrow(expect.objectContaining({code: 'parse_error'}))
    }

    const corrupt = framedPayload({
      body: new Uint8Array([1, 2, 3, 4]),
      codec: CODEC_DEFLATE,
      compressedLength: 4,
      uncompressedLength: raw.byteLength
    })
    expect(() => decodePayload(corrupt, decodeOptions)).toThrow(expect.objectContaining({code: 'parse_error'}))

    const bombRaw = new Uint8Array(16_384)
    const bomb = deflateSync(bombRaw)
    const bombPayload = framedPayload({
      body: bomb,
      codec: CODEC_DEFLATE,
      compressedLength: bomb.byteLength,
      uncompressedLength: 16
    })
    expect(() => decodePayload(bombPayload, decodeOptions)).toThrow(expect.objectContaining({code: 'parse_error'}))
  })
})
