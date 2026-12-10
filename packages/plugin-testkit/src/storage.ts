import {PluginError} from '@bilimusic/plugin-sdk'
import type {Cursor, Json, Page, Revision, StorageItem, StoragePartition} from '@bilimusic/plugin-sdk'

const PAGE_SIZE = 100

/** In-memory KV storage with the revision semantics of `sdk.storage`. */
export interface MockStorage {
  get(keys: string[], options?: {partition?: StoragePartition}): Promise<StorageItem[]>
  scan(input: {prefix?: string; cursor?: Cursor; partition?: StoragePartition}): Promise<Page<StorageItem>>
  commit(input: {
    partition?: StoragePartition
    set?: Record<string, Json>
    delete?: string[]
    expected?: Record<string, Revision | null>
  }): Promise<Revision>
  /** Current revision token, or `undefined` before the first commit. */
  readonly revision: Revision | undefined
  /** Number of stored keys across partitions. */
  readonly size: number
  /** Returns a copy of one partition for assertions. */
  snapshot(partition?: StoragePartition): ReadonlyMap<string, StorageItem>
}

interface Entry {
  value: Json
  revision: Revision
}

function partitionName(partition: StoragePartition | undefined): string {
  if (partition === undefined) return 'device'
  if (typeof partition === 'string') return partition
  return `connection:${partition.connection}`
}

function assertJson(value: unknown, field: string): asserts value is Json {
  if (value instanceof Uint8Array) {
    throw new PluginError('invalid_argument', 'storage values must be JSON; use sdk.blob for bytes', {field})
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new PluginError('invalid_argument', 'storage numbers must be finite', {field})
  }
  if (typeof value === 'function' || typeof value === 'bigint' || typeof value === 'symbol') {
    throw new PluginError('invalid_argument', `storage cannot encode ${typeof value}`, {field})
  }
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) assertJson(item, `${field}[${String(index)}]`)
    return
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) assertJson(item, `${field}.${key}`)
  }
}

/**
 * Creates the in-memory KV store exposed as `sdk.storage`.
 *
 * Commit validates every `expected` revision before writing, so a conflicting
 * commit leaves the partition untouched and fails with `conflict`.
 *
 * @returns A storage implementation shaped like `StorageApi<StoragePartition>`.
 */
export function createMockStorage(): MockStorage {
  const partitions = new Map<string, Map<string, Entry>>()
  let counter = 0
  let current: Revision | undefined

  function partition(name: string): Map<string, Entry> {
    let entries = partitions.get(name)
    if (entries === undefined) {
      entries = new Map()
      partitions.set(name, entries)
    }
    return entries
  }

  function requireRevision(): Revision {
    return current ?? 'r0'
  }

  return {
    get(keys: string[], options?: {partition?: StoragePartition}): Promise<StorageItem[]> {
      const entries = partitions.get(partitionName(options?.partition)) ?? new Map<string, Entry>()
      const items: StorageItem[] = []
      for (const key of keys) {
        const entry = entries.get(key)
        if (entry !== undefined) items.push({key, value: entry.value, revision: entry.revision})
      }
      return Promise.resolve(items)
    },

    scan(input: {prefix?: string; cursor?: Cursor; partition?: StoragePartition}): Promise<Page<StorageItem>> {
      const entries = partitions.get(partitionName(input.partition)) ?? new Map<string, Entry>()
      const prefix = input.prefix ?? ''
      const keys = [...entries.keys()]
        .filter(key => key.startsWith(prefix))
        .sort((left, right) => left.localeCompare(right))
      const cursor = input.cursor
      const first = cursor === undefined ? 0 : keys.findIndex(key => key > cursor)
      const start = first === -1 ? keys.length : first
      const slice = keys.slice(start, start + PAGE_SIZE)
      const items: StorageItem[] = []
      for (const key of slice) {
        const entry = entries.get(key)
        if (entry !== undefined) items.push({key, value: entry.value, revision: entry.revision})
      }
      const next = start + PAGE_SIZE < keys.length ? slice.at(-1) : undefined
      return Promise.resolve({items, ...(next === undefined ? {} : {next}), revision: requireRevision()})
    },

    commit(input): Promise<Revision> {
      const name = partitionName(input.partition)
      const entries = partition(name)
      for (const [key, expected] of Object.entries(input.expected ?? {})) {
        const actual = entries.get(key)?.revision ?? null
        if (actual !== expected) {
          throw new PluginError('conflict', `storage revision mismatch for ${key}`, {field: key})
        }
      }
      for (const key of input.delete ?? []) {
        if (key.length === 0)
          throw new PluginError('invalid_argument', 'storage key must not be empty', {field: 'delete'})
      }
      counter += 1
      const revision = `r${String(counter)}`
      for (const [key, value] of Object.entries(input.set ?? {})) {
        if (key.length === 0) throw new PluginError('invalid_argument', 'storage key must not be empty', {field: 'set'})
        assertJson(value, `set.${key}`)
        entries.set(key, {value, revision})
      }
      for (const key of input.delete ?? []) entries.delete(key)
      current = revision
      return Promise.resolve(revision)
    },

    get revision(): Revision | undefined {
      return current
    },

    get size(): number {
      let total = 0
      for (const entries of partitions.values()) total += entries.size
      return total
    },

    snapshot(partition?: StoragePartition): ReadonlyMap<string, StorageItem> {
      const entries = partitions.get(partitionName(partition)) ?? new Map<string, Entry>()
      const result = new Map<string, StorageItem>()
      for (const [key, entry] of entries) result.set(key, {key, value: entry.value, revision: entry.revision})
      return result
    }
  }
}
