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
import type {IndexEnvelope} from '@sunsy30-repo/bmfts/envelope'
import FrozenMiniSearch from '@yoch/frozenminisearch/browser'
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
  payloadBodyKind,
  PAYLOAD_FORMAT_VERSION_FROZEN,
  PAYLOAD_FORMAT_VERSION_JSON,
  type BmftsMinisearchPayloadOptions,
  type PayloadCodec
} from './payload.js'
import {compareIds} from './sort.js'
import {resolveTokenizer} from './tokenizers.js'

/* eslint-disable @typescript-eslint/require-await -- FtsEngine methods are asynchronous by contract while MiniSearch is synchronous; this adapter returns already-settled promises. */

/** Build-time and JSON/fallback engine id recorded in {@link IndexDescriptor.engine}. */
export const ENGINE_ID = 'bmfts.minisearch'

/** Frozen snapshot engine id written by Frozen payload codecs. */
export const FROZEN_ENGINE_ID = 'bmfts.frozen'

/** Engine implementation and snapshot schema version; it must match the published package version. */
export const ENGINE_VERSION = '0.7.0'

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

function sameStrings(left: readonly unknown[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function isFrozenCodec(codec: PayloadCodec): boolean {
  return codec === 'frozen' || codec === 'frozen-deflate'
}

function mapFrozenLoadError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error)
  if (/unsupported frozen snapshot version|MSv5 unsupported format revision/i.test(message)) {
    return ftsError('unsupported_format', 'unsupported frozen snapshot version')
  }
  return ftsError('parse_error', 'index payload is not a valid Frozen snapshot')
}

interface EngineSearchOptions {
  combineWith: 'OR' | 'AND'
  prefix: boolean
  fuzzy: boolean
  boost?: Record<string, number>
  filter?: (result: Record<string, unknown>) => boolean
}

function parseSearchOperator(value: unknown): 'OR' | 'AND' {
  const operator = value ?? 'OR'
  if (operator !== 'OR' && operator !== 'AND') {
    throw ftsError('invalid_config', "search.operator must be 'OR' or 'AND'")
  }
  return operator
}

function buildSearchOptions(
  combineWith: 'OR' | 'AND',
  boost: Record<string, number> | undefined,
  filter: Record<string, unknown> | undefined
): EngineSearchOptions {
  const options: EngineSearchOptions = {combineWith, prefix: false, fuzzy: false}
  if (boost !== undefined) options.boost = boost
  if (filter !== undefined) options.filter = result => matchesFilter(result, filter)
  return options
}

function mapSearchHits(results: readonly {id: unknown; score: number; terms: string[]}[]): FtsHit[] {
  return results.map(result => ({
    docId: String(result.id),
    score: result.score,
    terms: [...new Set(result.terms)]
  }))
}

interface ParsedDescriptor {
  format: string
  schemaVersion: number
  configHash: string
  tokenizerId: string
  engine: {id: string; version: string}
  fields: unknown[]
  storeFields: unknown[]
}

function parseDescriptorEngine(value: unknown): {id: string; version: string} {
  if (typeof value !== 'object' || value === null) {
    throw ftsError('invalid_config', 'index descriptor is malformed')
  }
  const engine = value as Record<string, unknown>
  if (typeof engine.id !== 'string' || typeof engine.version !== 'string') {
    throw ftsError('invalid_config', 'index descriptor is malformed')
  }
  return {id: engine.id, version: engine.version}
}

function parseDescriptorShape(target: Record<string, unknown>): ParsedDescriptor {
  if (
    typeof target.format !== 'string' ||
    typeof target.schemaVersion !== 'number' ||
    typeof target.configHash !== 'string' ||
    typeof target.tokenizerId !== 'string' ||
    !Array.isArray(target.fields) ||
    !Array.isArray(target.storeFields)
  ) {
    throw ftsError('invalid_config', 'index descriptor is malformed')
  }
  return {
    format: target.format,
    schemaVersion: target.schemaVersion,
    configHash: target.configHash,
    tokenizerId: target.tokenizerId,
    engine: parseDescriptorEngine(target.engine),
    fields: target.fields,
    storeFields: target.storeFields
  }
}

