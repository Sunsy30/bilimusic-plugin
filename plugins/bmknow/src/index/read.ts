import {decodeBmknowEnvelope} from '../contracts/envelope.ts'
import {bmknowError} from '../contracts/errors.ts'
import type {ContextResult, ReadResult} from '../contracts/results.ts'
import type {BmknowPayload, ChunkRef, DocumentMeta} from '../contracts/types.ts'
import {chunkBlobRef} from './chunk-text.ts'
import {createGenerationStore, type GenerationStoreOptions} from './generation.ts'
import {createTextStore} from './text-store.ts'
import {utf8Decode, utf8Length} from './utf8.ts'

/** Characters returned when the caller does not choose a limit. */
export const DEFAULT_READ_CHARS = 4000
/** Largest text a caller may request. */
export const MAX_READ_CHARS = 8000
/** Lines added before and after an anchored range by default. */
export const DEFAULT_READ_NEIGHBOR_LINES = 2

/** Dependencies and request for {@link readDocument}. */
export interface ReadOptions extends Pick<GenerationStoreOptions, 'blob' | 'storage'> {
  /** Document id from a search hit or the manifest. */
  docId: string
  /** Anchor chunk id; mutually exclusive with `lineStart`/`lineEnd`. */
  chunkId?: string
  /** 1-based first line, inclusive. Defaults to 1. */
  lineStart?: number
  /** 1-based last line, inclusive. Defaults to the document's last line. */
  lineEnd?: number
  /** Lines added before the anchor range, clamped to the document. Defaults to 2. */
  before?: number
  /** Lines added after the anchor range, clamped to the document. Defaults to 2. */
  after?: number
  /** Maximum characters returned, clamped to {@link MAX_READ_CHARS}. */
  maxChars?: number
}

/** Dependencies and request for {@link contextDocument}. */
export interface ContextOptions extends Pick<GenerationStoreOptions, 'blob' | 'storage'> {
  /** Document id from a search hit or the manifest. */
  docId: string
  /** Anchor chunk id from a search hit. */
  chunkId: string
  /** Maximum characters returned, clamped to {@link MAX_READ_CHARS}. */
  maxChars?: number
}

function expectMaxChars(value: number | undefined): number {
  if (value === undefined) return DEFAULT_READ_CHARS
  if (!Number.isSafeInteger(value) || value < 1) {
    throw bmknowError('invalid_config', 'read.maxChars: must be a positive integer')
  }
  return Math.min(value, MAX_READ_CHARS)
}

function expectLine(value: number | undefined, fallback: number, field: string): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 1) {
    throw bmknowError('invalid_config', `${field}: must be a positive integer`)
  }
  return value
}

function expectNeighbor(value: number | undefined, field: string): number {
  if (value === undefined) return DEFAULT_READ_NEIGHBOR_LINES
  if (!Number.isSafeInteger(value) || value < 0) {
    throw bmknowError('invalid_config', `${field}: must be a non-negative integer`)
  }
  return value
}

/**
 * UTF-8 bytes occupied by the first `lines` lines of one chunk. Used to
 * measure the read budget from the requested line instead of the chunk start.
 */
function prefixBytes(text: string, lines: number): number {
  let index = 0
  for (let line = 0; line < lines; line += 1) {
    const next = text.indexOf('\n', index)
    if (next < 0) return utf8Length(text)
    index = next + 1
  }
  return utf8Length(text.slice(0, index))
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const size = parts.reduce((total, part) => total + part.byteLength, 0)
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.byteLength
  }
  return bytes
}

/** Sorts a document's chunks by byte offset instead of lexicographic id. */
function orderedChunks(chunks: readonly ChunkRef[], docId: string): ChunkRef[] {
  return chunks.filter(chunk => chunk.docId === docId).sort((left, right) => left.byteStart - right.byteStart)
}

interface LoadedDocument {
  payload: BmknowPayload
  generation: string
  document: DocumentMeta
  chunks: ChunkRef[]
}

