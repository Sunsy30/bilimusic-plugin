import {
  computeConfigHash,
  normalizeFtsConfig,
  type FtsConfig,
  type FtsDocument,
  type FtsEngine,
  type FtsError,
  type FtsErrorCode,
  type FtsHit,
  type FtsStats,
  type IndexDescriptor,
  type SearchRequest,
  type SearchResponse,
  type Tokenizer
} from '@bilimusic/fts'
import MiniSearch from 'minisearch'
import {resolveTokenizer} from './tokenizers.js'

/* eslint-disable @typescript-eslint/require-await -- FtsEngine methods are asynchronous by contract while MiniSearch is synchronous; this adapter returns already-settled promises. */

/** Registered engine id recorded in {@link IndexDescriptor.engine}. */
export const ENGINE_ID = 'bmfts.minisearch'

/** Engine implementation version; it must match the published package version. */
export const ENGINE_VERSION = '0.2.0'

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100

/** Log sink for MiniSearch diagnostics; defaults to discarding messages. */
export type EngineLogger = (level: 'debug' | 'info' | 'warn' | 'error', message: string, code?: string) => void

/** Inputs required to create an index. */
export interface CreateIndexOptions {
  /**
   * Tokenizer used for both indexing and queries. When omitted, the built-in
   * tokenizer registered for {@link FtsConfig.tokenizerId} is used; an id
   * without a built-in tokenizer fails with `invalid_config`. When provided,
   * its id must match `config.tokenizerId` for the same reason.
   */
  readonly tokenizer?: Tokenizer
  /**
   * Optional log sink. The default discards messages, because embedded
   * runtimes may not provide `console`.
   */
  readonly logger?: EngineLogger
}

/**
 * Engine returned by {@link createIndex}. In addition to the contract methods
 * it exposes the descriptor that should be persisted next to the index.
 */
export interface BmftsIndex extends FtsEngine {
  /** Descriptor describing how this index was built. */
  readonly descriptor: IndexDescriptor
}

function ftsError(code: FtsErrorCode, message: string, details?: Record<string, unknown>): FtsError {
  const error = new Error(message) as FtsError
  Object.assign(error, details === undefined ? {code} : {code, details})
  return error
}

function expectRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw ftsError('invalid_config', `${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function expectString(value: unknown, label: string): string {
  if (typeof value !== 'string') throw ftsError('invalid_config', `${label} must be a string`)
  return value
}

function expectFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw ftsError('invalid_config', `${label} must be a finite number`)
  }
  return value
}

function expectSafeInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw ftsError('invalid_config', `${label} must be a safe integer`)
  }
  return value
}

function expectDocumentId(document: Record<string, unknown>, idField: string, label: string): string {
  const id = document[idField]
  if (typeof id !== 'string' || id.length === 0) {
    throw ftsError('invalid_document', `${label}.${idField} must be a non-empty string`)
  }
  return id
}

/** Compares ids by UTF-16 code units, which is stable across platforms. */
function compareIds(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

function utf8Length(code: number): number {
  if (code < 0x80) return 1
  if (code < 0x800) return 2
  if (code < 0x10000) return 3
  return 4
}

function utf8ByteLength(text: string): number {
  let bytes = 0
  for (const character of text) bytes += utf8Length(character.codePointAt(0) ?? 0)
  return bytes
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_LIMIT
  const value = expectSafeInteger(limit, 'search.limit')
  if (value < 1) throw ftsError('invalid_config', 'search.limit must be positive')
  return Math.min(value, MAX_LIMIT)
}

function normalizeOffset(offset: number | undefined): number {
  if (offset === undefined) return 0
  const value = expectSafeInteger(offset, 'search.offset')
  if (value < 0) throw ftsError('invalid_config', 'search.offset must not be negative')
  return value
}

function normalizeBoost(boost: unknown): Record<string, number> | undefined {
  if (boost === undefined) return undefined
  const record = expectRecord(boost, 'search.boost')
  const normalized: Record<string, number> = {}
  for (const [field, value] of Object.entries(record))
    normalized[field] = expectFiniteNumber(value, `search.boost.${field}`)
  return normalized
}

function normalizeFilter(filter: unknown): Record<string, unknown> | undefined {
  if (filter === undefined) return undefined
  return expectRecord(filter, 'search.filter')
}

function validateTokenizer(tokenizer: unknown): Tokenizer {
  const value = expectRecord(tokenizer, 'tokenizer')
  expectString(value.id, 'tokenizer.id')
  if (typeof value.tokenize !== 'function') throw ftsError('invalid_config', 'tokenizer.tokenize must be a function')
  if (value.processTerm !== undefined && typeof value.processTerm !== 'function') {
    throw ftsError('invalid_config', 'tokenizer.processTerm must be a function when present')
  }
  // Return the validated object as-is: spreading would copy only own
  // properties and drop methods that class-based tokenizers keep on their
  // prototype.
  return value as unknown as Tokenizer
}

/**
 * Creates an in-memory index backed by MiniSearch. The configuration is
 * normalized and fingerprinted with {@link computeConfigHash} before the
 * engine is built; fields must not be empty, because MiniSearch needs at least
 * one searchable field.
 *
 * Serialization and loading are not implemented yet: they arrive with the
 * envelope codec (FTS-07). Until then `serialize()` and `open()` reject with
 * `unsupported_format`.
 *
 * @example
 * ```ts
 * const index = createIndex(
 *   {fields: ['title', 'body'], tokenizerId: 'cjk-bigram-v1'},
 *   {tokenizer}
 * )
 * await index.add([{id: 'a', title: 'Music', body: 'podcast'}])
 * const response = await index.search({query: 'music', limit: 10})
 * ```
 *
 * @param config - Configuration that determines the index structure.
 * @param options - Optional tokenizer override and logger. Built-in
 * tokenizers cover `cjk-bigram-v1` and `unicode-v1`.
 * @returns An engine whose descriptor records the config fingerprint.
 * @throws FtsError with code `invalid_config` when the configuration or
 * tokenizer is invalid, no built-in tokenizer matches, or their ids do not
 * match.
 */
export function createIndex(config: FtsConfig, options?: CreateIndexOptions): BmftsIndex {
  const normalized = normalizeFtsConfig(config)
  if (normalized.fields.length === 0) throw ftsError('invalid_config', 'fts config.fields must not be empty')
  const tokenizer =
    options?.tokenizer === undefined ? resolveTokenizer(normalized.tokenizerId) : validateTokenizer(options.tokenizer)
  if (tokenizer === undefined) {
    throw ftsError('invalid_config', `no built-in tokenizer for fts config.tokenizerId ${normalized.tokenizerId}`)
  }
  if (tokenizer.id !== normalized.tokenizerId) {
    throw ftsError(
      'invalid_config',
      `tokenizer.id ${tokenizer.id} does not match fts config.tokenizerId ${normalized.tokenizerId}`
    )
  }

  const mini = new MiniSearch<FtsDocument>({
    idField: normalized.idField,
    fields: [...normalized.fields],
    storeFields: [...normalized.storeFields],
    tokenize: (text, field) => tokenizer.tokenize(text, field),
    processTerm: term => (tokenizer.processTerm === undefined ? term : tokenizer.processTerm(term)),
    logger: options?.logger ?? (() => {})
  })

  const descriptor: IndexDescriptor = Object.freeze({
    format: 'bmfts/1',
    schemaVersion: 1,
    engine: Object.freeze({id: ENGINE_ID, version: ENGINE_VERSION}),
    configHash: computeConfigHash(normalized),
    fields: [...normalized.fields],
    storeFields: [...normalized.storeFields],
    tokenizerId: normalized.tokenizerId,
    createdAt: Date.now()
  })

  let closed = false
  const assertOpen = (): void => {
    if (closed) throw ftsError('invalid_config', 'index is closed')
  }

  const engine: BmftsIndex = {
    id: ENGINE_ID,
    version: ENGINE_VERSION,
    descriptor,

    async add(documents: FtsDocument[]): Promise<void> {
      assertOpen()
      if (!Array.isArray(documents)) throw ftsError('invalid_document', 'documents must be an array')
      const ids = new Set<string>()
      const validated = documents.map((document, index) => {
        const record = document as unknown
        const value = expectRecord(record, `documents[${index}]`)
        const id = expectDocumentId(value, normalized.idField, `documents[${index}]`)
        if (ids.has(id)) throw ftsError('duplicate_id', `duplicate document id in batch: ${id}`, {id})
        if (mini.has(id)) {
          throw ftsError('duplicate_id', `document id already exists: ${id}; remove it before adding again`, {id})
        }
        ids.add(id)
        return document
      })
      // `toSorted` is ES2023 and not guaranteed in embedded runtimes.
      const sortedDocuments = [...validated]
      sortedDocuments.sort((left, right) =>
        compareIds(left[normalized.idField] as string, right[normalized.idField] as string)
      )
      mini.addAll(sortedDocuments)
    },

    async remove(ids: string[]): Promise<void> {
      assertOpen()
      if (!Array.isArray(ids)) throw ftsError('invalid_config', 'ids must be an array')
      const validated = ids.map((id, index) => expectString(id, `ids[${index}]`))
      // Contract: ids that are not in the index are ignored, while MiniSearch
      // throws for them on discard.
      for (const id of validated) if (mini.has(id)) mini.discard(id)
    },

    async search(request: SearchRequest): Promise<SearchResponse> {
      assertOpen()
      const input = expectRecord(request, 'search request')
      const query = expectString(input.query, 'search.query')
      const limit = normalizeLimit(input.limit as number | undefined)
      const offset = normalizeOffset(input.offset as number | undefined)
      const operator = input.operator ?? 'OR'
      if (operator !== 'OR' && operator !== 'AND') {
        throw ftsError('invalid_config', "search.operator must be 'OR' or 'AND'")
      }
      const boost = normalizeBoost(input.boost)
      const filter = normalizeFilter(input.filter)
      const results = mini.search(query, {
        combineWith: operator,
        ...(boost === undefined ? {} : {boost}),
        ...(filter === undefined
          ? {}
          : {filter: result => Object.entries(filter).every(([field, value]) => result[field] === value)})
      })
      const total = results.length
      const page = results.slice(offset, offset + limit)
      const hits: FtsHit[] = page.map(result => ({
        docId: String(result.id),
        score: result.score,
        terms: [...new Set(result.terms)]
      }))
      return {hits, total, truncated: offset + page.length < total}
    },

    async serialize(): Promise<Uint8Array> {
      assertOpen()
      throw ftsError('unsupported_format', 'index envelope encoding is not implemented yet (FTS-07)')
    },

    async open(_descriptor: IndexDescriptor, _payload: Uint8Array): Promise<void> {
      assertOpen()
      throw ftsError('unsupported_format', 'index envelope decoding is not implemented yet (FTS-07)')
    },

    async stats(): Promise<FtsStats> {
      assertOpen()
      const json = mini.toJSON()
      return {
        documents: mini.documentCount,
        terms: json.index.length,
        // Interim payload size; envelope overhead is added with FTS-07.
        bytes: utf8ByteLength(JSON.stringify(json))
      }
    },

    async close(): Promise<void> {
      if (closed) return
      mini.removeAll()
      closed = true
    }
  }

  return engine
}
