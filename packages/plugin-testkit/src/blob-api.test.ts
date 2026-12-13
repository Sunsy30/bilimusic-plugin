import {PluginError} from '@bilimusic/plugin-sdk'
import type {Sdk, StorageChangedEvent} from '@bilimusic/plugin-sdk'
import {describe, expect, it, vi} from 'vitest'
import {createMockBlobApi, createMockSdk, createMockState} from './index.js'

const MiB = 1024 * 1024

function bytesOf(length: number, fill = 7): Uint8Array {
  return new Uint8Array(length).fill(fill)
}

async function rejection(operation: () => unknown): Promise<PluginError> {
  try {
    await operation()
  } catch (error) {
    if (error instanceof PluginError) return error
    throw error
  }
  throw new Error('expected the operation to fail')
}

describe('createMockBlobApi', () => {
  it('is exposed as sdk.blob and assignable to the SDK type', () => {
    const state = createMockState({pluginId: 'author.music-tools'})
    const sdk = createMockSdk(state)
    const plain: Sdk = sdk
    expect(plain.blob).toBe(state.blobApi)
    expect(sdk.blob).toBe(state.blobApi)
    expect(typeof plain.blob.put).toBe('function')
  })

  it('stores objects with revisions, content types and update times', async () => {
    const now = vi.fn().mockReturnValueOnce(1000).mockReturnValueOnce(2000)
    const blob = createMockBlobApi({now})
    const first = await blob.put({key: 'notes/a.txt', bytes: bytesOf(3), contentType: 'text/plain'})
    expect(first).toMatchObject({key: 'notes/a.txt', sizeBytes: 3, contentType: 'text/plain', updatedAt: 1000})
    const second = await blob.put({key: 'notes/a.txt', bytes: bytesOf(5)})
    expect(second.revision).not.toBe(first.revision)
    expect(second.updatedAt).toBe(2000)
    expect(second.contentType).toBeUndefined()
    expect(await blob.get({key: 'notes/a.txt'})).toEqual(bytesOf(5))
    expect(await blob.stat({key: 'notes/a.txt'})).toEqual(second)
  })

  it('returns null for keys that were never written', async () => {
    const blob = createMockBlobApi()
    expect(await blob.get({key: 'missing'})).toBeNull()
    expect(await blob.openRead({key: 'missing'})).toBeNull()
    expect(await blob.stat({key: 'missing'})).toBeNull()
  })

  it('enforces create-only and revision-pinned writes', async () => {
    const blob = createMockBlobApi()
    const created = await blob.put({key: 'a', bytes: bytesOf(1), expected: null})
    const conflict = await rejection(() => blob.put({key: 'a', bytes: bytesOf(2), expected: null}))
    expect(conflict.code).toBe('blob_revision_conflict')

    await blob.put({key: 'a', bytes: bytesOf(2), expected: created.revision})
    const stale = await rejection(() => blob.put({key: 'a', bytes: bytesOf(3), expected: created.revision}))
    expect(stale.code).toBe('blob_revision_conflict')
    expect(await blob.get({key: 'a'})).toEqual(bytesOf(2))
  })

  it('rejects keys and prefixes the host rejects', async () => {
    const blob = createMockBlobApi()
    const invalidKeys = ['', 'a\u0000b', 'a/../b', 'a:b', 'a\\b', '/a', '音'.repeat(86)]
    for (const key of invalidKeys) {
      expect((await rejection(() => blob.put({key, bytes: bytesOf(1)}))).code).toBe('invalid_argument')
      expect((await rejection(() => blob.get({key}))).code).toBe('invalid_argument')
    }
    expect((await rejection(() => blob.list({prefix: 'a\u0000'}))).code).toBe('invalid_argument')
    expect((await rejection(() => blob.list({cursor: ''}))).code).toBe('invalid_argument')
    expect(await blob.put({key: '音'.repeat(85), bytes: bytesOf(1)})).toMatchObject({sizeBytes: 1})
  })

  it('caps one call at 1 MiB and slices get results', async () => {
    const blob = createMockBlobApi()
    expect((await rejection(() => blob.put({key: 'big', bytes: bytesOf(MiB + 1)}))).code).toBe('storage_too_large')
    await blob.put({key: 'chunk', bytes: bytesOf(MiB)})
    expect((await blob.get({key: 'chunk'}))?.byteLength).toBe(MiB)
    expect(await blob.get({key: 'chunk', offset: 10, length: 5})).toEqual(bytesOf(5))
    expect((await rejection(() => blob.get({key: 'chunk', length: MiB + 1}))).code).toBe('storage_too_large')
    expect((await rejection(() => blob.get({key: 'chunk', offset: MiB + 1}))).code).toBe('invalid_argument')
  })

  it('lists by prefix in UTF-8 byte order with an exclusive last-key cursor', async () => {
    const blob = createMockBlobApi()
    for (const key of ['b', 'a', 'é', 'z', 'a/1', 'a/2']) await blob.put({key, bytes: bytesOf(1)})
    const first = await blob.list({limit: 2})
    expect(first.items.map(item => item.key)).toEqual(['a', 'a/1'])
    expect(first.next).toBe('a/1')
    const second = await blob.list({limit: 2, cursor: first.next})
    expect(second.items.map(item => item.key)).toEqual(['a/2', 'b'])
    const prefixed = await blob.list({prefix: 'a/'})
    expect(prefixed.items.map(item => item.key)).toEqual(['a/1', 'a/2'])
    expect(prefixed.next).toBeUndefined()
  })

  it('defaults to pages of 100 and caps an explicit page at 1000', async () => {
    const blob = createMockBlobApi()
    for (let index = 0; index < 105; index += 1) {
      await blob.put({key: `k${String(index).padStart(3, '0')}`, bytes: bytesOf(1)})
    }
    expect((await blob.list()).items).toHaveLength(100)
    expect((await blob.list()).next).toBe('k099')
    expect((await blob.list({limit: 5000})).items).toHaveLength(105)
  })

  it('pins read leases to the revision that existed at openRead', async () => {
    const blob = createMockBlobApi()
    await blob.put({key: 'a', bytes: bytesOf(4, 1), contentType: 'text/plain'})
    const lease = await blob.openRead({key: 'a'})
    expect(lease).toMatchObject({sizeBytes: 4, contentType: 'text/plain'})
    await blob.put({key: 'a', bytes: bytesOf(2, 2)})
    expect(await blob.read({readId: lease?.id ?? '', offset: 0})).toEqual(bytesOf(4, 1))
    expect(await blob.read({readId: lease?.id ?? '', offset: 1, length: 2})).toEqual(bytesOf(2, 1))
    await blob.closeRead({readId: lease?.id ?? ''})
    expect((await rejection(() => blob.closeRead({readId: lease?.id ?? ''}))).code).toBe('not_found')
  })

  it('caps lease reads at 1 MiB and rejects unknown leases', async () => {
    const blob = createMockBlobApi()
    await blob.put({key: 'a', bytes: bytesOf(4)})
    const lease = await blob.openRead({key: 'a'})
    expect((await rejection(() => blob.read({readId: lease?.id ?? '', offset: 0, length: MiB + 1}))).code).toBe(
      'storage_too_large'
    )
    expect((await rejection(() => blob.read({readId: 'nope', offset: 0}))).code).toBe('not_found')
  })

  it('assembles uploads from continuous offsets and commits them atomically', async () => {
    const blob = createMockBlobApi()
    await blob.put({key: 'index', bytes: bytesOf(2, 1)})
    const upload = await blob.createUpload({key: 'index', sizeHint: 6})
    expect(upload.offset).toBe(0)
    expect(await blob.write({uploadId: upload.id, offset: 0, bytes: bytesOf(3, 2)})).toEqual({offset: 3})
    expect((await rejection(() => blob.write({uploadId: upload.id, offset: 1, bytes: bytesOf(1)}))).code).toBe(
      'invalid_argument'
    )
    await blob.write({uploadId: upload.id, offset: 3, bytes: bytesOf(3, 3)})
    const committed = await blob.finish({uploadId: upload.id})
    expect(committed.sizeBytes).toBe(6)
    expect(await blob.get({key: 'index'})).toEqual(Uint8Array.from([2, 2, 2, 3, 3, 3]))
    expect((await rejection(() => blob.finish({uploadId: upload.id}))).code).toBe('not_found')
  })

  it('keeps the previous value when an upload fails its revision check', async () => {
    const blob = createMockBlobApi()
    const upload = await blob.createUpload({key: 'a', expected: null})
    await blob.put({key: 'a', bytes: bytesOf(1, 9)})
    await blob.write({uploadId: upload.id, offset: 0, bytes: bytesOf(2, 8)})
    expect((await rejection(() => blob.finish({uploadId: upload.id}))).code).toBe('blob_revision_conflict')
    expect(await blob.get({key: 'a'})).toEqual(bytesOf(1, 9))
  })

  it('accounts for replacements against the quota', async () => {
    const blob = createMockBlobApi({limitBytes: 10})
    await blob.put({key: 'a', bytes: bytesOf(6)})
    await blob.put({key: 'a', bytes: bytesOf(10, 2)})
    expect(await blob.usage()).toEqual({limitBytes: 10, usedBytes: 10, objectCount: 1, physicalBytes: 10})
    expect((await rejection(() => blob.put({key: 'b', bytes: bytesOf(1)}))).code).toBe('storage_full')
    expect((await rejection(() => blob.createUpload({key: 'b', sizeHint: 11}))).code).toBe('storage_full')
    await blob.delete({key: 'a'})
    expect(await blob.usage()).toEqual({limitBytes: 10, usedBytes: 0, objectCount: 0, physicalBytes: 0})
  })

  it('honours revision-pinned deletes and skips events for missing keys', async () => {
    const blob = createMockBlobApi()
    const created = await blob.put({key: 'a', bytes: bytesOf(1)})
    const changed = vi.fn()
    const stop = blob.onChanged(changed)
    expect((await rejection(() => blob.delete({key: 'a', expected: 'other'}))).code).toBe('blob_revision_conflict')
    await blob.delete({key: 'a', expected: created.revision})
    await blob.delete({key: 'missing'})
    expect(changed).toHaveBeenCalledTimes(1)
    expect(changed.mock.calls[0]?.[0]).toMatchObject({kind: 'delete', usedBytes: 0})
    stop()
    await blob.put({key: 'b', bytes: bytesOf(1)})
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('notifies subscribers with usage after writes and removes listeners', async () => {
    const blob = createMockBlobApi({limitBytes: 100})
    const events: StorageChangedEvent[] = []
    const stop = blob.onChanged(event => {
      events.push(event)
    })
    await blob.put({key: 'a', bytes: bytesOf(4)})
    expect(events).toEqual([{kind: 'write', limitBytes: 100, usedBytes: 4, objectCount: 1, physicalBytes: 4}])
    stop()
    await blob.put({key: 'b', bytes: bytesOf(1)})
    expect(events).toHaveLength(1)
  })

  it('keeps listener failures from failing a write', async () => {
    const blob = createMockBlobApi()
    blob.onChanged(() => Promise.reject(new Error('listener exploded')))
    await expect(blob.put({key: 'a', bytes: bytesOf(1)})).resolves.toMatchObject({sizeBytes: 1})
  })

  it('hands cleanups to the testkit disposer list', async () => {
    const disposers: Array<() => void | Promise<void>> = []
    const blob = createMockBlobApi({disposers})
    const changed = vi.fn()
    blob.onChanged(changed)
    expect(disposers).toHaveLength(1)
    await disposers[0]?.()
    await blob.put({key: 'a', bytes: bytesOf(1)})
    expect(changed).not.toHaveBeenCalled()
  })

  it('clears objects, uploads and leases', async () => {
    const blob = createMockBlobApi()
    await blob.put({key: 'a', bytes: bytesOf(1)})
    const lease = await blob.openRead({key: 'a'})
    const upload = await blob.createUpload({key: 'b'})
    blob.clear()
    expect(await blob.stat({key: 'a'})).toBeNull()
    expect((await rejection(() => blob.read({readId: lease?.id ?? '', offset: 0}))).code).toBe('not_found')
    expect((await rejection(() => blob.write({uploadId: upload.id, offset: 0, bytes: bytesOf(1)}))).code).toBe(
      'not_found'
    )
    expect(await blob.usage()).toEqual({limitBytes: 20 * MiB, usedBytes: 0, objectCount: 0, physicalBytes: 0})
  })
})
