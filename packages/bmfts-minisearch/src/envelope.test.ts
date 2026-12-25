import {describe, expect, it} from 'vitest'
import {decodeEnvelope, decodeSnapshot, encodeEnvelope, encodeSnapshot, type EnvelopeMetadata} from './envelope.js'

const metadata: EnvelopeMetadata = {
  engineId: 'bmfts.minisearch',
  engineVersion: '0.4.0',
  configHash: 'fnv1a32:00000000',
  tokenizerId: 'cjk-bigram-v1',
  documents: 0,
  terms: 0
}

describe('encodeEnvelope', () => {
  it('writes stats.bytes equal to the encoded envelope size', () => {
    for (const payloadSize of [0, 1, 100, 300]) {
      const payload = new Uint8Array(payloadSize)
      const bytes = encodeEnvelope(metadata, payload)
      const envelope = decodeEnvelope(bytes)

      expect(Number(envelope.stats?.bytes)).toBe(bytes.length)
      expect(envelope.payload).toHaveLength(payloadSize)
    }
  })
})

describe('snapshot UTF-8 codec', () => {
  it('round-trips BMP, supplementary and chunk-boundary text without TextDecoder', () => {
    const text = `${'音乐'.repeat(3000)}😀𠮷 ascii é\n`
    const bytes = encodeSnapshot(text)
    expect(decodeSnapshot(bytes)).toBe(text)
    expect(Array.from(encodeSnapshot('😀'))).toEqual([0xf0, 0x9f, 0x98, 0x80])
  })

  it('rejects malformed UTF-8 sequences', () => {
    expect(() => decodeSnapshot(new Uint8Array([0x80]))).toThrow('invalid UTF-8 lead byte')
    expect(() => decodeSnapshot(new Uint8Array([0xe3, 0x81]))).toThrow('invalid UTF-8 sequence')
    expect(() => decodeSnapshot(new Uint8Array([0xf4, 0x90, 0x80, 0x80]))).toThrow('invalid UTF-8 code point')
  })
})
