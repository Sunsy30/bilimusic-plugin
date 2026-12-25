import {decodeBmknowEnvelope} from '../contracts/envelope.ts'
import {bmknowError} from '../contracts/errors.ts'
import type {SearchHit, SearchResult} from '../contracts/results.ts'
import type {ChunkRef, DocumentMeta, SourceMeta} from '../contracts/types.ts'
import {readChunkText} from './chunk-text.ts'
import {createBmknowEngine} from './engine.ts'
import {createGenerationStore, type GenerationStoreOptions} from './generation.ts'
import type {ReindexGate} from './serving.ts'
import {createTextStore} from './text-store.ts'

/** Hits returned when the caller does not choose a limit. */
export const DEFAULT_SEARCH_LIMIT = 10
/** Largest page a caller may request. */
export const MAX_SEARCH_LIMIT = 50
/** The engine contract caps one search at 100 hits. */
const ENGINE_SCAN_LIMIT = 100
const SNIPPET_CONTEXT = 60
const SNIPPET_MAX = 160

/** Dependencies and request for {@link searchKnowledge}. */
export interface SearchOptions extends Pick<GenerationStoreOptions, 'blob' | 'storage'> {
  /** Query text; the engine tokenizes it and does not rewrite it. */
  query: string
  /** Page size; clamped to {@link MAX_SEARCH_LIMIT}. Defaults to 10. */
  limit?: number
  /** Hits to skip after disabled sources are removed. Defaults to 0. */
  offset?: number
  /** How terms combine. Defaults to `OR`. */
  operator?: 'OR' | 'AND'
  /** Shared rebuild gate; while a `pause` rebuild is active, returns no hits. */
  lifecycle?: ReindexGate
}

interface Match {
  start: number
  end: number
}

interface Candidate {
  chunk: ChunkRef
  source: SourceMeta
  document: DocumentMeta
  score: number
  terms: string[]
}

function expectLimit(value: number | undefined): number {
  if (value === undefined) return DEFAULT_SEARCH_LIMIT
  if (!Number.isSafeInteger(value) || value < 1) {
    throw bmknowError('invalid_config', 'search.limit: must be a positive integer')
  }
  return Math.min(value, MAX_SEARCH_LIMIT)
}

function expectOffset(value: number | undefined): number {
  if (value === undefined) return 0
  if (!Number.isSafeInteger(value) || value < 0) {
    throw bmknowError('invalid_config', 'search.offset: must be a non-negative integer')
  }
  return value
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff
}

/** Moves a slice start back so it never splits a surrogate pair. */
function pairSafeStart(text: string, start: number): number {
  if (start > 0 && isLowSurrogate(text.charCodeAt(start))) return start - 1
  return start
}

/** Moves a slice end forward so it never splits a surrogate pair. */
function pairSafeEnd(text: string, end: number): number {
  if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))) {
    return end + 1
  }
  return end
}

/** Finds a term in the raw text, ignoring case only. */
function rawMatch(text: string, terms: readonly string[]): Match | undefined {
  const lower = text.toLowerCase()
  for (const term of terms) {
    if (term.length === 0) continue
    const at = lower.indexOf(term.toLowerCase())
    if (at >= 0) return {start: at, end: at + term.length}
  }
  return undefined
}

/**
 * Finds a term after applying the same NFKC + lowercase normalization the
 * tokenizer uses, and maps the normalized offsets back to the original text.
 * Normalization is applied per code point, which covers full/half-width forms
 * and case folding. Composed forms spanning several source code points are
 * not aligned; a query that only matches those falls back to the raw match or
 * the chunk head.
 */
function normalizedMatch(text: string, terms: readonly string[]): Match | undefined {
  let normalized = ''
  const offsets: number[] = []
  let index = 0
  for (const character of text) {
    const piece = character.normalize('NFKC').toLowerCase()
    for (let unit = 0; unit < piece.length; unit += 1) offsets.push(index)
    normalized += piece
    index += character.length
  }
  for (const term of terms) {
    const needle = term.normalize('NFKC').toLowerCase()
    if (needle.length === 0) continue
    const at = normalized.indexOf(needle)
    if (at < 0) continue
    const start = offsets[at]
    if (start === undefined) continue
    const next = at + needle.length
    return {start, end: next < offsets.length ? (offsets[next] ?? text.length) : text.length}
  }
  return undefined
}

/**
 * Builds a single-line snippet around the first matched term. The snippet is
 * verbatim source text: whitespace is collapsed, no markup is added or
 * escaped, and truncation respects code points. Callers that render HTML must
 * escape it.
 */
