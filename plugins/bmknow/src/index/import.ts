import type {Sdk} from '@bilimusic/plugin-sdk'
import type {FtsDocument} from '@sunsy30-repo/bmfts'
import {createIndex} from '@sunsy30-repo/bmfts-minisearch'
import {ENGINE_CONFIG} from '../contracts/descriptor.ts'
import {encodeBmknowEnvelope} from '../contracts/envelope.ts'
import {bmknowError} from '../contracts/errors.ts'
import {
  MAX_INDEX_BYTES,
  type BmknowPayload,
  type ChunkRef,
  type DocumentMeta,
  type SourceMeta
} from '../contracts/types.ts'
import type {SourceConfig} from '../sources/model.ts'
import {
  overlapTail,
  prepareDocument,
  type DocumentInput,
  type PreparedChunk,
  type PreparedDocument
} from './document.ts'
import {createGenerationStore, generationKeys, type GenerationPointer} from './generation.ts'
import {sha256Hex} from './sha256.ts'
import {createTextStore} from './text-store.ts'
import {utf8Encode} from './utf8.ts'

/** One source and the documents the user imported for it. */
export interface ImportSourceInput {
  /** Validated source configuration. */
  source: SourceConfig
  /** Documents in the order the user selected them. */
  documents: readonly DocumentInput[]
}

/** Dependencies and fence for one generation build. */
export interface ImportOptions {
  /** New generation id, unique and never committed before. */
  generation: string
  /** Every source that should appear in the manifest. */
  sources: readonly ImportSourceInput[]
  /** Blob namespace for text objects and envelopes. */
  blob: Pick<Sdk['blob'], 'put' | 'get' | 'delete' | 'list' | 'stat'>
  /** KV namespace for the generation pointer. */
  storage: Pick<Sdk['storage'], 'get' | 'commit'>
  /** Pointer revision observed when the build started, or `null`. */
  expectedRevision?: string | null
  /** Clock for `createdAt` and `importedAt`; defaults to `Date.now`. */
  now?: () => number
}

/** Outcome of one committed import. */
export interface ImportResult {
  /** Pointer switched to the new generation. */
  pointer: GenerationPointer
  /** Number of imported documents. */
  documents: number
  /** Number of manifest chunks. */
  chunks: number
  /** Sum of chunk sizes before content-addressed deduplication. */
  textBytes: number
  /** Engine envelope size. */
  engineBytes: number
  /** Manifest envelope size. */
  manifestBytes: number
}

function sourceHashOf(documents: readonly PreparedDocument[]): string {
  const hashes = documents.map(document => document.meta.hash).sort()
  const only = hashes[0]
  if (hashes.length === 1 && only !== undefined) return only
  return sha256Hex(utf8Encode(hashes.join('\n')))
}

function engineDocument(
  document: PreparedDocument,
  chunk: PreparedChunk,
  previous: string | undefined,
  overlap: number
): FtsDocument {
  return {
    id: chunk.ref.id,
    title: document.meta.title,
    headingPath: (chunk.ref.headingPath ?? []).join(' / '),
    body: overlapTail(previous ?? '', overlap) + chunk.text,
    chunkId: chunk.ref.id,
    docId: document.meta.id,
    lineStart: chunk.ref.lineStart
  }
}

interface IndexedSource {
  meta: SourceMeta
  documents: DocumentMeta[]
  chunks: ChunkRef[]
  textBytes: number
}

async function indexSource(
  input: ImportSourceInput,
  textStore: ReturnType<typeof createTextStore>,
  engineDocuments: FtsDocument[],
  importedAt: number
): Promise<IndexedSource> {
  const prepared = prepareSource(input)
  const documents: DocumentMeta[] = []
  const chunks: ChunkRef[] = []
  let textBytes = 0
  for (const document of prepared) {
    for (const [index, chunk] of document.chunks.entries()) {
      const ref = await textStore.put({text: chunk.text, hash: chunk.ref.hash})
      textBytes += ref.bytes
      chunks.push(chunk.ref)
      const previous = index === 0 ? undefined : document.chunks[index - 1]?.text
      engineDocuments.push(engineDocument(document, chunk, previous, input.source.chunk.overlap))
    }
    documents.push(document.meta)
  }
  const meta: SourceMeta = {
    id: input.source.id,
    title: input.source.title,
    version: String(importedAt),
    hash: sourceHashOf(prepared),
    importedAt,
    enabled: input.source.enabled
  }
  if (input.source.kind === 'http') meta.url = input.source.location
  return {meta, documents, chunks, textBytes}
}

