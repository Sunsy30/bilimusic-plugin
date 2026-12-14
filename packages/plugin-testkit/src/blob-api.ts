import {PluginError} from '@bilimusic/plugin-sdk'
import type {BlobLease, BlobMeta, BlobUpload, BlobUsage, Sdk, StorageChangedEvent} from '@bilimusic/plugin-sdk'

/** Host key limit in UTF-8 bytes. */
const MAX_KEY_BYTES = 256
/** Host cap for one `put`/`write` payload and for one `read`/`get` result. */
const MAX_CHUNK_BYTES = 1024 * 1024
/** Host default for one `list` page. */
const DEFAULT_LIST_LIMIT = 100
/** Host maximum for one `list` page. */
const MAX_LIST_LIMIT = 1000
/** Host object-count ceiling per plugin. */
const MAX_OBJECTS = 10_000
/** Host default quota when the user grants `storage.blob`. */
const DEFAULT_LIMIT_BYTES = 20 * 1024 * 1024
/** Host lease ceiling per plugin. */
const MAX_LEASES = 8

/** Options for the SDK-shaped blob mock. */
export interface MockBlobApiOptions {
  /** Clock used for `updatedAt`; defaults to `Date.now`. */
  now?: () => number
  /** Logical quota in bytes; defaults to the host's 20 MiB. */
  limitBytes?: number
  /** Object-count ceiling; defaults to the host's 10,000. */
  maxObjects?: number
  /** Sink for `onChanged` cleanups; the testkit passes its disposer list. */
  disposers?: Array<() => void | Promise<void>>
  /** Permission check; defaults to granted so standalone mocks need no manifest. */
  granted?: () => boolean
}

/** Reads a byte range; `null` when the key does not exist. */
export interface MockBlobGetInput {
  /** Host-side key. */
  key: string
  /** First byte to read. */
  offset?: number
  /** Maximum bytes to return; one call returns at most 1 MiB. */
  length?: number
}

/** Replaces a value atomically. */
export interface MockBlobPutInput {
  /** Host-side key. */
  key: string
  /** Complete value; at most 1 MiB. */
  bytes: Uint8Array
  /** Optional MIME type stored with the object. */
  contentType?: string
  /** Optional cache hint; stored but not interpreted by the mock. */
  cache?: boolean
  /** `null` requires a new key; a revision requires a matching value. */
  expected?: string | null
}

/** Names a key the caller wants to inspect. */
export interface MockBlobKeyInput {
  /** Host-side key. */
  key: string
}

/** Reads from an open lease. */
export interface MockBlobLeaseReadInput {
  /** Lease identifier. */
  readId: string
  /** First byte to read. */
  offset: number
  /** Maximum bytes to return; at most 1 MiB per call. */
  length?: number
}

/** Releases a lease. */
export interface MockBlobReadIdInput {
  /** Lease identifier. */
  readId: string
}

/** Lists keys by prefix. */
export interface MockBlobListInput {
  /** Only keys that start with this string. */
  prefix?: string
  /** Last key of the previous page. */
  cursor?: string
  /** Page size; defaults to 100 and caps at 1000. */
  limit?: number
}

/** Starts a streamed upload. */
export interface MockBlobUploadInput {
  /** Key the finished object replaces. */
  key: string
  /** Expected total size, checked against the quota. */
  sizeHint?: number
  /** Optional MIME type stored with the object. */
  contentType?: string
  /** Optional cache hint. */
  cache?: boolean
  /** Same revision rules as `put`. */
  expected?: string | null
}

/** Appends one upload chunk. */
export interface MockBlobUploadWriteInput {
  /** Upload identifier. */
  uploadId: string
  /** Offset that must equal the bytes already received. */
  offset: number
  /** Chunk to append; at most 1 MiB. */
  bytes: Uint8Array
}

/** Commits an upload. */
export interface MockBlobUploadIdInput {
  /** Upload identifier. */
  uploadId: string
}

/** Deletes a key. */
export interface MockBlobDeleteInput extends MockBlobKeyInput {
  /** Same revision rules as `put`. */
  expected?: string | null
}

/** SDK-shaped blob mock attached to `MockSdk.blob`. */
export type MockBlobApi = Sdk['blob'] & {
  /** Drops every object, lease and unfinished upload. */
  clear(): void
  /** Drops leases, unfinished uploads and subscriptions; objects survive. */
  releaseTransient(): void
}

