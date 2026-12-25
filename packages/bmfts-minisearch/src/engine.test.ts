import {execFileSync} from 'node:child_process'
import {readFile} from 'node:fs/promises'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {
  computeConfigHash,
  type FtsConfig,
  type FtsDocument,
  type IndexDescriptor,
  type Tokenizer
} from '@sunsy30-repo/bmfts'
import type {IndexEnvelope} from '@sunsy30-repo/bmfts/envelope'
import {IndexEnvelopeSchema} from '@sunsy30-repo/bmfts/envelope'
import {fromBinary, toBinary} from '@bufbuild/protobuf'
import {describe, expect, it} from 'vitest'
import {
  createIndex,
  ENGINE_ID,
  ENGINE_VERSION,
  FROZEN_ENGINE_ID,
  MAX_QUERY_LENGTH,
  type BmftsIndex,
  type CreateIndexOptions
} from './engine.js'
import {encodeEnvelope, ENVELOPE_FORMAT, ENVELOPE_SCHEMA_VERSION} from './envelope.js'
import {
  BMPC_HEADER_LENGTH,
  CODEC_DEFLATE,
  CODEC_NONE,
  decodePayload,
  encodePayload,
  MAX_UNCOMPRESSED_BYTES,
  PAYLOAD_FORMAT_VERSION_FROZEN,
  PAYLOAD_FORMAT_VERSION_JSON
} from './payload.js'
import {MAX_QUERY_LENGTH as PUBLIC_MAX_QUERY_LENGTH} from './index.js'
import {compareIds} from './sort.js'
import {CJK_BIGRAM_V1_ID, UNICODE_V1_ID} from './tokenizers.js'

const tokenizer: Tokenizer = {
  id: 'test-v1',
  tokenize(text: string) {
    return text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(token => token.length > 0)
  }
}

const config: FtsConfig = {
  fields: ['title', 'body'],
  storeFields: ['title'],
  tokenizerId: 'test-v1'
}

function newIndex(overrides: Partial<FtsConfig> = {}): BmftsIndex {
  return createIndex({...config, ...overrides}, {tokenizer})
}

function sorted(ids: string[]): string[] {
  return ids.toSorted(compareIds)
}

const documents = [
  {id: 'a', title: 'Music podcast', body: 'Listen to music every day'},
  {id: 'b', title: 'Cooking', body: 'Recipes and music for dinner'}
]

const scanDocuments = [{id: 'a', title: '我喜欢听音乐和播客'}]

function rewriteEnvelope(bytes: Uint8Array, mutate: (message: IndexEnvelope) => void): Uint8Array {
  const message = fromBinary(IndexEnvelopeSchema, bytes)
  mutate(message)
  return toBinary(IndexEnvelopeSchema, message)
}

function newIndexWithOptions(options: CreateIndexOptions): BmftsIndex {
  return createIndex(config, {tokenizer, ...options})
}

function replaceEnvelopePayload(bytes: Uint8Array, payload: Uint8Array): Uint8Array {
  const envelope = fromBinary(IndexEnvelopeSchema, bytes)
  const engine = envelope.engine
  const stats = envelope.stats
  if (engine === undefined || stats === undefined) throw new Error('fixture envelope is missing header fields')
  return encodeEnvelope(
    {
      engineId: engine.id,
      engineVersion: engine.version,
      configHash: envelope.configHash,
      tokenizerId: envelope.tokenizerId,
      documents: Number(stats.documents),
      terms: Number(stats.terms)
    },
    payload
  )
}

interface FramedPayloadInput {
  version?: number
  codec?: number
  flags?: number
  uncompressedLength?: number
  compressedLength?: number
  body: Uint8Array
}

function framedPayload(fields: FramedPayloadInput): Uint8Array {
  const body = fields.body
  const bytes = new Uint8Array(BMPC_HEADER_LENGTH + body.byteLength)
  bytes.set([0x42, 0x4d, 0x50, 0x43], 0)
  bytes[4] = fields.version ?? PAYLOAD_FORMAT_VERSION_JSON
  bytes[5] = fields.codec ?? CODEC_NONE
  bytes[6] = fields.flags ?? 0
  bytes[7] = BMPC_HEADER_LENGTH
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  view.setUint32(8, fields.uncompressedLength ?? body.byteLength, true)
  view.setUint32(12, fields.compressedLength ?? body.byteLength, true)
  bytes.set(body, BMPC_HEADER_LENGTH)
  return bytes
}

function bulkDocuments(count: number): FtsDocument[] {
  return Array.from({length: count}, (_, index) => ({
    id: `doc-${String(index).padStart(3, '0')}`,
    title: `music track ${String(index)}`,
    body: 'listen to music every day and enjoy the podcast with friends '.repeat(20)
  }))
}

