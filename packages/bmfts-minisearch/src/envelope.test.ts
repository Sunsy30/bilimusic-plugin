import {describe, expect, it} from 'vitest'
import {decodeEnvelope, encodeEnvelope, type EnvelopeMetadata} from './envelope.js'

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
