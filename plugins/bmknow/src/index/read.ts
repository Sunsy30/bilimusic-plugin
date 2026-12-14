import {decodeBmknowEnvelope} from '../contracts/envelope.ts'
import {bmknowError} from '../contracts/errors.ts'
import type {ReadResult} from '../contracts/results.ts'
import type {ChunkRef} from '../contracts/types.ts'
import {chunkBlobRef} from './chunk-text.ts'
import {createGenerationStore, type GenerationStoreOptions} from './generation.ts'
import {createTextStore} from './text-store.ts'
import {utf8Decode} from './utf8.ts'

/** Characters returned when the caller does not choose a limit. */
export const DEFAULT_READ_CHARS = 4000
/** Largest text a caller may request. */
export const MAX_READ_CHARS = 8000

/** Dependencies and request for {@link readDocument}. */
export interface ReadOptions extends Pick<GenerationStoreOptions, 'blob' | 'storage'> {
  /** Document id from a search hit or the manifest. */
  docId: string
  /** 1-based first line, inclusive. Defaults to 1. */
  lineStart?: number
  /** 1-based last line, inclusive. Defaults to the document's last line. */
  lineEnd?: number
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

/**
 * Reads a 1-based line range from one document by concatenating the stored
 * chunks that cover it. Chunk boundaries are character boundaries, so the
 * bytes are decoded once after concatenation and never split a UTF-8 scalar.
 *
 * @param options - Document id, optional line range and size limit, plus the
 *   Blob/KV namespaces.
 * @returns The exact text of the returned lines and whether a limit applied.
 * @throws FtsError with a stable code for an unknown document, invalid range
 *   or damaged generation.
 */
export async function readDocument(options: ReadOptions): Promise<ReadResult> {
  const maxChars = expectMaxChars(options.maxChars)
  const loaded = await createGenerationStore({blob: options.blob, storage: options.storage}).loadCurrent()
  if (loaded === null) throw bmknowError('invalid_document', 'document: no index generation is committed')
  const payload = decodeBmknowEnvelope(loaded.manifest)
  const document = payload.documents.find(entry => entry.id === options.docId)
  if (document === undefined) {
    throw bmknowError('invalid_document', 'document: is not in the current generation')
  }
  const lineStart = expectLine(options.lineStart, 1, 'read.lineStart')
  const lineEnd = expectLine(options.lineEnd, document.lineCount, 'read.lineEnd')
  if (lineEnd < lineStart || lineEnd > document.lineCount) {
    throw bmknowError('invalid_config', 'read: line range is outside the document')
  }

  const chunks = orderedChunks(payload.chunks, document.id)
  if (chunks.length === 0) throw bmknowError('parse_error', 'document: has no chunks')
  const covered = chunks.filter(chunk => chunk.lineEnd >= lineStart && chunk.lineStart <= lineEnd)
  const first = covered[0]
  const last = covered.at(-1)
  if (first === undefined || last === undefined) {
    throw bmknowError('parse_error', 'document: chunks do not cover the requested lines')
  }

  const textStore = createTextStore({blob: options.blob, generation: loaded.pointer.generation})
  // UTF-8 scalars are at most four bytes; the extra bytes absorb a chunk that
  // crosses the budget, which is then truncated by code point.
  const budget = maxChars * 4 + 4
  const parts: Uint8Array[] = []
  let bytes = 0
  let coveredEnd = first.byteStart
  let stopped = false
  for (const chunk of covered) {
    if (bytes >= budget) {
      stopped = coveredEnd < last.byteEnd
      break
    }
    parts.push(await textStore.read(chunkBlobRef(payload, chunk)))
    bytes += chunk.byteEnd - chunk.byteStart
    coveredEnd = chunk.byteEnd
  }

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
    generation: loaded.pointer.generation,
    docId: document.id,
    sourceId: document.sourceId,
    title: document.title,
    lineStart,
    lineEnd: truncated ? Math.max(lineStart, visibleEnd) : lineStart + newlines,
    text,
    truncated
  }
  if (document.path !== undefined) result.path = document.path
  const source = payload.sources.find(entry => entry.id === document.sourceId)
  if (source?.url !== undefined) result.url = source.url
  return result
}

function decodeText(parts: readonly Uint8Array[]): string {
  return utf8Decode(concat(parts))
}