describe('createIndex', () => {
  it('records a descriptor with the FTS-03 fingerprint', () => {
    const index = newIndex()

    expect(index.id).toBe(FROZEN_ENGINE_ID)
    expect(index.version).toBe(ENGINE_VERSION)
    expect(index.descriptor).toMatchObject({
      format: 'bmfts/1',
      schemaVersion: 1,
      engine: {id: FROZEN_ENGINE_ID, version: ENGINE_VERSION},
      tokenizerId: 'test-v1',
      fields: ['title', 'body'],
      storeFields: ['title']
    })
    expect(index.descriptor.configHash).toBe(computeConfigHash(config))

    const jsonIndex = newIndexWithOptions({payloadCodec: 'json'})
    expect(jsonIndex.id).toBe(ENGINE_ID)
    expect(jsonIndex.descriptor.engine).toEqual({id: ENGINE_ID, version: ENGINE_VERSION})
  })

  it('keeps the engine version in sync with the package version', async () => {
    const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
      version?: string
    }
    expect(ENGINE_VERSION).toBe(manifest.version)
  })

  it('fingerprints field order', () => {
    expect(newIndex({fields: ['body', 'title']}).descriptor.configHash).not.toBe(newIndex().descriptor.configHash)
  })

  it('rejects a tokenizer whose id does not match the config', () => {
    expect(() => createIndex(config, {tokenizer: {...tokenizer, id: 'other-v1'}})).toThrow(
      expect.objectContaining({code: 'invalid_config'})
    )
  })

  it('accepts tokenizers whose methods live on the class prototype', async () => {
    class ClassTokenizer {
      readonly id = 'test-v1'

      tokenize(text: string): string[] {
        return text
          .toLowerCase()
          .split(/[^\p{L}\p{N}]+/u)
          .filter(token => token.length > 0)
      }
    }

    const index = createIndex(config, {tokenizer: new ClassTokenizer()})
    await index.add(documents)
    const response = await index.search({query: 'music'})

    expect(sorted(response.hits.map(hit => hit.docId))).toEqual(['a', 'b'])
  })

  it('rejects missing options with an invalid_config error', () => {
    expect(() => createIndex(config, undefined as never)).toThrow(expect.objectContaining({code: 'invalid_config'}))
  })

  it('uses the built-in tokenizer selected by the config', async () => {
    const index = createIndex({fields: ['title'], tokenizerId: CJK_BIGRAM_V1_ID})
    await index.add([
      {id: 'a', title: '我喜欢听音乐'},
      {id: 'b', title: 'Podcast'}
    ])
    const response = await index.search({query: '音乐'})

    expect(response.hits.map(hit => hit.docId)).toEqual(['a'])
    expect(index.descriptor.tokenizerId).toBe(CJK_BIGRAM_V1_ID)
    await index.close()
  })

  it('resolves the unicode fallback tokenizer by id', () => {
    const index = createIndex({fields: ['title'], tokenizerId: UNICODE_V1_ID})
    expect(index.descriptor.tokenizerId).toBe(UNICODE_V1_ID)
  })

  it('rejects tokenizer ids without a built-in tokenizer', () => {
    expect(() => createIndex({fields: ['title'], tokenizerId: 'missing-v1'})).toThrow(
      expect.objectContaining({code: 'invalid_config'})
    )
  })

  it('rejects configurations without searchable fields', () => {
    expect(() => newIndex({fields: []})).toThrow(expect.objectContaining({code: 'invalid_config'}))
  })
})

describe('add and search', () => {
  it('indexes documents and returns contract hits only', async () => {
    const index = newIndex()
    await index.add(documents)

    const response = await index.search({query: 'music'})
    expect(response.total).toBe(2)
    expect(response.truncated).toBe(false)
    for (const hit of response.hits) {
      expect(sorted(Object.keys(hit))).toEqual(['docId', 'score', 'terms'])
      expect(hit.score).toBeGreaterThan(0)
      expect(hit.terms).toContain('music')
    }
    expect(sorted(response.hits.map(hit => hit.docId))).toEqual(['a', 'b'])
  })

  it('supports OR and AND operators', async () => {
    const index = newIndex()
    await index.add(documents)

    const or = await index.search({query: 'music podcast', operator: 'OR'})
    const and = await index.search({query: 'music podcast', operator: 'AND'})
    expect(sorted(or.hits.map(hit => hit.docId))).toEqual(['a', 'b'])
    expect(and.hits.map(hit => hit.docId)).toEqual(['a'])
  })

  it('applies limit, offset and truncation', async () => {
    const index = newIndex()
    const many = Array.from({length: 5}, (_, number) => ({id: `doc-${String(number)}`, title: 'music'}))
    await index.add(many)

    const first = await index.search({query: 'music', limit: 2})
    expect(first.hits).toHaveLength(2)
    expect(first.total).toBe(5)
    expect(first.truncated).toBe(true)

    const last = await index.search({query: 'music', limit: 2, offset: 4})
    expect(last.hits).toHaveLength(1)
    expect(last.truncated).toBe(false)
  })

  it('defaults to 20 hits and caps the limit at 100', async () => {
    const index = newIndex()
    const many = Array.from({length: 105}, (_, number) => ({id: `doc-${String(number)}`, title: 'music'}))
    await index.add(many)

    expect((await index.search({query: 'music'})).hits).toHaveLength(20)
    expect((await index.search({query: 'music', limit: 500})).hits).toHaveLength(100)
  })

  it('filters on stored fields and boosts matching fields', async () => {
    const index = newIndex()
    await index.add(documents)

    const filtered = await index.search({query: 'music', filter: {title: 'Cooking'}})
    expect(filtered.hits.map(hit => hit.docId)).toEqual(['b'])

    const boosted = await index.search({query: 'music', boost: {title: 2}})
    expect(boosted.hits[0]?.docId).toBe('a')
  })

  it('rejects invalid paging and operator values', async () => {
    const index = newIndex()
    await index.add(documents)

    await expect(index.search({query: 'music', limit: 0})).rejects.toMatchObject({code: 'invalid_config'})
    await expect(index.search({query: 'music', offset: -1})).rejects.toMatchObject({code: 'invalid_config'})
    await expect(index.search({query: 'music', operator: 'XOR' as 'OR'})).rejects.toMatchObject({
      code: 'invalid_config'
    })
  })

  it('rejects duplicate ids within a batch', async () => {
    const index = newIndex()
    await expect(
      index.add([
        {id: 'a', title: 'one'},
        {id: 'a', title: 'two'}
      ])
    ).rejects.toMatchObject({code: 'duplicate_id'})
  })

  it('rejects ids that already exist in a previous batch', async () => {
    const index = newIndex()
    await index.add([{id: 'a', title: 'one'}])
    await expect(index.add([{id: 'a', title: 'two'}])).rejects.toMatchObject({code: 'duplicate_id'})

    await index.remove(['a'])
    await index.add([{id: 'a', title: 'three'}])
    expect((await index.search({query: 'three'})).hits.map(hit => hit.docId)).toEqual(['a'])
  })

  it('rejects documents without a string id', async () => {
    const index = newIndex()
    await expect(index.add([{title: 'missing id'} as unknown as FtsDocument])).rejects.toMatchObject({
      code: 'invalid_document'
    })
    await expect(index.add([{id: 1, title: 'numeric'} as unknown as FtsDocument])).rejects.toMatchObject({
      code: 'invalid_document'
    })
  })

  it('removes documents and ignores unknown ids', async () => {
    const index = newIndex()
    await index.add(documents)

    await index.remove(['a', 'missing'])
    const response = await index.search({query: 'music'})
    expect(response.hits.map(hit => hit.docId)).toEqual(['b'])
  })

  it('produces the same results regardless of insertion order', async () => {
    const first = newIndex()
    const second = newIndex()
    await first.add(documents)
    await second.add([...documents].reverse())

    expect(await first.search({query: 'music'})).toEqual(await second.search({query: 'music'}))
    expect(await first.stats()).toEqual(await second.stats())
  })
})

