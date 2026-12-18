import type {Json, Sdk} from '@bilimusic/plugin-sdk'
import {bmknowError} from '../contracts/errors.ts'
import {MAX_SOURCE_TEXT_CHARS} from '../contracts/types.ts'
import {normalizeDocumentPath, type DocumentInput} from '../index/document.ts'
import {sha256Hex} from '../index/sha256.ts'
import {sdkCodeOf, storageError} from '../index/storage.ts'
import {utf8Decode, utf8Encode} from '../index/utf8.ts'
import {MAX_LOCAL_SOURCE_BYTES} from './local.ts'
import {SOURCE_ID} from './model.ts'

/** Envelope version for stored source documents. */
export const DOCUMENTS_SCHEMA = 1

/** KV key prefix holding one document list per source. */
export const DOCUMENTS_KEY_PREFIX = 'sources/documents/'

/** Blob key prefix holding the raw documents of every source. */
export const SOURCE_DOC_PREFIX = 'bmknow/sources/'

const HASH = /^[0-9a-f]{64}$/u
const BATCH = /^[a-z0-9][a-z0-9._-]{0,31}$/u
const MAX_TITLE = 2048
const MAX_LANG = 16

/** Metadata of one stored source document. */
export interface StoredDocumentMeta {
  /** Path relative to the source; becomes part of the document id. */
  path: string
  /** Optional explicit title. */
  title?: string
  /** Optional BCP 47 language tag. */
  lang?: string
  /** SHA-256 of the stored bytes, lowercase hex. */
  hash: string
  /** Stored byte length. */
  bytes: number
}

/** Persisted document list of one source. */
export interface DocumentsEnvelope {
  schema: typeof DOCUMENTS_SCHEMA
  sourceId: string
  /** Blob directory shared by every document of one save. */
  batch: string
  documents: StoredDocumentMeta[]
}

/** Storage namespaces used by the source document store. */
export interface SourceDocumentsDeps {
  storage: Pick<Sdk['storage'], 'get' | 'commit'>
  blob: Pick<Sdk['blob'], 'get' | 'put' | 'delete' | 'list' | 'stat'>
}

/** Options for saving documents; tests inject a deterministic batch id. */
export interface SaveDocumentsOptions {
  /** Batch id generator; defaults to a time and random based id. */
  batch?: () => string
  /** Clock used by the default batch id; defaults to `Date.now`. */
  now?: () => number
}

let batchSequence = 0

function defaultBatchId(now: () => number): string {
  batchSequence += 1
  const seed = `${String(now())}:${String(batchSequence)}:${String(Math.random())}`
  return `b${now().toString(36)}-${sha256Hex(utf8Encode(seed)).slice(0, 10)}`
}

function expectSourceId(sourceId: string): string {
  if (typeof sourceId !== 'string' || !SOURCE_ID.test(sourceId)) {
    throw bmknowError('invalid_config', 'source documents: invalid source id')
  }
  return sourceId
}

/** KV key of the document list of one source. */
export function documentsKey(sourceId: string): string {
  return `${DOCUMENTS_KEY_PREFIX}${expectSourceId(sourceId)}`
}

/** Blob key of one document inside a batch. */
export function documentBlobKey(sourceId: string, batch: string, index: number): string {
  if (!BATCH.test(batch)) throw bmknowError('invalid_config', 'source documents: invalid batch id')
  return `${SOURCE_DOC_PREFIX}${expectSourceId(sourceId)}/${batch}/${String(index)}.bin`
}

