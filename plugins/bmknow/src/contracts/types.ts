import type {IndexDescriptor} from '@sunsy30-repo/bmfts'

/** Registered bmknow manifest format written into the shared envelope header. */
export const BMKNOW_FORMAT = 'bmknow/1'

/** Version of the `BmknowPayload` shape carried by a `bmknow/1` envelope. */
export const BMKNOW_SCHEMA_VERSION = 1

/** Canonical `$schema` URI for the manifest payload. */
export const BMKNOW_INDEX_SCHEMA = 'https://bilimusic.cn/schemas/bmknow-index-v1.json'

/**
 * Maximum serialized index size for Tier 0. The cap covers the whole
 * `bmknow/1` envelope, so a manifest that plus its tables exceeds it is
 * rejected with `index_too_large` instead of being truncated.
 */
export const MAX_INDEX_BYTES = 1_000_000

/** Maximum number of sources one manifest may describe (Tier 0 plan). */
export const MAX_ENABLED_SOURCES = 20

/** Maximum original text size for one source, in Unicode code points (Tier 0 plan). */
export const MAX_SOURCE_TEXT_CHARS = 100_000

/** Maximum original text size across every source in one generation, in Unicode code points. */
export const MAX_TOTAL_TEXT_CHARS = 300_000

/** One imported knowledge source. */
export interface SourceMeta {
  /** Stable source id, unique within the manifest. */
  id: string
  /** Display title. */
  title: string
  /** Citation URL; only present for HTTP sources. */
  url?: string
  /** Version declared by the source, or the import timestamp as text. */
  version: string
  /**
   * Source fingerprint, lowercase hex. A single-document source uses the
   * document hash; a multi-document source hashes its sorted document hashes
   * joined by `\n` (see the importer).
   */
  hash: string
  /** Import time as Unix milliseconds. */
  importedAt: number
  /** Disabled sources keep their data but never appear in results. */
  enabled: boolean
}

/** One markdown document inside a source. */
export interface DocumentMeta {
  /** Stable document id, unique within the manifest. */
  id: string
  /** Source that owns the document. */
  sourceId: string
  /** Document title. */
  title: string
  /** Path inside the source, when it has one. */
  path?: string
  /** BCP 47 language tag, when known. */
  lang?: string
  /** SHA-256 of the original text bytes, lowercase hex. */
  hash: string
  /** Number of lines in the original text. */
  lineCount: number
  /** UTF-8 length of the original text after decompression. */
  byteLength: number
}

/** One chunk of original text addressable by retrieval and tools. */
export interface ChunkRef {
  /** Stable chunk id, unique within the manifest. */
  id: string
  /** Source that owns the chunk. */
  sourceId: string
  /** Document that owns the chunk. */
  docId: string
  /** Half-open UTF-8 byte offset into the decompressed document. */
  byteStart: number
  /** Half-open UTF-8 byte offset into the decompressed document. */
  byteEnd: number
  /** 1-based first line, inclusive. */
  lineStart: number
  /** 1-based last line, inclusive. */
  lineEnd: number
  /** SHA-256 of the chunk bytes as stored, lowercase hex. */
  hash: string
  /** Markdown heading path, outermost first. */
  headingPath?: string[]
}

/** Reference to one immutable Blob object. */
export interface BlobRef {
  /** Blob key owned by bmknow. */
  key: string
  /** Object size in bytes. */
  bytes: number
  /** SHA-256 of the object bytes, lowercase hex. */
  hash: string
}

/** Location of the original-text chunks. */
export interface DocStoreRef {
  /** Only Blob storage is supported in v0. */
  store: 'blob'
  /** Blob key prefix shared by every chunk of the manifest. */
  prefix: string
  /** Per-chunk compression; omitted means `none`. */
  compression?: 'none' | 'gzip'
}

/** Decoded MessagePack payload of a `bmknow/1` envelope. */
export interface BmknowPayload {
  /** Optional schema hint; it is not a trust or version boundary. */
  $schema?: string
  /** Build time as Unix milliseconds; never part of `configHash`. */
  createdAt: number
  /** Sources, sorted by id after validation. */
  sources: SourceMeta[]
  /** Documents, sorted by id after validation. */
  documents: DocumentMeta[]
  /** Chunks, sorted by id after validation. */
  chunks: ChunkRef[]
  /** Descriptor of the engine index stored in `engineIndex`. */
  descriptor: IndexDescriptor
  /** Blob reference to the separate `bmfts/1` engine envelope. */
  engineIndex: BlobRef
  /** Location of the original text chunks. */
  docStore: DocStoreRef
}