describe('query policy', () => {
  it('defaults to OR and intersects with AND', async () => {
    const index = newIndex()
    await index.add(documents)

    const or = await index.search({query: 'podcast cooking'})
    expect(sorted(or.hits.map(hit => hit.docId))).toEqual(['a', 'b'])

    const and = await index.search({query: 'podcast cooking', operator: 'AND'})
    expect(and.hits).toEqual([])
  })

  it('does not enable prefix or fuzzy matching', async () => {
    const index = newIndex()
    await index.add(documents)

    expect((await index.search({query: 'musi'})).hits).toEqual([])
    expect((await index.search({query: 'musix'})).hits).toEqual([])
  })

  it('rejects empty and whitespace-only queries', async () => {
    const index = newIndex()
    await expect(index.search({query: ''})).rejects.toMatchObject({code: 'invalid_config'})
    await expect(index.search({query: '  \n'})).rejects.toMatchObject({code: 'invalid_config'})
  })

  it('re-exports the query length limit from the public entry', () => {
    expect(PUBLIC_MAX_QUERY_LENGTH).toBe(MAX_QUERY_LENGTH)
  })

  it('rejects queries longer than the limit and accepts the boundary', async () => {
    const index = newIndex()
    await expect(index.search({query: '音'.repeat(MAX_QUERY_LENGTH + 1)})).rejects.toMatchObject({
      code: 'invalid_config'
    })
    await expect(index.search({query: '音'.repeat(MAX_QUERY_LENGTH)})).resolves.toMatchObject({hits: []})
  })

  it('falls back to a document scan for single Han queries', async () => {
    const index = createIndex({fields: ['title'], tokenizerId: CJK_BIGRAM_V1_ID})
    await index.add(scanDocuments)

    const response = await index.search({query: '音'})

    expect(sorted(response.hits.map(hit => hit.docId))).toEqual(['a'])
    expect(response.hits[0]?.terms).toEqual(['音'])
    expect(response.truncated).toBe(false)
  })

  it('pages and truncates fallback hits', async () => {
    const index = createIndex({fields: ['title'], tokenizerId: CJK_BIGRAM_V1_ID})
    await index.add([
      {id: 'a', title: '听音乐'},
      {id: 'b', title: '音乐播放器'}
    ])

    const first = await index.search({query: '音', limit: 1})
    expect(first.total).toBe(2)
    expect(first.truncated).toBe(true)
    expect(first.hits).toHaveLength(1)

    const second = await index.search({query: '音', limit: 1, offset: 1})
    expect(second.hits).toHaveLength(1)
    expect(second.truncated).toBe(false)
    expect(new Set([first.hits[0]?.docId, second.hits[0]?.docId])).toEqual(new Set(['a', 'b']))
  })

  it('combines fallback runs with OR and AND', async () => {
    const index = createIndex({fields: ['title'], tokenizerId: CJK_BIGRAM_V1_ID})
    await index.add([
      {id: 'a', title: '听音乐'},
      {id: 'b', title: '播客'}
    ])

    const or = await index.search({query: '音 播'})
    expect(sorted(or.hits.map(hit => hit.docId))).toEqual(['a', 'b'])

    const and = await index.search({query: '音 播', operator: 'AND'})
    expect(and.hits).toEqual([])
  })

  it('applies filters and field boosts to fallback hits', async () => {
    const index = createIndex({fields: ['title', 'body'], storeFields: ['kind'], tokenizerId: CJK_BIGRAM_V1_ID})
    await index.add([
      {id: 'a', title: '听音乐', body: '', kind: 'song'},
      {id: 'b', title: '播客', body: '音乐', kind: 'talk'}
    ])

    const filtered = await index.search({query: '音', filter: {kind: 'song'}})
    expect(filtered.hits.map(hit => hit.docId)).toEqual(['a'])

    const boosted = await index.search({query: '音', boost: {body: 3}})
    expect(boosted.hits[0]?.docId).toBe('b')
    expect(boosted.hits[0]?.score).toBe(3)
  })

  it('forgets fallback documents after remove', async () => {
    const index = createIndex({fields: ['title'], tokenizerId: CJK_BIGRAM_V1_ID})
    await index.add([
      {id: 'a', title: '听音乐'},
      {id: 'b', title: '音乐播放器'}
    ])
    await index.remove(['a'])

    const response = await index.search({query: '音'})
    expect(response.hits.map(hit => hit.docId)).toEqual(['b'])
  })
})

