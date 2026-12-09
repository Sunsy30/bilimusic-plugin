import {create, fromBinary, toBinary} from '@bufbuild/protobuf'
import {describe, expect, it} from 'vitest'
import {EngineSchema, IndexEnvelopeSchema, StatsSchema} from './gen/bmfts/v1/envelope_pb.js'

// Golden vector for the frozen bmfts/1 layout: field numbers 1-7 and proto3
// default handling must not change without a new format or schema_version.
const GOLDEN_HEX =
  '0a07626d6674732f3110011a190a10626d6674732e6d696e697365617263681205312e302e302210666e76316133323a30303030303030302a0d636a6b2d62696772616d2d763132060802100318043a03010203'

function hexOf(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

function bytesOf(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }
  return bytes
}

function golden() {
  return create(IndexEnvelopeSchema, {
    format: 'bmfts/1',
    schemaVersion: 1,
    engine: create(EngineSchema, {id: 'bmfts.minisearch', version: '1.0.0'}),
    configHash: 'fnv1a32:00000000',
    tokenizerId: 'cjk-bigram-v1',
    stats: create(StatsSchema, {documents: 2n, terms: 3n, bytes: 4n}),
    payload: new Uint8Array([1, 2, 3])
  })
}

describe('IndexEnvelope v1', () => {
  it('encodes the frozen layout exactly', () => {
    expect(hexOf(toBinary(IndexEnvelopeSchema, golden()))).toBe(GOLDEN_HEX)
  })

  it('round-trips every field', () => {
    const decoded = fromBinary(IndexEnvelopeSchema, bytesOf(GOLDEN_HEX))
    expect(decoded.format).toBe('bmfts/1')
    expect(decoded.schemaVersion).toBe(1)
    expect(decoded.engine?.id).toBe('bmfts.minisearch')
    expect(decoded.engine?.version).toBe('1.0.0')
    expect(decoded.configHash).toBe('fnv1a32:00000000')
    expect(decoded.tokenizerId).toBe('cjk-bigram-v1')
    expect(decoded.stats?.documents).toBe(2n)
    expect(decoded.stats?.terms).toBe(3n)
    expect(decoded.stats?.bytes).toBe(4n)
    expect([...decoded.payload]).toEqual([1, 2, 3])
  })

  it('omits proto3 defaults from an empty envelope', () => {
    const bytes = toBinary(IndexEnvelopeSchema, create(IndexEnvelopeSchema, {}))
    expect(bytes).toHaveLength(0)
    const decoded = fromBinary(IndexEnvelopeSchema, bytes)
    expect(decoded.format).toBe('')
    expect(decoded.schemaVersion).toBe(0)
    expect(decoded.engine).toBeUndefined()
    expect(decoded.payload).toHaveLength(0)
  })
})
