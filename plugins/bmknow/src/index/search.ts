import {createIndex} from '@sunsy30-repo/bmfts-minisearch'
import {ENGINE_CONFIG} from '../contracts/descriptor.ts'
import {decodeBmknowEnvelope} from '../contracts/envelope.ts'
import {bmknowError} from '../contracts/errors.ts'
import type {SearchHit, SearchResult} from '../contracts/results.ts'
import type {BmknowPayload, ChunkRef} from '../contracts/types.ts'
import {readChunkText} from './chunk-text.ts'
import {createGenerationStore, type GenerationStoreOptions} from './generation.ts'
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

/**
 * Builds a single-line snippet around the first matched term. The window is
 * plain text: whitespace is collapsed, markup is not added, and truncation
 * respects code points.
 */
function snippetOf(text: string, terms: readonly string[]): string {
  const lower = text.toLowerCase()
  let at = -1
  let matched = 0
  for (const term of terms) {
    if (term.length === 0) continue
    const index = lower.indexOf(term.toLowerCase())
    if (index >= 0) {
      at = index
      matched = term.length
      break
    }
  }
  const start = at < 0 ? 0 : pairSafeStart(text, Math.max(0, at - SNIPPET_CONTEXT))
  const end = at < 0 ? Math.min(text.length, SNIPPET_CONTEXT * 2) : pairSafeEnd(text, at + matched + SNIPPET_CONTEXT)
  const characters = [...text.slice(start, end).replace(/\s+/gu, ' ').trim()]
  const cut = characters.length > SNIPPET_MAX ? characters.slice(0, SNIPPET_MAX) : characters
  const prefix = start > 0 ? '…' : ''
  const suffix = cut.length < characters.length || end < text.length ? '…' : ''
  return `${prefix}${cut.join('')}${suffix}`
}

function hitOf(
  sources: ReadonlyMap<string, BmknowPayload['sources'][number]>,
  documents: ReadonlyMap<string, BmknowPayload['documents'][number]>,
  chunk: ChunkRef,
  text: string,
  score: number,
  terms: string[]
): SearchHit | undefined {
  const source = sources.get(chunk.sourceId)
  const document = documents.get(chunk.docId)
  if (source === undefined || document === undefined || !source.enabled) return undefined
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
 * chunk, document and source. Disabled sources are removed after the engine
 * scan, and snippets come from the stored original text.
 *
 * @param options - Query, pagination, Blob/KV namespaces.
 * @returns The page, with `generation: null` before the first import.
 * @throws FtsError with a stable code for an invalid request or damaged index.
 */
export async function searchKnowledge(options: SearchOptions): Promise<SearchResult> {
  const limit = expectLimit(options.limit)
  const offset = expectOffset(options.offset)
  const loaded = await createGenerationStore({blob: options.blob, storage: options.storage}).loadCurrent()
  if (loaded === null) {
    return {generation: null, hits: [], total: 0, truncated: false}
  }
  const payload = decodeBmknowEnvelope(loaded.manifest)
  const textStore = createTextStore({blob: options.blob, generation: loaded.pointer.generation})
  const chunks = new Map(payload.chunks.map(chunk => [chunk.id, chunk]))
  const sources = new Map(payload.sources.map(source => [source.id, source]))
  const documents = new Map(payload.documents.map(document => [document.id, document]))
  const cache = new Map<string, string>()
  const engine = createIndex(ENGINE_CONFIG)
  try {
    await engine.open(payload.descriptor, loaded.engine)
    const request = {
      query: options.query,
      limit: ENGINE_SCAN_LIMIT,
      ...(options.operator === undefined ? {} : {operator: options.operator})
    }
    const response = await engine.search(request)
    const hits: SearchHit[] = []
    for (const hit of response.hits) {
      const chunk = chunks.get(hit.docId)
      if (chunk === undefined) continue
      let text = cache.get(chunk.id)
      if (text === undefined) {
        text = await readChunkText(textStore, payload, chunk)
        cache.set(chunk.id, text)
      }
      const mapped = hitOf(sources, documents, chunk, text, hit.score, hit.terms)
      if (mapped !== undefined) hits.push(mapped)
    }
    const page = hits.slice(offset, offset + limit)
    return {
      generation: loaded.pointer.generation,
      hits: page,
      total: hits.length,
      truncated: response.truncated || offset + page.length < hits.length
    }
  } finally {
    await engine.close()
  }
}