describe('envelope', () => {
  async function serialized(): Promise<{index: BmftsIndex; bytes: Uint8Array}> {
    const index = newIndex()
    await index.add(documents)
    return {index, bytes: await index.serialize()}
  }

  it('serializes the bmfts/1 envelope with descriptor and stats values', async () => {
    const {index, bytes} = await serialized()
    const envelope = fromBinary(IndexEnvelopeSchema, bytes)

    expect(envelope.format).toBe(ENVELOPE_FORMAT)
    expect(envelope.schemaVersion).toBe(ENVELOPE_SCHEMA_VERSION)
    expect(envelope.engine).toMatchObject({id: FROZEN_ENGINE_ID, version: ENGINE_VERSION})
    expect(envelope.configHash).toBe(index.descriptor.configHash)
    expect(envelope.tokenizerId).toBe(index.descriptor.tokenizerId)
    expect(envelope.stats?.documents).toBe(2n)
    expect(envelope.stats?.bytes).toBe(BigInt(bytes.length))
    expect(envelope.payload.length).toBeGreaterThan(0)
  })

  it('serializes deterministically and reflects mutations', async () => {
    const first = newIndex()
    const empty = await first.serialize()
    await first.add(documents)
    const filled = await first.serialize()
    expect(filled).not.toEqual(empty)
    expect(await first.serialize()).toEqual(filled)

    const second = newIndex()
    await second.add([...documents].reverse())
    expect(await second.serialize()).toEqual(filled)
  })

  it('opens a serialized envelope and keeps search working', async () => {
    const {index, bytes} = await serialized()
    const target = newIndex()
    await target.open(index.descriptor, bytes)

    expect((await target.stats()).documents).toBe(2)
    const response = await target.search({query: 'music'})
    expect(sorted(response.hits.map(hit => hit.docId))).toEqual(['a', 'b'])

    // MiniSearch may reorder internal maps after loading, so bytes are not
    // required to match, but the reserialized envelope must stay consistent.
    const reserialized = fromBinary(IndexEnvelopeSchema, await target.serialize())
    expect(reserialized.configHash).toBe(index.descriptor.configHash)
    expect(reserialized.stats?.documents).toBe(2n)
  })

  it('does not restore fallback snapshots after open', async () => {
    const source = createIndex({fields: ['title'], tokenizerId: CJK_BIGRAM_V1_ID})
    await source.add([{id: 'a', title: '我喜欢听音乐'}])
    const target = createIndex({fields: ['title'], tokenizerId: CJK_BIGRAM_V1_ID})
    await target.open(source.descriptor, await source.serialize())

    expect((await target.search({query: '音乐'})).hits.map(hit => hit.docId)).toEqual(['a'])
    expect((await target.search({query: '音'})).hits).toEqual([])
  })

  it('rejects opening onto a non-empty index', async () => {
    const {index, bytes} = await serialized()
    await expect(index.open(index.descriptor, bytes)).rejects.toMatchObject({code: 'invalid_config'})
  })

  it('rejects unsupported formats, schema versions and engine ids', async () => {
    const {index, bytes} = await serialized()
    const target = newIndex()

    await expect(
      target.open(
        index.descriptor,
        rewriteEnvelope(bytes, message => (message.format = 'bmknow/1'))
      )
    ).rejects.toMatchObject({code: 'unsupported_format'})
    await expect(
      target.open(
        index.descriptor,
        rewriteEnvelope(bytes, message => (message.schemaVersion = 2))
      )
    ).rejects.toMatchObject({code: 'unsupported_format'})
    await expect(
      target.open(
        index.descriptor,
        rewriteEnvelope(bytes, message => {
          if (message.engine !== undefined) message.engine.id = 'other-engine'
        })
      )
    ).rejects.toMatchObject({code: 'unsupported_format'})
  })

  it('rejects an index written by another engine version and requires a rebuild', async () => {
    const {index, bytes} = await serialized()
    const target = newIndex()
    const earlierDescriptor = {...index.descriptor, engine: {...index.descriptor.engine, version: '0.6.1'}}
    const earlier = rewriteEnvelope(bytes, message => {
      if (message.engine !== undefined) message.engine.version = '0.6.1'
    })

    await expect(target.open(earlierDescriptor, earlier)).rejects.toMatchObject({code: 'unsupported_format'})
    await expect(target.open(index.descriptor, earlier)).rejects.toMatchObject({code: 'unsupported_format'})
    await expect(target.open(earlierDescriptor, bytes)).rejects.toMatchObject({code: 'config_mismatch'})

    // A rejected open leaves the build-mode index empty and writable.
    await target.add(documents)
    expect((await target.search({query: 'music'})).total).toBe(2)
  })

  it('rejects descriptor and configuration mismatches', async () => {
    const {index, bytes} = await serialized()
    const target = newIndex()

    await expect(target.open({...index.descriptor, configHash: 'fnv1a32:00000000'}, bytes)).rejects.toMatchObject({
      code: 'config_mismatch'
    })
    await expect(target.open({...index.descriptor, tokenizerId: 'other-v1'}, bytes)).rejects.toMatchObject({
      code: 'config_mismatch'
    })
    await expect(
      target.open({...index.descriptor, fields: [...index.descriptor.fields].reverse()}, bytes)
    ).rejects.toMatchObject({code: 'invalid_config'})
    await expect(
      target.open(
        index.descriptor,
        rewriteEnvelope(bytes, message => (message.configHash = 'fnv1a32:00000000'))
      )
    ).rejects.toMatchObject({code: 'config_mismatch'})
    await expect(target.open({} as IndexDescriptor, bytes)).rejects.toMatchObject({code: 'invalid_config'})
  })

  it('maps corrupted, truncated and malformed payloads to parse_error', async () => {
    const {index, bytes} = await serialized()
    const target = newIndex()

    await expect(target.open(index.descriptor, bytes.slice(0, 5))).rejects.toMatchObject({code: 'parse_error'})
    await expect(target.open(index.descriptor, new Uint8Array([1, 2, 3]))).rejects.toMatchObject({code: 'parse_error'})
    await expect(target.open(index.descriptor, undefined as never)).rejects.toMatchObject({code: 'parse_error'})
    await expect(
      target.open(
        index.descriptor,
        rewriteEnvelope(bytes, message => message.payload.fill(0x20))
      )
    ).rejects.toMatchObject({code: 'unsupported_format'})
  })

  it('rejects envelopes whose stats do not match their contents', async () => {
    const {index, bytes} = await serialized()
    const target = newIndex()

    await expect(
      target.open(
        index.descriptor,
        rewriteEnvelope(bytes, message => {
          if (message.stats !== undefined) message.stats.documents += 1n
        })
      )
    ).rejects.toMatchObject({code: 'parse_error'})
    await expect(
      target.open(
        index.descriptor,
        rewriteEnvelope(bytes, message => {
          if (message.stats !== undefined) message.stats.bytes = 0n
        })
      )
    ).rejects.toMatchObject({code: 'parse_error'})
  })
})