interface MockStoredObject {
  bytes: Uint8Array
  revision: string
  updatedAt: number
  contentType?: string
  cache?: boolean
}

interface MockUpload {
  key: string
  offset: number
  bytes: Uint8Array[]
  contentType?: string
  cache?: boolean
  expected?: string | null
}

function invalid(message: string, field: string): PluginError {
  return new PluginError('invalid_argument', message, {field})
}

function expectKey(key: unknown): string {
  if (typeof key !== 'string' || key.length === 0) throw invalid('blob key must be a non-empty string', 'key')
  if (key.includes('\u0000')) throw invalid('blob key must not contain NUL', 'key')
  if (key.includes('..')) throw invalid('blob key must not contain ".."', 'key')
  if (key.startsWith('/') || key.includes('\\')) throw invalid('blob key must not contain path separators', 'key')
  if (key.includes(':')) throw invalid('blob key must not contain ":"', 'key')
  if (Buffer.byteLength(key, 'utf8') > MAX_KEY_BYTES) {
    throw invalid(`blob key must be at most ${MAX_KEY_BYTES} UTF-8 bytes`, 'key')
  }
  return key
}

function expectPrefix(prefix: string): string {
  if (prefix.includes('\u0000')) throw invalid('blob prefix must not contain NUL', 'prefix')
  if (Buffer.byteLength(prefix, 'utf8') > MAX_KEY_BYTES) {
    throw invalid(`blob prefix must be at most ${MAX_KEY_BYTES} UTF-8 bytes`, 'prefix')
  }
  return prefix
}

function expectBytes(bytes: unknown): Uint8Array {
  if (!(bytes instanceof Uint8Array)) throw invalid('blob value must be a Uint8Array', 'bytes')
  if (bytes.byteLength > MAX_CHUNK_BYTES)
    throw new PluginError('storage_too_large', 'one blob call accepts at most 1 MiB')
  return new Uint8Array(bytes)
}

function compareKeys(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'))
}

/**
 * Builds an in-memory `sdk.blob` that follows the host rules published with
 * SDK 1.7.0: 256-byte keys, 1 MiB call caps, last-key cursors, revision-pinned
 * read leases, streamed uploads with continuous offsets, quotas and
 * `storage.changed` notifications. Unlike the legacy `MockBlob`, keys are
 * rejected the way the host rejects them, and values may be streamed in
 * chunks.
 *
 * @param options - Clock and quota overrides.
 * @returns A blob namespace assignable to `Sdk['blob']`.
 */
