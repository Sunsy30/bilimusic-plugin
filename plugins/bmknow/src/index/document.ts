import {bmknowError} from '../contracts/errors.ts'
import type {ChunkRef, DocumentMeta} from '../contracts/types.ts'
import {chunkDocument, clampTitle, countLines, firstHeading} from './chunk.ts'
import {sha256Hex} from './sha256.ts'
import {utf8Decode, utf8Encode} from './utf8.ts'

/** Maximum document id length accepted by the manifest. */
export const MAX_DOCUMENT_ID = 256
/** Maximum document path length accepted by the manifest. */
export const MAX_DOCUMENT_PATH = 2048
/** Maximum language tag length accepted by the manifest. */
export const MAX_DOCUMENT_LANG = 16

/** One Markdown document handed to the import pipeline. */
export interface DocumentInput {
  /** Path or file name inside the source; becomes part of the document id. */
  path: string
  /** Original UTF-8 bytes; Markdown is not decoded by the caller. */
  bytes: Uint8Array
  /** Display title; defaults to the first ATX heading, then the file name. */
  title?: string
  /** BCP 47 language tag, when known. */
  lang?: string
}

/** Chunk sizing applied to documents of one source. */
export interface DocumentChunkOptions {
  /** Maximum characters (code points) per chunk. */
  maxChars: number
}

/** One chunk plus the text stored in Blob. */
export interface PreparedChunk {
  /** Manifest chunk entry. */
  ref: ChunkRef
  /** Original text of the chunk. */
  text: string
}

/** Document metadata plus its chunks, ready for the text store and engine. */
export interface PreparedDocument {
  /** Manifest document entry. */
  meta: DocumentMeta
  /** Chunks in document order. */
  chunks: PreparedChunk[]
}

function fileStem(path: string): string {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

/**
 * Validates and trims a document path relative to its source. Absolute paths,
 * drive letters and `..` segments are rejected so a path can never escape its
 * source directory or collide with another source's documents.
 *
 * @param path - Candidate relative path.
 * @returns The trimmed relative path.
 */
export function normalizeDocumentPath(path: string): string {
  if (typeof path !== 'string') throw bmknowError('invalid_document', 'document.path: must be a string')
  const trimmed = path.trim()
  if (trimmed.length === 0) throw bmknowError('invalid_document', 'document.path: must not be empty')
  if (trimmed.length > MAX_DOCUMENT_PATH) {
    throw bmknowError('invalid_document', `document.path: must be at most ${String(MAX_DOCUMENT_PATH)} characters`)
  }
  if (trimmed.includes('\u0000')) throw bmknowError('invalid_document', 'document.path: must not contain NUL')
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-z]:/iu.test(trimmed)) {
    throw bmknowError('invalid_document', 'document.path: must be relative to the source')
  }
  if (trimmed.split(/[\\/]/u).includes('..')) {
    throw bmknowError('invalid_document', 'document.path: must not contain ".."')
  }
  return trimmed
}

function expectLang(lang: string | undefined): string | undefined {
  if (lang === undefined) return undefined
  if (typeof lang !== 'string' || lang.length === 0) {
    throw bmknowError('invalid_document', 'document.lang: must be a non-empty string')
  }
  if (lang.length > MAX_DOCUMENT_LANG) {
    throw bmknowError('invalid_document', `document.lang: must be at most ${String(MAX_DOCUMENT_LANG)} characters`)
  }
  return lang
}

function documentTitle(input: DocumentInput, text: string, path: string): string {
  const declared = typeof input.title === 'string' ? input.title.trim() : ''
  return clampTitle(declared || firstHeading(text) || fileStem(path) || path)
}

/**
 * Decodes and chunks one document. The manifest requires contiguous byte
 * ranges, so this function only prepares data; it never writes to Blob.
 *
 * @param sourceId - Owning source id.
 * @param input - Document path, title, language and UTF-8 bytes.
 * @param options - Chunk sizing for the source.
 * @returns Metadata and chunks in document order.
 * @throws FtsError with code `invalid_document` for empty or invalid input.
 */
export function prepareDocument(
  sourceId: string,
  input: DocumentInput,
  options: DocumentChunkOptions
): PreparedDocument {
  const path = normalizeDocumentPath(input.path)
  const docId = `${sourceId}/${path}`
  if (docId.length > MAX_DOCUMENT_ID) {
    throw bmknowError('invalid_document', `document.id: must be at most ${String(MAX_DOCUMENT_ID)} characters`)
  }
  if (input.bytes.byteLength === 0) throw bmknowError('invalid_document', 'document: is empty')
  const text = utf8Decode(input.bytes)
  const bytes = utf8Encode(text)
  const spans = chunkDocument(text, {maxChars: options.maxChars})
  const chunks = spans.map(span => {
    const id = `${docId}#${String(span.byteStart)}`
    if (id.length > 320) throw bmknowError('invalid_document', `chunk.id: must be at most 320 characters`)
    const ref: ChunkRef = {
      id,
      sourceId,
      docId,
      byteStart: span.byteStart,
      byteEnd: span.byteEnd,
      lineStart: span.lineStart,
      lineEnd: span.lineEnd,
      hash: span.hash
    }
    if (span.headingPath !== undefined) ref.headingPath = span.headingPath
    return {ref, text: span.text}
  })
  const lang = expectLang(input.lang)
  const meta: DocumentMeta = {
    id: docId,
    sourceId,
    title: documentTitle(input, text, path),
    path,
    hash: sha256Hex(bytes),
    lineCount: countLines(text),
    byteLength: bytes.byteLength
  }
  if (lang !== undefined) meta.lang = lang
  return {meta, chunks}
}

/**
 * Returns the last `overlap` code points of `text`, never splitting a surrogate
 * pair. Source overlap is applied when composing engine text, not when cutting
 * the contiguous chunk ranges.
 *
 * @param text - Text to take the tail of.
 * @param overlap - Number of code points; must be a non-negative safe integer.
 * @returns The tail, or an empty string for zero overlap.
 */
export function overlapTail(text: string, overlap: number): string {
  if (!Number.isSafeInteger(overlap) || overlap < 0) {
    throw bmknowError('invalid_config', 'chunk.overlap: must be a non-negative integer')
  }
  if (overlap === 0 || text.length === 0) return ''
  let count = 0
  let index = text.length
  while (index > 0 && count < overlap) {
    index -= 1
    const unit = text.charCodeAt(index)
    if (unit >= 0xdc00 && unit <= 0xdfff && index > 0) {
      const high = text.charCodeAt(index - 1)
      if (high >= 0xd800 && high <= 0xdbff) index -= 1
    }
    count += 1
  }
  return text.slice(index)
}