describe('payload codec', () => {
  it('writes a compressed BMPC v3 Frozen payload and reports the final envelope size', async () => {
    const index = newIndex()
    const docs = bulkDocuments(40)
    await index.add(docs)
    const bytes = await index.serialize()
    const envelope = fromBinary(IndexEnvelopeSchema, bytes)
    const payload = envelope.payload
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)

    expect([...payload.slice(0, 4)]).toEqual([0x42, 0x4d, 0x50, 0x43])
    expect(payload[4]).toBe(PAYLOAD_FORMAT_VERSION_FROZEN)
    expect(payload[5]).toBe(CODEC_DEFLATE)
    expect(payload[6]).toBe(0)
    expect(payload[7]).toBe(BMPC_HEADER_LENGTH)
    const uncompressedLength = view.getUint32(8, true)
    expect(uncompressedLength).toBeGreaterThanOrEqual(4096)
    expect(view.getUint32(12, true)).toBe(payload.byteLength - BMPC_HEADER_LENGTH)
    expect(payload.byteLength - BMPC_HEADER_LENGTH).toBeLessThan(uncompressedLength)
    expect(Number(envelope.stats?.bytes)).toBe(bytes.length)
    expect((await index.stats()).bytes).toBe(bytes.length)
    const decoded = decodePayload(payload, {
      allowedFormatVersions: [PAYLOAD_FORMAT_VERSION_FROZEN],
      acceptLegacyJson: false
    })
    expect(decoded.raw.byteLength).toBe(uncompressedLength)
    expect([...decoded.raw.slice(0, 4)]).toEqual([0x4d, 0x53, 0x76, 0x35])

    const target = newIndex()
    await target.open(index.descriptor, bytes)
    expect((await target.search({query: 'music'})).total).toBe(40)
    expect(await target.serialize()).toEqual(bytes)
  })

  it('keeps payloads below the default compression threshold uncompressed', async () => {
    const index = newIndex()
    await index.add(documents)
    const bytes = await index.serialize()
    const envelope = fromBinary(IndexEnvelopeSchema, bytes)

    expect(envelope.payload[4]).toBe(PAYLOAD_FORMAT_VERSION_FROZEN)
    expect(envelope.payload[5]).toBe(CODEC_NONE)
    const target = newIndex()
    await target.open(index.descriptor, bytes)
    expect((await target.search({query: 'music'})).total).toBe(2)
  })

  it('honors payload options without changing configHash or reader requirements', async () => {
    const docs = bulkDocuments(40)
    const jsonIndex = newIndexWithOptions({payloadCodec: 'json'})
    expect(jsonIndex.descriptor.configHash).toBe(newIndex().descriptor.configHash)
    await jsonIndex.add(docs)
    const jsonBytes = await jsonIndex.serialize()
    const jsonEnvelope = fromBinary(IndexEnvelopeSchema, jsonBytes)
    expect(jsonEnvelope.payload[5]).toBe(CODEC_NONE)
    const decoded = decodePayload(jsonEnvelope.payload, {
      allowedFormatVersions: [PAYLOAD_FORMAT_VERSION_JSON],
      acceptLegacyJson: false
    })
    expect(decoded.raw.byteLength).toBe(decoded.uncompressedLength)

    const deflatedIndex = newIndexWithOptions({
      payloadCodec: 'json-deflate',
      payloadCompressionLevel: 9,
      payloadCompressionThresholdBytes: 0
    })
    await deflatedIndex.add(docs)
    const deflatedBytes = await deflatedIndex.serialize()
    const deflatedEnvelope = fromBinary(IndexEnvelopeSchema, deflatedBytes)
    expect(deflatedEnvelope.payload[5]).toBe(CODEC_DEFLATE)
    expect(deflatedIndex.descriptor.configHash).toBe(jsonIndex.descriptor.configHash)

    const first = newIndexWithOptions({
      payloadCodec: 'json-deflate',
      payloadCompressionLevel: 9,
      payloadCompressionThresholdBytes: 0
    })
    const second = newIndexWithOptions({
      payloadCodec: 'json-deflate',
      payloadCompressionLevel: 9,
      payloadCompressionThresholdBytes: 0
    })
    await first.add(docs)
    await second.add([...docs].reverse())
    expect(await second.serialize()).toEqual(await first.serialize())

    const target = newIndexWithOptions({
      payloadCodec: 'json',
      payloadCompressionLevel: 1,
      payloadCompressionThresholdBytes: 1_000_000
    })
    await target.open(deflatedIndex.descriptor, deflatedBytes)
    expect((await target.search({query: 'music'})).total).toBe(40)

    const plainTarget = newIndexWithOptions({payloadCodec: 'frozen-deflate'})
    await plainTarget.open(jsonIndex.descriptor, jsonBytes)
    expect((await plainTarget.search({query: 'music'})).total).toBe(40)
  })

  it('rejects invalid payload options with invalid_config', () => {
    const invalidOptions = [
      {payloadCodec: 'gzip'},
      {payloadCompressionLevel: 0},
      {payloadCompressionLevel: 10},
      {payloadCompressionLevel: 1.5},
      {payloadCompressionThresholdBytes: -1},
      {payloadCompressionThresholdBytes: 1.5}
    ] as unknown as CreateIndexOptions[]

    for (const options of invalidOptions) {
      expect(() => newIndexWithOptions(options)).toThrow(expect.objectContaining({code: 'invalid_config'}))
    }
  })

  it('opens legacy headerless JSON payloads', async () => {
    const source = newIndexWithOptions({payloadCodec: 'json'})
    await source.add(bulkDocuments(10))
    const bytes = await source.serialize()
    const envelope = fromBinary(IndexEnvelopeSchema, bytes)
    expect(envelope.payload[5]).toBe(CODEC_NONE)
    const decoded = decodePayload(envelope.payload, {
      allowedFormatVersions: [PAYLOAD_FORMAT_VERSION_JSON],
      acceptLegacyJson: false
    })
    const legacyBytes = replaceEnvelopePayload(bytes, decoded.raw)
    expect(fromBinary(IndexEnvelopeSchema, legacyBytes).payload).toEqual(decoded.raw)

    const target = newIndex()
    await target.open(source.descriptor, legacyBytes)
    expect((await target.search({query: 'music'})).total).toBe(10)
    expect(await target.serialize()).toEqual(legacyBytes)
  })

  it('maps payload framing, version and inflate failures to contract errors', async () => {
    const source = newIndexWithOptions({payloadCodec: 'json'})
    await source.add(documents)
    const bytes = await source.serialize()
    const target = newIndex()
    const attempt = async (payload: Uint8Array, code: 'parse_error' | 'unsupported_format'): Promise<void> => {
      await expect(target.open(source.descriptor, replaceEnvelopePayload(bytes, payload))).rejects.toMatchObject({
        code
      })
    }
    const raw = new TextEncoder().encode('{"documentCount":0}')
    const compressed = encodePayload(new Uint8Array(100), {
      formatVersion: PAYLOAD_FORMAT_VERSION_JSON,
      compress: true,
      compressionLevel: 6,
      compressionThresholdBytes: 0
    })
    expect(compressed[5]).toBe(CODEC_DEFLATE)
    const mismatchedLength = new Uint8Array(compressed)
    new DataView(mismatchedLength.buffer, mismatchedLength.byteOffset, mismatchedLength.byteLength).setUint32(
      8,
      101,
      true
    )

    await attempt(framedPayload({body: raw, version: 2}), 'unsupported_format')
    await attempt(framedPayload({body: raw, codec: 2}), 'unsupported_format')
    await attempt(framedPayload({body: raw, flags: 1}), 'unsupported_format')
    await attempt(framedPayload({body: raw, compressedLength: raw.byteLength + 1}), 'parse_error')
    await attempt(framedPayload({body: raw, uncompressedLength: raw.byteLength + 1}), 'parse_error')
    await attempt(framedPayload({body: raw, uncompressedLength: MAX_UNCOMPRESSED_BYTES + 1}), 'parse_error')
    await attempt(new Uint8Array([0x42, 0x4d, 0x50, 0x43]), 'parse_error')
    await attempt(
      framedPayload({body: new Uint8Array([1, 2, 3]), codec: CODEC_DEFLATE, uncompressedLength: 50}),
      'parse_error'
    )
    await attempt(mismatchedLength, 'parse_error')
    await attempt(new TextEncoder().encode('not json'), 'parse_error')
    await attempt(new Uint8Array([0xff]), 'parse_error')
    await attempt(new TextEncoder().encode('{}'), 'parse_error')

    await target.add(documents)
    expect((await target.search({query: 'music'})).total).toBe(2)
  })
})

