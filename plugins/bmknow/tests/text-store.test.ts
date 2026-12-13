import {createMockBlobApi} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {decodeBmknowPayload, encodeBmknowPayload} from '../src/contracts/payload.ts'
import {INDEX_PREFIX} from '../src/index/generation.ts'
import {sha256Hex} from '../src/index/sha256.ts'
import {createTextStore, type TextStore} from '../src/index/text-store.ts'
import {utf8Encode} from '../src/index/utf8.ts'
import {validPayload} from './contract-fixtures.ts'

function hashOf(text: string): string {
  return sha256Hex(utf8Encode(text))
}

function setup(generation = 'g1'): {
  blob: ReturnType<typeof createMockBlobApi>
  store: TextStore
} {
  const blob = createMockBlobApi()
  return {blob, store: createTextStore({blob, generation})}
}

async function codeOf(operation: () => unknown): Promise<string> {
  try {
    await operation()
  } catch (error) {
    return (error as {code?: string}).code ?? ''
  }
  throw new Error('expected the operation to fail')
}

describe('createTextStore', () => {
  it('derives the docStore prefix inside the generation directory', () => {
    const {store} = setup()
    expect(store.prefix).toBe(`${INDEX_PREFIX}g1/doc`)
  })

  it('rejects an invalid generation id', () => {
    expect(() => createTextStore({blob: createMockBlobApi(), generation: '../g1'})).toThrowError(/generation id/)
  })

  it('stores chunks content-addressed and reads them back', async () => {
    const {blob, store} = setup()
    const text = '知识库 😀'
    const hash = hashOf(text)
    const ref = await store.put({text, hash})
    expect(ref).toEqual({key: `${store.prefix}/${hash}.bin`, bytes: utf8Encode(text).byteLength, hash})
    expect(await store.read(ref)).toEqual(utf8Encode(text))
    expect(await blob.get({key: ref.key})).toEqual(utf8Encode(text))
  })

  it('does not rewrite an identical chunk', async () => {
    const {blob, store} = setup()
    const text = 'same bytes'
    const ref = await store.put({text, hash: hashOf(text)})
    const before = await blob.stat({key: ref.key})
    await store.put({text, hash: hashOf(text)})
    expect((await blob.stat({key: ref.key}))?.revision).toBe(before?.revision)
  })

  it('tolerates a concurrent writer that stored the same chunk first', async () => {
    const base = createMockBlobApi()
    const racing = {
      ...base,
      put: async (input: Parameters<typeof base.put>[0]) => {
        await base.put(input)
        throw Object.assign(new Error('already there'), {code: 'blob_revision_conflict'})
      }
    }
    const store = createTextStore({blob: racing, generation: 'g1'})
    const text = 'hello'
    const ref = await store.put({text, hash: hashOf(text)})
    expect(ref).toMatchObject({bytes: 5})
    expect(await store.read(ref)).toEqual(utf8Encode(text))
  })

  it('rejects a concurrent create that stored a different size', async () => {
    const base = createMockBlobApi()
    const store = createTextStore({blob: base, generation: 'g1'})
    const text = 'hello'
    const key = `${store.prefix}/${hashOf(text)}.bin`
    const racing = {
      ...base,
      put: async () => {
        await base.put({key, bytes: Uint8Array.from([1, 2])})
        throw Object.assign(new Error('already there'), {code: 'blob_revision_conflict'})
      }
    }
    const raced = createTextStore({blob: racing, generation: 'g1'})
    expect(await codeOf(() => raced.put({text, hash: hashOf(text)}))).toBe('parse_error')
  })

  it('rejects a concurrent create that left no object behind', async () => {
    const base = createMockBlobApi()
    const racing = {
      ...base,
      put: async () => {
        throw Object.assign(new Error('already there'), {code: 'blob_revision_conflict'})
      }
    }
    const store = createTextStore({blob: racing, generation: 'g1'})
    expect(await codeOf(() => store.put({text: 'hello', hash: hashOf('hello')}))).toBe('parse_error')
  })

  it('trusts an existing same-size object at the content key', async () => {
    // Pinning the dedup trade-off: `put` compares sizes only, while `read`
    // verifies the digest, so corruption is detected on the read side.
    const {blob, store} = setup()
    const text = 'abc'
    const hash = hashOf(text)
    await blob.put({key: `${store.prefix}/${hash}.bin`, bytes: utf8Encode('xyz')})
    const ref = await store.put({text, hash})
    expect(ref).toMatchObject({bytes: 3})
    expect(await codeOf(() => store.read(ref))).toBe('parse_error')
  })

  it('does not hash window slices', async () => {
    const {blob, store} = setup()
    const text = 'abc'
    const ref = await store.put({text, hash: hashOf(text)})
    await blob.put({key: ref.key, bytes: utf8Encode('xyz')})
    expect(await store.readWindow(ref, 0, 3)).toEqual(utf8Encode('xyz'))
  })

  it('maps quota failures to storage_quota', async () => {
    const blob = createMockBlobApi({limitBytes: 3})
    const store = createTextStore({blob, generation: 'g1'})
    expect(await codeOf(() => store.put({text: 'too large', hash: hashOf('too large')}))).toBe('storage_quota')
  })

  it('rejects empty chunk text', async () => {
    const {store} = setup()
    expect(await codeOf(() => store.put({text: '', hash: hashOf('')}))).toBe('invalid_document')
  })

  it('rejects a hash that does not match the text', async () => {
    const {store} = setup()
    expect(await codeOf(() => store.put({text: 'abc', hash: hashOf('abd')}))).toBe('invalid_document')
  })

  it('rejects a malformed hash', async () => {
    const {store} = setup()
    expect(await codeOf(() => store.put({text: 'abc', hash: 'not-a-hash'}))).toBe('invalid_config')
  })

  it('rejects an existing object with a different size', async () => {
    const {blob, store} = setup()
    const text = 'abc'
    await blob.put({key: `${store.prefix}/${hashOf(text)}.bin`, bytes: Uint8Array.from([1, 2])})
    expect(await codeOf(() => store.put({text, hash: hashOf(text)}))).toBe('parse_error')
  })

  it('detects tampered or missing objects', async () => {
    const {blob, store} = setup()
    const text = 'abc'
    const ref = await store.put({text, hash: hashOf(text)})
    await blob.put({key: ref.key, bytes: utf8Encode('xyz')})
    expect(await codeOf(() => store.read(ref))).toBe('parse_error')
    await blob.delete({key: ref.key})
    expect(await codeOf(() => store.read(ref))).toBe('parse_error')
  })

  it('rejects references outside its prefix', async () => {
    const {store} = setup()
    const digest = hashOf('abc')
    const ref = {key: `${INDEX_PREFIX}g2/doc/${digest}.bin`, bytes: 3, hash: digest}
    expect(await codeOf(() => store.read(ref))).toBe('invalid_config')
    expect(await codeOf(() => store.read({...ref, key: `${store.prefix}/../x.bin`}))).toBe('invalid_config')
    expect(await codeOf(() => store.read({...ref, key: `${store.prefix}/${digest}.txt`}))).toBe('invalid_config')
    expect(await codeOf(() => store.read({...ref, key: `/bmknow/index/g1/doc/${digest}.bin`}))).toBe('invalid_config')
    expect(
      await codeOf(() => store.read({...ref, key: `${store.prefix}/${digest}.bin`, hash: digest.toUpperCase()}))
    ).toBe('invalid_config')
  })

  it('rejects references whose declared size is not a positive integer', async () => {
    const {store} = setup()
    const digest = hashOf('abc')
    const ref = {key: `${store.prefix}/${digest}.bin`, bytes: 3, hash: digest}
    for (const bytes of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(await codeOf(() => store.read({...ref, bytes}))).toBe('invalid_config')
      expect(await codeOf(() => store.readWindow({...ref, bytes}, 0, 1))).toBe('invalid_config')
    }
  })

  it('reads windows and clamps the last one', async () => {
    const {store} = setup()
    const text = 'abcdef'
    const ref = await store.put({text, hash: hashOf(text)})
    expect(await store.readWindow(ref, 1, 3)).toEqual(utf8Encode('bcd'))
    expect(await store.readWindow(ref, 4, 100)).toEqual(utf8Encode('ef'))
    expect(await store.readWindow(ref, 0, 6)).toEqual(utf8Encode(text))
    expect(await codeOf(() => store.readWindow(ref, 6, 1))).toBe('invalid_config')
    expect(await codeOf(() => store.readWindow(ref, -1, 1))).toBe('invalid_config')
    expect(await codeOf(() => store.readWindow(ref, 0.5, 1))).toBe('invalid_config')
    expect(await codeOf(() => store.readWindow(ref, 0, 0))).toBe('invalid_config')
    for (const [windowOffset, windowLength] of [
      [0, -1],
      [0, Number.NaN],
      [0, Number.POSITIVE_INFINITY],
      [Number.NaN, 1],
      [Number.POSITIVE_INFINITY, 1]
    ]) {
      expect(await codeOf(() => store.readWindow(ref, windowOffset, windowLength))).toBe('invalid_config')
    }
  })

  it('detects a missing object through a window read', async () => {
    const {blob, store} = setup()
    const text = 'abcdef'
    const ref = await store.put({text, hash: hashOf(text)})
    await blob.delete({key: ref.key})
    expect(await codeOf(() => store.readWindow(ref, 0, 3))).toBe('parse_error')
  })

  it('rejects a window past a stored object shorter than its reference', async () => {
    const {store} = setup()
    const text = 'abcdef'
    const ref = await store.put({text, hash: hashOf(text)})
    // A stale reference overstates the chunk: the host returns a short window
    // or rejects the range, and both are reported as `parse_error`.
    expect(await codeOf(() => store.readWindow({...ref, bytes: 10}, 4, 6))).toBe('parse_error')
    expect(await codeOf(() => store.readWindow({...ref, bytes: 10}, 8, 2))).toBe('parse_error')
  })

  it('uses its prefix as a valid manifest docStore', async () => {
    const {store} = setup()
    const payload = validPayload()
    payload.docStore = {store: 'blob', prefix: store.prefix}
    expect(decodeBmknowPayload(encodeBmknowPayload(payload)).docStore.prefix).toBe(store.prefix)
  })
})
