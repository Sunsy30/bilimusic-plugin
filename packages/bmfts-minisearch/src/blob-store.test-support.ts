import type {BlobIndexClient, BlobObjectMeta, BlobObjectPage} from './blob-store.js'
import {utf8Length} from './store-utils.js'

/** Host per-call payload cap. */
const MAX_CHUNK_BYTES = 1024 * 1024
/** Host key cap in UTF-8 bytes. */
const MAX_BLOB_KEY_BYTES = 256
/** Host default and maximum page sizes for `list`. */
const DEFAULT_LIST_LIMIT = 100
const MAX_LIST_LIMIT = 1000

/**
 * Host error with a stable code. The fake throws it wherever the documented
 * host surface would, so adapter tests can assert pass-through behavior.
 */
export class BlobError extends Error {
  /** Host error code such as `storage_full`. */
  readonly code: string

  constructor(code: string, message = code) {
    super(message)
    this.name = 'BlobError'
    this.code = code
  }
}

interface StoredObject {
  bytes: Uint8Array
  updatedAt: number
}

interface Upload {
  key: string
  received: number
  chunks: Uint8Array[]
}

interface Lease {
  bytes: Uint8Array
}

/** Test hooks the adapter itself never calls. */
export interface FakeBlobClient extends BlobIndexClient {
  /** Host method names in call order, e.g. `put fts/a`. */
  readonly calls: string[]
  /** Stores an object directly to model blobs the index store does not own. */
  seed(key: string, bytes: Uint8Array): void
  /** Raw host keys currently stored. */
  keys(): string[]
}

export interface FakeBlobOptions {
  /** Overrides the page size the fake accepts, to force multi-page listings. */
  listLimit?: number
  /** Logical quota in bytes; writes above it fail with `storage_full`. */
  quotaBytes?: number
}

/** Encodes UTF-8 without `TextEncoder`, matching the host's byte comparisons. */
function encodeUtf8(text: string): number[] {
  const bytes: number[] = []
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x80) bytes.push(code)
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    } else {
      bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    }
  }
  return bytes
}

function compareHostKeys(left: string, right: string): number {
  const first = encodeUtf8(left)
  const second = encodeUtf8(right)
  const length = Math.min(first.length, second.length)
  for (let index = 0; index < length; index += 1) {
    const difference = (first[index] ?? 0) - (second[index] ?? 0)
    if (difference !== 0) return difference
  }
  return first.length - second.length
}

function expectHostKey(key: string): void {
  if (key.length === 0) throw new BlobError('invalid_argument', 'blob key must not be empty')
  if (
    key.startsWith('/') ||
    key.startsWith('\\') ||
    key.includes('..') ||
    key.includes('\\') ||
    key.includes(':') ||
    key.includes('\u0000')
  ) {
    throw new BlobError('invalid_argument', `blob key "${key}" uses a reserved character`)
  }
  if (utf8Length(key) > MAX_BLOB_KEY_BYTES) {
    throw new BlobError('invalid_argument', `blob key exceeds ${MAX_BLOB_KEY_BYTES} UTF-8 bytes`)
  }
}

function copy(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(bytes)
}

/**
 * Creates an in-memory stand-in for `sdk.blob` that follows the host
 * documentation: reserved characters (including NUL) and key byte limits, the
 * 1 MiB call cap,
 * streamed uploads with continuous offsets, revision-pinned read leases, quota
 * errors, and prefix listing in UTF-8 byte order with a last-key cursor.
 *
 * @param options - Page size and quota overrides.
 * @returns A fake blob client plus call and seeding hooks.
 */