export function createMockBlobApi(options: MockBlobApiOptions = {}): MockBlobApi {
  const now = options.now ?? Date.now
  const limitBytes = options.limitBytes ?? DEFAULT_LIMIT_BYTES
  const maxObjects = options.maxObjects ?? MAX_OBJECTS
  const granted = options.granted ?? (() => true)
  const objects = new Map<string, MockStoredObject>()
  const uploads = new Map<string, MockUpload>()
  const leases = new Map<string, Uint8Array>()
  const listeners = new Set<(event: StorageChangedEvent) => void | Promise<void>>()
  let sequence = 0

  const assertGranted = (): void => {
    if (!granted()) throw new PluginError('permission_denied', 'the plugin does not hold storage.blob')
  }

  const usage = (): BlobUsage => {
    let usedBytes = 0
    for (const object of objects.values()) usedBytes += object.bytes.byteLength
    return {limitBytes, usedBytes, objectCount: objects.size, physicalBytes: usedBytes}
  }

  const emit = (kind: StorageChangedEvent['kind']): void => {
    const event: StorageChangedEvent = {kind, ...usage()}
    for (const listener of listeners) {
      try {
        const result = listener(event)
        if (result instanceof Promise) result.catch(() => undefined)
      } catch {
        // Notifications must not turn a committed write into a failed one.
      }
    }
  }

  const metaFor = (key: string, object: MockStoredObject): BlobMeta => ({
    key,
    sizeBytes: object.bytes.byteLength,
    ...(object.contentType === undefined ? {} : {contentType: object.contentType}),
    revision: object.revision,
    updatedAt: object.updatedAt
  })

  const checkExpected = (key: string, expected: string | null | undefined): void => {
    if (expected === undefined) return
    const current = objects.get(key)
    if (expected === null) {
      if (current !== undefined) throw new PluginError('blob_revision_conflict', `blob key ${key} already exists`)
      return
    }
    if (current?.revision !== expected) {
      throw new PluginError('blob_revision_conflict', `blob key ${key} does not match revision ${expected}`)
    }
  }

  const storeObject = (
    key: string,
    bytes: Uint8Array,
    contentType: string | undefined,
    cache: boolean | undefined
  ): BlobMeta => {
    const previous = objects.get(key)
    const nextUsed = usage().usedBytes - (previous?.bytes.byteLength ?? 0) + bytes.byteLength
    if (nextUsed > limitBytes) throw new PluginError('storage_full', 'plugin blob quota would be exceeded')
    if (previous === undefined && objects.size >= maxObjects) {
      throw new PluginError('storage_too_large', `plugin blob object count is limited to ${String(maxObjects)}`)
    }
    sequence += 1
    const object: MockStoredObject = {
      bytes: new Uint8Array(bytes),
      revision: `r${String(sequence)}`,
      updatedAt: now(),
      ...(contentType === undefined ? {} : {contentType}),
      ...(cache === undefined ? {} : {cache})
    }
    objects.set(key, object)
    return metaFor(key, object)
  }

  return {
    put(input: MockBlobPutInput): Promise<BlobMeta> {
      assertGranted()
      const key = expectKey(input.key)
      const bytes = expectBytes(input.bytes)
      checkExpected(key, input.expected)
      const meta = storeObject(key, bytes, input.contentType, input.cache)
      emit('write')
      return Promise.resolve(meta)
    },

    get(input: MockBlobGetInput): Promise<Uint8Array | null> {
      assertGranted()
      const key = expectKey(input.key)
      const object = objects.get(key)
      if (object === undefined) return Promise.resolve(null)
      const offset = input.offset ?? 0
      if (!Number.isInteger(offset) || offset < 0 || offset > object.bytes.byteLength) {
        throw invalid('offset is outside the object', 'offset')
      }
      const length = input.length ?? object.bytes.byteLength - offset
      if (!Number.isInteger(length) || length < 0) throw invalid('length must be a non-negative integer', 'length')
      const end = Math.min(offset + length, object.bytes.byteLength)
      if (end - offset > MAX_CHUNK_BYTES) throw new PluginError('storage_too_large', 'one get returns at most 1 MiB')
      return Promise.resolve(new Uint8Array(object.bytes.subarray(offset, end)))
    },

    openRead(input: MockBlobKeyInput): Promise<BlobLease | null> {
      assertGranted()
      const key = expectKey(input.key)
      const object = objects.get(key)
      if (object === undefined) return Promise.resolve(null)
      sequence += 1
      const id = `lease-${String(sequence)}`
      // Evict the least recently used lease once the host ceiling is reached.
      if (leases.size >= MAX_LEASES) {
        const oldest = leases.keys().next().value
        if (oldest !== undefined) leases.delete(oldest)
      }
      leases.set(id, new Uint8Array(object.bytes))
      return Promise.resolve({
        id,
        sizeBytes: object.bytes.byteLength,
        ...(object.contentType === undefined ? {} : {contentType: object.contentType})
      })
    },

    read(input: MockBlobLeaseReadInput): Promise<Uint8Array> {
      assertGranted()
      const bytes = leases.get(input.readId)
      if (bytes === undefined) throw new PluginError('not_found', `unknown blob lease ${input.readId}`)
      if (!Number.isInteger(input.offset) || input.offset < 0 || input.offset > bytes.byteLength) {
        throw invalid('offset is outside the lease', 'offset')
      }
      const block = Math.min(MAX_CHUNK_BYTES, bytes.byteLength - input.offset)
      const length = input.length ?? block
      if (!Number.isInteger(length) || length < 0) throw invalid('length must be a non-negative integer', 'length')
      const end = Math.min(input.offset + length, bytes.byteLength)
      if (end - input.offset > MAX_CHUNK_BYTES)
        throw new PluginError('storage_too_large', 'one read returns at most 1 MiB')
      // Refresh recency so eviction drops the least recently used lease.
      leases.delete(input.readId)
      leases.set(input.readId, bytes)
      return Promise.resolve(new Uint8Array(bytes.subarray(input.offset, end)))
    },

    closeRead(input: MockBlobReadIdInput): Promise<void> {
      assertGranted()
      if (!leases.delete(input.readId)) throw new PluginError('not_found', `unknown blob lease ${input.readId}`)
      return Promise.resolve()
    },

    stat(input: MockBlobKeyInput): Promise<BlobMeta | null> {
      assertGranted()
      const key = expectKey(input.key)
      const object = objects.get(key)
      return Promise.resolve(object === undefined ? null : metaFor(key, object))
    },

    list(input: MockBlobListInput = {}): Promise<{items: BlobMeta[]; next?: string}> {
      assertGranted()
      const prefix = input.prefix === undefined || input.prefix.length === 0 ? '' : expectPrefix(input.prefix)
      if (input.cursor !== undefined) expectKey(input.cursor)
      if (input.limit !== undefined && (!Number.isInteger(input.limit) || input.limit < 1)) {
        throw invalid('limit must be a positive integer', 'limit')
      }
      const limit = Math.min(input.limit ?? DEFAULT_LIST_LIMIT, MAX_LIST_LIMIT)
      const keys = [...objects.keys()].filter(key => key.startsWith(prefix)).sort(compareKeys)
      const remaining = input.cursor === undefined ? keys : keys.filter(key => compareKeys(key, input.cursor ?? '') > 0)
      const page = remaining.slice(0, limit)
      const items = page.map(key => {
        const object = objects.get(key)
        if (object === undefined) throw new PluginError('not_found', `blob key ${key} disappeared`)
        return metaFor(key, object)
      })
      const next = remaining.length > page.length && page.length > 0 ? page[page.length - 1] : undefined
      return Promise.resolve(next === undefined ? {items} : {items, next})
    },

    delete(input: MockBlobDeleteInput): Promise<void> {
      assertGranted()
      const key = expectKey(input.key)
      checkExpected(key, input.expected)
      if (objects.delete(key)) emit('delete')
      return Promise.resolve()
    },

    usage(): Promise<BlobUsage> {
      assertGranted()
      return Promise.resolve(usage())
    },

    onChanged(handler: (event: StorageChangedEvent) => void | Promise<void>): () => void {
      assertGranted()
      listeners.add(handler)
      const cleanup = (): void => {
        listeners.delete(handler)
      }
      options.disposers?.push(cleanup)
      return cleanup
    },

    createUpload(input: MockBlobUploadInput): Promise<BlobUpload> {
      assertGranted()
      const key = expectKey(input.key)
      if (input.sizeHint !== undefined && (!Number.isInteger(input.sizeHint) || input.sizeHint < 0)) {
        throw invalid('sizeHint must be a non-negative integer', 'sizeHint')
      }
      if (input.sizeHint !== undefined && input.sizeHint > limitBytes) {
        throw new PluginError('storage_full', 'the size hint exceeds the plugin blob quota')
      }
      checkExpected(key, input.expected)
      sequence += 1
      const id = `upload-${String(sequence)}`
      uploads.set(id, {
        key,
        offset: 0,
        bytes: [],
        ...(input.contentType === undefined ? {} : {contentType: input.contentType}),
        ...(input.cache === undefined ? {} : {cache: input.cache}),
        ...(input.expected === undefined ? {} : {expected: input.expected})
      })
      return Promise.resolve({id, offset: 0})
    },

    write(input: MockBlobUploadWriteInput): Promise<{offset: number}> {
      assertGranted()
      const upload = uploads.get(input.uploadId)
      if (upload === undefined) throw new PluginError('not_found', `unknown blob upload ${input.uploadId}`)
      if (input.offset !== upload.offset) throw invalid('offset must equal the bytes already received', 'offset')
      const bytes = expectBytes(input.bytes)
      upload.bytes.push(bytes)
      upload.offset += bytes.byteLength
      return Promise.resolve({offset: upload.offset})
    },

    finish(input: MockBlobUploadIdInput): Promise<BlobMeta> {
      assertGranted()
      const upload = uploads.get(input.uploadId)
      if (upload === undefined) throw new PluginError('not_found', `unknown blob upload ${input.uploadId}`)
      uploads.delete(input.uploadId)
      checkExpected(upload.key, upload.expected)
      const bytes = new Uint8Array(upload.offset)
      let offset = 0
      for (const chunk of upload.bytes) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
      const meta = storeObject(upload.key, bytes, upload.contentType, upload.cache)
      emit('write')
      return Promise.resolve(meta)
    },

    clear(): void {
      objects.clear()
      this.releaseTransient()
    },

    releaseTransient(): void {
      uploads.clear()
      leases.clear()
      listeners.clear()
    }
  }
}
