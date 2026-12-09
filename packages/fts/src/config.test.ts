import {describe, expect, it} from 'vitest'
import {computeConfigHash, normalizeFtsConfig, type FtsConfig} from './config.js'
import type {FtsError} from './errors.js'

const base: FtsConfig = {fields: ['title', 'body'], tokenizerId: 'cjk-bigram-v1'}
const baseHash = 'fnv1a32:2b1a1b0c'

// The expected hashes were computed independently from the documented
// canonical form: fixed key order, no insignificant whitespace, UTF-8 bytes,
// FNV-1a 32-bit. Changing the canonical form must change these vectors.
const goldenVectors: ReadonlyArray<readonly [string, FtsConfig]> = [
  ['defaults', base],
  [
    'full',
    {
      idField: 'docId',
      fields: ['title', 'body', 'tags'],
      storeFields: ['title', 'chunkId'],
      tokenizerId: 'cjk-bigram-v1'
    }
  ],
  ['unicode', {fields: ['标题', '正文', 'emoji😀'], tokenizerId: 'unicode-v1'}]
]

function configError(run: () => unknown): FtsError {
  try {
    run()
  } catch (error) {
    return error as FtsError
  }
  throw new Error('expected an invalid_config error')
}

describe('normalizeFtsConfig', () => {
  it('applies defaults and freezes the result', () => {
    const normalized = normalizeFtsConfig(base)

    expect(normalized).toEqual({
      idField: 'id',
      fields: ['title', 'body'],
      storeFields: [],
      tokenizerId: 'cjk-bigram-v1',
      processTermId: 'lowercase-v1'
    })
    expect(Object.isFrozen(normalized)).toBe(true)
    expect(Object.isFrozen(normalized.fields)).toBe(true)
    expect(Object.isFrozen(normalized.storeFields)).toBe(true)
  })

  it('keeps explicit values and their order', () => {
    expect(
      normalizeFtsConfig({
        idField: 'docId',
        fields: ['body', 'title'],
        storeFields: ['chunkId', 'title'],
        tokenizerId: 'unicode-v1',
        processTermId: 'none'
      })
    ).toEqual({
      idField: 'docId',
      fields: ['body', 'title'],
      storeFields: ['chunkId', 'title'],
      tokenizerId: 'unicode-v1',
      processTermId: 'none'
    })
  })

  it('rejects malformed configurations with invalid_config', () => {
    expect(configError(() => normalizeFtsConfig(null as unknown as FtsConfig)).code).toBe('invalid_config')
    expect(configError(() => normalizeFtsConfig({tokenizerId: 'x'} as unknown as FtsConfig)).code).toBe(
      'invalid_config'
    )
    expect(configError(() => normalizeFtsConfig({fields: ['title']} as unknown as FtsConfig)).code).toBe(
      'invalid_config'
    )
    expect(configError(() => normalizeFtsConfig({...base, idField: ''})).code).toBe('invalid_config')
    expect(configError(() => normalizeFtsConfig({...base, tokenizerId: ''})).code).toBe('invalid_config')
    expect(configError(() => normalizeFtsConfig({...base, fields: ['title', 1] as unknown as string[]})).code).toBe(
      'invalid_config'
    )
    expect(configError(() => normalizeFtsConfig({...base, fields: ['title', 'title']})).code).toBe('invalid_config')
    expect(configError(() => normalizeFtsConfig({...base, storeFields: ['a', 'a']})).code).toBe('invalid_config')
    expect(configError(() => normalizeFtsConfig({...base, extra: true} as unknown as FtsConfig)).code).toBe(
      'invalid_config'
    )
  })
})

describe('computeConfigHash', () => {
  it.each(goldenVectors)('matches the %s golden vector', (_name, config) => {
    expect(computeConfigHash(config)).toMatch(/^fnv1a32:[0-9a-f]{8}$/)
  })

  it('pins the golden vectors', () => {
    expect(computeConfigHash(goldenVectors[0]![1])).toBe('fnv1a32:2b1a1b0c')
    expect(computeConfigHash(goldenVectors[1]![1])).toBe('fnv1a32:b0813007')
    expect(computeConfigHash(goldenVectors[2]![1])).toBe('fnv1a32:55b1f628')
  })

  it('ignores property order and JSON whitespace', () => {
    const reordered: FtsConfig = {tokenizerId: 'cjk-bigram-v1', fields: ['title', 'body']}
    expect(computeConfigHash(reordered)).toBe(baseHash)

    const compact = '{"fields":["title","body"],"tokenizerId":"cjk-bigram-v1"}'
    const pretty = '{\n  "tokenizerId": "cjk-bigram-v1",\n  "fields": ["title", "body"]\n}'
    expect(computeConfigHash(JSON.parse(compact) as FtsConfig)).toBe(baseHash)
    expect(computeConfigHash(JSON.parse(pretty) as FtsConfig)).toBe(baseHash)
  })

  it('keeps array order and each covered input significant', () => {
    expect(computeConfigHash({...base, fields: ['body', 'title']})).not.toBe(baseHash)
    expect(computeConfigHash({...base, storeFields: ['a', 'b']})).not.toBe(
      computeConfigHash({...base, storeFields: ['b', 'a']})
    )
    expect(computeConfigHash({...base, idField: 'docId'})).not.toBe(baseHash)
    expect(computeConfigHash({...base, processTermId: 'none'})).not.toBe(baseHash)
  })

  it('accepts a normalized configuration and is deterministic', () => {
    expect(computeConfigHash(normalizeFtsConfig(base))).toBe(baseHash)
    expect(computeConfigHash(base)).toBe(computeConfigHash(base))
  })
})