function validateDescriptorHeader(
  parsed: ParsedDescriptor,
  envelope: IndexEnvelope,
  envelopeEngine: {id: string; version: string}
): void {
  if (
    parsed.format !== envelope.format ||
    parsed.schemaVersion !== envelope.schemaVersion ||
    parsed.engine.id !== envelopeEngine.id ||
    parsed.engine.version !== envelopeEngine.version
  ) {
    throw ftsError('config_mismatch', 'index descriptor header does not match the envelope')
  }
}

function validateDescriptorConfig(
  parsed: ParsedDescriptor,
  envelope: IndexEnvelope,
  normalized: ReturnType<typeof normalizeFtsConfig>
): void {
  const expectedHash = computeConfigHash(normalized)
  if (parsed.configHash !== envelope.configHash || parsed.configHash !== expectedHash) {
    throw ftsError('config_mismatch', 'index config hash does not match this engine configuration')
  }
  if (parsed.tokenizerId !== envelope.tokenizerId || parsed.tokenizerId !== normalized.tokenizerId) {
    throw ftsError('config_mismatch', 'index tokenizer id does not match this engine configuration')
  }
  if (!sameStrings(parsed.fields, normalized.fields) || !sameStrings(parsed.storeFields, normalized.storeFields)) {
    throw ftsError('invalid_config', 'index fields or storeFields do not match this engine configuration')
  }
}

function decodeOpenEnvelope(payload: unknown): {
  envelope: IndexEnvelope
  engine: {id: string; version: string}
} {
  if (!(payload instanceof Uint8Array)) {
    throw ftsError('parse_error', 'index envelope payload must be a Uint8Array')
  }
  let envelope: IndexEnvelope
  try {
    envelope = decodeEnvelope(payload)
  } catch {
    throw ftsError('parse_error', 'index envelope could not be decoded')
  }
  if (envelope.format !== ENVELOPE_FORMAT || envelope.schemaVersion !== ENVELOPE_SCHEMA_VERSION) {
    throw ftsError(
      'unsupported_format',
      `unsupported index envelope ${envelope.format || '(missing format)'}/${envelope.schemaVersion}`
    )
  }
  const engine = envelope.engine
  if (engine === undefined || (engine.id !== ENGINE_ID && engine.id !== FROZEN_ENGINE_ID)) {
    throw ftsError(
      'unsupported_format',
      `unsupported engine ${engine?.id ?? '(missing)'}@${engine?.version ?? '(missing)'}`
    )
  }
  return {envelope, engine}
}

function assertEngineBodyMatch(engineId: string, payload: Uint8Array): void {
  const kind = payloadBodyKind(payload)
  if (kind === undefined) return
  const expected = engineId === FROZEN_ENGINE_ID ? 'frozen' : 'json'
  if (kind !== expected) {
    throw ftsError('unsupported_format', `engine ${engineId} cannot read a ${kind} payload`)
  }
}