function batchPrefix(sourceId: string, batch: string): string {
  if (!BATCH.test(batch)) throw bmknowError('invalid_config', 'source documents: invalid batch id')
  return `${SOURCE_DOC_PREFIX}${expectSourceId(sourceId)}/${batch}/`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseMeta(value: unknown, field: string): StoredDocumentMeta {
  if (!isRecord(value)) throw bmknowError('invalid_config', `${field}: must be an object`)
  const path = normalizeDocumentPath(value.path as string)
  if (typeof value.hash !== 'string' || !HASH.test(value.hash)) {
    throw bmknowError('invalid_config', `${field}.hash: expected a lowercase SHA-256 digest`)
  }
  if (!Number.isSafeInteger(value.bytes) || (value.bytes as number) <= 0) {
    throw bmknowError('invalid_config', `${field}.bytes: must be a positive integer`)
  }
  const meta: StoredDocumentMeta = {path, hash: value.hash, bytes: value.bytes as number}
  if (value.title !== undefined) {
    if (typeof value.title !== 'string' || value.title.length > MAX_TITLE) {
      throw bmknowError('invalid_config', `${field}.title: must be a short string`)
    }
    meta.title = value.title
  }
  if (value.lang !== undefined) {
    if (typeof value.lang !== 'string' || value.lang.length === 0 || value.lang.length > MAX_LANG) {
      throw bmknowError('invalid_config', `${field}.lang: must be a short string`)
    }
    meta.lang = value.lang
  }
  return meta
}

function parseEnvelope(value: unknown, sourceId: string): DocumentsEnvelope {
  if (!isRecord(value)) throw bmknowError('invalid_config', 'source documents: must be an object')
  if (value.schema !== DOCUMENTS_SCHEMA) {
    throw bmknowError('invalid_config', 'source documents: unsupported schema', {reason: 'unsupported_schema'})
  }
  if (value.sourceId !== sourceId) {
    throw bmknowError('invalid_config', 'source documents: source id does not match the key')
  }
  if (typeof value.batch !== 'string' || !BATCH.test(value.batch)) {
    throw bmknowError('invalid_config', 'source documents: invalid batch id')
  }
  if (!Array.isArray(value.documents) || value.documents.length === 0) {
    throw bmknowError('invalid_config', 'source documents: must not be empty')
  }
  const documents = value.documents.map((item, index) => parseMeta(item, `documents[${String(index)}]`))
  const paths = new Set<string>()
  for (const document of documents) {
    if (paths.has(document.path)) throw bmknowError('invalid_config', 'source documents: duplicate path')
    paths.add(document.path)
  }
  return {schema: DOCUMENTS_SCHEMA, sourceId, batch: value.batch, documents}
}

async function readEnvelope(
  storage: SourceDocumentsDeps['storage'],
  sourceId: string
): Promise<{envelope: DocumentsEnvelope | null; revision: string | null}> {
  const key = documentsKey(sourceId)
  const [item] = await storage.get([key])
  if (item === undefined) return {envelope: null, revision: null}
  try {
    return {envelope: parseEnvelope(item.value, sourceId), revision: item.revision}
  } catch (error) {
    const details =
      typeof error === 'object' && error !== null && 'details' in error
        ? (error as {details?: {reason?: unknown}}).details
        : undefined
    const reason = typeof details?.reason === 'string' ? details.reason : 'unreadable_config'
    throw bmknowError('invalid_config', 'source documents: stored record is unreadable', {reason})
  }
}

function toMeta(document: DocumentInput, path: string, hash: string, bytes: number): StoredDocumentMeta {
  const meta: StoredDocumentMeta = {path, hash, bytes}
  if (document.title !== undefined) meta.title = document.title
  if (document.lang !== undefined) meta.lang = document.lang
  return meta
}

async function putObject(blob: SourceDocumentsDeps['blob'], key: string, bytes: Uint8Array): Promise<void> {
  const existing = await blob.stat({key})
  if (existing !== null) {
    if (existing.sizeBytes !== bytes.byteLength) {
      throw bmknowError('parse_error', 'document object: size does not match')
    }
    return
  }
  try {
    await blob.put({key, bytes, expected: null})
  } catch (error) {
    if (sdkCodeOf(error) !== 'blob_revision_conflict') storageError(error, 'document object')
    const raced = await blob.stat({key})
    if (raced === null || raced.sizeBytes !== bytes.byteLength) {
      throw bmknowError('parse_error', 'document object: concurrent object does not match')
    }
  }
}

async function deletePrefix(blob: SourceDocumentsDeps['blob'], prefix: string): Promise<void> {
  let cursor: string | undefined
  let done = false
  while (!done) {
    const page = await blob.list({prefix, limit: 1000, ...(cursor === undefined ? {} : {cursor})})
    for (const item of page.items) {
      try {
        await blob.delete({key: item.key, expected: item.revision})
      } catch {
        // A concurrent cleanup or a rewritten object is left for the next pass.
      }
    }
    done = page.next === undefined || page.next === cursor
    cursor = page.next
  }
}

/**
 * Validates and stores the documents of one source. The raw bytes are written
 * to a fresh content batch before the KV envelope switches to it with a
 * compare-and-swap; the previous batch is removed only after the commit
 * succeeds, so a failed save leaves the stored documents intact.
 *
 * @param deps - KV and Blob namespaces.
 * @param sourceId - Source that owns the documents.
 * @param documents - Selected documents in display order.
 * @param options - Batch id generator and clock.
 * @returns Document count and total raw bytes stored.
 */
function prepareDocuments(documents: readonly DocumentInput[]): {
  prepared: {meta: StoredDocumentMeta; bytes: Uint8Array}[]
  totalBytes: number
} {
  if (documents.length === 0) throw bmknowError('invalid_document', 'source documents: must not be empty')
  const paths = new Set<string>()
  let totalBytes = 0
  let totalChars = 0
  const prepared: {meta: StoredDocumentMeta; bytes: Uint8Array}[] = []
  for (const document of documents) {
    const path = normalizeDocumentPath(document.path)
    if (paths.has(path)) throw bmknowError('invalid_document', 'source documents: duplicate path')
    paths.add(path)
    if (!(document.bytes instanceof Uint8Array) || document.bytes.byteLength === 0) {
      throw bmknowError('invalid_document', 'document: is empty')
    }
    const text = utf8Decode(document.bytes)
    totalBytes += document.bytes.byteLength
    if (totalBytes > MAX_LOCAL_SOURCE_BYTES) {
      throw bmknowError('source_too_large', `source documents: exceeds ${String(MAX_LOCAL_SOURCE_BYTES)} bytes`, {
        limit: MAX_LOCAL_SOURCE_BYTES
      })
    }
    totalChars += [...text].length
    if (totalChars > MAX_SOURCE_TEXT_CHARS) {
      throw bmknowError('source_too_large', `source documents: exceeds ${String(MAX_SOURCE_TEXT_CHARS)} characters`, {
        limit: MAX_SOURCE_TEXT_CHARS
      })
    }
    prepared.push({
      meta: toMeta(document, path, sha256Hex(document.bytes), document.bytes.byteLength),
      bytes: document.bytes
    })
  }
  return {prepared, totalBytes}
}

export async function saveSourceDocuments(
  deps: SourceDocumentsDeps,
  sourceId: string,
  documents: readonly DocumentInput[],
  options: SaveDocumentsOptions = {}
): Promise<{documents: number; bytes: number}> {
  expectSourceId(sourceId)
  const {prepared, totalBytes} = prepareDocuments(documents)
  const {envelope: previous, revision} = await readEnvelope(deps.storage, sourceId)
  const batch = (options.batch ?? (() => defaultBatchId(options.now ?? Date.now)))()
  if (!BATCH.test(batch)) throw bmknowError('invalid_config', 'source documents: invalid batch id')
  const envelope: DocumentsEnvelope = {
    schema: DOCUMENTS_SCHEMA,
    sourceId,
    batch,
    documents: prepared.map(entry => entry.meta)
  }
  try {
    for (const [index, entry] of prepared.entries()) {
      await putObject(deps.blob, documentBlobKey(sourceId, batch, index), entry.bytes)
    }
    try {
      await deps.storage.commit({
        set: {[documentsKey(sourceId)]: envelope as unknown as Json},
        expected: {[documentsKey(sourceId)]: revision}
      })
    } catch (error) {
      if (sdkCodeOf(error) === 'conflict') {
        throw bmknowError('config_mismatch', 'source documents: another save committed first', {
          reason: 'revision_changed'
        })
      }
      throw error
    }
  } catch (error) {
    await deletePrefix(deps.blob, batchPrefix(sourceId, batch)).catch(() => undefined)
    throw error
  }
  if (previous !== null && previous.batch !== batch) {
    await deletePrefix(deps.blob, batchPrefix(sourceId, previous.batch)).catch(() => undefined)
  }
  return {documents: prepared.length, bytes: totalBytes}
}

/**
 * Loads the stored documents of one source and verifies every object against
 * its recorded size and SHA-256. A missing source returns an empty list.
 *
 * @param deps - KV and Blob namespaces.
 * @param sourceId - Source whose documents are read.
 * @returns Documents in stored order.
 */
export async function loadSourceDocuments(deps: SourceDocumentsDeps, sourceId: string): Promise<DocumentInput[]> {
  const {envelope} = await readEnvelope(deps.storage, sourceId)
  if (envelope === null) return []
  const documents: DocumentInput[] = []
  for (const [index, meta] of envelope.documents.entries()) {
    const bytes = await deps.blob.get({key: documentBlobKey(sourceId, envelope.batch, index)})
    if (bytes === null) throw bmknowError('parse_error', 'document object: missing')
    if (bytes.byteLength !== meta.bytes) throw bmknowError('parse_error', 'document object: size does not match')
    if (sha256Hex(bytes) !== meta.hash) throw bmknowError('parse_error', 'document object: hash does not match')
    const document: DocumentInput = {path: meta.path, bytes}
    if (meta.title !== undefined) document.title = meta.title
    if (meta.lang !== undefined) document.lang = meta.lang
    documents.push(document)
  }
  return documents
}

/**
 * Reads only the metadata of a source's stored documents, for list and status
 * displays that must not load document bytes.
 *
 * @param deps - KV namespace.
 * @param sourceId - Source whose document metadata is read.
 * @returns Stored document metadata in order.
 */
export async function loadSourceDocumentInfo(
  deps: Pick<SourceDocumentsDeps, 'storage'>,
  sourceId: string
): Promise<StoredDocumentMeta[]> {
  const {envelope} = await readEnvelope(deps.storage, sourceId)
  return envelope === null ? [] : envelope.documents.map(document => ({...document}))
}

/**
 * Removes the stored documents of one source: the KV envelope is deleted with
 * a compare-and-swap first, then the batch objects it named are removed on a
 * best-effort basis.
 *
 * @param deps - KV and Blob namespaces.
 * @param sourceId - Source whose documents are deleted.
 */
export async function deleteSourceDocuments(deps: SourceDocumentsDeps, sourceId: string): Promise<void> {
  const key = documentsKey(sourceId)
  const [item] = await deps.storage.get([key])
  if (item === undefined) return
  let batch: string | undefined
  try {
    batch = parseEnvelope(item.value, sourceId).batch
  } catch {
    // A damaged record is still removed so the source id can be imported again.
  }
  try {
    await deps.storage.commit({delete: [key], expected: {[key]: item.revision}})
  } catch (error) {
    if (sdkCodeOf(error) === 'conflict') {
      throw bmknowError('config_mismatch', 'source documents: another save committed first', {
        reason: 'revision_changed'
      })
    }
    throw error
  }
  if (batch !== undefined) await deletePrefix(deps.blob, batchPrefix(sourceId, batch)).catch(() => undefined)
}