/**
 * Loads the current generation and resolves one enabled document. Disabled or
 * missing sources are rejected here so `read` and `context` cannot return text
 * that search deliberately hides.
 */
async function loadDocument(
  blob: ReadOptions['blob'],
  storage: ReadOptions['storage'],
  docId: string
): Promise<LoadedDocument> {
  const loaded = await createGenerationStore({blob, storage}).loadCurrent()
  if (loaded === null) throw bmknowError('invalid_document', 'document: no index generation is committed')
  const payload = decodeBmknowEnvelope(loaded.manifest)
  const document = payload.documents.find(entry => entry.id === docId)
  if (document === undefined) {
    throw bmknowError('invalid_document', 'document: is not in the current generation')
  }
  const source = payload.sources.find(entry => entry.id === document.sourceId)
  if (source === undefined || !source.enabled) {
    throw bmknowError('invalid_document', 'document: belongs to a disabled source')
  }
  return {payload, generation: loaded.pointer.generation, document, chunks: orderedChunks(payload.chunks, docId)}
}

interface CoveredRead {
  parts: Uint8Array[]
  stopped: boolean
}

/**
 * Reads the chunks covering the line range under a byte budget measured from
 * the requested first line. A chunk may start before that line; its leading
 * bytes do not consume the budget.
 */
async function readCovered(
  store: ReturnType<typeof createTextStore>,
  payload: BmknowPayload,
  covered: readonly ChunkRef[],
  first: ChunkRef,
  last: ChunkRef,
  lineStart: number,
  maxChars: number
): Promise<CoveredRead> {
  // UTF-8 scalars are at most four bytes; the extra bytes absorb a chunk that
  // crosses the budget, which is then truncated by code point.
  const budget = maxChars * 4 + 4
  const parts: Uint8Array[] = []
  let bytes = 0
  let skippedBytes = 0
  let coveredEnd = first.byteStart
  let stopped = false
  for (const [position, chunk] of covered.entries()) {
    if (bytes - skippedBytes >= budget) {
      stopped = coveredEnd < last.byteEnd
      break
    }
    const data = await store.read(chunkBlobRef(payload, chunk))
    parts.push(data)
    bytes += data.byteLength
    if (position === 0 && lineStart > first.lineStart) {
      skippedBytes = prefixBytes(utf8Decode(data), lineStart - first.lineStart)
    }
    coveredEnd = chunk.byteEnd
  }
  return {parts, stopped}
}

interface ReadRangeOptions {
  blob: ReadOptions['blob']
  payload: BmknowPayload
  generation: string
  document: DocumentMeta
  chunks: readonly ChunkRef[]
  lineStart: number
  lineEnd: number
  maxChars: number
}

/**
 * Reads a validated 1-based line range from one document by concatenating the
 * stored chunks that cover it. Chunk boundaries are character boundaries, so
 * the bytes are decoded once after concatenation and never split a UTF-8
 * scalar.
 */
