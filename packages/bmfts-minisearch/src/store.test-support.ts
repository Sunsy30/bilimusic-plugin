import type {IndexStore} from '@sunsy30-repo/bmfts'
import {describe, expect, it} from 'vitest'
import {MAX_KEY_BYTES} from './store-utils.js'

// The memory store throws synchronously and the file store rejects; callers using
// await see the same failure, so wrap the call before asserting.
async function expectTypeError(operation: () => unknown): Promise<void> {
  await expect(Promise.resolve().then(operation)).rejects.toThrow(TypeError)
}

/**
 * Shared behavior suite for every `IndexStore` implementation. Tests keep
 * only semantics that the contract guarantees: null for missing keys,
 * isolation of stored bytes, delete idempotence, and prefix listing.
 *
 * @param name - Suite label, usually the implementation name.
 * @param createStore - Factory that returns the store under test.
 */
export function defineIndexStoreContractTests(name: string, createStore: () => Promise<IndexStore>): void {
  describe(name, () => {
    it('reads missing keys as null', async () => {
      const store = await createStore()
      await expect(store.read('missing')).resolves.toBeNull()
    })

    it('round-trips bytes and isolates them from the caller', async () => {
      const store = await createStore()
      const value = new Uint8Array([1, 2, 3])
      await store.write('a', value)
      value.fill(9)

      const read = await store.read('a')
      expect(read).toEqual(new Uint8Array([1, 2, 3]))
      read?.fill(7)
      await expect(store.read('a')).resolves.toEqual(new Uint8Array([1, 2, 3]))
    })

    it('replaces values atomically on rewrite', async () => {
      const store = await createStore()
      await store.write('a', new Uint8Array([1, 2, 3]))
      await store.write('a', new Uint8Array([4, 5]))
      await expect(store.read('a')).resolves.toEqual(new Uint8Array([4, 5]))
    })

    it('deletes keys and ignores missing ones', async () => {
      const store = await createStore()
      await store.write('a', new Uint8Array([1]))
      await store.delete('a')
      await store.delete('a')
      await expect(store.read('a')).resolves.toBeNull()
    })

    it('lists matching keys sorted by key with byte sizes', async () => {
      const store = await createStore()
      await store.write('idx/b', new Uint8Array(3))
      await store.write('idx/a', new Uint8Array(1))
      await store.write('other', new Uint8Array(2))

      const entries = await store.list('idx/')
      expect(entries.map(entry => entry.key)).toEqual(['idx/a', 'idx/b'])
      expect(entries.map(entry => entry.bytes)).toEqual([1, 3])
      for (const entry of entries) expect(typeof entry.updatedAt).toBe('number')
      expect((await store.list('')).map(entry => entry.key)).toEqual(['idx/a', 'idx/b', 'other'])
    })

    it('accepts unicode and path-like keys', async () => {
      const store = await createStore()
      const keys = ['音乐/索引', '..', 'a b', 'k_escape']
      for (const key of keys) await store.write(key, new Uint8Array([key.length]))
      for (const key of keys) await expect(store.read(key)).resolves.toEqual(new Uint8Array([key.length]))
      const compare = (left: string, right: string): number => {
        if (left < right) return -1
        if (left > right) return 1
        return 0
      }
      expect((await store.list('')).map(entry => entry.key).sort(compare)).toEqual([...keys].sort(compare))
    })

    it('rejects keys above the shared UTF-8 byte limit in every method', async () => {
      const store = await createStore()
      const key = 'k'.repeat(MAX_KEY_BYTES + 1)
      await expectTypeError(() => store.write(key, new Uint8Array([1])))
      await expectTypeError(() => store.read(key))
      await expectTypeError(() => store.delete(key))
      await expectTypeError(() => store.list(key))
    })

    it('measures the key limit in UTF-8 bytes and accepts the boundary', async () => {
      const store = await createStore()
      const accepted = '音'.repeat(MAX_KEY_BYTES / 3)
      const rejected = '音'.repeat(MAX_KEY_BYTES / 3 + 1)
      await store.write(accepted, new Uint8Array([1]))
      await expect(store.read(accepted)).resolves.toEqual(new Uint8Array([1]))
      await expectTypeError(() => store.write(rejected, new Uint8Array([1])))
      await expect(store.list('')).resolves.toHaveLength(1)
    })
  })
}
