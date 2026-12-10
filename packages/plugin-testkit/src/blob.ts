import {PluginError} from '@bilimusic/plugin-sdk'

/** Largest blob key accepted by the mock, in UTF-8 bytes. */
export const MAX_BLOB_KEY_BYTES = 180

/** One stored blob entry. */
export interface MockBlobEntry {
  /** Key as written. */
  key: string
  /** Stored byte length. */
  bytes: number
  /** Mock clock timestamp of the last write. */
  updatedAt: number
}

/** Aggregate blob usage. */
export interface MockBlobUsage {
  /** Total stored bytes. */
  bytes: number
  /** Number of entries. */
  entries: number
}

/** In-memory stand-in for the planned `sdk.blob` surface. */
export interface MockBlob {
  put(key: string, bytes: Uint8Array): Promise<MockBlobEntry>
  get(key: string): Promise<Uint8Array | null>
  delete(key: string): Promise<boolean>
  list(prefix?: string): Promise<readonly MockBlobEntry[]>
  usage(): Promise<MockBlobUsage>
  clear(): void
}

function compareKeys(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function expectKey(key: string): string {
  if (typeof key !== 'string' || key.length === 0) {
    throw new PluginError('invalid_argument', 'blob key must be a non-empty string', {field: 'key'})
  }
  if (key.includes('\u0000')) throw new PluginError('invalid_argument', 'blob key must not contain NUL', {field: 'key'})
  if (Buffer.byteLength(key, 'utf8') > MAX_BLOB_KEY_BYTES) {
    throw new PluginError('invalid_argument', `blob key must be at most ${MAX_BLOB_KEY_BYTES} UTF-8 bytes`, {
      field: 'key'
    })
  }
  return key
}

function expectBytes(bytes: Uint8Array): Uint8Array {
  if (!(bytes instanceof Uint8Array)) {
    throw new PluginError('invalid_argument', 'blob value must be a Uint8Array', {field: 'bytes'})
  }
  return new Uint8Array(bytes)
}

/**
 * Creates an in-memory blob store. Values are copied on write and read, so a
 * caller cannot mutate stored bytes through a retained reference.
 *
 * @param now - Clock used for `updatedAt`; defaults to `Date.now`.
 * @returns Blob store with the shape `sdk.blob` is expected to expose.
 */
export function createMockBlob(now: () => number = Date.now): MockBlob {
  const entries = new Map<string, {bytes: Uint8Array; updatedAt: number}>()
  return {
    put(key: string, bytes: Uint8Array): Promise<MockBlobEntry> {
      const stored = expectBytes(bytes)
      const updatedAt = now()
      entries.set(expectKey(key), {bytes: stored, updatedAt})
      return Promise.resolve({key, bytes: stored.byteLength, updatedAt})
    },
    get(key: string): Promise<Uint8Array | null> {
      const entry = entries.get(expectKey(key))
      return Promise.resolve(entry === undefined ? null : new Uint8Array(entry.bytes))
    },
    delete(key: string): Promise<boolean> {
      return Promise.resolve(entries.delete(expectKey(key)))
    },
    list(prefix = ''): Promise<readonly MockBlobEntry[]> {
      const normalized = prefix.length === 0 ? '' : expectKey(prefix)
      const result: MockBlobEntry[] = []
      for (const [key, entry] of entries) {
        if (key.startsWith(normalized)) result.push({key, bytes: entry.bytes.byteLength, updatedAt: entry.updatedAt})
      }
      result.sort((left, right) => compareKeys(left.key, right.key))
      return Promise.resolve(result)
    },
    usage(): Promise<MockBlobUsage> {
      let bytes = 0
      for (const entry of entries.values()) bytes += entry.bytes.byteLength
      return Promise.resolve({bytes, entries: entries.size})
    },
    clear(): void {
      entries.clear()
    }
  }
}