async function readRange(options: ReadRangeOptions): Promise<ReadResult> {
  const {payload, generation, document, chunks, lineStart, lineEnd, maxChars} = options
  const covered = chunks.filter(chunk => chunk.lineEnd >= lineStart && chunk.lineStart <= lineEnd)
  const first = covered[0]
  const last = covered.at(-1)
  if (first === undefined || last === undefined) {
    throw bmknowError('parse_error', 'document: chunks do not cover the requested lines')
  }

  const textStore = createTextStore({blob: options.blob, generation})
  const {parts, stopped} = await readCovered(textStore, payload, covered, first, last, lineStart, maxChars)

  const lines = decodeText(parts).split('\n')
  const skip = lineStart - first.lineStart
  const take = lineEnd - lineStart + 1
  const selected = lines.slice(skip, skip + take).join('\n')
  const characters = [...selected]
  const text = characters.length > maxChars ? characters.slice(0, maxChars).join('') : selected
  const newlines = text.match(/\n/gu)?.length ?? 0
  const truncated = stopped || characters.length > maxChars
  // A trailing newline belongs to the line it ends; do not claim the empty
  // line after it when a limit cut the text there.
  const visibleEnd = text.endsWith('\n') ? lineStart + newlines - 1 : lineStart + newlines

  const result: ReadResult = {
    generation,
    docId: document.id,
    sourceId: document.sourceId,
    title: document.title,
    lineStart,
    lineEnd: truncated ? Math.max(lineStart, visibleEnd) : lineStart + newlines,
    text,
    truncated
  }
  if (document.path !== undefined) result.path = document.path
  if (first.headingPath !== undefined) result.headingPath = [...first.headingPath]
  const source = payload.sources.find(entry => entry.id === document.sourceId)
  if (source?.url !== undefined) result.url = source.url
  return result
}

/**
 * Reads a 1-based line range from one enabled document. The anchor range is
 * either an explicit line range or one chunk, then expanded by `before` and
 * `after` lines and clamped to the document.
 *
 * @param options - Document id, optional chunk or line anchor, neighbour line
 *   counts and size limit, plus the Blob/KV namespaces.
 * @returns The exact text of the returned lines and whether a limit applied.
 * @throws FtsError with a stable code for an unknown or disabled document,
 *   unknown chunk, invalid range or damaged generation.
 */
export async function readDocument(options: ReadOptions): Promise<ReadResult> {
  const maxChars = expectMaxChars(options.maxChars)
  const before = expectNeighbor(options.before, 'read.before')
  const after = expectNeighbor(options.after, 'read.after')
  if (options.chunkId !== undefined && (options.lineStart !== undefined || options.lineEnd !== undefined)) {
    throw bmknowError('invalid_config', 'read: chunkId cannot be combined with lineStart or lineEnd')
  }
  const {payload, generation, document, chunks} = await loadDocument(options.blob, options.storage, options.docId)
  if (chunks.length === 0) throw bmknowError('parse_error', 'document: has no chunks')

  let anchorStart: number
  let anchorEnd: number
  let anchor: ChunkRef | undefined
  if (options.chunkId !== undefined) {
    anchor = chunks.find(chunk => chunk.id === options.chunkId)
    if (anchor === undefined) {
      throw bmknowError('invalid_document', 'read: chunk is not in the current generation')
    }
    anchorStart = anchor.lineStart
    anchorEnd = anchor.lineEnd
  } else {
    anchorStart = expectLine(options.lineStart, 1, 'read.lineStart')
    anchorEnd = expectLine(options.lineEnd, document.lineCount, 'read.lineEnd')
    if (anchorEnd < anchorStart || anchorEnd > document.lineCount) {
      throw bmknowError('invalid_config', 'read: line range is outside the document')
    }
  }
  const lineStart = Math.max(1, anchorStart - before)
  const lineEnd = Math.min(document.lineCount, anchorEnd + after)
  const result = await readRange({
    blob: options.blob,
    payload,
    generation,
    document,
    chunks,
    lineStart,
    lineEnd,
    maxChars
  })
  if (anchor !== undefined) {
    result.chunkId = anchor.id
    if (anchor.headingPath === undefined) delete result.headingPath
    else result.headingPath = [...anchor.headingPath]
  }
  return result
}

function sameHeadingPath(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.length === right.length && left.every((part, index) => part === right[index])
}

/**
 * Reads the structure around one chunk: the anchor, the contiguous heading
 * section that contains it, and one neighbour on each side. Line ranges are
 * merged into one inclusive range, then truncated like {@link readDocument}.
 * If truncating the merged range would cut off the anchor, the range restarts
 * at the anchor's first line so the anchor remains at the front of the text.
 *
 * @param options - Document id, anchor chunk id, optional size limit, plus
 *   the Blob/KV namespaces.
 * @returns The merged context range with the anchor chunk id and heading path.
 * @throws FtsError for an unknown or disabled document, unknown chunk, or
 *   damaged generation.
 */
