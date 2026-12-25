import {
  computeConfigHash,
  normalizeFtsConfig,
  type FtsConfig,
  type FtsDocument,
  type FtsEngine,
  type FtsHit,
  type FtsStats,
  type IndexDescriptor,
  type SearchRequest,
  type SearchResponse,
  type Tokenizer
} from '@sunsy30-repo/bmfts'
import MiniSearch from 'minisearch'
import {
  decodeEnvelope,
  decodeSnapshot,
  encodeEnvelope,
  encodeSnapshot,
  ENVELOPE_FORMAT,
  ENVELOPE_SCHEMA_VERSION
} from './envelope.js'
import {ftsError} from './errors.js'
import {
  decodePayload,
  encodePayload,
  normalizePayloadOptions,
  PAYLOAD_FORMAT_VERSION_JSON,
  type BmftsMinisearchPayloadOptions
} from './payload.js'
import {resolveTokenizer} from './tokenizers.js'

/* eslint-disable @typescript-eslint/require-await -- FtsEngine methods are asynchronous by contract while MiniSearch is synchronous; this adapter returns already-settled promises. */

/** Registered engine id recorded in {@link IndexDescriptor.engine}. */
export const ENGINE_ID = 'bmfts.minisearch'

/** Engine implementation version; it must match the published package version. */
export const ENGINE_VERSION = '0.6.1'

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100

/** Maximum accepted query length, in UTF-16 code units. */
export const MAX_QUERY_LENGTH = 1024

/** Log sink for MiniSearch diagnostics; defaults to discarding messages. */
export type EngineLogger = (level: 'debug' | 'info' | 'warn' | 'error', message: string, code?: string) => void

