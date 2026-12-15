import type {Sdk} from '@bilimusic/plugin-sdk'
import {bmknowError} from '../contracts/errors.ts'
import {MAX_SOURCE_TEXT_CHARS} from '../contracts/types.ts'
import type {DocumentInput} from '../index/document.ts'

/** File extensions accepted by the local Markdown picker. */
export const LOCAL_MARKDOWN_TYPES = ['md', 'markdown', 'txt'] as const

/** Fallback chunk size for `files.read`; matches the host limit at 0.6.2. */
export const DEFAULT_FILE_CHUNK_BYTES = 512 * 1024

/**
 * Upper bound for one source's raw bytes before decoding. A source may hold at
 * most {@link MAX_SOURCE_TEXT_CHARS} Unicode code points and each code point
 * encodes to at most four UTF-8 bytes.
 */
export const MAX_LOCAL_SOURCE_BYTES = MAX_SOURCE_TEXT_CHARS * 4

/** The host file operations used by the local Markdown importer. */
export type LocalFileApi = Pick<Sdk['files'], 'pick' | 'read' | 'release'>

/** Options for {@link pickLocalMarkdown}. */
export interface LocalMarkdownOptions {
  /** Bytes requested per `files.read` call (1–{@link DEFAULT_FILE_CHUNK_BYTES}); defaults to the maximum. */
  chunkBytes?: number
}

type Selection = Awaited<ReturnType<LocalFileApi['pick']>>[number]

interface ReadBudget {
  used: number
}

function expectChunkBytes(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > DEFAULT_FILE_CHUNK_BYTES) {
    throw bmknowError(
      'invalid_config',
      `files.chunkBytes: must be an integer between 1 and ${String(DEFAULT_FILE_CHUNK_BYTES)}`
    )
  }
  return value
}

function sourceTooLarge(): never {
  throw bmknowError('source_too_large', `local files: exceeds ${String(MAX_LOCAL_SOURCE_BYTES)} bytes`, {
    limit: MAX_LOCAL_SOURCE_BYTES
  })
}

function joinParts(parts: readonly Uint8Array[], total: number): Uint8Array {
  const result = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.byteLength
  }
  return result
}

function validateNames(selections: readonly Selection[]): string[] {
  const names = new Set<string>()
  const trimmed: string[] = []
  for (const selection of selections) {
    const name = selection.name.trim()
    if (name.length === 0) throw bmknowError('invalid_document', 'file.name: must not be empty')
    if (names.has(name)) throw bmknowError('duplicate_id', 'local files: duplicate document name')
    names.add(name)
    trimmed.push(name)
  }
  return trimmed
}

function checkDeclaredTotal(selections: readonly Selection[]): void {
  let declaredBytes = 0
  for (const selection of selections) {
    if (selection.size === undefined) continue
    declaredBytes += selection.size
    if (declaredBytes > MAX_LOCAL_SOURCE_BYTES) sourceTooLarge()
  }
}

async function releaseAll(files: LocalFileApi, selections: readonly Selection[]): Promise<void> {
  for (const selection of selections) {
    await files.release(selection.file).catch(() => undefined)
  }
}

async function readSelection(
  files: LocalFileApi,
  selection: Selection,
  chunkBytes: number,
  budget: ReadBudget
): Promise<Uint8Array> {
  if (selection.size !== undefined && selection.size > MAX_LOCAL_SOURCE_BYTES - budget.used) sourceTooLarge()
  const parts: Uint8Array[] = []
  let offset = 0
  // Read until EOF rather than stopping at the declared size: the file may
  // have grown after picking or the reported size may be stale.
  for (;;) {
    const data = await files.read(selection.file, {offset, length: chunkBytes})
    if (data.byteLength === 0) break
    if (data.byteLength > chunkBytes) {
      throw bmknowError('parse_error', 'file: read returned more bytes than requested')
    }
    budget.used += data.byteLength
    if (budget.used > MAX_LOCAL_SOURCE_BYTES) sourceTooLarge()
    parts.push(data)
    offset += data.byteLength
  }
  if (offset === 0) throw bmknowError('invalid_document', 'file: is empty')
  return joinParts(parts, offset)
}

/**
 * Opens the host file picker for Markdown files and reads the selected files
 * into document inputs. Handles are always released, including on validation
 * or read failures. Oversized files are rejected from their declared size
 * before reading when the host provides one; files are then streamed to EOF
 * (a stale smaller declared size cannot truncate the document) with cumulative
 * bytes capped so an unreported or stale size cannot exhaust memory. Document
 * text limits are enforced again by the import pipeline.
 *
 * @param files - Host file namespace implementing pick/read/release.
 * @param options - Optional read chunk size.
 * @returns Selected documents in picker order; empty when the picker returns no files.
 * @throws FtsError with `source_too_large` for oversized selections,
 *   `invalid_document` for empty names or files, `duplicate_id` for duplicate
 *   names, and the host's error when picking or reading fails.
 */
export async function pickLocalMarkdown(
  files: LocalFileApi,
  options: LocalMarkdownOptions = {}
): Promise<DocumentInput[]> {
  const chunkBytes = expectChunkBytes(options.chunkBytes ?? DEFAULT_FILE_CHUNK_BYTES)
  const selections = await files.pick({mode: 'open', types: [...LOCAL_MARKDOWN_TYPES], multiple: true})
  if (selections.length === 0) return []

  try {
    const names = validateNames(selections)
    checkDeclaredTotal(selections)
    const budget: ReadBudget = {used: 0}
    const documents: DocumentInput[] = []
    for (const [index, selection] of selections.entries()) {
      const bytes = await readSelection(files, selection, chunkBytes, budget)
      const name = names[index]
      if (name === undefined) throw bmknowError('invalid_document', 'file.name: must not be empty')
      documents.push({path: name, bytes})
    }
    return documents
  } finally {
    await releaseAll(files, selections)
  }
}