function snippetOf(text: string, terms: readonly string[]): string {
  const match = rawMatch(text, terms) ?? normalizedMatch(text, terms)
  const start = match === undefined ? 0 : pairSafeStart(text, Math.max(0, match.start - SNIPPET_CONTEXT))
  const end =
    match === undefined ? Math.min(text.length, SNIPPET_CONTEXT * 2) : pairSafeEnd(text, match.end + SNIPPET_CONTEXT)
  const characters = [...text.slice(start, end).replace(/\s+/gu, ' ').trim()]
  const cut = characters.length > SNIPPET_MAX ? characters.slice(0, SNIPPET_MAX) : characters
  const prefix = start > 0 ? '…' : ''
  const suffix = cut.length < characters.length || end < text.length ? '…' : ''
  return `${prefix}${cut.join('')}${suffix}`
}

function hitOf(candidate: Candidate, text: string): SearchHit {
  const {chunk, source, document, score, terms} = candidate
  const hit: SearchHit = {
    chunkId: chunk.id,
    docId: chunk.docId,
    sourceId: chunk.sourceId,
    sourceTitle: source.title,
    documentTitle: document.title,
    lineStart: chunk.lineStart,
    lineEnd: chunk.lineEnd,
    byteStart: chunk.byteStart,
    byteEnd: chunk.byteEnd,
    score,
    terms,
    snippet: snippetOf(text, terms)
  }
  if (document.path !== undefined) hit.path = document.path
  if (source.url !== undefined) hit.url = source.url
  if (chunk.headingPath !== undefined) hit.headingPath = chunk.headingPath
  return hit
}

/**
 * Searches the committed generation and maps each engine hit back to its
 * chunk, document and source. Disabled sources are removed before any text is
 * read, and only the requested page is read from Blob.
 *
 * @param options - Query, pagination, Blob/KV namespaces and optional rebuild gate.
 * @returns The page, with `generation: null` before the first import.
 * @throws FtsError with a stable code for an invalid request or damaged index.
 */
export async function searchKnowledge(options: SearchOptions): Promise<SearchResult> {
  const limit = expectLimit(options.limit)
  const offset = expectOffset(options.offset)
  const admission = options.lifecycle?.enterSearch()
  try {
    if (admission?.paused === true) {
      return {generation: null, hits: [], total: 0, truncated: false}
    }
    const loaded = await createGenerationStore({blob: options.blob, storage: options.storage}).loadCurrent()
    if (loaded === null) {
      return {generation: null, hits: [], total: 0, truncated: false}
    }
    const payload = decodeBmknowEnvelope(loaded.manifest)
    const textStore = createTextStore({blob: options.blob, generation: loaded.pointer.generation})
    const chunks = new Map(payload.chunks.map(chunk => [chunk.id, chunk]))
    const sources = new Map(payload.sources.map(source => [source.id, source]))
    const documents = new Map(payload.documents.map(document => [document.id, document]))
    const engine = createBmknowEngine()
    try {
      await engine.open(payload.descriptor, loaded.engine)
      const request = {
        query: options.query,
        limit: ENGINE_SCAN_LIMIT,
        ...(options.operator === undefined ? {} : {operator: options.operator})
      }
      const response = await engine.search(request)
      const candidates: Candidate[] = []
      for (const hit of response.hits) {
        const chunk = chunks.get(hit.docId)
        if (chunk === undefined) throw bmknowError('parse_error', 'search: engine hit is not in the manifest')
        const source = sources.get(chunk.sourceId)
        const document = documents.get(chunk.docId)
        if (source === undefined || document === undefined) {
          throw bmknowError('parse_error', 'search: hit metadata is missing')
        }
        if (!source.enabled) continue
        candidates.push({chunk, source, document, score: hit.score, terms: hit.terms})
      }
      const page = candidates.slice(offset, offset + limit)
      const cache = new Map<string, string>()
      const hits: SearchHit[] = []
      for (const candidate of page) {
        let text = cache.get(candidate.chunk.hash)
        if (text === undefined) {
          text = await readChunkText(textStore, payload, candidate.chunk)
          cache.set(candidate.chunk.hash, text)
        }
        hits.push(hitOf(candidate, text))
      }
      return {
        generation: loaded.pointer.generation,
        hits,
        total: candidates.length,
        truncated: response.truncated || offset + page.length < candidates.length
      }
    } finally {
      await engine.close()
    }
  } finally {
    admission?.done()
  }
}
