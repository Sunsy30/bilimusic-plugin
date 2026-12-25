import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {beforeAll, describe, expect, it} from 'vitest'
import type {FtsDocument, SearchRequest} from '@sunsy30-repo/bmfts'
import {createIndex, FROZEN_ENGINE_ID, type BmftsIndex} from './engine.js'

interface ReferenceRecord {
  id: string
  title: string
  artist: string
  album: string
  body?: string
  chunkId: string
  docId: string
  lineStart: number
}

interface Variant {
  name: 'no-lyrics' | 'with-lyrics'
  fields: string[]
  documents: ReferenceRecord[]
}

const VARIANTS: readonly {name: 'no-lyrics' | 'with-lyrics'; fields: string[]}[] = [
  {name: 'no-lyrics', fields: ['title', 'artist', 'album']},
  {name: 'with-lyrics', fields: ['title', 'artist', 'album', 'body']}
]
const STORE_FIELDS = ['chunkId', 'docId', 'title', 'lineStart'] as const
const STORE_FIELD_VARIANTS: readonly (readonly string[])[] = [[], STORE_FIELDS]

async function readVariant(name: 'no-lyrics' | 'with-lyrics', fields: string[]): Promise<Variant> {
  const path = fileURLToPath(new URL(`../fixtures/reference-tracks-3k/documents.${name}.jsonl`, import.meta.url))
  const text = await readFile(path, 'utf8')
  const documents = text
    .trimEnd()
    .split('\n')
    .map(line => JSON.parse(line) as ReferenceRecord)
  return {name, fields, documents}
}

function queryCases(storeFields: readonly string[], first: ReferenceRecord): SearchRequest[] {
  const cases: SearchRequest[] = [
    {query: '音乐', limit: 20},
    {query: 'music', limit: 20},
    {query: 'melody', limit: 20},
    {query: '城市 夜色', limit: 20},
    {query: '城市 夜色', operator: 'AND', limit: 20},
    {query: 'music', boost: {title: 3}, limit: 20},
    {query: 'music', limit: 5, offset: 10},
    {query: '夜', limit: 20},
    {query: 'no-such-term-anywhere', limit: 20}
  ]
  if (storeFields.includes('docId')) {
    cases.push({query: 'music', filter: {docId: first.docId}, limit: 20})
    cases.push({query: '音乐', filter: {docId: first.docId}, limit: 20})
  }
  return cases
}

async function buildOpened(
  variant: Variant,
  storeFields: readonly string[],
  codec: 'frozen-deflate' | 'json-deflate'
): Promise<{index: BmftsIndex; engineId: string}> {
  const config = {
    fields: [...variant.fields],
    storeFields: [...storeFields],
    tokenizerId: 'cjk-bigram-v1' as const
  }
  const writer = createIndex(config, {payloadCodec: codec})
  try {
    await writer.add(variant.documents as unknown as FtsDocument[])
    const payload = await writer.serialize()
    const descriptor = writer.descriptor
    await writer.close()
    const reader = createIndex(config)
    await reader.open(descriptor, payload)
    return {index: reader, engineId: reader.id}
  } finally {
    await writer.close()
  }
}

describe('Frozen/JSON open parity on the reference corpus', () => {
  const variants: Variant[] = []

  beforeAll(async () => {
    for (const variant of VARIANTS) variants.push(await readVariant(variant.name, variant.fields))
  }, 120_000)

  it('keeps hit sets, order and terms aligned while score deltas stay tiny', async () => {
    for (const variant of variants) {
      for (const storeFields of STORE_FIELD_VARIANTS) {
        const frozen = await buildOpened(variant, storeFields, 'frozen-deflate')
        const json = await buildOpened(variant, storeFields, 'json-deflate')
        try {
          expect(frozen.engineId).toBe(FROZEN_ENGINE_ID)
          for (const request of queryCases(storeFields, variant.documents[0] as ReferenceRecord)) {
            const frozenResponse = await frozen.index.search(request)
            const jsonResponse = await json.index.search(request)
            expect(frozenResponse.total, JSON.stringify({variant: variant.name, storeFields, request})).toBe(
              jsonResponse.total
            )
            expect(frozenResponse.hits.map(hit => hit.docId)).toEqual(jsonResponse.hits.map(hit => hit.docId))
            for (let index = 0; index < frozenResponse.hits.length; index += 1) {
              const frozenHit = frozenResponse.hits[index]
              const jsonHit = jsonResponse.hits[index]
              expect(frozenHit).toBeDefined()
              expect(jsonHit).toBeDefined()
              if (frozenHit === undefined || jsonHit === undefined) continue
              expect(frozenHit.terms).toEqual(jsonHit.terms)
              expect(Math.abs(frozenHit.score - jsonHit.score)).toBeLessThan(1e-4)
            }
          }
          const frozenStats = await frozen.index.stats()
          const jsonStats = await json.index.stats()
          expect(frozenStats.documents).toBe(jsonStats.documents)
          expect(frozenStats.documents).toBe(variant.documents.length)
          expect(frozenStats.terms).toBe(jsonStats.terms)
        } finally {
          await frozen.index.close()
          await json.index.close()
        }
      }
    }
  }, 120_000)
})
