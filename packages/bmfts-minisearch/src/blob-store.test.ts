import {describe, expect, it} from 'vitest'
import {createBlobIndexStore, type BlobIndexClient} from './blob-store.js'
import {BlobError, createFakeBlob} from './blob-store.test-support.js'
import {compareKeys} from './store-utils.js'
import {defineIndexStoreContractTests} from './store.test-support.js'

defineIndexStoreContractTests('blob index store', () => Promise.resolve(createBlobIndexStore(createFakeBlob())))

describe('blob index store host mapping', () => {
  it('escapes host-reserved characters under an isolated namespace', async () => {
    const blob = createFakeBlob()
    const store = createBlobIndexStore(blob)
    const keys = ['', '100%', 'a..b', 'a/b', 'c\\d', 'e:f', 'a\u0000b', '音乐/索引']
    for (const key of keys) await store.write(key, new Uint8Array([key.length]))
    blob.seed('other/a', new Uint8Array([9]))

    expect(blob.keys().every(key => key.startsWith('fts/') || key === 'other/a')).toBe(true)
    for (const key of keys) await expect(store.read(key)).resolves.toEqual(new Uint8Array([key.length]))
    expect((await store.list('')).map(entry => entry.key)).toEqual([...keys].sort(compareKeys))
    expect((await store.list('a')).map(entry => entry.key)).toEqual(['a\u0000b', 'a..b', 'a/b'])
  })

  it('streams values above one MiB through upload and chunked reads', async () => {
    const blob = createFakeBlob()
    const store = createBlobIndexStore(blob)
    const value = new Uint8Array(2.5 * 1024 * 1024)
    for (let index = 0; index < value.length; index += 1) value[index] = index % 251

    await store.write('big', value)
    expect(blob.calls.some(call => call.startsWith('createUpload fts/big'))).toBe(true)
    expect(blob.calls.some(call => call.startsWith('put '))).toBe(false)

    blob.calls.length = 0
    await expect(store.read('big')).resolves.toEqual(value)
    expect(blob.calls.some(call => call.startsWith('openRead fts/big'))).toBe(true)
    expect(blob.calls.filter(call => call.startsWith('read ')).length).toBeGreaterThan(1)
    expect(blob.calls.some(call => call.startsWith('closeRead '))).toBe(true)
  })

  it('walks every host page when listing', async () => {
    const blob = createFakeBlob({listLimit: 7})
    const store = createBlobIndexStore(blob)
    const keys = Array.from({length: 20}, (_, index) => `idx/${String(index).padStart(2, '0')}`)
    for (const key of keys) await store.write(key, new Uint8Array([1]))

    expect((await store.list('idx/')).map(entry => entry.key)).toEqual(keys)
  })

  it('enforces the host key budget after escaping', async () => {
    const store = createBlobIndexStore(createFakeBlob())
    const dense = '.'.repeat(180)

    await expect(store.write(dense, new Uint8Array([1]))).rejects.toThrow(TypeError)
    await expect(store.read(dense)).rejects.toThrow(TypeError)
    await expect(store.delete(dense)).rejects.toThrow(TypeError)
    await expect(store.list(dense)).resolves.toEqual([])
  })

  it('rejects keys that are not valid UTF-8 text', async () => {
    const store = createBlobIndexStore(createFakeBlob())
    await expect(store.write('\ud800', new Uint8Array([1]))).rejects.toThrow(TypeError)
  })

  it('switches to a streamed upload exactly above one MiB', async () => {
    const blob = createFakeBlob()
    const store = createBlobIndexStore(blob)
    const exact = new Uint8Array(1024 * 1024)
    await store.write('exact', exact)
    expect(blob.calls.filter(call => call.startsWith('put '))).toHaveLength(1)
    expect(blob.calls.some(call => call.startsWith('createUpload'))).toBe(false)

    const over = new Uint8Array(1024 * 1024 + 1)
    over[over.length - 1] = 7
    blob.calls.length = 0
    await store.write('over', over)
    expect(blob.calls.some(call => call.startsWith('createUpload'))).toBe(true)
    expect(blob.calls.some(call => call.startsWith('put '))).toBe(false)

    blob.calls.length = 0
    await expect(store.read('exact')).resolves.toEqual(exact)
    expect(blob.calls.filter(call => call.startsWith('read '))).toHaveLength(1)
    blob.calls.length = 0
    await expect(store.read('over')).resolves.toEqual(over)
    expect(blob.calls.filter(call => call.startsWith('read '))).toHaveLength(2)
  })

  it('closes the lease when a read fails midway and keeps the read error', async () => {
    const blob = createFakeBlob()
    const store = createBlobIndexStore(blob)
    await store.write('big', new Uint8Array(2 * 1024 * 1024))
    let reads = 0
    const failing: BlobIndexClient = {
      ...blob,
      read: input => {
        reads += 1
        return reads === 1
          ? Promise.resolve(new Uint8Array(input.length ?? 0))
          : Promise.reject(new BlobError('storage_migrating', 'storage is moving'))
      }
    }
    blob.calls.length = 0
    await expect(createBlobIndexStore(failing).read('big')).rejects.toMatchObject({code: 'storage_migrating'})
    expect(blob.calls.some(call => call.startsWith('closeRead '))).toBe(true)
  })

  it('does not let a cleanup failure replace a successful read', async () => {
    const blob = createFakeBlob()
    const store = createBlobIndexStore(blob)
    await store.write('a', new Uint8Array([1, 2, 3]))
    const failing: BlobIndexClient = {
      ...blob,
      closeRead: () => Promise.reject(new BlobError('storage_unavailable', 'storage is offline'))
    }
    await expect(createBlobIndexStore(failing).read('a')).resolves.toEqual(new Uint8Array([1, 2, 3]))
  })

  it('rejects a host that keeps returning the same cursor', async () => {
    const blob = createFakeBlob()
    const stuck: BlobIndexClient = {
      ...blob,
      list: () => Promise.resolve({items: [], next: 'fts/cursor'})
    }
    await expect(createBlobIndexStore(stuck).list('')).rejects.toThrow(/non-advancing cursor/u)
  })

  it('leaves the previous value intact when a streamed upload fails', async () => {
    const blob = createFakeBlob()
    const store = createBlobIndexStore(blob)
    const original = new Uint8Array([1, 2, 3])
    await store.write('big', original)
    const failing: BlobIndexClient = {
      ...blob,
      write: () => Promise.reject(new BlobError('storage_full', 'quota exceeded'))
    }
    await expect(createBlobIndexStore(failing).write('big', new Uint8Array(2 * 1024 * 1024))).rejects.toMatchObject({
      code: 'storage_full'
    })
    expect(blob.calls.some(call => call.startsWith('finish '))).toBe(false)
    await expect(store.read('big')).resolves.toEqual(original)
  })

  it('surfaces quota errors before a streamed upload starts', async () => {
    const blob = createFakeBlob({quotaBytes: 1024 * 1024})
    const store = createBlobIndexStore(blob)
    await expect(store.write('big', new Uint8Array(2 * 1024 * 1024))).rejects.toMatchObject({code: 'storage_full'})
    expect(blob.calls.some(call => call.startsWith('finish '))).toBe(false)
  })

  it('surfaces host quota errors unchanged', async () => {
    const blob = createFakeBlob({quotaBytes: 4})
    const store = createBlobIndexStore(blob)
    await store.write('a', new Uint8Array(4))

    const failure = store.write('b', new Uint8Array([1]))
    await expect(failure).rejects.toBeInstanceOf(BlobError)
    await expect(failure).rejects.toMatchObject({code: 'storage_full'})
  })
})
