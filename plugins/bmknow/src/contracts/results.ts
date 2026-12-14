/** One search hit mapped from an engine chunk to its source and document. */
export interface SearchHit {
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
export interface SearchResult {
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
export interface ReadResult {
  /** Generation that served the document. */
  generation: string
  /** Requested document id. */
  docId: string
  /** Source that owns the document. */
  sourceId: string
  /** Document title. */
  title: string
  /** Path inside the source, when the document has one. */
  path?: string
  /** Citation URL, only for HTTP sources. */
  url?: string
  /** 1-based first line returned, inclusive. */
  lineStart: number
  /** 1-based last line returned, inclusive. */
  lineEnd: number
  /** Exact document text for the returned range, without added markup. */
  text: string
  /** Whether `maxChars` or incomplete chunk coverage cut the returned text. */
  truncated: boolean
}