function validateEnvelopeStats(envelope: IndexEnvelope, payloadLength: number): {documents: bigint; terms: bigint} {
  const stats = envelope.stats
  if (stats === undefined) throw ftsError('parse_error', 'index envelope is missing stats')
  if (Number(stats.bytes) !== payloadLength) {
    throw ftsError('parse_error', 'index stats bytes do not match the envelope size')
  }
  return {documents: stats.documents, terms: stats.terms}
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
 * `unicode-v1`; payload options default to `frozen-deflate` at level 6 with
 * a 4 KiB threshold.
 * @returns An engine whose descriptor records the config fingerprint.
 * @throws FtsError with code `invalid_config` when the configuration or
 * tokenizer is invalid, no built-in tokenizer matches, or their ids do not
 * match.
 */
export function createIndex(config: FtsConfig, options?: CreateIndexOptions): BmftsIndex {
  const normalized = normalizeFtsConfig(config)
  const payloadOptions = normalizePayloadOptions(options ?? {})
  const frozenPayload = isFrozenCodec(payloadOptions.codec)
  const writerEngineId = frozenPayload ? FROZEN_ENGINE_ID : ENGINE_ID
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

  const processTerm = (term: string): string | null =>
    tokenizer.processTerm === undefined ? term : tokenizer.processTerm(term)
  const miniOptions = () => ({
    idField: normalized.idField,
    fields: [...normalized.fields],
    storeFields: [...normalized.storeFields],
    tokenize: (text: string, field?: string) => tokenizer.tokenize(text, field),
    processTerm,
    logger: options?.logger ?? (() => {})
  })
  const frozenOptions = () => ({
    idField: normalized.idField,
    fields: [...normalized.fields],
    storeFields: [...normalized.storeFields],
    tokenize: (text: string, field?: string) => tokenizer.tokenize(text, field),
    processTerm
  })
  let mini: MiniSearch<FtsDocument> | undefined = new MiniSearch<FtsDocument>(miniOptions())
  let frozenIndex: FrozenMiniSearch<FtsDocument> | undefined
  let opening = false
  let opened = false
  let openedPayload: Uint8Array | undefined
  let openedStats: {documents: number; terms: number} | undefined
  let openedEngine: {id: string; version: string} | undefined

  const descriptor: IndexDescriptor = Object.freeze({
    format: ENVELOPE_FORMAT,
    schemaVersion: ENVELOPE_SCHEMA_VERSION,
    engine: Object.freeze({id: writerEngineId, version: ENGINE_VERSION}),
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
  const assertNotOpening = (): void => {
    if (opening) throw ftsError('invalid_config', 'index is opening')
  }
  const assertWritable = (): void => {
    assertOpen()
    assertNotOpening()
    if (opened) {
      throw ftsError('invalid_config', 'index is read-only after open(); rebuild and reopen the index to update it')
    }
  }

  // MiniSearch keeps only `storeFields`, so the adapter retains a shallow
  // snapshot of every document for freeze-time serialization and the
  // single-character fallback. The snapshot shares string values with the
  // caller's documents instead of copying text. `open()` clears it, so a
  // loaded Frozen snapshot serves queries without a copy of the source text.
  const searchableDocuments = new Map<string, FtsDocument>()

  const tokenizeQuery = (text: string): string[] => {
    const terms: string[] = []
    for (const term of tokenizer.tokenize(text)) {
      const processed = tokenizer.processTerm === undefined ? term : tokenizer.processTerm(term)
      if (processed !== null) terms.push(processed)
    }
    return terms
  }

  let cachedEnvelope: {bytes: Uint8Array; documents: number; terms: number} | undefined
  const invalidateEnvelope = (): void => {
    cachedEnvelope = undefined
  }
  const envelopeMetadata = (
    documents: number,
    terms: number,
    engineId = writerEngineId,
    engineVersion = ENGINE_VERSION
  ) => ({
    engineId,
    engineVersion,
    configHash: descriptor.configHash,
    tokenizerId: descriptor.tokenizerId,
    documents,
    terms
  })
  const buildFrozenSnapshot = async (): Promise<{payload: Uint8Array; documents: number; terms: number}> => {
    // Frozen assigns doc ids in insertion order, so sorting here is what makes
    // serialize() bytes independent of add() batching and document order.
    const sorted = [...searchableDocuments.entries()].sort(([left], [right]) => compareIds(left, right))
    const frozen = FrozenMiniSearch.fromDocuments(
      sorted.map(([, document]) => document),
      frozenOptions()
    )
    const raw = await frozen.saveBinaryAsync({compression: 'raw'})
    return {
      payload: encodePayload(raw, {
        formatVersion: PAYLOAD_FORMAT_VERSION_FROZEN,
        compress: payloadOptions.codec === 'frozen-deflate',
        compressionLevel: payloadOptions.compressionLevel,
        compressionThresholdBytes: payloadOptions.thresholdBytes
      }),
      documents: frozen.documentCount,
      terms: frozen.termCount
    }
  }
  const buildJsonSnapshot = (): {payload: Uint8Array; documents: number; terms: number} => {
    if (mini === undefined) throw ftsError('invalid_config', 'index is closed')
    const json = mini.toJSON()
    const raw = encodeSnapshot(JSON.stringify(json))
    return {
      payload: encodePayload(raw, {
        formatVersion: PAYLOAD_FORMAT_VERSION_JSON,
        compress: payloadOptions.codec === 'json-deflate',
        compressionLevel: payloadOptions.compressionLevel,
        compressionThresholdBytes: payloadOptions.thresholdBytes
      }),
      documents: mini.documentCount,
      terms: json.index.length
    }
  }
  const envelopeData = async (): Promise<{bytes: Uint8Array; documents: number; terms: number}> => {
    if (cachedEnvelope !== undefined) return cachedEnvelope
    if (opened) {
      if (openedPayload === undefined || openedStats === undefined || openedEngine === undefined) {
        throw ftsError('invalid_config', 'index is closed')
      }
      // The read-only snapshot did not change, so re-wrap the opened payload
      // bytes instead of re-freezing or retaining the source documents.
      const bytes = encodeEnvelope(
        envelopeMetadata(openedStats.documents, openedStats.terms, openedEngine.id, openedEngine.version),
        openedPayload
      )
      cachedEnvelope = {bytes, documents: openedStats.documents, terms: openedStats.terms}
      return cachedEnvelope
    }
    const current = frozenPayload ? await buildFrozenSnapshot() : buildJsonSnapshot()
    const bytes = encodeEnvelope(envelopeMetadata(current.documents, current.terms), current.payload)
    cachedEnvelope = {bytes, documents: current.documents, terms: current.terms}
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

  const searchIndexed = (
    query: string,
    operator: 'OR' | 'AND',
    boost: Record<string, number> | undefined,
    filter: Record<string, unknown> | undefined
  ): FtsHit[] => {
    const options = buildSearchOptions(operator, boost, filter)
    if (frozenIndex !== undefined) return mapSearchHits(frozenIndex.search(query, options))
    if (mini !== undefined) return mapSearchHits(mini.search(query, options))
    throw ftsError('invalid_config', 'index is closed')
  }

  const loadOpenedPayload = async (
    payload: Uint8Array,
    expected: {documents: bigint; terms: bigint},
    engineId: string
  ): Promise<
    | {frozen: FrozenMiniSearch<FtsDocument>; mini: undefined; documents: number; terms: number}
    | {frozen: undefined; mini: MiniSearch<FtsDocument>; documents: number; terms: number}
  > => {
    const decoded = decodePayload(payload, {
      allowedFormatVersions: [PAYLOAD_FORMAT_VERSION_JSON, PAYLOAD_FORMAT_VERSION_FROZEN],
      acceptLegacyJson: true
    })
    const frozenBody = decoded.formatVersion === PAYLOAD_FORMAT_VERSION_FROZEN
    if ((engineId === FROZEN_ENGINE_ID) !== frozenBody) {
      throw ftsError('unsupported_format', `engine ${engineId} cannot read this payload body`)
    }
    if (frozenBody) {
      let loaded: FrozenMiniSearch<FtsDocument>
      try {
        loaded = await FrozenMiniSearch.loadBinaryAsync<FtsDocument>(decoded.raw, frozenOptions())
      } catch (error) {
        throw mapFrozenLoadError(error)
      }
      if (BigInt(loaded.documentCount) !== expected.documents || BigInt(loaded.termCount) !== expected.terms) {
        throw ftsError('parse_error', 'index stats do not match the loaded payload')
      }
      return {frozen: loaded, mini: undefined, documents: loaded.documentCount, terms: loaded.termCount}
    }
    let loaded: MiniSearch<FtsDocument>
    try {
      loaded = MiniSearch.loadJSON<FtsDocument>(decodeSnapshot(decoded.raw), miniOptions())
    } catch {
      throw ftsError('parse_error', 'index payload is not a valid MiniSearch snapshot')
    }
    const loadedTerms = loaded.toJSON().index.length
    if (BigInt(loaded.documentCount) !== expected.documents || BigInt(loadedTerms) !== expected.terms) {
      throw ftsError('parse_error', 'index stats do not match the loaded payload')
    }
    return {frozen: undefined, mini: loaded, documents: loaded.documentCount, terms: loadedTerms}
  }

  const engine: BmftsIndex = {
    id: writerEngineId,
    version: ENGINE_VERSION,
    descriptor,

    async add(documents: FtsDocument[]): Promise<void> {
      assertWritable()
      const builder = mini
      if (builder === undefined) throw ftsError('invalid_config', 'index is closed')
      if (!Array.isArray(documents)) throw ftsError('invalid_document', 'documents must be an array')
      const ids = new Set<string>()
      const validated = documents.map((document, index) => {
        const record = document as unknown
        const value = expectRecord(record, `documents[${index}]`)
        const id = expectDocumentId(value, normalized.idField, `documents[${index}]`)
        if (ids.has(id)) throw ftsError('duplicate_id', `duplicate document id in batch: ${id}`, {id})
        if (builder.has(id)) {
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
      builder.addAll(sortedDocuments)
      invalidateEnvelope()
      for (const document of sortedDocuments) {
        const id = document[normalized.idField] as string
        searchableDocuments.set(id, {...document})
      }
    },

    async remove(ids: string[]): Promise<void> {
      assertWritable()
      const builder = mini
      if (builder === undefined) throw ftsError('invalid_config', 'index is closed')
      if (!Array.isArray(ids)) throw ftsError('invalid_config', 'ids must be an array')
      const validated = ids.map((id, index) => expectString(id, `ids[${index}]`))
      // Contract: ids that are not in the index are ignored, while MiniSearch
      // throws for them on discard.
      for (const id of validated) {
        if (builder.has(id)) builder.discard(id)
        searchableDocuments.delete(id)
      }
      invalidateEnvelope()
    },

    async search(request: SearchRequest): Promise<SearchResponse> {
      assertOpen()
      assertNotOpening()
      const input = expectRecord(request, 'search request')
      const query = expectString(input.query, 'search.query')
      if (query.trim().length === 0) throw ftsError('invalid_config', 'search.query must not be empty')
      if (query.length > MAX_QUERY_LENGTH) {
        throw ftsError('invalid_config', `search.query must not exceed ${MAX_QUERY_LENGTH} UTF-16 code units`)
      }
      const limit = normalizeLimit(input.limit as number | undefined)
      const offset = normalizeOffset(input.offset as number | undefined)
      const operator = parseSearchOperator(input.operator)
      const boost = normalizeBoost(input.boost)
      const filter = normalizeFilter(input.filter)
      const queryTerms = tokenizeQuery(query)
      const matches =
        queryTerms.length === 0
          ? scanFallback(query, operator, boost, filter)
          : searchIndexed(query, operator, boost, filter)
      const total = matches.length
      const page = matches.slice(offset, offset + limit)
      return {hits: page, total, truncated: offset + page.length < total}
    },

    async serialize(): Promise<Uint8Array> {
      assertOpen()
      assertNotOpening()
      const current = await envelopeData()
      return new Uint8Array(current.bytes)
    },

    async open(descriptor: IndexDescriptor, payload: Uint8Array): Promise<void> {
      assertOpen()
      if (opening) throw ftsError('invalid_config', 'index is already opening')
      if (opened) throw ftsError('invalid_config', 'index has already been opened')
      if ((mini?.documentCount ?? 0) > 0 || searchableDocuments.size > 0) {
        throw ftsError('invalid_config', 'open requires an empty index')
      }
      opening = true
      try {
        const {envelope, engine: envelopeEngine} = decodeOpenEnvelope(payload)
        // The engine version is part of the snapshot schema axis: the Frozen
        // body is an internal binary format pinned to the exact FrozenMiniSearch
        // release, so readers accept only their own version and require a
        // rebuild for indexes written by another release.
        if (envelopeEngine.version !== ENGINE_VERSION) {
          throw ftsError('unsupported_format', `unsupported engine version ${envelopeEngine.version}`)
        }
        assertEngineBodyMatch(envelopeEngine.id, envelope.payload)
        const target = expectRecord(descriptor, 'index descriptor')
        const parsed = parseDescriptorShape(target)
        validateDescriptorHeader(parsed, envelope, envelopeEngine)
        validateDescriptorConfig(parsed, envelope, normalized)
        const expected = validateEnvelopeStats(envelope, payload.byteLength)
        const loaded = await loadOpenedPayload(envelope.payload, expected, envelopeEngine.id)
        if (closed) throw ftsError('invalid_config', 'index is closed')
        frozenIndex = loaded.frozen
        mini = loaded.mini
        openedStats = {documents: loaded.documents, terms: loaded.terms}
        openedEngine = {id: envelopeEngine.id, version: envelopeEngine.version}
        opened = true
        openedPayload = new Uint8Array(envelope.payload)
        searchableDocuments.clear()
        invalidateEnvelope()
      } finally {
        opening = false
      }
    },

    async stats(): Promise<FtsStats> {
      assertOpen()
      assertNotOpening()
      const current = await envelopeData()
      return {documents: current.documents, terms: current.terms, bytes: current.bytes.length}
    },

    async close(): Promise<void> {
      if (closed) return
      mini?.removeAll()
      mini = undefined
      frozenIndex = undefined
      opened = false
      openedPayload = undefined
      openedStats = undefined
      openedEngine = undefined
      searchableDocuments.clear()
      invalidateEnvelope()
      closed = true
    }
  }

  return engine
}
