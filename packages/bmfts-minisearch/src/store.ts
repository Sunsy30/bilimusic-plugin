import type {IndexEntry, IndexStore} from '@bilimusic/fts'

function compareKeys(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function expectStoreKey(key: unknown): string {
  if (typeof key !== 'string') throw new TypeError('index store key must be a string')
  return key
}

function expectStoreBytes(bytes: unknown): Uint8Array {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('index store value must be a Uint8Array')
  return bytes
}

/**
 * Creates an in-memory {@link IndexStore}. Values are copied on write and on
 * read, so callers cannot mutate stored bytes through a retained reference and
 * behavior matches a file-backed store.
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
