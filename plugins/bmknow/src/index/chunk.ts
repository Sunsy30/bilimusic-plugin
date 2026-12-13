import {bmknowError} from '../contracts/errors.ts'
import {sha256Hex} from './sha256.ts'
import {utf8Encode, utf8Length} from './utf8.ts'

/** One contiguous slice of a document, ready to become a `ChunkRef`. */
export interface ChunkSpan {
  /** 0-based position within the document. */
  index: number
  /** Original text of this slice. */
  text: string
  /** Half-open UTF-8 byte offset into the document. */
  byteStart: number
  /** Half-open UTF-8 byte offset into the document. */
  byteEnd: number
  /** 1-based first line, inclusive. */
  lineStart: number
  /** 1-based last line, inclusive. */
  lineEnd: number
  /** SHA-256 of the slice bytes, lowercase hex. */
  hash: string
  /** Markdown heading path at `lineStart`, outermost first. */
  headingPath?: string[]
}

/** Knobs for {@link chunkDocument}. */
export interface ChunkDocumentOptions {
  /**
   * Maximum characters (Unicode code points) per chunk; must be a positive
   * safe integer. A chunk may span two UTF-16 units to keep a surrogate pair
   * intact.
   */
  maxChars: number
}

interface Heading {
  line: number
  level: number
  text: string
}

const HEADING = /^(#{1,6})[ \t]+/u
const CLOSING = /[ \t]#+[ \t]*$/u
const FENCE = /^ {0,3}(```|~~~)/u

function expectMaxChars(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw bmknowError('invalid_config', 'maxChars: must be a positive integer')
  }
  return value
}

/**
 * Counts the lines of a document. An empty document has zero lines; a
 * trailing newline starts one more (possibly empty) line, matching
 * `String.prototype.split`.
 *
 * @param text - Original document text.
 * @returns Number of lines.
 */
export function countLines(text: string): number {
  if (text.length === 0) return 0
  let count = 1
  let index = text.indexOf('\n')
  while (index !== -1) {
    count += 1
    index = text.indexOf('\n', index + 1)
  }
  return count
}

/** Reads an ATX heading, dropping an optional closing hash sequence. */
function parseHeading(content: string): Heading | undefined {
  const match = HEADING.exec(content)
  if (match === null) return undefined
  const title = content.slice(match[0].length).replace(CLOSING, '').trim()
  if (title.length === 0) return undefined
  return {line: 0, level: (match[1] ?? '').length, text: title}
}

/** Collects ATX headings outside fenced code blocks, in line order. */
function collectHeadings(text: string): Heading[] {
  const headings: Heading[] = []
  let fenced = false
  for (const [offset, raw] of text.split('\n').entries()) {
    const content = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (FENCE.test(content)) {
      fenced = !fenced
    } else if (!fenced) {
      const heading = parseHeading(content)
      if (heading !== undefined) headings.push({...heading, line: offset + 1})
    }
  }
  return headings
}

/**
 * Chooses where a chunk ends. A paragraph break is preferred, then a line
 * break, then a hard cut at `maxChars`; the search only looks past the
 * halfway point so chunks do not shrink for no reason.
 */
function chooseEnd(text: string, start: number, maxChars: number): number {
  const limit = Math.min(start + maxChars, text.length)
  if (limit >= text.length) return text.length
  const floor = start + Math.ceil(maxChars / 2)
  const paragraph = text.lastIndexOf('\n\n', limit - 1)
  if (paragraph >= floor) return Math.min(paragraph + 2, limit)
  const line = text.lastIndexOf('\n', limit - 1)
  if (line >= floor) return line + 1
  return limit
}

/** Moves a boundary that would split a surrogate pair onto the pair. */
function keepPair(text: string, start: number, end: number): number {
  if (end <= start || end >= text.length) return end
  const before = text.charCodeAt(end - 1)
  const after = text.charCodeAt(end)
  const split = before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
  if (!split) return end
  return end - 1 > start ? end - 1 : end + 1
}

function headingPathAt(
  headings: readonly Heading[],
  cursor: {value: number; stack: Heading[]},
  line: number
): string[] | undefined {
  const stack = cursor.stack
  while (cursor.value < headings.length) {
    const heading = headings[cursor.value]
    if (heading === undefined || heading.line > line) break
    while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= heading.level) stack.pop()
    stack.push(heading)
    cursor.value += 1
  }
  return stack.length === 0 ? undefined : stack.map(heading => heading.text)
}

/**
 * Splits a document into contiguous chunks. The ranges tile the whole
 * document (no gaps, no overlaps) because the manifest requires byte ranges
 * to be contiguous; `overlap` from the source config is applied later when
 * composing engine text, not here.
 *
 * @param text - Original document text.
 * @param options - Chunk sizing.
 * @returns Chunks in document order; an empty document yields none.
 */
export function chunkDocument(text: string, options: ChunkDocumentOptions): ChunkSpan[] {
  const maxChars = expectMaxChars(options.maxChars)
  if (text.length === 0) return []
  const headings = collectHeadings(text)
  const cursor = {value: 0, stack: [] as Heading[]}
  const chunks: ChunkSpan[] = []
  let start = 0
  let byteStart = 0
  let newlinesBeforeStart = 0
  let index = 0
  while (start < text.length) {
    const end = keepPair(text, start, chooseEnd(text, start, maxChars))
    const slice = text.slice(start, end)
    const lineStart = newlinesBeforeStart + 1
    const newlinesInChunk = slice.split('\n').length - 1
    const newlinesBeforeEnd = newlinesBeforeStart + newlinesInChunk
    const endsWithNewline = end < text.length && text[end - 1] === '\n'
    const lineEnd = endsWithNewline ? newlinesBeforeEnd : newlinesBeforeEnd + 1
    const byteEnd = byteStart + utf8Length(slice)
    const chunk: ChunkSpan = {
      index,
      text: slice,
      byteStart,
      byteEnd,
      lineStart,
      lineEnd: Math.max(lineStart, lineEnd),
      hash: sha256Hex(utf8Encode(slice))
    }
    const headingPath = headingPathAt(headings, cursor, lineStart)
    if (headingPath !== undefined) chunk.headingPath = headingPath
    chunks.push(chunk)
    start = end
    byteStart = byteEnd
    newlinesBeforeStart = newlinesBeforeEnd
    index += 1
  }
  return chunks
}
