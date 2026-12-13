import type {Sdk} from '@bilimusic/plugin-sdk'
import {bmknowError} from '../contracts/errors.ts'
import type {BlobRef} from '../contracts/types.ts'
import type {ChunkSpan} from './chunk.ts'
import {generationKeys, INDEX_PREFIX} from './generation.ts'
import {sha256Hex} from './sha256.ts'
import {sdkCodeOf, storageError} from './storage.ts'
import {utf8Encode} from './utf8.ts'

/** Directory name for original chunk text inside a generation. */
export const TEXT_DIR = 'doc'

const HASH = /^[0-9a-f]{64}$/u

/** Dependencies of {@link createTextStore}. */
export interface TextStoreOptions {
  /** Blob namespace shared with the generation store. */
  blob: Pick<Sdk['blob'], 'get' | 'put' | 'stat'>
  /** Generation that owns this text, e.g. `g-1`. */
  generation: string
}

/** Original chunk text stored inside one generation. */
export interface TextStore {
  /** `docStore.prefix` value for the manifest. */
  readonly prefix: string
  /** Writes one chunk (content-addressed) and returns its reference. */
  put(span: Pick<ChunkSpan, 'text' | 'hash'>): Promise<BlobRef>
  /** Reads a full chunk and verifies its size and hash. */
  read(ref: BlobRef): Promise<Uint8Array>
  /**
   * Reads a byte window inside one chunk without hashing the slice. The window
   * is clamped to `ref.bytes`, so it may be shorter than `length` at the end of
   * a chunk. Windows are not verified against the whole-chunk digest; callers
   * that need integrity verification use {@link read}.
   */
  readWindow(ref: BlobRef, offset: number, length: number): Promise<Uint8Array>
}

function expectHash(hash: string): string {
  if (!HASH.test(hash)) throw bmknowError('invalid_config', 'chunk hash: expected a lowercase SHA-256 digest')
  return hash
}

function expectWindow(ref: BlobRef, offset: number, length: number): {offset: number; length: number} {
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw bmknowError('invalid_config', 'window offset: must be a non-negative integer')
  }
  if (!Number.isSafeInteger(length) || length <= 0) {
    throw bmknowError('invalid_config', 'window length: must be a positive integer')
  }
  if (offset >= ref.bytes) throw bmknowError('invalid_config', 'window: starts past the chunk')
  return {offset, length: Math.min(length, ref.bytes - offset)}
}

/**
 * Builds the original-text repository for one generation. Objects live under
 * `bmknow/index/<generation>/doc/`, inside the directory the generation store
 * deletes as a whole, and are keyed by content hash so identical chunks are
 * stored once.
 *
 * @param options - Blob namespace and owning generation.
 * @returns Text store bound to those values.
 */
export function createTextStore(options: TextStoreOptions): TextStore {
  const {blob} = options
  generationKeys(options.generation)
  const prefix = `${INDEX_PREFIX}${options.generation}/${TEXT_DIR}`

  const expectRef = (ref: BlobRef): string => {
    expectHash(ref.hash)
    if (ref.key !== `${prefix}/${ref.hash}.bin`) {
      throw bmknowError('invalid_config', 'chunk reference: key is outside this text store')
    }
    if (!Number.isSafeInteger(ref.bytes) || ref.bytes <= 0) {
      throw bmknowError('invalid_config', 'chunk reference: bytes must be a positive integer')
    }
    return ref.key
  }

  return {
    prefix,

    async put(span: Pick<ChunkSpan, 'text' | 'hash'>): Promise<BlobRef> {
      if (span.text.length === 0) throw bmknowError('invalid_document', 'chunk: text must not be empty')
      const bytes = utf8Encode(span.text)
      const hash = sha256Hex(bytes)
      if (hash !== expectHash(span.hash)) {
        throw bmknowError('invalid_document', 'chunk: hash does not match its text')
      }
      const ref: BlobRef = {key: `${prefix}/${hash}.bin`, bytes: bytes.byteLength, hash}
      const meta = await blob.stat({key: ref.key})
      if (meta !== null) {
        // The key is the content hash, so an existing object of the right size
        // is the same chunk; `read` still verifies the bytes.
        if (meta.sizeBytes !== ref.bytes) {
          throw bmknowError('parse_error', 'chunk object: size does not match the chunk')
        }
        return ref
      }
      try {
        await blob.put({key: ref.key, bytes, expected: null})
      } catch (error) {
        // A concurrent writer storing the same content is not a conflict, but
        // only an object of the expected size proves that it stored this chunk.
        if (sdkCodeOf(error) !== 'blob_revision_conflict') storageError(error, 'chunk object')
        const raced = await blob.stat({key: ref.key})
        if (raced === null || raced.sizeBytes !== ref.bytes) {
          throw bmknowError('parse_error', 'chunk object: concurrent object does not match the chunk')
        }
      }
      return ref
    },

    async read(ref: BlobRef): Promise<Uint8Array> {
      const key = expectRef(ref)
      const bytes = await blob.get({key})
      if (bytes === null) throw bmknowError('parse_error', 'chunk object: missing')
      if (bytes.byteLength !== ref.bytes) throw bmknowError('parse_error', 'chunk object: size does not match')
      if (sha256Hex(bytes) !== ref.hash) throw bmknowError('parse_error', 'chunk object: hash does not match')
      return bytes
    },

    async readWindow(ref: BlobRef, offset: number, length: number): Promise<Uint8Array> {
      const key = expectRef(ref)
      const window = expectWindow(ref, offset, length)
      let bytes: Uint8Array | null
      try {
        bytes = await blob.get({key, ...window})
      } catch (error) {
        // `ref.bytes` comes from the manifest; a stored object shorter than it
        // makes the host reject the range instead of returning a short window.
        if (sdkCodeOf(error) === 'invalid_argument') {
          throw bmknowError('parse_error', 'chunk object: window is outside the stored object')
        }
        throw error
      }
      if (bytes === null) throw bmknowError('parse_error', 'chunk object: missing')
      if (bytes.byteLength !== window.length) {
        throw bmknowError('parse_error', 'chunk object: window size does not match')
      }
      return bytes
    }
  }
}
