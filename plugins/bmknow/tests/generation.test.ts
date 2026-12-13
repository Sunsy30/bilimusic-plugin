import {createMockBlobApi, createMockStorage} from '@bilimusic/plugin-testkit'
import type {StorageItem} from '@bilimusic/plugin-sdk'
import {describe, expect, it} from 'vitest'
import type {FtsError, FtsErrorCode} from '@sunsy30-repo/bmfts'
import {MAX_INDEX_BYTES} from '../src/contracts/types.ts'
import {
  createGenerationStore,
  DEFAULT_GRACE_MS,
  generationKeys,
  INDEX_PREFIX,
  POINTER_KEY,
  type GenerationStore
} from '../src/index/generation.ts'
import {sha256Hex} from '../src/index/sha256.ts'
import {createTextStore} from '../src/index/text-store.ts'
import {utf8Encode} from '../src/index/utf8.ts'

const MANIFEST = Uint8Array.from([1, 2, 3])
const ENGINE = Uint8Array.from([4, 5])

async function codeOf(operation: () => unknown): Promise<FtsErrorCode> {
  try {
    await operation()
  } catch (error) {
    return (error as FtsError).code
  }
  throw new Error('expected the operation to fail')
}

function setup(): {
  blob: ReturnType<typeof createMockBlobApi>
  storage: ReturnType<typeof createMockStorage>
  store: GenerationStore
  advance: (ms: number) => void
} {
  let clock = 1000
  const now = (): number => (clock += 1)
  const advance = (ms: number): void => {
    clock += ms
  }
  const blob = createMockBlobApi({now})
  const storage = createMockStorage()
  return {blob, storage, store: createGenerationStore({blob, storage, now}), advance}
}

function pointerValue(items: StorageItem[]): unknown {
  return items[0]?.value
}

async function putGeneration(
  blob: ReturnType<typeof createMockBlobApi>,
  generation: string,
  manifest: Uint8Array = MANIFEST,
  engine: Uint8Array = ENGINE
): Promise<void> {
  await blob.put({key: generationKeys(generation).engineKey, bytes: engine})
  await blob.put({key: generationKeys(generation).manifestKey, bytes: manifest})
}

describe('generationKeys', () => {
  it('derives engine and manifest keys under the index prefix', () => {
    expect(generationKeys('g-1')).toEqual({
      engineKey: `${INDEX_PREFIX}g-1/engine.bin`,
      manifestKey: `${INDEX_PREFIX}g-1/manifest.bin`
    })
  })

  it('rejects ids that are not safe path segments', async () => {
    const {store} = setup()
    for (const generation of ['', 'G1', 'a/b', '..', 'a..b', 'a:b', 'a\\b', 'a'.repeat(65)]) {
      expect(await codeOf(() => store.commit({generation, manifest: MANIFEST, engine: ENGINE}))).toBe('invalid_config')
    }
  })
})

