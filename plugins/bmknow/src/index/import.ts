import type {Sdk} from '@bilimusic/plugin-sdk'
import type {FtsDocument, FtsStats} from '@sunsy30-repo/bmfts'
import {encodeBmknowEnvelope} from '../contracts/envelope.ts'
import {bmknowError} from '../contracts/errors.ts'
import {
  MAX_ENABLED_SOURCES,
  MAX_INDEX_BYTES,
  MAX_SOURCE_TEXT_CHARS,
  MAX_TOTAL_TEXT_CHARS,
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
import {
  createGenerationStore,
  generationKeys,
  INDEX_PREFIX,
  pointerNamesGeneration,
  type GenerationPointer
} from './generation.ts'
import {createBmknowEngine} from './engine.ts'
import {sha256Hex} from './sha256.ts'
import {sdkCodeOf, storageError} from './storage.ts'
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
  /** Called at build checkpoints so the coordinator can sample heap usage. */
  onPhase?: (phase: ImportPhase) => void
}

/** Memory-checkpoints emitted during a build, in execution order. */
export type ImportPhase = 'added' | 'serialized' | 'before-commit'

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

interface PreparedSource {
  input: ImportSourceInput
  prepared: PreparedDocument[]
}

function sourceHashOf(documents: readonly PreparedDocument[]): string {
  const hashes = documents.map(document => document.meta.hash).sort()
  const only = hashes[0]
  if (hashes.length === 1 && only !== undefined) return only
  return sha256Hex(utf8Encode(hashes.join('\n')))
}

function sourceMeta(input: ImportSourceInput, documents: readonly PreparedDocument[], importedAt: number): SourceMeta {
  const meta: SourceMeta = {
    id: input.source.id,
    title: input.source.title,
    version: String(importedAt),
    hash: sourceHashOf(documents),
    importedAt,
    enabled: input.source.enabled
  }
  if (input.source.kind === 'http') meta.url = input.source.location
  return meta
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
      throw bmknowError('duplicate_id', `source ${input.source.id}: duplicate document`)
    }
    ids.add(document.meta.id)
  }
  return prepared
}

function textCharsOf(prepared: readonly PreparedDocument[]): number {
  let total = 0
  for (const document of prepared) {
    for (const chunk of document.chunks) total += [...chunk.text].length
  }
  return total
}

function prepareSources(inputs: readonly ImportSourceInput[]): PreparedSource[] {
  const preparedSources: PreparedSource[] = []
  const sourceIds = new Set<string>()
  let totalChars = 0
  for (const input of inputs) {
    if (sourceIds.has(input.source.id)) {
      throw bmknowError('duplicate_id', `sources: duplicate id ${input.source.id}`)
    }
    sourceIds.add(input.source.id)
    const prepared = prepareSource(input)
    const sourceChars = textCharsOf(prepared)
    if (sourceChars > MAX_SOURCE_TEXT_CHARS) {
      throw bmknowError(
        'source_too_large',
        `source ${input.source.id}: exceeds ${String(MAX_SOURCE_TEXT_CHARS)} characters`,
        {
          limit: MAX_SOURCE_TEXT_CHARS
        }
      )
    }
    totalChars += sourceChars
    if (totalChars > MAX_TOTAL_TEXT_CHARS) {
      throw bmknowError('source_too_large', `sources: total text exceeds ${String(MAX_TOTAL_TEXT_CHARS)} characters`, {
        limit: MAX_TOTAL_TEXT_CHARS
      })
    }
    preparedSources.push({input, prepared})
  }
  return preparedSources
}

function assertEnabledCap(inputs: readonly ImportSourceInput[]): void {
  const enabled = inputs.reduce((count, input) => count + (input.source.enabled ? 1 : 0), 0)
  if (enabled > MAX_ENABLED_SOURCES) {
    throw bmknowError('index_too_large', `sources: at most ${String(MAX_ENABLED_SOURCES)} may be enabled`)
  }
}

function collectTables(
  preparedSources: readonly PreparedSource[],
  importedAt: number
): {sources: SourceMeta[]; documents: DocumentMeta[]; chunks: ChunkRef[]; engineDocuments: FtsDocument[]} {
  const sources: SourceMeta[] = []
  const documents: DocumentMeta[] = []
  const chunks: ChunkRef[] = []
  const engineDocuments: FtsDocument[] = []
  for (const {input, prepared} of preparedSources) {
    sources.push(sourceMeta(input, prepared, importedAt))
    for (const document of prepared) {
      documents.push(document.meta)
      for (const [index, chunk] of document.chunks.entries()) {
        chunks.push(chunk.ref)
        const previous = index === 0 ? undefined : document.chunks[index - 1]?.text
        engineDocuments.push(engineDocument(document, chunk, previous, input.source.chunk.overlap))
      }
    }
  }
  return {sources, documents, chunks, engineDocuments}
}

/**
 * Claims a generation directory before any object is written. The directory
 * list rejects reuse after a failed build (whose text objects are reclaimed
 * only by `cleanup`), and the create-only marker rejects a concurrent build
 * that picked the same id.
 */
