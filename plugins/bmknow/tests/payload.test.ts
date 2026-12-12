import {createHash} from 'node:crypto'
import type {FtsError, FtsErrorCode} from '@sunsy30-repo/bmfts'
import {describe, expect, it} from 'vitest'
import {ENGINE_CONFIG_HASH} from '../src/contracts/descriptor.ts'
import {decodeBmknowPayload, encodeBmknowPayload, parseBmknowPayload} from '../src/contracts/payload.ts'
import type {BmknowPayload} from '../src/contracts/types.ts'
import {HASH, validPayload} from './contract-fixtures.ts'

function expectCode(operation: () => unknown, code: FtsErrorCode): void {
  try {
    operation()
  } catch (error) {
    expect((error as FtsError).code).toBe(code)
    return
  }
  throw new Error('expected the operation to fail')
}

function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

describe('bmknow payload codec', () => {
  it('round-trips a validated payload', () => {
    const payload = validPayload()
    const decoded = decodeBmknowPayload(encodeBmknowPayload(payload))
    expect(decoded).toEqual(payload)
  })

  it('sorts tables so input order does not change the bytes', () => {
    const payload = validPayload()
    payload.sources.push({
      id: 'archive',
      title: 'Archive',
      version: '2',
      hash: HASH.source,
      importedAt: 1_700_000_000_001,
      enabled: false
    })
    const reordered = validPayload()
    reordered.sources.unshift(payload.sources[1] as BmknowPayload['sources'][number])
    expect(encodeBmknowPayload(reordered)).toEqual(encodeBmknowPayload(payload))
  })

  it('re-encodes decoded bytes identically', () => {
    const bytes = encodeBmknowPayload(validPayload())
    expect(encodeBmknowPayload(decodeBmknowPayload(bytes))).toEqual(bytes)
  })

  it('keeps the canonical wire bytes stable', () => {
    expect(digest(encodeBmknowPayload(validPayload()))).toBe(
      '57ebf59486b88062d72367e6893c0237a65e9a07033dbd0024e6c85b70c86728'
    )
  })

  it('preserves and validates the optional schema hint', () => {
    const payload = validPayload()
    payload.$schema = 'https://bilimusic.cn/schemas/bmknow-index-v1.json'
    expect(decodeBmknowPayload(encodeBmknowPayload(payload)).$schema).toBe(payload.$schema)
    const invalid = validPayload()
    invalid.$schema = 42 as unknown as string
    expectCode(() => parseBmknowPayload(invalid), 'parse_error')
  })

  it('rejects unknown fields at every level', () => {
    const payload = validPayload() as BmknowPayload & {extra?: boolean}
    payload.extra = true
    expectCode(() => parseBmknowPayload(payload), 'parse_error')
    const chunk = validPayload()
    ;(chunk.chunks[0] as unknown as Record<string, unknown>).unknown = 1
    expectCode(() => parseBmknowPayload(chunk), 'parse_error')
  })

  it('rejects malformed hashes and unsafe blob keys', () => {
    const badHash = validPayload()
    badHash.sources[0]!.hash = 'A'.repeat(64)
    expectCode(() => parseBmknowPayload(badHash), 'parse_error')
    const traversal = validPayload()
    traversal.engineIndex.key = 'bmknow/../secret'
    expectCode(() => parseBmknowPayload(traversal), 'parse_error')
    const absolute = validPayload()
    absolute.docStore.prefix = '/etc'
    expectCode(() => parseBmknowPayload(absolute), 'parse_error')
  })

  it('rejects duplicate ids', () => {
    const duplicate = validPayload()
    duplicate.sources.push({...duplicate.sources[0]!})
    expectCode(() => parseBmknowPayload(duplicate), 'duplicate_id')
  })

  it('rejects dangling references', () => {
    const unknownSource = validPayload()
    unknownSource.documents[0]!.sourceId = 'missing'
    expectCode(() => parseBmknowPayload(unknownSource), 'parse_error')
    const unknownDoc = validPayload()
    unknownDoc.chunks[0]!.docId = 'missing'
    expectCode(() => parseBmknowPayload(unknownDoc), 'parse_error')
    const wrongSource = validPayload()
    wrongSource.chunks[0]!.sourceId = 'other'
    expectCode(() => parseBmknowPayload(wrongSource), 'parse_error')
  })

  it('rejects gaps and mismatched document byte lengths', () => {
    const gap = validPayload()
    gap.chunks[1]!.byteStart = 11
    expectCode(() => parseBmknowPayload(gap), 'parse_error')
    const short = validPayload()
    short.documents[0]!.byteLength = 21
    expectCode(() => parseBmknowPayload(short), 'parse_error')
    const reversed = validPayload()
    reversed.chunks[0]!.byteEnd = 5
    expectCode(() => parseBmknowPayload(reversed), 'parse_error')
  })

  it('allows an empty document only with a zero byte length', () => {
    const empty = validPayload()
    empty.documents[0] = {...empty.documents[0]!, byteLength: 0, lineCount: 0}
    empty.chunks = []
    expect(parseBmknowPayload(empty).documents).toHaveLength(1)
    const inconsistent = validPayload()
    inconsistent.chunks = []
    expectCode(() => parseBmknowPayload(inconsistent), 'parse_error')
  })

  it('rejects a descriptor that was built with another configuration', () => {
    const payload = validPayload()
    payload.descriptor.configHash = 'fnv1a32:00000000'
    expectCode(() => parseBmknowPayload(payload), 'config_mismatch')
    const fields = validPayload()
    fields.descriptor.fields = ['body', 'title']
    expectCode(() => parseBmknowPayload(fields), 'config_mismatch')
    const format = validPayload()
    ;(format.descriptor as {format: string}).format = 'bmknow/1'
    expectCode(() => parseBmknowPayload(format), 'unsupported_format')
  })

  it('accepts only https urls without credentials', () => {
    const plain = validPayload()
    plain.sources[0]!.url = 'http://example.com/notes.md'
    expectCode(() => parseBmknowPayload(plain), 'parse_error')
    const credentials = validPayload()
    credentials.sources[0]!.url = ['https://user', 'pass@example.com/notes.md'].join(':')
    expectCode(() => parseBmknowPayload(credentials), 'parse_error')
    const https = validPayload()
    https.sources[0]!.url = 'https://example.com/notes.md'
    expect(parseBmknowPayload(https).sources[0]!.url).toBe(https.sources[0]!.url)
  })

  it('caps enabled sources', () => {
    const payload = validPayload()
    for (let index = 0; index < 20; index += 1) {
      payload.sources.push({
        id: `extra-${String(index)}`,
        title: `Extra ${String(index)}`,
        version: '1',
        hash: HASH.source,
        importedAt: 0,
        enabled: true
      })
    }
    expectCode(() => parseBmknowPayload(payload), 'index_too_large')
  })

  it('reports invalid MessagePack as parse_error', () => {
    expectCode(() => decodeBmknowPayload(new Uint8Array([0xc1])), 'parse_error')
    expectCode(() => decodeBmknowPayload(new Uint8Array()), 'parse_error')
  })

  it('keeps the engine config hash aligned with the fts contract', () => {
    expect(validPayload().descriptor.configHash).toBe(ENGINE_CONFIG_HASH)
  })
})
