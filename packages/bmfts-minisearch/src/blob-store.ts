import type {IndexEntry, IndexStore} from '@sunsy30-repo/bmfts'
import {compareKeys, expectStoreBytes, expectStoreKey, utf8Length} from './store-utils.js'

/** Host limit for one `blob.put` or `blob.write` payload, in bytes. */
const MAX_CHUNK_BYTES = 1024 * 1024
/** Host limit for a blob key, in UTF-8 bytes. */
const MAX_BLOB_KEY_BYTES = 256
/**
 * Namespace reserved for FTS objects inside the plugin's blob store. Keeping a
 * fixed prefix separates index data from the plugin's other blobs and gives the
 * empty index key a non-empty host key.
 */
const BLOB_NAMESPACE = 'fts/'
/** Page size used when walking `blob.list`; the host caps it at 1000. */
const LIST_PAGE_SIZE = 1000

/** Characters the host rejects inside keys, escaped in the adapter. */
const KEY_ESCAPES: Record<string, string> = {
  '%': '%25',
  '.': '%2E',
  '\u0000': '%00',
  '/': '%2F',
  '\\': '%5C',
  ':': '%3A'
}
const KEY_UNESCAPES = new Map([
  ['25', '%'],
  ['2E', '.'],
  ['00', '\u0000'],
  ['2F', '/'],
  ['5C', '\\'],
  ['3A', ':']
])

/** Metadata the adapter needs from `blob.stat` and `blob.list`. */
export interface BlobObjectMeta {
  /** Host-side object key. */
  readonly key: string
  /** Stored value size in bytes. */
  readonly sizeBytes: number
  /** Last modification time as a Unix timestamp in milliseconds. */
  readonly updatedAt: number
}

/** Subset of a numeric page result; matches the host's `Page<T>` shape. */
export interface BlobObjectPage {
  /** Objects in host key order. */
  readonly items: readonly BlobObjectMeta[]
  /** Cursor pointing at the last returned key, or absent on the last page. */
  readonly next?: string
}

/** Input for {@link BlobIndexClient.get}. */
export interface BlobGetInput {
  /** Host-side object key. */
  key: string
  /** First byte to read; defaults to the start of the object. */
  offset?: number
  /** Maximum bytes to return; defaults to the rest of the object. */
  length?: number
}

/** Input for {@link BlobIndexClient.put}. */
export interface BlobPutInput {
  /** Host-side object key. */
  key: string
  /** Complete value; the host accepts at most 1 MiB per call. */
  bytes: Uint8Array
}

/** Input that only names a host-side key. */
export interface BlobKeyInput {
  /** Host-side object key. */
  key: string
}

/** Lease returned by {@link BlobIndexClient.openRead}. */
export interface BlobReadLease {
  /** Lease identifier used by `read` and `closeRead`. */
  id: string
  /** Object size captured when the lease opened. */
  sizeBytes: number
}

/** Input for {@link BlobIndexClient.read}. */
export interface BlobLeaseReadInput {
  /** Lease identifier returned by `openRead`. */
  readId: string
  /** First byte to read. */
  offset: number
  /** Maximum bytes to return; the host caps each call at 1 MiB. */
  length?: number
}

/** Input for {@link BlobIndexClient.closeRead}. */
export interface BlobReadIdInput {
  /** Lease identifier returned by `openRead`. */
  readId: string
}

/** Input for {@link BlobIndexClient.list}. */
export interface BlobListInput {
  /** Only return keys that start with this string. */
  prefix?: string
  /** Last key of the previous page. */
  cursor?: string
  /** Page size; the host defaults to 100 and caps at 1000. */
  limit?: number
}

/** Upload handle returned by {@link BlobIndexClient.createUpload}. */
export interface BlobUploadHandle {
  /** Upload identifier used by `write` and `finish`. */
  id: string
  /** Next offset the host expects to receive. */
  offset: number
}