async function reserveGeneration(blob: ImportOptions['blob'], generation: string): Promise<void> {
  const prefix = `${INDEX_PREFIX}${generation}/`
  const existing = await blob.list({prefix})
  if (existing.items.length > 0) {
    throw bmknowError('duplicate_id', 'generation directory is not empty', {reason: 'generation_exists'})
  }
  try {
    await blob.put({key: `${prefix}build.lock`, bytes: new Uint8Array(1), expected: null})
  } catch (error) {
    if (sdkCodeOf(error) === 'blob_revision_conflict') {
      throw bmknowError('duplicate_id', 'generation is already being built', {reason: 'generation_locked'})
    }
    storageError(error, 'generation marker')
  }
}

const DISCARD_LIMIT = 1000

/**
 * Best-effort removal of a generation directory this build owns. The caller
 * holds the create-only `build.lock`, so no other build can be writing here;
 * deleting early returns quota instead of waiting for the grace window.
 */
async function discardGeneration(blob: ImportOptions['blob'], generation: string): Promise<void> {
  const prefix = `${INDEX_PREFIX}${generation}/`
  let cursor: string | undefined
  let done = false
  while (!done) {
    const page = await blob.list({prefix, limit: DISCARD_LIMIT, ...(cursor === undefined ? {} : {cursor})})
    for (const item of page.items) {
      try {
        await blob.delete({key: item.key, expected: item.revision})
      } catch (error) {
        const code = sdkCodeOf(error)
        if (code !== 'blob_revision_conflict' && code !== 'not_found') throw error
      }
    }
    done = page.next === undefined || page.next === cursor
    cursor = page.next
  }
}

/**
 * Builds a complete `bmknow/1` generation from imported documents. All
 * documents, the engine and the manifest are validated and encoded before a
 * single text object is written; the generation directory is then claimed,
 * the text written, and the KV pointer switched. Text objects stay inside the
 * generation directory, so a failed build is reclaimed by `cleanup` instead of
 * leaking quota, and a failed id is never reused behind the pointer.
 *
 * @param options - Sources, destination generation, Blob/KV namespaces and fence.
 * @returns The committed pointer and size counters.
 * @throws FtsError with a stable code when input, storage or the fence fails.
 */
export async function importSources(options: ImportOptions): Promise<ImportResult> {
  if (options.sources.length === 0) throw bmknowError('invalid_document', 'sources: must not be empty')
  const {blob, storage} = options
  const generation = options.generation
  const expectedRevision = options.expectedRevision
  const now = options.now ?? (() => Date.now())
  const importedAt = now()
  const keys = generationKeys(generation)
  const textStore = createTextStore({blob, generation})

  // Reject an over-cap source set before decoding and chunking any document.
  assertEnabledCap(options.sources)
  const preparedSources = prepareSources(options.sources)
  const {sources, documents, chunks, engineDocuments} = collectTables(preparedSources, importedAt)

  const engine = createBmknowEngine()
  let engineBytes: Uint8Array
  let manifest: Uint8Array
  try {
    await engine.add(engineDocuments)
    options.onPhase?.('added')
    engineBytes = await engine.serialize()
    options.onPhase?.('serialized')
    if (engineBytes.byteLength > MAX_INDEX_BYTES) {
      throw bmknowError('index_too_large', `engine envelope: exceeds ${String(MAX_INDEX_BYTES)} bytes`)
    }
    const stats: FtsStats = await engine.stats()
    const payload: BmknowPayload = {
      createdAt: importedAt,
      sources,
      documents,
      chunks,
      descriptor: engine.descriptor,
      engineIndex: {key: keys.engineKey, bytes: engineBytes.byteLength, hash: sha256Hex(engineBytes)},
      docStore: {store: 'blob', prefix: textStore.prefix}
    }
    manifest = encodeBmknowEnvelope(payload, stats)
  } finally {
    await engine.close()
  }

  await reserveGeneration(blob, generation)
  let textBytes = 0
  try {
    for (const {prepared} of preparedSources) {
      for (const document of prepared) {
        for (const chunk of document.chunks) {
          const ref = await textStore.put({text: chunk.text, hash: chunk.ref.hash})
          textBytes += ref.bytes
        }
      }
    }
    options.onPhase?.('before-commit')
  } catch (error) {
    // The commit was never attempted, so the pointer cannot name this build.
    await discardQuietly(blob, generation)
    throw error
  }

  const store = createGenerationStore({blob, storage, now})
  const commit: Parameters<typeof store.commit>[0] = {generation, manifest, engine: engineBytes}
  if (expectedRevision !== undefined) commit.expectedRevision = expectedRevision
  try {
    const pointer = await store.commit(commit)
    return {
      pointer,
      documents: documents.length,
      chunks: chunks.length,
      textBytes,
      engineBytes: engineBytes.byteLength,
      manifestBytes: manifest.byteLength
    }
  } catch (error) {
    // A commit error is ambiguous: the host can apply the pointer and then
    // fail to report success. Only reclaim the objects when the pointer
    // provably stayed behind; otherwise the served index would lose its files.
    if (!(await pointerNamesGeneration(storage, generation))) await discardQuietly(blob, generation)
    throw error
  }
}

/** Removes this build's objects without masking the original failure. */
async function discardQuietly(blob: ImportOptions['blob'], generation: string): Promise<void> {
  try {
    await discardGeneration(blob, generation)
  } catch {
    // Cleanup can still reclaim this generation once the grace window passes.
  }
}
