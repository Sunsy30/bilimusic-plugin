import {createMockBlobApi, createMockStorage} from '@bilimusic/plugin-testkit'
import type {StorageItem} from '@bilimusic/plugin-sdk'
import {describe, expect, it} from 'vitest'
import type {FtsError, FtsErrorCode} from '@sunsy30-repo/bmfts'
import {MAX_INDEX_BYTES} from '../src/contracts/types.ts'
import {
  createGenerationStore,
  generationKeys,
  INDEX_PREFIX,
  POINTER_KEY,
  type GenerationStore
} from '../src/index/generation.ts'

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
} {
  let clock = 1000
  const now = (): number => (clock += 1)
  const blob = createMockBlobApi({now})
  const storage = createMockStorage()
  return {blob, storage, store: createGenerationStore({blob, storage, now})}
}

function pointerValue(items: StorageItem[]): unknown {
  return items[0]?.value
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
    expect(
      await codeOf(() => store.commit({generation: 'g1', manifest: Uint8Array.from([9]), engine: Uint8Array.from([9])}))
    ).toBe('blob_revision_conflict')
    expect((await store.loadCurrent())?.pointer).toEqual(first)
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

  it('rejects a pointer whose envelopes are missing or resized', async () => {
    const {blob, store} = setup()
    const pointer = await store.commit({generation: 'g1', manifest: MANIFEST, engine: ENGINE})
    await blob.delete({key: pointer.manifestKey})
    expect(await codeOf(() => store.loadCurrent())).toBe('parse_error')

    await blob.put({key: pointer.manifestKey, bytes: Uint8Array.from([1, 2, 3, 4])})
    expect(await codeOf(() => store.loadCurrent())).toBe('parse_error')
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

  it('removes orphaned generations when no pointer exists', async () => {
    const {blob, store} = setup()
    await blob.put({key: `${INDEX_PREFIX}g1/manifest.bin`, bytes: MANIFEST})
    await blob.put({key: `${INDEX_PREFIX}g1/engine.bin`, bytes: ENGINE})
    await store.cleanup({keepOld: 0})
    expect((await blob.list({prefix: INDEX_PREFIX})).items).toEqual([])
  })
})