describe('createGenerationStore', () => {
  it('returns null before the first commit', async () => {
    const {store} = setup()
    expect(await store.loadCurrent()).toBeNull()
    expect(await store.currentRevision()).toBeNull()
  })

  it('commits envelopes and switches the pointer', async () => {
    const {blob, storage, store} = setup()
    const pointer = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    expect(pointer).toMatchObject({
      schema: 1,
      generation: 'g1',
      manifestKey: `${INDEX_PREFIX}g1/manifest.bin`,
      engineKey: `${INDEX_PREFIX}g1/engine.bin`,
      manifestBytes: MANIFEST.byteLength,
      engineBytes: ENGINE.byteLength
    })
    expect(pointerValue(await storage.get([POINTER_KEY]))).toEqual(pointer)
    expect(await blob.get({key: pointer.manifestKey})).toEqual(MANIFEST)
    expect(await blob.get({key: pointer.engineKey})).toEqual(ENGINE)
    expect(await store.loadCurrent()).toEqual({pointer, manifest: MANIFEST, engine: ENGINE})
    expect(await store.currentRevision()).not.toBeNull()
  })

  it('rejects empty and oversized envelopes', async () => {
    const {store} = setup()
    expect(await codeOf(() => store.commit({generation: 'empty', manifest: new Uint8Array(0), engine: ENGINE}))).toBe(
      'invalid_config'
    )
    expect(
      await codeOf(() =>
        store.commit({generation: 'large', manifest: MANIFEST, engine: new Uint8Array(MAX_INDEX_BYTES + 1)})
      )
    ).toBe('index_too_large')
  })

  it('does not overwrite an existing generation id', async () => {
    const {store} = setup()
    const first = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    await expect(
      store.commit({generation: 'g1', manifest: Uint8Array.from([9]), engine: Uint8Array.from([9])})
    ).rejects.toMatchObject({code: 'duplicate_id', details: {reason: 'object_exists'}})
    expect((await store.loadCurrent())?.pointer).toEqual(first)
  })

  it('maps storage quota failures to storage_quota', async () => {
    let clock = 1000
    const blob = createMockBlobApi({now: () => (clock += 1), limitBytes: 4})
    const store = createGenerationStore({blob, storage: createMockStorage(), now: () => (clock += 1)})
    expect(await codeOf(() => store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE}))).toBe(
      'storage_quota'
    )
  })

  it('keeps the previous generation when the pointer commit fails', async () => {
    const {blob, storage, store} = setup()
    await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    const failing: Pick<typeof storage, 'get' | 'commit'> = {
      get: keys => storage.get(keys),
      commit: async () => {
        throw new Error('pointer write failed')
      }
    }
    const broken = createGenerationStore({blob, storage: failing})
    await expect(
      broken.commit({generation: 'g2', manifest: Uint8Array.from([8]), engine: Uint8Array.from([9])})
    ).rejects.toThrow('pointer write failed')
    expect((await store.loadCurrent())?.pointer.generation).toBe('g1')
  })

  it('leaves the old pointer current when the manifest write fails', async () => {
    const {blob, storage, store} = setup()
    const first = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    const failing = {
      ...blob,
      put: async (input: Parameters<typeof blob.put>[0]) => {
        if (input.key.endsWith('manifest.bin')) throw new Error('manifest write failed')
        return blob.put(input)
      }
    }
    const broken = createGenerationStore({blob: failing, storage})
    await expect(
      broken.commit({generation: 'g2', manifest: Uint8Array.from([8]), engine: Uint8Array.from([9])})
    ).rejects.toThrow('manifest write failed')
    expect((await store.loadCurrent())?.pointer).toEqual(first)
  })

  it('rejects a generation whose build started before another commit', async () => {
    const {store} = setup()
    await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    const startedAt = await store.currentRevision()
    await store.commit({generation: 'g2', manifest: MANIFEST, engine: ENGINE})
    await expect(
      store.commit({
        generation: 'g3',
        manifest: Uint8Array.from([6]),
        engine: Uint8Array.from([7]),
        expectedRevision: startedAt
      })
    ).rejects.toMatchObject({code: 'duplicate_id', details: {reason: 'pointer_changed'}})
    expect((await store.loadCurrent())?.pointer.generation).toBe('g2')
  })

  it('rejects a build that expected no pointer after a commit', async () => {
    const {store} = setup()
    await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    await expect(
      store.commit({generation: 'g2', manifest: MANIFEST, engine: ENGINE, expectedRevision: null})
    ).rejects.toMatchObject({code: 'duplicate_id', details: {reason: 'pointer_changed'}})
    expect((await store.loadCurrent())?.pointer.generation).toBe('g1')
  })

  it('rejects a pointer whose envelopes are missing or resized', async () => {
    const {blob, store} = setup()
    const pointer = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    await blob.delete({key: pointer.manifestKey})
    expect(await codeOf(() => store.loadCurrent())).toBe('parse_error')

    await blob.put({key: pointer.manifestKey, bytes: Uint8Array.from([1, 2, 3, 4])})
    expect(await codeOf(() => store.loadCurrent())).toBe('parse_error')
  })

  it('retries loading when the pointer changes between the pointer and blob reads', async () => {
    const {blob, storage, store} = setup()
    const first = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    const fresh = createGenerationStore({blob, storage})
    let switched = false
    const racing = {
      ...blob,
      get: async (input: Parameters<typeof blob.get>[0]) => {
        if (!switched && input.key === first.manifestKey) {
          switched = true
          await fresh.commit({generation: 'g2', manifest: Uint8Array.from([6]), engine: Uint8Array.from([7])})
          await blob.delete({key: first.manifestKey})
          await blob.delete({key: first.engineKey})
          return null
        }
        return blob.get(input)
      }
    }
    const reader = createGenerationStore({blob: racing, storage})
    expect((await reader.loadCurrent())?.pointer.generation).toBe('g2')
  })

  it('rejects a corrupt or mismatched pointer', async () => {
    const {storage, store} = setup()
    const pointer = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    const base = pointer as unknown as Record<string, unknown>

    await storage.commit({set: {[POINTER_KEY]: {...base, schema: 2}}})
    expect(await codeOf(() => store.loadCurrent())).toBe('parse_error')

    await storage.commit({set: {[POINTER_KEY]: {...base, generation: 'g2'}}})
    expect(await codeOf(() => store.loadCurrent())).toBe('parse_error')

    await storage.commit({set: {[POINTER_KEY]: {...base, generation: '../g1'}}})
    expect(await codeOf(() => store.loadCurrent())).toBe('parse_error')

    await storage.commit({set: {[POINTER_KEY]: {...base, manifestBytes: 0}}})
    expect(await codeOf(() => store.loadCurrent())).toBe('parse_error')

    await storage.commit({set: {[POINTER_KEY]: {...base, engineBytes: MAX_INDEX_BYTES + 1}}})
    expect(await codeOf(() => store.loadCurrent())).toBe('parse_error')
  })

  it('keeps the current and the newest old generation', async () => {
    const {blob, store} = setup()
    const first = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    const second = await store.commit({generation: 'g2', manifest: MANIFEST, engine: ENGINE})
    const current = await store.commit({generation: 'g3', manifest: MANIFEST, engine: ENGINE})
    await store.cleanup()
    expect(await blob.stat({key: first.manifestKey})).toBeNull()
    expect(await blob.stat({key: first.engineKey})).toBeNull()
    expect(await blob.stat({key: second.manifestKey})).not.toBeNull()
    expect(await blob.stat({key: current.manifestKey})).not.toBeNull()
    expect((await store.loadCurrent())?.pointer.generation).toBe('g3')
  })

  it('can drop every non-current generation', async () => {
    const {blob, store} = setup()
    await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    const current = await store.commit({generation: 'g2', manifest: MANIFEST, engine: ENGINE})
    await store.cleanup({keepOld: 0})
    const remaining = await blob.list({prefix: INDEX_PREFIX})
    expect(remaining.items.map(item => item.key).sort()).toEqual([current.engineKey, current.manifestKey].sort())
  })

  it('keeps the committed rollback generation instead of a newer partial build', async () => {
    const {blob, store} = setup()
    const first = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    await store.commit({generation: 'g2', manifest: MANIFEST, engine: ENGINE})
    // An interrupted build leaves only the engine envelope behind.
    await blob.put({key: generationKeys('g3').engineKey, bytes: ENGINE})
    await store.cleanup()
    expect(await blob.stat({key: first.manifestKey})).not.toBeNull()
    expect(await blob.stat({key: first.engineKey})).not.toBeNull()
  })

  it('does not delete a generation that is still being built', async () => {
    const {blob, store} = setup()
    const current = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    await putGeneration(blob, 'g2')
    await store.cleanup({keepOld: 0})
    expect(await blob.stat({key: current.manifestKey})).not.toBeNull()
    expect(await blob.stat({key: generationKeys('g2').manifestKey})).not.toBeNull()
  })

  it('reclaims text objects stored inside a discarded generation', async () => {
    const {blob, store} = setup()
    const textKey = `${INDEX_PREFIX}g1/doc/0001.bin`
    await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    await blob.put({key: textKey, bytes: Uint8Array.from([42])})
    await store.commit({generation: 'g2', manifest: MANIFEST, engine: ENGINE})
    await store.cleanup({keepOld: 0})
    expect(await blob.stat({key: textKey})).toBeNull()
  })

  it('reclaims text objects written through the text store', async () => {
    const {blob, store} = setup()
    const textStore = createTextStore({blob, generation: 'g1'})
    const text = 'chunk body'
    const ref = await textStore.put({text, hash: sha256Hex(utf8Encode(text))})
    await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    await store.commit({generation: 'g2', manifest: MANIFEST, engine: ENGINE})
    await store.cleanup({keepOld: 0})
    expect(await blob.stat({key: ref.key})).toBeNull()
  })

  it('refuses to reclaim while the current generation is broken', async () => {
    const {blob, store} = setup()
    const first = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    const second = await store.commit({generation: 'g2', manifest: MANIFEST, engine: ENGINE})
    await blob.delete({key: second.manifestKey})
    expect(await codeOf(() => store.cleanup({keepOld: 0}))).toBe('parse_error')
    expect(await blob.stat({key: first.manifestKey})).not.toBeNull()
  })

  it('aborts without deleting when the pointer is corrupt', async () => {
    const {blob, storage, store} = setup()
    const first = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    await store.commit({generation: 'g2', manifest: MANIFEST, engine: ENGINE})
    const [item] = await storage.get([POINTER_KEY])
    const corrupt = {...(item.value as Record<string, unknown>), schema: 2}
    await storage.commit({set: {[POINTER_KEY]: corrupt}})
    expect(await codeOf(() => store.cleanup({keepOld: 0}))).toBe('parse_error')
    expect(await blob.stat({key: first.manifestKey})).not.toBeNull()
  })

  it('waits for the grace window before reclaiming orphaned generations', async () => {
    const {blob, store} = setup()
    await putGeneration(blob, 'g1')
    await store.cleanup({keepOld: 0})
    expect((await blob.list({prefix: INDEX_PREFIX})).items).toHaveLength(2)
    await store.cleanup({keepOld: 0, graceMs: 0})
    expect((await blob.list({prefix: INDEX_PREFIX})).items).toEqual([])
  })

  it('validates cleanup options', async () => {
    const {store} = setup()
    expect(await codeOf(() => store.cleanup({keepOld: -1}))).toBe('invalid_config')
    expect(await codeOf(() => store.cleanup({graceMs: -1}))).toBe('invalid_config')
  })

  it('reclaims an abandoned newer build once the grace window passes', async () => {
    const {blob, store, advance} = setup()
    const current = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    await putGeneration(blob, 'g2')
    await store.cleanup({keepOld: 0})
    expect(await blob.stat({key: generationKeys('g2').manifestKey})).not.toBeNull()
    advance(DEFAULT_GRACE_MS + 1)
    await store.cleanup({keepOld: 0})
    expect(await blob.stat({key: generationKeys('g2').manifestKey})).toBeNull()
    expect(await blob.stat({key: current.manifestKey})).not.toBeNull()
  })

  it('reclaims the envelopes of a build that lost the pointer race', async () => {
    const {blob, store, advance} = setup()
    await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    const startedAt = await store.currentRevision()
    await store.commit({generation: 'g2', manifest: MANIFEST, engine: ENGINE})
    await expect(
      store.commit({
        generation: 'g3',
        manifest: Uint8Array.from([6]),
        engine: Uint8Array.from([7]),
        expectedRevision: startedAt
      })
    ).rejects.toMatchObject({code: 'duplicate_id'})
    advance(DEFAULT_GRACE_MS + 1)
    await store.cleanup({keepOld: 0})
    expect(await blob.stat({key: generationKeys('g3').manifestKey})).toBeNull()
    expect(await blob.stat({key: generationKeys('g3').engineKey})).toBeNull()
    expect((await store.loadCurrent())?.pointer.generation).toBe('g2')
  })

  it('does not let an uncommitted complete build displace the rollback generation', async () => {
    const {blob, store} = setup()
    const first = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    await putGeneration(blob, 'g2')
    const current = await store.commit({generation: 'g3', manifest: MANIFEST, engine: ENGINE})
    await store.cleanup()
    expect(await blob.stat({key: first.manifestKey})).not.toBeNull()
    expect(await blob.stat({key: generationKeys('g2').manifestKey})).toBeNull()
    expect(await blob.stat({key: current.manifestKey})).not.toBeNull()
  })

  it('reclaims an incomplete generation older than the pointer', async () => {
    const {blob, store} = setup()
    const first = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    await blob.put({key: generationKeys('g2').engineKey, bytes: ENGINE})
    await store.commit({generation: 'g3', manifest: MANIFEST, engine: ENGINE})
    await store.cleanup()
    expect(await blob.stat({key: generationKeys('g2').engineKey})).toBeNull()
    expect(await blob.stat({key: first.manifestKey})).not.toBeNull()
  })

  it('reports an oversized stored envelope as parse_error', async () => {
    const {blob, store} = setup()
    const pointer = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    const upload = await blob.createUpload({key: pointer.manifestKey})
    await blob.write({uploadId: upload.id, offset: 0, bytes: new Uint8Array(1_000_000)})
    await blob.write({uploadId: upload.id, offset: 1_000_000, bytes: Uint8Array.from([1])})
    await blob.finish({uploadId: upload.id})
    expect(await codeOf(() => store.loadCurrent())).toBe('parse_error')
  })

  it('skips a key rewritten between listing and deletion', async () => {
    const {blob, storage, store} = setup()
    const stale = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    await store.commit({generation: 'g2', manifest: MANIFEST, engine: ENGINE})
    const racing = {
      ...blob,
      delete: async (input: Parameters<typeof blob.delete>[0]) => {
        if (input.key === stale.manifestKey) {
          throw Object.assign(new Error('rewritten'), {code: 'blob_revision_conflict'})
        }
        return blob.delete(input)
      }
    }
    const cleanupStore = createGenerationStore({blob: racing, storage})
    await expect(cleanupStore.cleanup({keepOld: 0})).resolves.toBeUndefined()
    expect(await blob.stat({key: stale.engineKey})).toBeNull()
  })

  it('reports repeated pointer churn as timeout', async () => {
    const {blob, storage, store} = setup()
    await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    const fresh = createGenerationStore({blob, storage})
    let swaps = 0
    const racing = {
      ...blob,
      get: async (input: Parameters<typeof blob.get>[0]) => {
        if (input.key.endsWith('manifest.bin') && swaps < 2) {
          swaps += 1
          const generation = `g${swaps + 1}`
          await fresh.commit({
            generation,
            manifest: Uint8Array.from([swaps]),
            engine: Uint8Array.from([swaps])
          })
          const previous = generationKeys(`g${swaps}`)
          await blob.delete({key: previous.manifestKey})
          await blob.delete({key: previous.engineKey})
          return null
        }
        return blob.get(input)
      }
    }
    const reader = createGenerationStore({blob: racing, storage})
    expect(await codeOf(() => reader.loadCurrent())).toBe('timeout')
  })

  it('maps object-count limits to storage_quota', async () => {
    let clock = 1000
    const blob = createMockBlobApi({now: () => (clock += 1), maxObjects: 2})
    const store = createGenerationStore({blob, storage: createMockStorage(), now: () => (clock += 1)})
    await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    expect(await codeOf(() => store.commit({generation: 'g2', manifest: MANIFEST, engine: ENGINE}))).toBe(
      'storage_quota'
    )
  })

  it('rejects an empty engine envelope', async () => {
    const {store} = setup()
    expect(await codeOf(() => store.commit({generation: 'g1', manifest: MANIFEST, engine: new Uint8Array(0)}))).toBe(
      'invalid_config'
    )
  })

  it('reuses a reclaimed generation id without corrupting the pointer', async () => {
    const {store} = setup()
    await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    await store.commit({generation: 'g2', manifest: MANIFEST, engine: ENGINE})
    await store.cleanup({keepOld: 0})
    const reused = await store.commit({
      generation: 'g1',
      manifest: Uint8Array.from([6]),
      engine: Uint8Array.from([7])
    })
    expect(reused.previous).toEqual(['g2'])
    const loaded = await store.loadCurrent()
    expect(loaded?.pointer.generation).toBe('g1')
    expect(loaded?.manifest).toEqual(Uint8Array.from([6]))
    await expect(store.cleanup()).resolves.toBeUndefined()
  })

  it('rejects invalid pointer history', async () => {
    const {storage, store} = setup()
    const pointer = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    const base = pointer as unknown as Record<string, unknown>
    for (const previous of [['g1'], ['../g1'], ['g2', 'g2'], Array.from({length: 17}, (_, index) => `g${index}`)]) {
      await storage.commit({set: {[POINTER_KEY]: {...base, previous}}})
      expect(await codeOf(() => store.loadCurrent())).toBe('parse_error')
    }
  })
})
