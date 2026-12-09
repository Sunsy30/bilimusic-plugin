import {readFile} from 'node:fs/promises'
import {computeConfigHash, type FtsConfig, type FtsDocument, type IndexDescriptor, type Tokenizer} from '@bilimusic/fts'
import {describe, expect, it} from 'vitest'
import {createIndex, ENGINE_ID, ENGINE_VERSION, MAX_QUERY_LENGTH, type BmftsIndex} from './engine.js'
import {MAX_QUERY_LENGTH as PUBLIC_MAX_QUERY_LENGTH} from './index.js'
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

function compareIds(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function sorted(ids: string[]): string[] {
  return ids.toSorted(compareIds)
}

const documents = [
  {id: 'a', title: 'Music podcast', body: 'Listen to music every day'},
  {id: 'b', title: 'Cooking', body: 'Recipes and music for dinner'}
]

const scanDocuments = [{id: 'a', title: '我喜欢听音乐和播客'}]

describe('createIndex', () => {
  it('records a descriptor with the FTS-03 fingerprint', () => {
    const index = newIndex()

    expect(index.id).toBe(ENGINE_ID)
    expect(index.version).toBe(ENGINE_VERSION)
    expect(index.descriptor).toMatchObject({
      format: 'bmfts/1',
      schemaVersion: 1,
      engine: {id: ENGINE_ID, version: ENGINE_VERSION},
      tokenizerId: 'test-v1',
      fields: ['title', 'body'],
      storeFields: ['title']
    })
    expect(index.descriptor.configHash).toBe(computeConfigHash(config))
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

  it('rejects serialization until the envelope codec lands', async () => {
    const index = newIndex()
    await index.add(documents)

    await expect(index.serialize()).rejects.toMatchObject({code: 'unsupported_format'})
    await expect(index.open({} as IndexDescriptor, new Uint8Array())).rejects.toMatchObject({
      code: 'unsupported_format'
    })
  })

  it('rejects operations after close and allows closing twice', async () => {
    const index = newIndex()
    await index.add(documents)
    await index.close()
    await index.close()

    await expect(index.search({query: 'music'})).rejects.toMatchObject({code: 'invalid_config'})
  })
})