/** Inputs required to create an index. */
export interface CreateIndexOptions extends BmftsMinisearchPayloadOptions {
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

function sameStrings(left: readonly unknown[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

const NON_WORD_RUN = /[^\p{L}\p{N}]+/u

/**
 * Splits a query that produced no indexed terms into letter/digit runs. The
 * built-in CJK tokenizer reaches this path only for single-character Han runs,
 * which are deliberately not indexed.
 */
function fallbackRuns(query: string): string[] {
  return query
    .normalize('NFKC')
    .split(NON_WORD_RUN)
    .filter(run => run.length > 0)
}

function countOccurrences(text: string, term: string): number {
  let count = 0
  let index = text.indexOf(term)
  while (index !== -1) {
    count += 1
    index = text.indexOf(term, index + term.length)
  }
  return count
}

function matchesFilter(document: Record<string, unknown>, filter: Record<string, unknown>): boolean {
  return Object.entries(filter).every(([field, value]) => document[field] === value)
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
 * `serialize()` writes a complete `bmfts/1` Protobuf envelope and `open()`
 * validates one against the descriptor and this engine's configuration.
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
 * @param options - Optional tokenizer override, logger and BMPC payload
 * encoding options. Built-in tokenizers cover `cjk-bigram-v1` and
 * `unicode-v1`; payload options default to `json-deflate` at level 6 with a
 * 4 KiB threshold.
 * @returns An engine whose descriptor records the config fingerprint.
 * @throws FtsError with code `invalid_config` when the configuration or
 * tokenizer is invalid, no built-in tokenizer matches, or their ids do not
 * match.
 */
export function createIndex(config: FtsConfig, options?: CreateIndexOptions): BmftsIndex {
  const normalized = normalizeFtsConfig(config)
  const payloadOptions = normalizePayloadOptions(options ?? {})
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

  const miniOptions = () => ({
    idField: normalized.idField,
    fields: [...normalized.fields],
    storeFields: [...normalized.storeFields],
    tokenize: (text: string, field?: string) => tokenizer.tokenize(text, field),
    processTerm: (term: string) => (tokenizer.processTerm === undefined ? term : tokenizer.processTerm(term)),
    logger: options?.logger ?? (() => {})
  })
  let mini = new MiniSearch<FtsDocument>(miniOptions())

  const descriptor: IndexDescriptor = Object.freeze({
    format: ENVELOPE_FORMAT,
    schemaVersion: ENVELOPE_SCHEMA_VERSION,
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

  // MiniSearch keeps only `storeFields`, so the adapter retains a shallow
  // snapshot of every document to serve the single-character fallback. The
  // snapshot shares string values with the caller's documents instead of
  // copying text.
  const searchableDocuments = new Map<string, Record<string, unknown>>()

  const tokenizeQuery = (text: string): string[] => {
    const terms: string[] = []
    for (const term of tokenizer.tokenize(text)) {
      const processed = tokenizer.processTerm === undefined ? term : tokenizer.processTerm(term)
      if (processed !== null) terms.push(processed)
    }
    return terms
  }

  let cachedSnapshot: {payload: Uint8Array; documents: number; terms: number} | undefined
  let cachedEnvelope: Uint8Array | undefined
  const invalidateEnvelope = (): void => {
    cachedSnapshot = undefined
    cachedEnvelope = undefined
  }
  const snapshot = (): {payload: Uint8Array; documents: number; terms: number} => {
    if (cachedSnapshot !== undefined) return cachedSnapshot
    const json = mini.toJSON()
    const raw = encodeSnapshot(JSON.stringify(json))
    cachedSnapshot = {
      payload: encodePayload(raw, {
        formatVersion: PAYLOAD_FORMAT_VERSION_JSON,
        compress: payloadOptions.codec === 'json-deflate',
        compressionLevel: payloadOptions.compressionLevel,
        compressionThresholdBytes: payloadOptions.thresholdBytes
      }),
      documents: mini.documentCount,
      terms: json.index.length
    }
    return cachedSnapshot
  }
  const envelopeBytes = (): Uint8Array => {
    if (cachedEnvelope !== undefined) return cachedEnvelope
    const current = snapshot()
    cachedEnvelope = encodeEnvelope(
      {
        engineId: ENGINE_ID,
        engineVersion: ENGINE_VERSION,
        configHash: descriptor.configHash,
        tokenizerId: descriptor.tokenizerId,
        documents: current.documents,
        terms: current.terms
      },
      current.payload
    )
    return cachedEnvelope
  }

  const countInFields = (
    document: Record<string, unknown>,
    term: string,
    boost: Record<string, number> | undefined
  ): number => {
    let occurrences = 0
    for (const field of normalized.fields) {
      const value = document[field]
      if (typeof value !== 'string') continue
      occurrences += countOccurrences(value, term) * (boost?.[field] ?? 1)
    }
    return occurrences
  }

  const scanDocument = (
    document: Record<string, unknown>,
    runs: readonly string[],
    boost: Record<string, number> | undefined,
    operator: 'OR' | 'AND'
  ): {score: number; terms: string[]} | undefined => {
    let score = 0
    const terms: string[] = []
    for (const run of runs) {
      const occurrences = countInFields(document, run, boost)
      if (occurrences === 0) continue
      score += occurrences
      terms.push(run)
    }
    if (terms.length === 0) return undefined
    if (operator === 'AND' && terms.length < runs.length) return undefined
    return {score, terms}
  }

  const scanFallback = (
    query: string,
    operator: 'OR' | 'AND',
    boost: Record<string, number> | undefined,
    filter: Record<string, unknown> | undefined
  ): FtsHit[] => {
    const runs = [...new Set(fallbackRuns(query))]
    const matches: FtsHit[] = []
    for (const [docId, document] of searchableDocuments) {
      if (filter !== undefined && !matchesFilter(document, filter)) continue
      const match = scanDocument(document, runs, boost, operator)
      if (match !== undefined) matches.push({docId, ...match})
    }
    return matches.sort((left, right) => right.score - left.score || compareIds(left.docId, right.docId))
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
      invalidateEnvelope()
      for (const document of sortedDocuments) {
        const record = document as unknown as Record<string, unknown>
        searchableDocuments.set(record[normalized.idField] as string, {...record})
      }
    },

    async remove(ids: string[]): Promise<void> {
      assertOpen()
      if (!Array.isArray(ids)) throw ftsError('invalid_config', 'ids must be an array')
      const validated = ids.map((id, index) => expectString(id, `ids[${index}]`))
      // Contract: ids that are not in the index are ignored, while MiniSearch
      // throws for them on discard.
      for (const id of validated) {
        if (mini.has(id)) mini.discard(id)
        searchableDocuments.delete(id)
      }
      invalidateEnvelope()
    },

    async search(request: SearchRequest): Promise<SearchResponse> {
      assertOpen()
      const input = expectRecord(request, 'search request')
      const query = expectString(input.query, 'search.query')
      if (query.trim().length === 0) throw ftsError('invalid_config', 'search.query must not be empty')
      if (query.length > MAX_QUERY_LENGTH) {
        throw ftsError('invalid_config', `search.query must not exceed ${MAX_QUERY_LENGTH} UTF-16 code units`)
      }
      const limit = normalizeLimit(input.limit as number | undefined)
      const offset = normalizeOffset(input.offset as number | undefined)
      const operator = input.operator ?? 'OR'
      if (operator !== 'OR' && operator !== 'AND') {
        throw ftsError('invalid_config', "search.operator must be 'OR' or 'AND'")
      }
      const boost = normalizeBoost(input.boost)
      const filter = normalizeFilter(input.filter)
      const queryTerms = tokenizeQuery(query)
      const matches: FtsHit[] =
        queryTerms.length > 0
          ? mini
              .search(query, {
                combineWith: operator,
                prefix: false,
                fuzzy: false,
                ...(boost === undefined ? {} : {boost}),
                ...(filter === undefined
                  ? {}
                  : {filter: result => Object.entries(filter).every(([field, value]) => result[field] === value)})
              })
              .map(result => ({
                docId: String(result.id),
                score: result.score,
                terms: [...new Set(result.terms)]
              }))
          : scanFallback(query, operator, boost, filter)
      const total = matches.length
      const page = matches.slice(offset, offset + limit)
      return {hits: page, total, truncated: offset + page.length < total}
    },

    async serialize(): Promise<Uint8Array> {
      assertOpen()
      return new Uint8Array(envelopeBytes())
    },

    async open(descriptor: IndexDescriptor, payload: Uint8Array): Promise<void> {
      assertOpen()
      if (mini.documentCount > 0 || searchableDocuments.size > 0) {
        throw ftsError('invalid_config', 'open requires an empty index')
      }
      if (!(payload instanceof Uint8Array)) {
        throw ftsError('parse_error', 'index envelope payload must be a Uint8Array')
      }
      let envelope
      try {
        envelope = decodeEnvelope(payload)
      } catch {
        throw ftsError('parse_error', 'index envelope could not be decoded')
      }
      const target = expectRecord(descriptor, 'index descriptor')
      if (envelope.format !== ENVELOPE_FORMAT || envelope.schemaVersion !== ENVELOPE_SCHEMA_VERSION) {
        throw ftsError(
          'unsupported_format',
          `unsupported index envelope ${envelope.format || '(missing format)'}/${envelope.schemaVersion}`
        )
      }
      // The envelope format and schema version carry compatibility; the engine
      // version only records which release wrote the bytes, so a newer reader
      // accepts an index written by an older engine of the same family. The
      // descriptor and envelope must still agree on the writer identity.
      const envelopeEngine = envelope.engine
      if (envelopeEngine === undefined || envelopeEngine.id !== ENGINE_ID) {
        throw ftsError(
          'unsupported_format',
          `unsupported engine ${envelopeEngine?.id ?? '(missing)'}@${envelopeEngine?.version ?? '(missing)'}`
        )
      }
      const descriptorEngine = target.engine as {id?: unknown; version?: unknown} | null
      if (
        typeof target.format !== 'string' ||
        typeof target.schemaVersion !== 'number' ||
        typeof target.configHash !== 'string' ||
        typeof target.tokenizerId !== 'string' ||
        descriptorEngine === null ||
        typeof descriptorEngine !== 'object' ||
        typeof descriptorEngine.id !== 'string' ||
        typeof descriptorEngine.version !== 'string' ||
        !Array.isArray(target.fields) ||
        !Array.isArray(target.storeFields)
      ) {
        throw ftsError('invalid_config', 'index descriptor is malformed')
      }
      if (
        target.format !== envelope.format ||
        target.schemaVersion !== envelope.schemaVersion ||
        descriptorEngine.id !== envelopeEngine.id ||
        descriptorEngine.version !== envelopeEngine.version
      ) {
        throw ftsError('config_mismatch', 'index descriptor header does not match the envelope')
      }
      const expectedHash = computeConfigHash(normalized)
      if (target.configHash !== envelope.configHash || target.configHash !== expectedHash) {
        throw ftsError('config_mismatch', 'index config hash does not match this engine configuration')
      }
      if (target.tokenizerId !== envelope.tokenizerId || target.tokenizerId !== normalized.tokenizerId) {
        throw ftsError('config_mismatch', 'index tokenizer id does not match this engine configuration')
      }
      if (!sameStrings(target.fields, normalized.fields) || !sameStrings(target.storeFields, normalized.storeFields)) {
        throw ftsError('invalid_config', 'index fields or storeFields do not match this engine configuration')
      }
      const stats = envelope.stats
      if (stats === undefined) throw ftsError('parse_error', 'index envelope is missing stats')
      if (Number(stats.bytes) !== payload.byteLength) {
        throw ftsError('parse_error', 'index stats bytes do not match the envelope size')
      }
      const decoded = decodePayload(envelope.payload, {
        allowedFormatVersions: [PAYLOAD_FORMAT_VERSION_JSON],
        acceptLegacyJson: true
      })
      let loaded: MiniSearch<FtsDocument>
      try {
        loaded = MiniSearch.loadJSON<FtsDocument>(decodeSnapshot(decoded.raw), miniOptions())
      } catch {
        throw ftsError('parse_error', 'index payload is not a valid MiniSearch snapshot')
      }
      if (BigInt(loaded.documentCount) !== stats.documents || BigInt(loaded.toJSON().index.length) !== stats.terms) {
        throw ftsError('parse_error', 'index stats do not match the loaded payload')
      }
      mini = loaded
      searchableDocuments.clear()
      invalidateEnvelope()
    },

    async stats(): Promise<FtsStats> {
      assertOpen()
      const current = snapshot()
      return {documents: current.documents, terms: current.terms, bytes: envelopeBytes().length}
    },

    async close(): Promise<void> {
      if (closed) return
      mini.removeAll()
      searchableDocuments.clear()
      invalidateEnvelope()
      closed = true
    }
  }

  return engine
}