/** Input for {@link BlobIndexClient.createUpload}. */
export interface BlobUploadInput {
  /** Host-side object key the finished upload replaces. */
  key: string
  /** Expected total size, used by the host for quota checks. */
  sizeHint?: number
}

/** Input for {@link BlobIndexClient.write}. */
export interface BlobUploadWriteInput {
  /** Upload identifier returned by `createUpload`. */
  uploadId: string
  /** Offset that must equal the bytes already received. */
  offset: number
  /** Chunk to append; the host accepts at most 1 MiB per call. */
  bytes: Uint8Array
}

/** Result of {@link BlobIndexClient.write}. */
export interface BlobUploadProgress {
  /** Offset the host expects for the next chunk. */
  offset: number
}

/** Input for {@link BlobIndexClient.finish}. */
export interface BlobUploadIdInput {
  /** Upload identifier returned by `createUpload`. */
  uploadId: string
}

/**
 * Structural subset of the host `Sdk.blob` API used by the adapter. The
 * package stays free of an `@bilimusic/plugin-sdk` dependency; plugin code can
 * pass `sdk.blob` directly because its methods accept the same shapes.
 */
export interface BlobIndexClient {
  /** Reads a byte range; returns `null` when the key does not exist. */
  get(input: BlobGetInput): Promise<Uint8Array | null>
  /** Atomically replaces the value at a key. */
  put(input: BlobPutInput): Promise<unknown>
  /** Opens a read lease pinned to the revision that exists now. */
  openRead(input: BlobKeyInput): Promise<BlobReadLease | null>
  /** Reads from an open lease; one call returns at most 1 MiB. */
  read(input: BlobLeaseReadInput): Promise<Uint8Array>
  /** Releases a read lease. */
  closeRead(input: BlobReadIdInput): Promise<void>
  /** Returns metadata for a key, or `null` when it does not exist. */
  stat(input: BlobKeyInput): Promise<BlobObjectMeta | null>
  /** Lists keys by prefix in UTF-8 byte order. */
  list(input?: BlobListInput): Promise<BlobObjectPage>
  /** Deletes a key; missing keys are ignored. */
  delete(input: BlobKeyInput): Promise<void>
  /** Starts a streamed upload for values above one MiB. */
  createUpload(input: BlobUploadInput): Promise<BlobUploadHandle>
  /** Appends one chunk; `offset` must equal the bytes already received. */
  write(input: BlobUploadWriteInput): Promise<BlobUploadProgress>
  /** Commits a streamed upload and replaces the object at the key. */
  finish(input: BlobUploadIdInput): Promise<unknown>
}

function isLoneSurrogate(char: string): boolean {
  const code = char.codePointAt(0) ?? 0
  return char.length === 1 && code >= 0xd800 && code <= 0xdfff
}

/** Escapes the characters the host rejects while keeping the mapping prefix-stable. */
function encodeComponent(text: string): string {
  let encoded = ''
  for (const char of text) {
    if (isLoneSurrogate(char)) throw new TypeError('index store key must be valid UTF-8 text')
    encoded += KEY_ESCAPES[char] ?? char
  }
  return encoded
}

/** Reverses {@link encodeComponent}; unknown escapes stay literal. */
function decodeComponent(text: string): string {
  let decoded = ''
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '%' && index + 2 < text.length) {
      const replacement = KEY_UNESCAPES.get(text.slice(index + 1, index + 3).toUpperCase())
      if (replacement !== undefined) {
        decoded += replacement
        index += 2
        continue
      }
    }
    decoded += char
  }
  return decoded
}

function blobKeyFor(key: string): string {
  const target = BLOB_NAMESPACE + encodeComponent(expectStoreKey(key))
  const bytes = utf8Length(target)
  if (bytes > MAX_BLOB_KEY_BYTES) {
    throw new TypeError(
      `index store key needs ${bytes} UTF-8 bytes once escaped, above the host blob limit of ${MAX_BLOB_KEY_BYTES}`
    )
  }
  return target
}