describe('frozen snapshot', () => {
  function rawFrozenBody(bytes: Uint8Array): Uint8Array {
    const envelope = fromBinary(IndexEnvelopeSchema, bytes)
    return decodePayload(envelope.payload, {
      allowedFormatVersions: [PAYLOAD_FORMAT_VERSION_FROZEN],
      acceptLegacyJson: false
    }).raw
  }

  function replaceFrozenBody(bytes: Uint8Array, raw: Uint8Array, compress = false): Uint8Array {
    return replaceEnvelopePayload(
      bytes,
      encodePayload(raw, {
        formatVersion: PAYLOAD_FORMAT_VERSION_FROZEN,
        compress,
        compressionLevel: 6,
        compressionThresholdBytes: 0
      })
    )
  }

  it('writes uncompressed Frozen snapshots and reads across unrelated payload options', async () => {
    const docs = bulkDocuments(40)
    const frozenIndex = newIndexWithOptions({payloadCodec: 'frozen'})
    await frozenIndex.add(docs)
    const bytes = await frozenIndex.serialize()
    const envelope = fromBinary(IndexEnvelopeSchema, bytes)

    expect(envelope.payload[4]).toBe(PAYLOAD_FORMAT_VERSION_FROZEN)
    expect(envelope.payload[5]).toBe(CODEC_NONE)
    expect(Number(envelope.stats?.bytes)).toBe(bytes.length)

    const target = newIndexWithOptions({payloadCodec: 'json'})
    await target.open(frozenIndex.descriptor, bytes)
    expect((await target.search({query: 'music'})).total).toBe(40)
    expect(await target.serialize()).toEqual(bytes)
  })

  it('freezes deterministically across batches, mutations and processes', async () => {
    const docs = bulkDocuments(12)
    const oneBatch = newIndex()
    await oneBatch.add(docs)
    const expected = await oneBatch.serialize()

    const reversed = newIndex()
    await reversed.add([...docs].reverse())
    expect(await reversed.serialize()).toEqual(expected)

    const batched = newIndex()
    await batched.add(docs.slice(6))
    await batched.add(docs.slice(0, 6))
    await batched.add([{id: 'zz-remove', title: 'music', body: 'music'}])
    await batched.remove(['zz-remove'])
    expect(await batched.serialize()).toEqual(expected)

    const childConfig: FtsConfig = {fields: ['title', 'body'], storeFields: ['title'], tokenizerId: CJK_BIGRAM_V1_ID}
    const childDocs = bulkDocuments(8).map(document => ({
      ...document,
      title: `${String(document.title)} 音乐`
    }))
    const localChild = createIndex(childConfig)
    await localChild.add([...childDocs].reverse())
    const expectedChild = await localChild.serialize()

    const distEntry = pathToFileURL(fileURLToPath(new URL('../dist/index.js', import.meta.url))).href
    const script = `import {createIndex} from ${JSON.stringify(distEntry)}
const docs = JSON.parse(process.argv[1])
const index = createIndex(${JSON.stringify(childConfig)})
await index.add(docs)
const bytes = await index.serialize()
process.stdout.write(Buffer.from(bytes).toString('base64'))`
    const child = execFileSync(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(childDocs)], {
      encoding: 'utf8',
      maxBuffer: 1024 * 1024
    })
    expect(new Uint8Array(Buffer.from(child.trim(), 'base64'))).toEqual(expectedChild)
  })

  it('is read-only after open and replays the opened payload bytes', async () => {
    const docs = bulkDocuments(40)
    const source = newIndex()
    await source.add(docs)
    const bytes = await source.serialize()
    const target = newIndex()
    await target.open(source.descriptor, bytes)
    const before = await target.search({query: 'music', limit: 100})

    expect(before.total).toBe(40)
    expect(await target.serialize()).toEqual(bytes)
    await expect(target.add([{id: 'late', title: 'music', body: 'music'}])).rejects.toMatchObject({
      code: 'invalid_config'
    })
    await expect(target.remove(['doc-000'])).rejects.toMatchObject({code: 'invalid_config'})
    await expect(target.remove('not-an-array' as never)).rejects.toMatchObject({code: 'invalid_config'})
    await expect(target.open(source.descriptor, bytes)).rejects.toMatchObject({code: 'invalid_config'})
    expect(await target.search({query: 'music', limit: 100})).toEqual(before)
    expect(await target.serialize()).toEqual(bytes)

    await target.close()
    await target.close()
    await expect(target.stats()).rejects.toMatchObject({code: 'invalid_config'})
  })

  it('keeps JSON payloads read-only after open and replays their bytes', async () => {
    const source = newIndexWithOptions({payloadCodec: 'json-deflate'})
    await source.add(bulkDocuments(20))
    const bytes = await source.serialize()
    const target = newIndex()
    await target.open(source.descriptor, bytes)

    expect(await target.serialize()).toEqual(bytes)
    await expect(target.add(documents)).rejects.toMatchObject({code: 'invalid_config'})
    await expect(target.remove(['doc-000'])).rejects.toMatchObject({code: 'invalid_config'})
  })

  it('maps Frozen internal versions and corrupt bodies to contract errors without opening', async () => {
    const source = newIndex()
    await source.add(bulkDocuments(20))
    const bytes = await source.serialize()
    const raw = rawFrozenBody(bytes)
    const target = newIndex()

    const unsupportedVersion = new Uint8Array(raw)
    unsupportedVersion[4] = 6
    await expect(target.open(source.descriptor, replaceFrozenBody(bytes, unsupportedVersion))).rejects.toMatchObject({
      code: 'unsupported_format'
    })
    const unsupportedRevision = new Uint8Array(raw)
    unsupportedRevision[10] = 2
    await expect(target.open(source.descriptor, replaceFrozenBody(bytes, unsupportedRevision))).rejects.toMatchObject({
      code: 'unsupported_format'
    })

    const badMagic = new Uint8Array(raw)
    badMagic[0] = 0x58
    await expect(target.open(source.descriptor, replaceFrozenBody(bytes, badMagic))).rejects.toMatchObject({
      code: 'parse_error'
    })
    await expect(target.open(source.descriptor, replaceFrozenBody(bytes, raw.slice(0, 40)))).rejects.toMatchObject({
      code: 'parse_error'
    })

    // Failed opens do not mark the index as opened or clear the builder.
    await target.add(documents)
    expect((await target.search({query: 'music'})).total).toBe(2)
  })

  it('rejects operations while open is in flight', async () => {
    const docs = bulkDocuments(20)
    const source = newIndex()
    await source.add(docs)
    const bytes = await source.serialize()
    const target = newIndex()

    const opening = target.open(source.descriptor, bytes)
    const addAttempt = target.add(docs)
    const removeAttempt = target.remove(['doc-000'])
    const searchAttempt = target.search({query: 'music'})
    const serializeAttempt = target.serialize()
    const statsAttempt = target.stats()
    const secondOpenAttempt = target.open(source.descriptor, bytes)
    await expect(addAttempt).rejects.toMatchObject({code: 'invalid_config'})
    await expect(removeAttempt).rejects.toMatchObject({code: 'invalid_config'})
    await expect(searchAttempt).rejects.toMatchObject({code: 'invalid_config'})
    await expect(serializeAttempt).rejects.toMatchObject({code: 'invalid_config'})
    await expect(statsAttempt).rejects.toMatchObject({code: 'invalid_config'})
    await expect(secondOpenAttempt).rejects.toMatchObject({code: 'invalid_config'})

    await opening
    expect((await target.search({query: 'music'})).total).toBe(20)
  })

  it('does not commit an open that finishes after close', async () => {
    const docs = bulkDocuments(20)
    const source = newIndex()
    await source.add(docs)
    const bytes = await source.serialize()
    const target = newIndex()

    const opening = target.open(source.descriptor, bytes)
    const closing = target.close()
    await expect(opening).rejects.toMatchObject({code: 'invalid_config'})
    await closing
    await expect(target.search({query: 'music'})).rejects.toMatchObject({code: 'invalid_config'})
    await expect(target.serialize()).rejects.toMatchObject({code: 'invalid_config'})
  })
})

