import {
  ENGINE_CONFIG_HASH,
  ENGINE_FIELDS,
  ENGINE_STORE_FIELDS,
  ENGINE_TOKENIZER_ID
} from '../src/contracts/descriptor.ts'
import type {BmknowPayload} from '../src/contracts/types.ts'

export const HASH = {
  source: 'a'.repeat(64),
  document: 'b'.repeat(64),
  chunkOne: 'c'.repeat(64),
  chunkTwo: 'd'.repeat(64),
  engine: 'e'.repeat(64)
} as const

/**
 * Builds one valid manifest: one enabled source, one document split into two
 * contiguous chunks, and a descriptor matching the bmknow engine config.
 *
 * @returns A fresh payload that tests may mutate.
 */
export function validPayload(): BmknowPayload {
  return {
    createdAt: 1_700_000_000_000,
    sources: [
      {
        id: 'notes',
        title: 'Notes',
        version: '1',
        hash: HASH.source,
        importedAt: 1_700_000_000_000,
        enabled: true
      }
    ],
    documents: [
      {
        id: 'doc-1',
        sourceId: 'notes',
        title: 'Doc',
        path: 'doc.md',
        lang: 'en',
        hash: HASH.document,
        lineCount: 2,
        byteLength: 20
      }
    ],
    chunks: [
      {
        id: 'doc-1:1',
        sourceId: 'notes',
        docId: 'doc-1',
        byteStart: 0,
        byteEnd: 10,
        lineStart: 1,
        lineEnd: 1,
        hash: HASH.chunkOne,
        headingPath: ['Intro']
      },
      {
        id: 'doc-1:2',
        sourceId: 'notes',
        docId: 'doc-1',
        byteStart: 10,
        byteEnd: 20,
        lineStart: 2,
        lineEnd: 2,
        hash: HASH.chunkTwo
      }
    ],
    descriptor: {
      format: 'bmfts/1',
      schemaVersion: 1,
      engine: {id: 'bmfts.minisearch', version: '0.5.0'},
      configHash: ENGINE_CONFIG_HASH,
      fields: [...ENGINE_FIELDS],
      storeFields: [...ENGINE_STORE_FIELDS],
      tokenizerId: ENGINE_TOKENIZER_ID,
      createdAt: 1_700_000_000_000
    },
    engineIndex: {key: 'bmknow/notes/engine', bytes: 512, hash: HASH.engine},
    docStore: {store: 'blob', prefix: 'bmknow/notes/docs'}
  }
}