/**
 * Creates an {@link IndexStore} on top of the host's plugin-private blob
 * storage (`sdk.blob`, permission `storage.blob`). Keys are escaped into a
 * fixed `fts/` namespace, so path-like, unicode, NUL-containing and empty keys
 * work even though the host forbids `..`, `:`, `\`, NUL and a leading `/`.
 *
 * Values of one MiB or less are written with `put`; larger values stream
 * through `createUpload`/`write`/`finish`. Reads always use a lease
 * (`openRead`/`read`/`closeRead`), which pins one revision and keeps every
 * call within the host's 1 MiB payload cap. `list()` walks every host page and
 * sorts the decoded keys, so the result is independent of the escaped byte
 * order.
 *
 * Node and memory stores accept any key up to 180 UTF-8 bytes; this adapter
 * additionally rejects keys whose escaped form exceeds the host's 256-byte
 * blob key limit, which only happens for keys dense in escaped characters.
 *
 * @param blob - The host blob API, normally `sdk.blob`.
 * @returns An index store using only the four base contract methods.
 */
export function createBlobIndexStore(blob: BlobIndexClient): IndexStore {
  return {
    async read(key: string): Promise<Uint8Array | null> {
      const lease = await blob.openRead({key: blobKeyFor(key)})
      if (lease === null) return null
      try {
        const result = new Uint8Array(lease.sizeBytes)
        let offset = 0
        while (offset < lease.sizeBytes) {
          const length = Math.min(MAX_CHUNK_BYTES, lease.sizeBytes - offset)
          const chunk = await blob.read({readId: lease.id, offset, length})
          if (chunk.byteLength === 0) throw new Error('blob read ended before the object size')
          result.set(chunk, offset)
          offset += chunk.byteLength
        }
        return result
      } finally {
        // An evicted or already-released lease reports not_found, and the host
        // expires leftover leases on its own. Cleanup must never replace the
        // read result or a read error.
        await blob.closeRead({readId: lease.id}).catch(() => undefined)
      }
    },

    async write(key: string, bytes: Uint8Array): Promise<void> {
      const target = blobKeyFor(key)
      const value = expectStoreBytes(bytes)
      if (value.byteLength <= MAX_CHUNK_BYTES) {
        await blob.put({key: target, bytes: value})
        return
      }
      const upload = await blob.createUpload({key: target, sizeHint: value.byteLength})
      let offset = upload.offset
      while (offset < value.byteLength) {
        const end = Math.min(offset + MAX_CHUNK_BYTES, value.byteLength)
        const written = await blob.write({uploadId: upload.id, offset, bytes: value.subarray(offset, end)})
        offset = written.offset
      }
      await blob.finish({uploadId: upload.id})
    },

    async delete(key: string): Promise<void> {
      await blob.delete({key: blobKeyFor(key)})
    },

    async list(prefix: string): Promise<IndexEntry[]> {
      const normalized = expectStoreKey(prefix)
      const encodedPrefix = BLOB_NAMESPACE + encodeComponent(normalized)
      // No stored key can be that long, so nothing can match this prefix.
      if (utf8Length(encodedPrefix) > MAX_BLOB_KEY_BYTES) return []
      const entries: IndexEntry[] = []
      const seen = new Set<string>()
      let cursor: string | undefined
      do {
        const page = await blob.list({prefix: encodedPrefix, cursor, limit: LIST_PAGE_SIZE})
        for (const item of page.items) {
          const key = decodeComponent(item.key.slice(BLOB_NAMESPACE.length))
          // The escape map is prefix-stable, so this only screens foreign keys
          // that happen to share the namespace.
          if (!key.startsWith(normalized)) continue
          entries.push({key, bytes: item.sizeBytes, updatedAt: item.updatedAt})
        }
        const next = page.next
        if (next !== undefined && (next === cursor || seen.has(next))) {
          throw new Error('blob list returned a non-advancing cursor')
        }
        if (next !== undefined) seen.add(next)
        cursor = next
      } while (cursor !== undefined)
      return entries.sort((left, right) => compareKeys(left.key, right.key))
    }
  }
}