describe('engine ids and ordering', () => {
  it('writes bmfts.frozen for Frozen payloads and bmfts.minisearch for JSON payloads', async () => {
    const frozenIndex = newIndex()
    await frozenIndex.add(documents)
    const frozenBytes = await frozenIndex.serialize()
    expect(frozenIndex.id).toBe(FROZEN_ENGINE_ID)
    expect(frozenIndex.descriptor.engine.id).toBe(FROZEN_ENGINE_ID)
    expect(fromBinary(IndexEnvelopeSchema, frozenBytes).engine?.id).toBe(FROZEN_ENGINE_ID)

    const jsonIndex = newIndexWithOptions({payloadCodec: 'json-deflate'})
    await jsonIndex.add(documents)
    const jsonBytes = await jsonIndex.serialize()
    expect(jsonIndex.id).toBe(ENGINE_ID)
    expect(jsonIndex.descriptor.engine.id).toBe(ENGINE_ID)
    expect(fromBinary(IndexEnvelopeSchema, jsonBytes).engine?.id).toBe(ENGINE_ID)

    const frozenTarget = newIndex()
    await frozenTarget.open(frozenIndex.descriptor, frozenBytes)
    expect((await frozenTarget.search({query: 'music'})).total).toBe(2)
    expect(await frozenTarget.serialize()).toEqual(frozenBytes)
    await expect(frozenTarget.add(documents)).rejects.toMatchObject({code: 'invalid_config'})

    const jsonTarget = newIndexWithOptions({payloadCodec: 'json'})
    await jsonTarget.open(jsonIndex.descriptor, jsonBytes)
    expect((await jsonTarget.search({query: 'music'})).total).toBe(2)
    expect(await jsonTarget.serialize()).toEqual(jsonBytes)
    await expect(jsonTarget.add(documents)).rejects.toMatchObject({code: 'invalid_config'})
  })

  it('rejects cross engine id and payload body combinations', async () => {
    const frozenIndex = newIndex()
    await frozenIndex.add(documents)
    const frozenBytes = await frozenIndex.serialize()
    const jsonIndex = newIndexWithOptions({payloadCodec: 'json'})
    await jsonIndex.add(documents)
    const jsonBytes = await jsonIndex.serialize()
    const frozenDescriptor = frozenIndex.descriptor
    const target = newIndex()

    const frozenAsMini = rewriteEnvelope(frozenBytes, message => {
      if (message.engine !== undefined) message.engine.id = ENGINE_ID
    })
    const miniFrozenDescriptor = {...frozenDescriptor, engine: {...frozenDescriptor.engine, id: ENGINE_ID}}
    await expect(target.open(frozenDescriptor, frozenAsMini)).rejects.toMatchObject({code: 'unsupported_format'})
    await expect(target.open(miniFrozenDescriptor, frozenAsMini)).rejects.toMatchObject({code: 'unsupported_format'})

    const jsonAsFrozen = rewriteEnvelope(jsonBytes, message => {
      if (message.engine !== undefined) message.engine.id = FROZEN_ENGINE_ID
    })
    const frozenJsonDescriptor = {
      ...jsonIndex.descriptor,
      engine: {...jsonIndex.descriptor.engine, id: FROZEN_ENGINE_ID}
    }
    await expect(target.open(jsonIndex.descriptor, jsonAsFrozen)).rejects.toMatchObject({code: 'unsupported_format'})
    await expect(target.open(frozenJsonDescriptor, jsonAsFrozen)).rejects.toMatchObject({code: 'unsupported_format'})

    const frozenPayload = fromBinary(IndexEnvelopeSchema, frozenBytes).payload
    await expect(
      target.open(jsonIndex.descriptor, replaceEnvelopePayload(jsonBytes, frozenPayload))
    ).rejects.toMatchObject({code: 'unsupported_format'})
    const jsonPayload = fromBinary(IndexEnvelopeSchema, jsonBytes).payload
    await expect(target.open(frozenDescriptor, replaceEnvelopePayload(frozenBytes, jsonPayload))).rejects.toMatchObject(
      {
        code: 'unsupported_format'
      }
    )

    const legacyJson = decodePayload(jsonPayload, {
      allowedFormatVersions: [PAYLOAD_FORMAT_VERSION_JSON],
      acceptLegacyJson: false
    }).raw
    await expect(target.open(frozenDescriptor, replaceEnvelopePayload(frozenBytes, legacyJson))).rejects.toMatchObject({
      code: 'unsupported_format'
    })
  })

  it('reports the same document and term counts as the JSON path', async () => {
    const corpus: FtsDocument[] = [
      ...bulkDocuments(12),
      {id: 'cjk-1', title: '音乐 播放器', body: '听音乐 播客'},
      {id: 'cjk-2', title: '城市 夜色', body: 'piano 音乐'}
    ]
    const corpusConfig: FtsConfig = {
      fields: ['title', 'body'],
      storeFields: ['title'],
      tokenizerId: CJK_BIGRAM_V1_ID
    }
    const frozen = createIndex(corpusConfig)
    const json = createIndex(corpusConfig, {payloadCodec: 'json'})
    await frozen.add(corpus)
    await json.add(corpus)

    const frozenStats = await frozen.stats()
    const jsonStats = await json.stats()
    expect(frozenStats.documents).toBe(jsonStats.documents)
    expect(frozenStats.terms).toBe(jsonStats.terms)

    const reopened = createIndex(corpusConfig)
    await reopened.open(frozen.descriptor, await frozen.serialize())
    const reopenedStats = await reopened.stats()
    expect(reopenedStats.documents).toBe(frozenStats.documents)
    expect(reopenedStats.terms).toBe(frozenStats.terms)
  })

  it('sorts ids by Unicode code point order and freezes them deterministically', async () => {
    expect(sorted(['\u{1F600}', '\uFF00', '\uE000'])).toEqual(['\uE000', '\uFF00', '\u{1F600}'])

    const ids = ['\u{1F600}', '\uFF00', '\uE000']
    const fallback = createIndex({fields: ['title'], tokenizerId: CJK_BIGRAM_V1_ID})
    await fallback.add(ids.map(id => ({id, title: '音'})))
    const response = await fallback.search({query: '音'})
    expect(response.hits.map(hit => hit.docId)).toEqual(['\uE000', '\uFF00', '\u{1F600}'])

    const docs = ids.map(id => ({id, title: 'music', body: 'music'}))
    const forward = newIndex()
    await forward.add(docs)
    const reverse = newIndex()
    await reverse.add([...docs].reverse())
    expect(await reverse.serialize()).toEqual(await forward.serialize())
  })
})

describe('lifecycle', () => {
  it('reports stats', async () => {
    const index = newIndex()
    await index.add(documents)

    const stats = await index.stats()
    expect(stats.documents).toBe(2)
    expect(stats.terms).toBeGreaterThan(0)
    expect(stats.bytes).toBeGreaterThan(0)

    await index.remove(['a'])
    expect((await index.stats()).documents).toBe(1)
  })

  it('reports the serialized envelope size as stats bytes', async () => {
    const index = newIndex()
    await index.add(documents)
    const stats = await index.stats()
    const envelope = await index.serialize()
    expect(stats.bytes).toBe(envelope.length)
  })

  it('rejects operations after close and allows closing twice', async () => {
    const index = newIndex()
    await index.add(documents)
    await index.close()
    await index.close()

    await expect(index.search({query: 'music'})).rejects.toMatchObject({code: 'invalid_config'})
  })
})
