/**
 * Stable identifier of a tokenizer configuration. Engines record it in the
 * index descriptor and must rebuild the index when it changes.
 */
// eslint-disable-next-line sonarjs/redundant-type-aliases -- part of the published contract; engines may narrow it later
export type TokenizerId = string
/** Format string of a standalone bmfts index envelope. */
export type FtsFormat = 'bmfts/1'

/** Tokenizer used by an engine to split text into searchable terms. */
export interface Tokenizer {
  /** Stable id recorded in {@link IndexDescriptor.tokenizerId}. */
  readonly id: TokenizerId
  /**
   * Splits text into terms. The optional field name lets a tokenizer treat
   * fields differently.
   */
  tokenize(text: string, field?: string): string[]
  /**
   * Optionally normalizes a term, for example by lowercasing it. Return
   * `null` to drop the term.
   */
  processTerm?(term: string): string | null
}

/**
 * Metadata that identifies how an index was built. `open()` compares it with
 * the envelope and the engine's current configuration before loading.
 */
export interface IndexDescriptor {
  /** Envelope format the index was written with. */
  format: FtsFormat
  /** Version of the engine envelope layout pointed to by this descriptor. */
  schemaVersion: number
  /** Engine that produced the index, including its implementation version. */
  engine: {
    /** Registered engine id, for example `bmfts.minisearch`. */
    id: string
    /** Engine implementation or snapshot version. */
    version: string
  }
  /**
   * Stable hash of every configuration input that affects the index
   * structure. `createdAt` and other metadata are excluded.
   */
  configHash: string
  /** Searchable fields, in the order the engine expects. */
  fields: string[]
  /** Fields retained inside the engine for filtering and sorting. */
  storeFields: string[]
  /** Tokenizer used to build the index. */
  tokenizerId: TokenizerId
  /** Creation time as metadata only; it never participates in `configHash`. */
  createdAt: number
}

/**
 * Document added to an index. Values of the configured fields must be
 * searchable; engines may reject unsupported types with `invalid_document`.
 */
export interface FtsDocument {
  /** Stable document id. Numeric source ids must be converted by the caller. */
  id: string
  /** Additional searchable or stored fields declared by the engine config. */
  [field: string]: unknown
}

/** Engine statistics returned by `stats()`. */
export interface FtsStats {
  /** Number of indexed documents. */
  documents: number
  /** Number of indexed terms. */
  terms: number
  /** Size of the serialized index in bytes. */
  bytes: number
}

/**
 * Engine-level search hit. It contains no original text, title, or fields;
 * callers map `docId` back to their own records.
 */
export interface FtsHit {
  /** Id of the matched document. */
  docId: string
  /** Engine score; higher is a better match. */
  score: number
  /** Terms that matched, for snippet and highlight hints. */
  terms: string[]
}

/** Request passed to `search()`. */
export interface SearchRequest {
  /** Query text. Engines do not rewrite it or add synonyms. */
  query: string
  /** Maximum number of hits. Defaults to 20; implementations cap it at 100. */
  limit?: number
  /** Number of hits to skip, for pagination. */
  offset?: number
  /** How terms combine. Defaults to `OR`. */
  operator?: 'OR' | 'AND'
  /** Declarative field equality filters that are safe to serialize. */
  filter?: Record<string, unknown>
  /** Per-field score multipliers. */
  boost?: Record<string, number>
}

/** Result of `search()`. */
export interface SearchResponse {
  /** Hits ordered by descending score. Tie order is not part of the contract. */
  hits: FtsHit[]
  /** Total match count when the implementation can report it cheaply. */
  total?: number
  /** Whether `limit` cut the result set. */
  truncated: boolean
}

/**
 * Full-text search engine contract. All methods are asynchronous; an engine is
 * opened before it accepts documents or searches, and closed when no longer
 * needed.
 */
export interface FtsEngine {
  /** Registered engine id, for example `bmfts.minisearch`. */
  readonly id: string
  /** Engine implementation or snapshot version. */
  readonly version: string
  /**
   * Validates the descriptor and envelope, then loads the index. Must be
   * called before `add` or `search`. A mismatch throws a stable error code
   * instead of loading partially.
   */
  open(descriptor: IndexDescriptor, payload: Uint8Array): Promise<void>
  /**
   * Adds a batch of documents. Duplicate ids inside the batch throw
   * `duplicate_id`; updates are expressed as `remove` followed by `add`.
   */
  add(documents: FtsDocument[]): Promise<void>
  /** Removes documents by id. Ids that do not exist are ignored. */
  remove(ids: string[]): Promise<void>
  /**
   * Returns at most `request.limit` hits ordered by score. The engine must not
   * return original text or whole fields.
   */
  search(request: SearchRequest): Promise<SearchResponse>
  /**
   * Returns the complete envelope bytes. The output must be deterministic for
   * the same documents and configuration.
   */
  serialize(): Promise<Uint8Array>
  /** Returns document, term, and serialized-byte counts. */
  stats(): Promise<FtsStats>
  /** Releases memory and handles; callers must not use the engine afterwards. */
  close(): Promise<void>
}

/** One key listed by {@link IndexStore.list}. */
export interface IndexEntry {
  /** Store key. */
  key: string
  /** Size of the stored value in bytes. */
  bytes: number
  /** Last modification time as a Unix timestamp in milliseconds. */
  updatedAt: number
}

/**
 * Optional IndexStore operations. A capability set to `true` requires the
 * matching method; callers branch on the capability, not on the interface type.
 */
export interface IndexStoreCapabilities {
  /** The store supports {@link IndexStore.readRange}. */
  readRange?: boolean
  /** The store supports {@link IndexStore.append}. */
  append?: boolean
  /** The store supports in-place mutation without rewriting the whole value. */
  mutable?: boolean
}

/**
 * Storage injected by the caller. Only these methods are exposed; content
 * addressing and deduplication stay inside the host.
 */
export interface IndexStore {
  /** Reads a value, or `null` when the key does not exist. */
  read(key: string): Promise<Uint8Array | null>
  /** Atomically replaces the value stored at `key`. */
  write(key: string, bytes: Uint8Array): Promise<void>
  /** Deletes a key. Missing keys are ignored by the implementation. */
  delete(key: string): Promise<void>
  /** Lists entries whose keys start with `prefix`. */
  list(prefix: string): Promise<IndexEntry[]>
  /** Optional capabilities; omitted means only the four base methods exist. */
  readonly capabilities?: IndexStoreCapabilities
  /** Reads a byte range. Required when `capabilities.readRange` is true. */
  readRange?(key: string, offset: number, length: number): Promise<Uint8Array>
  /**
   * Appends bytes and returns the new size and content hash. Required when
   * `capabilities.append` is true.
   */
  append?(
    key: string,
    bytes: Uint8Array
  ): Promise<{
    /** Store key the bytes were appended to. */
    key: string
    /** Total size after the append. */
    bytes: number
    /** Opaque content hash returned by the store. */
    hash: string
  }>
}
