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

const HEADING = /^ {0,3}(#{1,6})[ \t]+/u
const CLOSING = /[ \t]#+[ \t]*$/u

/** Manifest limit for one `headingPath` entry, in UTF-16 units. */
const MAX_HEADING_UNITS = 200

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

/**
 * Clamps a heading or document title to the manifest limit without splitting a
 * surrogate pair.
 *
 * @param title - Candidate title.
 * @returns The title, at most 200 UTF-16 code units.
 */
export function clampTitle(title: string): string {
  if (title.length <= MAX_HEADING_UNITS) return title
  let end = MAX_HEADING_UNITS
  const before = title.charCodeAt(end - 1)
  if (before >= 0xd800 && before <= 0xdbff) end -= 1
  return title.slice(0, end).trimEnd()
}

/** Reads an ATX heading, dropping an optional closing hash sequence. */
function parseHeading(content: string): Heading | undefined {
  const match = HEADING.exec(content)
  if (match === null) return undefined
  const title = clampTitle(content.slice(match[0].length).replace(CLOSING, '').trim())
  if (title.length === 0) return undefined
  return {line: 0, level: (match[1] ?? '').length, text: title}
}

interface Fence {
  char: '`' | '~'
  size: number
}

function fenceOf(content: string): {fence: Fence; info: string} | undefined {
  let offset = 0
  while (offset < 3 && content[offset] === ' ') offset += 1
  const char = content[offset]
  if (char !== '`' && char !== '~') return undefined
  let end = offset
  while (content[end] === char) end += 1
  const size = end - offset
  if (size < 3) return undefined
  return {fence: {char, size}, info: content.slice(end).trim()}
}

function closesFence(open: Fence | undefined, line: {fence: Fence; info: string} | undefined): boolean {
  return (
    open !== undefined &&
    line !== undefined &&
    line.fence.char === open.char &&
    line.fence.size >= open.size &&
    line.info.length === 0
  )
}

/** Collects ATX headings outside fenced code blocks, in line order. */
function collectHeadings(text: string): Heading[] {
  const headings: Heading[] = []
  let open: Fence | undefined
  for (const [offset, raw] of text.split('\n').entries()) {
    let content = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (offset === 0 && content.startsWith('\uFEFF')) content = content.slice(1)
    const line = fenceOf(content)
    if (open !== undefined) {
      if (closesFence(open, line)) open = undefined
      continue
    }
    if (line !== undefined) {
      open = line.fence
      continue
    }
    const heading = parseHeading(content)
    if (heading !== undefined) headings.push({...heading, line: offset + 1})
  }
  return headings
}

/**
 * Returns the first ATX heading outside fenced code, or `undefined` when the
 * document has none. Used as the document title fallback.
 *
 * @param text - Markdown text.
 * @returns The first heading title, already clamped.
 */
export function firstHeading(text: string): string | undefined {
  return collectHeadings(text)[0]?.text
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
  const lf = text.lastIndexOf('\n\n', limit - 1)
  const crlf = text.lastIndexOf('\r\n\r\n', limit - 1)
  const paragraph = Math.max(lf, crlf)
  if (paragraph >= floor) return Math.min(paragraph + (crlf > lf ? 4 : 2), limit)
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
      lineEnd,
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
