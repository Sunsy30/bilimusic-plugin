/** One search hit mapped from an engine chunk to its source and document. */
export type SearchHit = {
  /** Chunk id; also the engine document id. */
  chunkId: string
  /** Document that owns the chunk. */
  docId: string
  /** Source that owns the document. */
  sourceId: string
  /** Display title of the source, for citations. */
  sourceTitle: string
  /** Display title of the document, for citations. */
  documentTitle: string
  /** Path inside the source, when the document has one. */
  path?: string
  /** Citation URL, only for HTTP sources. */
  url?: string
  /** 1-based first line of the chunk, inclusive. */
  lineStart: number
  /** 1-based last line of the chunk, inclusive. */
  lineEnd: number
  /** Markdown heading path, outermost first. */
  headingPath?: string[]
  /** Half-open UTF-8 byte offset of the chunk. */
  byteStart: number
  /** Half-open UTF-8 byte offset of the chunk. */
  byteEnd: number
  /** Engine score; higher is a better match. */
  score: number
  /** Terms that matched, as produced by the tokenizer. */
  terms: string[]
  /**
   * Single-line window around the first match, copied verbatim from the
   * document. No markup is added or escaped, so a renderer must escape it.
   */
  snippet: string
}

/** Result of one knowledge search. */
export type SearchResult = {
  /** Generation that served the result, or `null` when no index exists. */
  generation: string | null
  /** Page of hits in engine order after disabled sources are removed. */
  hits: SearchHit[]
  /** Hits accepted from this scan before pagination. */
  total: number
  /** Whether `limit` or the engine scan cut the result set. */
  truncated: boolean
}

/** Result of reading a line range from one document. */
export type ReadResult = {
  /** Generation that served the document. */
  generation: string
  /** Requested document id. */
  docId: string
  /** Anchor chunk id when the read was anchored to a chunk. */
  chunkId?: string
  /** Source that owns the document. */
  sourceId: string
  /** Document title. */
  title: string
  /** Path inside the source, when the document has one. */
  path?: string
  /** Citation URL, only for HTTP sources. */
  url?: string
  /** Markdown heading path of the returned range (the anchor chunk's path
   * for chunk-anchored reads), outermost first. */
  headingPath?: string[]
  /** 1-based first line returned, inclusive. */
  lineStart: number
  /** 1-based last line returned, inclusive. */
  lineEnd: number
  /** Exact document text for the returned range, without added markup. */
  text: string
  /** Whether `maxChars` or incomplete chunk coverage cut the returned text. */
  truncated: boolean
}

/** Result of reading the structured context around one chunk. */
export type ContextResult = ReadResult & {
  /** Anchor chunk the context was built around. */
  chunkId: string
}

/** Blob quota snapshot returned by `status`. Mirrors `sdk.blob.usage()`. */
export type QuotaUsage = {
  /** Configured byte ceiling for this plugin. */
  limitBytes: number
  /** Logical bytes currently charged to the plugin. */
  usedBytes: number
  /** Number of stored objects. */
  objectCount: number
  /** Physical bytes after host storage overhead. */
  physicalBytes: number
}

/** Index diagnostic returned by `status`. A type alias keeps it assignable
 * to the SDK's `Json` result type. */
export type KnowledgeStatus = {
  /** `empty` before the first commit, `ready` for a readable index, `error`
   * when a committed pointer/manifest cannot be read or quota cannot be read. */
  state: 'empty' | 'ready' | 'error'
  /** Current generation id, or `null` when unavailable. */
  generation: string | null
  /** Commit time as Unix milliseconds, or `null` when unavailable. */
  createdAt: number | null
  /** Total serialized bytes of the manifest and engine envelopes. */
  indexBytes: number
  /** Manifest envelope bytes. */
  manifestBytes: number
  /** Engine envelope bytes. */
  engineBytes: number
  /** Indexed document count. */
  docs: number
  /** Indexed source count, including disabled sources. */
  sources: number
  /** Indexed sources currently enabled for search and read. */
  enabledSources: number
  /** Indexed chunk count. */
  chunks: number
  /** Current Blob quota snapshot. */
  quota: QuotaUsage
  /** Index tier; v0 always reports the pure-JS Tier 0 footprint. */
  tier: 'tier0'
  /** Engine configuration fingerprint of the current manifest. */
  configHash?: string
  /** Stable error summary when `state` is `error`. */
  error?: {code: string; message: string}
}
