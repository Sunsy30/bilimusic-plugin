import {decode, encode} from '@msgpack/msgpack'
import {httpsLocationProblem} from '../sources/location.ts'
import {parseEngineDescriptor} from './descriptor.ts'
import {installTextEncoderEncodeInto} from './environment.ts'
import {bmknowError} from './errors.ts'
import {
  MAX_ENABLED_SOURCES,
  type BlobRef,
  type BmknowPayload,
  type ChunkRef,
  type DocStoreRef,
  type DocumentMeta,
  type SourceMeta
} from './types.ts'

// MessagePack encodes every string over 50 UTF-16 units with `encodeInto`,
// which the embedded host polyfill does not provide.
installTextEncoderEncodeInto()

/** Canonical encoder options: sorted keys and stable omission of undefined. */
const ENCODE_OPTIONS = {sortKeys: true, ignoreUndefined: true, maxDepth: 32} as const

/** Decoder caps applied before any structure is validated. */
const DECODE_OPTIONS = {
  maxStrLength: 100_000,
  maxBinLength: 1_000_000,
  maxArrayLength: 100_000,
  maxMapLength: 64,
  maxExtLength: 0
} as const

const SHA256 = /^[0-9a-f]{64}$/u
const BLOB_KEY = /^[A-Za-z0-9._/-]+$/u

const PAYLOAD_KEYS = ['$schema', 'createdAt', 'sources', 'documents', 'chunks', 'descriptor', 'engineIndex', 'docStore']
const SOURCE_KEYS = ['id', 'title', 'url', 'version', 'hash', 'importedAt', 'enabled']
const DOCUMENT_KEYS = ['id', 'sourceId', 'title', 'path', 'lang', 'hash', 'lineCount', 'byteLength']
const CHUNK_KEYS = ['id', 'sourceId', 'docId', 'byteStart', 'byteEnd', 'lineStart', 'lineEnd', 'hash', 'headingPath']
const BLOB_REF_KEYS = ['key', 'bytes', 'hash']
const DOC_STORE_KEYS = ['store', 'prefix', 'compression']

interface PayloadTables {
  createdAt: number
  sources: SourceMeta[]
  documents: DocumentMeta[]
  chunks: ChunkRef[]
  descriptor: BmknowPayload['descriptor']
  engineIndex: BlobRef
  docStore: DocStoreRef
  schema?: string
}

function expectRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw bmknowError('parse_error', `${field}: must be an object`)
  }
  return value as Record<string, unknown>
}

function expectKeys(record: Record<string, unknown>, allowed: readonly string[], field: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw bmknowError('parse_error', `${field}.${key}: unknown field`)
  }
}

function expectArray(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) throw bmknowError('parse_error', `${field}: must be an array`)
  return value
}

function expectString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw bmknowError('parse_error', `${field}: must be a non-empty string`)
  }
  if (value.length > maxLength) throw bmknowError('parse_error', `${field}: is too long`)
  return value
}

function expectInteger(value: unknown, field: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw bmknowError('parse_error', `${field}: must be an integer`)
  }
  if (value < min || value > max) throw bmknowError('parse_error', `${field}: is out of range`)
  return value
}

function expectBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw bmknowError('parse_error', `${field}: must be a boolean`)
  return value
}

function expectHash(value: unknown, field: string): string {
  if (typeof value !== 'string' || !SHA256.test(value)) {
    throw bmknowError('parse_error', `${field}: must be a lowercase SHA-256 hex digest`)
  }
  return value
}

function expectOptionalString(value: unknown, field: string, maxLength: number): string | undefined {
  return value === undefined ? undefined : expectString(value, field, maxLength)
}

function expectSafeKey(value: unknown, field: string): string {
  const key = expectString(value, field, 1024)
  if (key.startsWith('/') || key.includes('\\') || !BLOB_KEY.test(key) || key.split('/').includes('..')) {
    throw bmknowError('parse_error', `${field}: must be a relative blob key`)
  }
  return key
}

function expectOptionalHttpsUrl(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  const url = expectString(value, field, 2048)
  // Use the same URL-free grammar as source configuration: the plugin backend
  // has no WHATWG `URL`, and a validator/parser mismatch would fail imports
  // only after the text objects were written.
  const problem = httpsLocationProblem(url)
  if (problem === 'scheme' || problem === 'credentials') {
    throw bmknowError('parse_error', `${field}: must be an https URL without credentials`)
  }
  if (problem !== undefined) throw bmknowError('parse_error', `${field}: must be a valid URL`)
  return url
}

function expectHeadingPath(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined
  const items = expectArray(value, field)
  if (items.length > 32) throw bmknowError('parse_error', `${field}: has too many entries`)
  return items.map((item, index) => expectString(item, `${field}[${String(index)}]`, 200))
}

