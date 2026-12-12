import type {IndexEntry, IndexStore} from '@sunsy30-repo/bmfts'
import {compareKeys, expectStoreBytes, expectStoreKey} from './store-utils.js'

/**
 * Creates an in-memory {@link IndexStore}. Values are copied on write and on
 * read, so callers cannot mutate stored bytes through a retained reference and
 * behavior matches a file-backed store. Keys share the same UTF-8 byte limit
 * as the file store, so both implementations accept the same key domain.
 *
 * @returns A store backed by a `Map`.
 */
export function createMemoryIndexStore(): IndexStore {
  const entries = new Map<string, {bytes: Uint8Array; updatedAt: number}>()
  return {
    read(key: string): Promise<Uint8Array | null> {
      const entry = entries.get(expectStoreKey(key))
      return Promise.resolve(entry === undefined ? null : new Uint8Array(entry.bytes))
    },
    write(key: string, bytes: Uint8Array): Promise<void> {
      entries.set(expectStoreKey(key), {bytes: new Uint8Array(expectStoreBytes(bytes)), updatedAt: Date.now()})
      return Promise.resolve()
    },
    delete(key: string): Promise<void> {
      entries.delete(expectStoreKey(key))
      return Promise.resolve()
    },
    list(prefix: string): Promise<IndexEntry[]> {
      const normalized = expectStoreKey(prefix)
      const result: IndexEntry[] = []
      for (const [key, entry] of entries) {
        if (!key.startsWith(normalized)) continue
        result.push({key, bytes: entry.bytes.byteLength, updatedAt: entry.updatedAt})
      }
      result.sort((left, right) => compareKeys(left.key, right.key))
      return Promise.resolve(result)
    }
  }
}