function prepareSource(input: ImportSourceInput): PreparedDocument[] {
  if (input.documents.length === 0) {
    throw bmknowError('invalid_document', `source ${input.source.id}: has no documents`)
  }
  const prepared = input.documents.map(document =>
    prepareDocument(input.source.id, document, {maxChars: input.source.chunk.maxChars})
  )
  const ids = new Set<string>()
  for (const document of prepared) {
    if (ids.has(document.meta.id)) {
      throw bmknowError('duplicate_id', `source ${input.source.id}: duplicate document ${document.meta.path ?? ''}`)
    }
    ids.add(document.meta.id)
  }
  return prepared
}

/**
 * Builds a complete `bmknow/1` generation from imported documents: writes
 * each chunk to the content-addressed text store, indexes the chunk text with
 * the shared engine, encodes the manifest, and switches the KV pointer. Text
 * objects stay inside the generation directory, so a failed build is reclaimed
 * by `cleanup` instead of leaking quota.
 *
 * @param options - Sources, destination generation, Blob/KV namespaces and fence.
 * @returns The committed pointer and size counters.
 * @throws FtsError with a stable code when input, storage or the fence fails.
 */
export async function importSources(options: ImportOptions): Promise<ImportResult> {
  if (options.sources.length === 0) throw bmknowError('invalid_document', 'sources: must not be empty')
  const now = options.now ?? (() => Date.now())
  const importedAt = now()
  const keys = generationKeys(options.generation)
  const textStore = createTextStore({blob: options.blob, generation: options.generation})
  const engine = createIndex(ENGINE_CONFIG)
  const sources: SourceMeta[] = []
  const documents: DocumentMeta[] = []
  const chunks: ChunkRef[] = []
  const engineDocuments: FtsDocument[] = []
  const sourceIds = new Set<string>()
  let textBytes = 0
  try {
    for (const input of options.sources) {
      if (sourceIds.has(input.source.id)) {
        throw bmknowError('duplicate_id', `sources: duplicate id ${input.source.id}`)
      }
      sourceIds.add(input.source.id)
      const indexed = await indexSource(input, textStore, engineDocuments, importedAt)
      sources.push(indexed.meta)
      documents.push(...indexed.documents)
      chunks.push(...indexed.chunks)
      textBytes += indexed.textBytes
    }
    await engine.add(engineDocuments)
    const engineBytes = await engine.serialize()
    if (engineBytes.byteLength > MAX_INDEX_BYTES) {
      throw bmknowError('index_too_large', `engine envelope: exceeds ${String(MAX_INDEX_BYTES)} bytes`)
    }
    const stats = await engine.stats()
    const payload: BmknowPayload = {
      createdAt: importedAt,
      sources,
      documents,
      chunks,
      descriptor: engine.descriptor,
      engineIndex: {key: keys.engineKey, bytes: engineBytes.byteLength, hash: sha256Hex(engineBytes)},
      docStore: {store: 'blob', prefix: textStore.prefix}
    }
    const manifest = encodeBmknowEnvelope(payload, stats)
    const store = createGenerationStore({blob: options.blob, storage: options.storage, now})
    const commit: Parameters<typeof store.commit>[0] = {generation: options.generation, manifest, engine: engineBytes}
    if (options.expectedRevision !== undefined) commit.expectedRevision = options.expectedRevision
    const pointer = await store.commit(commit)
    return {
      pointer,
      documents: documents.length,
      chunks: chunks.length,
      textBytes,
      engineBytes: engineBytes.byteLength,
      manifestBytes: manifest.byteLength
    }
  } finally {
    await engine.close()
  }
}