function parseSource(value: unknown, field: string): SourceMeta {
  const record = expectRecord(value, field)
  expectKeys(record, SOURCE_KEYS, field)
  const source: SourceMeta = {
    id: expectString(record.id, `${field}.id`, 64),
    title: expectString(record.title, `${field}.title`, 120),
    version: expectString(record.version, `${field}.version`, 64),
    hash: expectHash(record.hash, `${field}.hash`),
    importedAt: expectInteger(record.importedAt, `${field}.importedAt`, 0),
    enabled: expectBoolean(record.enabled, `${field}.enabled`)
  }
  const url = expectOptionalHttpsUrl(record.url, `${field}.url`)
  if (url !== undefined) source.url = url
  return source
}

function parseDocument(value: unknown, field: string): DocumentMeta {
  const record = expectRecord(value, field)
  expectKeys(record, DOCUMENT_KEYS, field)
  const document: DocumentMeta = {
    id: expectString(record.id, `${field}.id`, 256),
    sourceId: expectString(record.sourceId, `${field}.sourceId`, 64),
    title: expectString(record.title, `${field}.title`, 200),
    hash: expectHash(record.hash, `${field}.hash`),
    lineCount: expectInteger(record.lineCount, `${field}.lineCount`, 0),
    byteLength: expectInteger(record.byteLength, `${field}.byteLength`, 0)
  }
  const path = expectOptionalString(record.path, `${field}.path`, 2048)
  if (path !== undefined) document.path = path
  const lang = expectOptionalString(record.lang, `${field}.lang`, 16)
  if (lang !== undefined) document.lang = lang
  return document
}

function parseChunk(value: unknown, field: string): ChunkRef {
  const record = expectRecord(value, field)
  expectKeys(record, CHUNK_KEYS, field)
  const byteStart = expectInteger(record.byteStart, `${field}.byteStart`, 0)
  const byteEnd = expectInteger(record.byteEnd, `${field}.byteEnd`, 0)
  if (byteEnd < byteStart) throw bmknowError('parse_error', `${field}.byteEnd: must not be before byteStart`)
  const lineStart = expectInteger(record.lineStart, `${field}.lineStart`, 1)
  const lineEnd = expectInteger(record.lineEnd, `${field}.lineEnd`, 1)
  if (lineEnd < lineStart) throw bmknowError('parse_error', `${field}.lineEnd: must not be before lineStart`)
  const chunk: ChunkRef = {
    id: expectString(record.id, `${field}.id`, 320),
    sourceId: expectString(record.sourceId, `${field}.sourceId`, 64),
    docId: expectString(record.docId, `${field}.docId`, 256),
    byteStart,
    byteEnd,
    lineStart,
    lineEnd,
    hash: expectHash(record.hash, `${field}.hash`)
  }
  const headingPath = expectHeadingPath(record.headingPath, `${field}.headingPath`)
  if (headingPath !== undefined) chunk.headingPath = headingPath
  return chunk
}

function parseBlobRef(value: unknown, field: string): BlobRef {
  const record = expectRecord(value, field)
  expectKeys(record, BLOB_REF_KEYS, field)
  return {
    key: expectSafeKey(record.key, `${field}.key`),
    bytes: expectInteger(record.bytes, `${field}.bytes`, 1),
    hash: expectHash(record.hash, `${field}.hash`)
  }
}

function parseDocStore(value: unknown, field: string): DocStoreRef {
  const record = expectRecord(value, field)
  expectKeys(record, DOC_STORE_KEYS, field)
  if (record.store !== 'blob') throw bmknowError('unsupported_format', `${field}.store: only blob is supported`)
  const compression = record.compression
  if (compression !== undefined && compression !== 'none' && compression !== 'gzip') {
    throw bmknowError('parse_error', `${field}.compression: must be none or gzip`)
  }
  const store: DocStoreRef = {store: 'blob', prefix: expectSafeKey(record.prefix, `${field}.prefix`)}
  if (compression !== undefined) store.compression = compression
  return store
}

function parseTables(record: Record<string, unknown>): PayloadTables {
  const sources = expectArray(record.sources, 'payload.sources').map((item, index) =>
    parseSource(item, `payload.sources[${String(index)}]`)
  )
  const documents = expectArray(record.documents, 'payload.documents').map((item, index) =>
    parseDocument(item, `payload.documents[${String(index)}]`)
  )
  const chunks = expectArray(record.chunks, 'payload.chunks').map((item, index) =>
    parseChunk(item, `payload.chunks[${String(index)}]`)
  )
  const tables: PayloadTables = {
    createdAt: expectInteger(record.createdAt, 'payload.createdAt', 0),
    sources,
    documents,
    chunks,
    descriptor: parseEngineDescriptor(record.descriptor),
    engineIndex: parseBlobRef(record.engineIndex, 'payload.engineIndex'),
    docStore: parseDocStore(record.docStore, 'payload.docStore')
  }
  const schema = expectOptionalString(record.$schema, 'payload.$schema', 2048)
  if (schema !== undefined) tables.schema = schema
  return tables
}

function assertUnique(items: readonly {id: string}[], field: string): void {
  const seen = new Set<string>()
  for (const item of items) {
    if (seen.has(item.id)) throw bmknowError('duplicate_id', `${field}: duplicate id`)
    seen.add(item.id)
  }
}

