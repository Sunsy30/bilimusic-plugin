import {create, toBinary} from '@bufbuild/protobuf'
import type {FtsError, FtsErrorCode, FtsStats} from '@sunsy30-repo/bmfts'
import {EngineSchema, IndexEnvelopeSchema, StatsSchema} from '@sunsy30-repo/bmfts/envelope'
import {describe, expect, it} from 'vitest'
import {ENGINE_CONFIG_HASH} from '../src/contracts/descriptor.ts'
import {
  assertBmknowHeaderMatchesEngine,
  decodeBmknowEnvelope,
  encodeBmknowEnvelope,
  readBmknowEnvelopeHeader,
  type EnvelopeHeader
} from '../src/contracts/envelope.ts'
import {encodeBmknowPayload} from '../src/contracts/payload.ts'
import {BMKNOW_FORMAT, BMKNOW_SCHEMA_VERSION, MAX_INDEX_BYTES} from '../src/contracts/types.ts'
import {HASH, validPayload} from './contract-fixtures.ts'

const ENGINE_STATS: FtsStats = {documents: 1, terms: 3, bytes: 512}

function expectCode(operation: () => unknown, code: FtsErrorCode): void {
  try {
    operation()
  } catch (error) {
    expect((error as FtsError).code).toBe(code)
    return
  }
  throw new Error('expected the operation to fail')
}

function envelopeBytes(overrides: {
  format?: string
  schemaVersion?: number
  payload?: Uint8Array
  stats?: FtsStats
}): Uint8Array {
  const payload = validPayload()
  const stats = overrides.stats ?? ENGINE_STATS
  return toBinary(
    IndexEnvelopeSchema,
    create(IndexEnvelopeSchema, {
      format: overrides.format ?? BMKNOW_FORMAT,
      schemaVersion: overrides.schemaVersion ?? BMKNOW_SCHEMA_VERSION,
      engine: create(EngineSchema, {id: payload.descriptor.engine.id, version: payload.descriptor.engine.version}),
      configHash: ENGINE_CONFIG_HASH,
      tokenizerId: payload.descriptor.tokenizerId,
      stats: create(StatsSchema, {
        documents: BigInt(stats.documents),
        terms: BigInt(stats.terms),
        bytes: BigInt(stats.bytes)
      }),
      payload: overrides.payload ?? encodeBmknowPayload(payload)
    })
  )
}

function engineHeader(overrides: Partial<EnvelopeHeader> = {}): EnvelopeHeader {
  return {
    format: 'bmfts/1',
    schemaVersion: 1,
    engine: {id: 'bmfts.minisearch', version: '0.5.0'},
    configHash: ENGINE_CONFIG_HASH,
    tokenizerId: 'cjk-bigram-v1',
    stats: {...ENGINE_STATS},
    ...overrides
  }
}

describe('bmknow envelope', () => {
  it('round-trips payload and header through the shared envelope', () => {
    const payload = validPayload()
    const bytes = encodeBmknowEnvelope(payload, ENGINE_STATS)
    expect(decodeBmknowEnvelope(bytes)).toEqual(payload)
    expect(readBmknowEnvelopeHeader(bytes)).toEqual({
      format: BMKNOW_FORMAT,
      schemaVersion: BMKNOW_SCHEMA_VERSION,
      engine: payload.descriptor.engine,
      configHash: payload.descriptor.configHash,
      tokenizerId: payload.descriptor.tokenizerId,
      stats: ENGINE_STATS
    })
  })

  it('rejects stats that do not describe the referenced engine index', () => {
    expectCode(() => encodeBmknowEnvelope(validPayload(), {...ENGINE_STATS, bytes: 256}), 'config_mismatch')
    expectCode(() => encodeBmknowEnvelope(validPayload(), {...ENGINE_STATS, documents: -1}), 'invalid_config')
  })

  it('rejects envelopes above the Tier 0 index cap', () => {
    expectCode(() => decodeBmknowEnvelope(new Uint8Array(MAX_INDEX_BYTES + 1)), 'index_too_large')

    const payload = validPayload()
    const chunkCount = 9_000
    const docId = 'bulk'
    payload.documents[0] = {...payload.documents[0]!, id: docId, byteLength: chunkCount, lineCount: chunkCount}
    payload.chunks = Array.from({length: chunkCount}, (_, index) => ({
      id: `${docId}-${String(index)}-${'x'.repeat(180)}`,
      sourceId: 'notes',
      docId,
      byteStart: index,
      byteEnd: index + 1,
      lineStart: 1,
      lineEnd: 1,
      hash: HASH.chunkOne
    }))
    expectCode(() => encodeBmknowEnvelope(payload, ENGINE_STATS), 'index_too_large')
  })

  it('rejects unregistered envelope formats and versions', () => {
    expectCode(() => decodeBmknowEnvelope(envelopeBytes({format: 'bmfts/1'})), 'unsupported_format')
    expectCode(() => decodeBmknowEnvelope(envelopeBytes({schemaVersion: 2})), 'unsupported_format')
    expectCode(() => decodeBmknowEnvelope(envelopeBytes({payload: new Uint8Array()})), 'parse_error')
  })

  it('rejects a header that disagrees with the embedded descriptor', () => {
    const payload = encodeBmknowPayload(validPayload())
    const bytes = toBinary(
      IndexEnvelopeSchema,
      create(IndexEnvelopeSchema, {
        format: BMKNOW_FORMAT,
        schemaVersion: BMKNOW_SCHEMA_VERSION,
        engine: create(EngineSchema, {id: 'bmfts.minisearch', version: '0.5.0'}),
        configHash: 'fnv1a32:00000000',
        tokenizerId: 'cjk-bigram-v1',
        stats: create(StatsSchema, {documents: 1n, terms: 3n, bytes: 512n}),
        payload
      })
    )
    expectCode(() => decodeBmknowEnvelope(bytes), 'config_mismatch')
  })

  it('rejects a stats.bytes value that disagrees with engineIndex.bytes', () => {
    expectCode(() => decodeBmknowEnvelope(envelopeBytes({stats: {...ENGINE_STATS, bytes: 256}})), 'parse_error')
  })

  it('checks the manifest header against the engine envelope', () => {
    const header = readBmknowEnvelopeHeader(encodeBmknowEnvelope(validPayload(), ENGINE_STATS))
    assertBmknowHeaderMatchesEngine(header, engineHeader())
    expectCode(
      () => assertBmknowHeaderMatchesEngine(header, engineHeader({configHash: 'fnv1a32:00000000'})),
      'config_mismatch'
    )
    expectCode(
      () => assertBmknowHeaderMatchesEngine(header, engineHeader({stats: {...ENGINE_STATS, terms: 4}})),
      'parse_error'
    )
    expectCode(
      () => assertBmknowHeaderMatchesEngine(header, engineHeader({format: 'bmknow/1', schemaVersion: 1})),
      'unsupported_format'
    )
  })
})