export function createFakeBlob(options: FakeBlobOptions = {}): FakeBlobClient {
  const objects = new Map<string, StoredObject>()
  const uploads = new Map<string, Upload>()
  const leases = new Map<string, Lease>()
  const calls: string[] = []
  const pageCap = options.listLimit ?? MAX_LIST_LIMIT
  const quota = options.quotaBytes ?? Number.POSITIVE_INFINITY
  let sequence = 0

  const usedBytes = (): number => {
    let total = 0
    for (const object of objects.values()) total += object.bytes.byteLength
    return total
  }

  const metaFor = (key: string, object: StoredObject): BlobObjectMeta => ({
    key,
    sizeBytes: object.bytes.byteLength,
    updatedAt: object.updatedAt
  })

  const store = (key: string, bytes: Uint8Array): BlobObjectMeta => {
    const previous = objects.get(key)?.bytes.byteLength ?? 0
    if (usedBytes() - previous + bytes.byteLength > quota) {
      throw new BlobError('storage_full', 'plugin blob quota would be exceeded')
    }
    const object = {bytes: copy(bytes), updatedAt: Date.now()}
    objects.set(key, object)
    return metaFor(key, object)
  }

  return {
    calls,

    seed(key, bytes) {
      expectHostKey(key)
      objects.set(key, {bytes: copy(bytes), updatedAt: Date.now()})
    },

    keys() {
      return [...objects.keys()]
    },

    get({key, offset = 0, length}) {
      calls.push(`get ${key}`)
      expectHostKey(key)
      const object = objects.get(key)
      if (object === undefined) return Promise.resolve(null)
      if (!Number.isInteger(offset) || offset < 0 || offset > object.bytes.byteLength) {
        throw new BlobError('invalid_argument', 'offset is outside the object')
      }
      const end = length === undefined ? object.bytes.byteLength : Math.min(offset + length, object.bytes.byteLength)
      if (end - offset > MAX_CHUNK_BYTES) throw new BlobError('storage_too_large', 'read exceeds 1 MiB')
      return Promise.resolve(copy(object.bytes.subarray(offset, end)))
    },

    put({key, bytes}) {
      calls.push(`put ${key}`)
      expectHostKey(key)
      if (bytes.byteLength > MAX_CHUNK_BYTES) throw new BlobError('storage_too_large', 'put exceeds 1 MiB')
      return Promise.resolve(store(key, bytes))
    },

    openRead({key}) {
      calls.push(`openRead ${key}`)
      expectHostKey(key)
      const object = objects.get(key)
      if (object === undefined) return Promise.resolve(null)
      sequence += 1
      const id = `read-${sequence}`
      leases.set(id, {bytes: copy(object.bytes)})
      return Promise.resolve({id, sizeBytes: object.bytes.byteLength})
    },

    read({readId, offset, length}) {
      calls.push(`read ${readId}`)
      if (length !== undefined && length > MAX_CHUNK_BYTES) {
        throw new BlobError('storage_too_large', 'read length exceeds 1 MiB')
      }
      const lease = leases.get(readId)
      if (lease === undefined) throw new BlobError('not_found', `unknown read ${readId}`)
      if (!Number.isInteger(offset) || offset < 0 || offset > lease.bytes.byteLength) {
        throw new BlobError('invalid_argument', 'offset is outside the lease')
      }
      const end = length === undefined ? lease.bytes.byteLength : Math.min(offset + length, lease.bytes.byteLength)
      if (end - offset > MAX_CHUNK_BYTES) throw new BlobError('storage_too_large', 'read exceeds 1 MiB')
      return Promise.resolve(copy(lease.bytes.subarray(offset, end)))
    },

    closeRead({readId}) {
      calls.push(`closeRead ${readId}`)
      if (!leases.delete(readId)) throw new BlobError('not_found', `unknown read ${readId}`)
      return Promise.resolve()
    },

    stat({key}) {
      calls.push(`stat ${key}`)
      expectHostKey(key)
      const object = objects.get(key)
      return Promise.resolve(object === undefined ? null : metaFor(key, object))
    },

    list({prefix = '', cursor, limit = DEFAULT_LIST_LIMIT} = {}) {
      calls.push('list')
      if (prefix.length > 0) expectHostKey(prefix)
      if (cursor !== undefined) expectHostKey(cursor)
      const size = Math.max(1, Math.min(limit, pageCap, MAX_LIST_LIMIT))
      const keys = [...objects.keys()].filter(key => key.startsWith(prefix)).sort(compareHostKeys)
      const remaining = cursor === undefined ? keys : keys.filter(key => compareHostKeys(key, cursor) > 0)
      const items: BlobObjectMeta[] = []
      for (const key of remaining.slice(0, size)) {
        const object = objects.get(key)
        if (object !== undefined) items.push(metaFor(key, object))
      }
      const page: BlobObjectPage =
        remaining.length > items.length && items.length > 0
          ? {items, next: items[items.length - 1]?.key ?? ''}
          : {items}
      return Promise.resolve(page)
    },

    delete({key}) {
      calls.push(`delete ${key}`)
      expectHostKey(key)
      objects.delete(key)
      return Promise.resolve()
    },

    createUpload({key, sizeHint}) {
      calls.push(`createUpload ${key}`)
      expectHostKey(key)
      if (sizeHint !== undefined && sizeHint > quota) {
        throw new BlobError('storage_full', 'size hint exceeds the plugin blob quota')
      }
      sequence += 1
      const id = `upload-${sequence}`
      uploads.set(id, {key, received: 0, chunks: []})
      return Promise.resolve({id, offset: 0})
    },

    write({uploadId, offset, bytes}) {
      calls.push(`write ${uploadId}`)
      const upload = uploads.get(uploadId)
      if (upload === undefined) throw new BlobError('not_found', `unknown upload ${uploadId}`)
      if (offset !== upload.received) throw new BlobError('invalid_argument', 'offset must equal received bytes')
      if (bytes.byteLength > MAX_CHUNK_BYTES) throw new BlobError('storage_too_large', 'write exceeds 1 MiB')
      upload.chunks.push(copy(bytes))
      upload.received += bytes.byteLength
      return Promise.resolve({offset: upload.received})
    },

    finish({uploadId}) {
      calls.push(`finish ${uploadId}`)
      const upload = uploads.get(uploadId)
      if (upload === undefined) throw new BlobError('not_found', `unknown upload ${uploadId}`)
      uploads.delete(uploadId)
      const bytes = new Uint8Array(upload.received)
      let offset = 0
      for (const chunk of upload.chunks) {
        bytes.set(chunk, offset)
        offset += chunk.byteLength
      }
      return Promise.resolve(store(upload.key, bytes))
    }
  }
}