function indexDocuments(sources: readonly SourceMeta[], documents: readonly DocumentMeta[]): Map<string, DocumentMeta> {
  const sourcesById = new Set(sources.map(source => source.id))
  const byId = new Map<string, DocumentMeta>()
  for (const document of documents) {
    if (!sourcesById.has(document.sourceId)) {
      throw bmknowError('parse_error', 'payload.documents: sourceId does not reference a source')
    }
    byId.set(document.id, document)
  }
  return byId
}

function groupChunks(documentsById: Map<string, DocumentMeta>, chunks: readonly ChunkRef[]): Map<string, ChunkRef[]> {
  const byDoc = new Map<string, ChunkRef[]>()
  for (const chunk of chunks) {
    const document = documentsById.get(chunk.docId)
    if (document === undefined) {
      throw bmknowError('parse_error', 'payload.chunks: docId does not reference a document')
    }
    if (chunk.sourceId !== document.sourceId) {
      throw bmknowError('parse_error', 'payload.chunks: sourceId does not match the owning document')
    }
    const list = byDoc.get(chunk.docId) ?? []
    list.push(chunk)
    byDoc.set(chunk.docId, list)
  }
  return byDoc
}

function assertCoverage(document: DocumentMeta, own: readonly ChunkRef[]): void {
  if (own.length === 0) {
    if (document.byteLength !== 0) {
      throw bmknowError('parse_error', 'payload.documents: byteLength is not covered by any chunk')
    }
    return
  }
  let cursor = 0
  for (const chunk of own) {
    if (chunk.byteStart !== cursor) {
      throw bmknowError('parse_error', 'payload.chunks: byte ranges must be contiguous from zero')
    }
    if (chunk.lineEnd > document.lineCount) {
      throw bmknowError('parse_error', 'payload.chunks: lineEnd exceeds document.lineCount')
    }
    cursor = chunk.byteEnd
  }
  if (cursor !== document.byteLength) {
    throw bmknowError('parse_error', 'payload.chunks: byte ranges do not cover document.byteLength')
  }
}

function validateTables(tables: PayloadTables): void {
  assertUnique(tables.sources, 'payload.sources')
  assertUnique(tables.documents, 'payload.documents')
  assertUnique(tables.chunks, 'payload.chunks')
  if (tables.sources.filter(source => source.enabled).length > MAX_ENABLED_SOURCES) {
    throw bmknowError('index_too_large', `payload.sources: at most ${String(MAX_ENABLED_SOURCES)} may be enabled`)
  }
  const documentsById = indexDocuments(tables.sources, tables.documents)
  const chunksByDoc = groupChunks(documentsById, tables.chunks)
  for (const document of tables.documents) {
    const own = (chunksByDoc.get(document.id) ?? []).sort((left, right) => left.byteStart - right.byteStart)
    assertCoverage(document, own)
  }
}

function compareIds(left: {id: string}, right: {id: string}): number {
  if (left.id < right.id) return -1
  if (left.id > right.id) return 1
  return 0
}

/**
 * Validates every table, cross-reference and offset in a decoded payload, and
 * returns a canonical copy: sorted tables, fixed optional-field omission.
 * Re-encoding that copy is byte-stable across runs and platforms.
 *
 * @param value - Decoded MessagePack value (or a payload object).
 * @returns The normalized payload.
 */
export function parseBmknowPayload(value: unknown): BmknowPayload {
  const record = expectRecord(value, 'payload')
  expectKeys(record, PAYLOAD_KEYS, 'payload')
  const tables = parseTables(record)
  validateTables(tables)
  const payload: BmknowPayload = {
    createdAt: tables.createdAt,
    sources: [...tables.sources].sort(compareIds),
    documents: [...tables.documents].sort(compareIds),
    chunks: [...tables.chunks].sort(compareIds),
    descriptor: tables.descriptor,
    engineIndex: tables.engineIndex,
    docStore: tables.docStore
  }
  if (tables.schema !== undefined) payload.$schema = tables.schema
  return payload
}

/**
 * Encodes a payload as canonical MessagePack. The value is validated first, so
 * the bytes never contain unknown fields or unsorted tables.
 *
 * @param payload - Candidate payload.
 * @returns Canonical MessagePack bytes.
 */
export function encodeBmknowPayload(payload: BmknowPayload): Uint8Array {
  return encode(parseBmknowPayload(payload), ENCODE_OPTIONS)
}

/**
 * Decodes MessagePack into a validated payload. Any decoder or shape failure
 * is reported as `parse_error`.
 *
 * @param bytes - MessagePack bytes from a `bmknow/1` envelope.
 * @returns The normalized payload.
 */
export function decodeBmknowPayload(bytes: Uint8Array): BmknowPayload {
  let value: unknown
  try {
    value = decode(bytes, DECODE_OPTIONS)
  } catch {
    throw bmknowError('parse_error', 'payload: not valid MessagePack')
  }
  return parseBmknowPayload(value)
}