function contextSelection(
  chunks: readonly ChunkRef[],
  anchorIndex: number
): {anchor: ChunkRef; firstIndex: number; lastIndex: number} {
  const anchor = chunks[anchorIndex]
  if (anchor === undefined || anchorIndex < 0) {
    throw bmknowError('invalid_document', 'context: chunk is not in the current generation')
  }
  let firstIndex = anchorIndex
  while (firstIndex > 0) {
    const previous = chunks[firstIndex - 1]
    if (previous === undefined || !sameHeadingPath(previous.headingPath, anchor.headingPath)) break
    firstIndex -= 1
  }
  let lastIndex = anchorIndex
  while (lastIndex + 1 < chunks.length) {
    const next = chunks[lastIndex + 1]
    if (next === undefined || !sameHeadingPath(next.headingPath, anchor.headingPath)) break
    lastIndex += 1
  }
  if (firstIndex > 0) firstIndex -= 1
  if (lastIndex < chunks.length - 1) lastIndex += 1
  return {anchor, firstIndex, lastIndex}
}

function selectedLineRange(selected: readonly ChunkRef[]): {lineStart: number; lineEnd: number} {
  let lineStart = Number.POSITIVE_INFINITY
  let lineEnd = 0
  for (const chunk of selected) {
    lineStart = Math.min(lineStart, chunk.lineStart)
    lineEnd = Math.max(lineEnd, chunk.lineEnd)
  }
  if (!Number.isFinite(lineStart) || lineEnd < lineStart) {
    throw bmknowError('parse_error', 'context: no chunks cover the anchor')
  }
  return {lineStart, lineEnd}
}

function needsAnchorRefocus(firstSelected: ChunkRef, anchor: ChunkRef, result: ReadResult): boolean {
  if (!result.truncated || firstSelected.byteStart >= anchor.byteStart) return false
  return result.lineEnd <= anchor.lineStart || result.lineEnd < anchor.lineEnd
}

export async function contextDocument(options: ContextOptions): Promise<ContextResult> {
  const maxChars = expectMaxChars(options.maxChars)
  const {payload, generation, document, chunks} = await loadDocument(options.blob, options.storage, options.docId)
  if (chunks.length === 0) throw bmknowError('parse_error', 'document: has no chunks')
  const anchorIndex = chunks.findIndex(chunk => chunk.id === options.chunkId)
  const {anchor, firstIndex, lastIndex} = contextSelection(chunks, anchorIndex)
  const selected = chunks.slice(firstIndex, lastIndex + 1)
  const firstSelected = selected[0]
  if (firstSelected === undefined) throw bmknowError('parse_error', 'context: no chunks cover the anchor')
  const {lineStart, lineEnd} = selectedLineRange(selected)
  if (lineStart < 1 || lineEnd > document.lineCount) {
    throw bmknowError('parse_error', 'context: chunk lines are outside the document')
  }

  const readOptions = {
    blob: options.blob,
    payload,
    generation,
    document,
    chunks,
    lineStart,
    lineEnd,
    maxChars
  }
  let result = await readRange(readOptions)
  if (needsAnchorRefocus(firstSelected, anchor, result)) {
    // Start from the anchor chunk itself so earlier bytes on a shared line
    // cannot consume the budget before the anchor.
    result = await readRange({
      ...readOptions,
      chunks: chunks.slice(anchorIndex),
      lineStart: anchor.lineStart
    })
  }
  const context: ContextResult = {...result, chunkId: anchor.id}
  if (anchor.headingPath !== undefined) context.headingPath = [...anchor.headingPath]
  else delete context.headingPath
  return context
}

function decodeText(parts: readonly Uint8Array[]): string {
  return utf8Decode(concat(parts))
}
