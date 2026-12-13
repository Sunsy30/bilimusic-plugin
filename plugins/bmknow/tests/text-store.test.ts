import {createMockBlobApi} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {INDEX_PREFIX} from '../src/index/generation.ts'
import {sha256Hex} from '../src/index/sha256.ts'
import {createTextStore, type TextStore} from '../src/index/text-store.ts'
import {utf8Encode} from '../src/index/utf8.ts'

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

  it('tolerates a concurrent create-only conflict', async () => {
    const base = createMockBlobApi()
    const racing = {
      ...base,
      put: async () => {
        throw Object.assign(new Error('already there'), {code: 'blob_revision_conflict'})
      }
    }
    const store = createTextStore({blob: racing, generation: 'g1'})
    const text = 'hello'
    await expect(store.put({text, hash: hashOf(text)})).resolves.toMatchObject({bytes: 5})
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
    const ref = {key: `${INDEX_PREFIX}g2/doc/${hashOf('abc')}.bin`, bytes: 3, hash: hashOf('abc')}
    expect(await codeOf(() => store.read(ref))).toBe('invalid_config')
    expect(await codeOf(() => store.read({...ref, key: `${store.prefix}/../x.bin`}))).toBe('invalid_config')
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
  })
})
