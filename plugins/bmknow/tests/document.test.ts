import {describe, expect, it} from 'vitest'
import {MAX_DOCUMENT_ID} from '../src/index/document.ts'
import {overlapTail, prepareDocument} from '../src/index/document.ts'
import {countLines} from '../src/index/chunk.ts'
import {sha256Hex} from '../src/index/sha256.ts'
import {utf8Encode} from '../src/index/utf8.ts'

function bytes(text: string): Uint8Array {
  return utf8Encode(text)
}

async function codeOf(operation: () => unknown): Promise<string> {
  try {
    await operation()
  } catch (error) {
    return (error as {code?: string}).code ?? ''
  }
  throw new Error('expected the operation to fail')
}

describe('prepareDocument', () => {
  it('derives ids, hashes and line counts from the original bytes', () => {
    const text = '# Notes\n\nfirst\nsecond\n'
    const prepared = prepareDocument('notes', {path: 'folder/notes.md', bytes: bytes(text)}, {maxChars: 10})
    expect(prepared.meta).toMatchObject({
      id: 'notes/folder/notes.md',
      sourceId: 'notes',
      title: 'Notes',
      path: 'folder/notes.md',
      hash: sha256Hex(bytes(text)),
      lineCount: countLines(text),
      byteLength: bytes(text).byteLength
    })
    expect(prepared.chunks.map(chunk => chunk.ref.id)).toEqual(
      prepared.chunks.map(chunk => `${prepared.meta.id}#${String(chunk.ref.byteStart)}`)
    )
    expect(prepared.chunks[0]?.ref).toMatchObject({
      sourceId: 'notes',
      docId: prepared.meta.id,
      byteStart: 0,
      lineStart: 1,
      hash: sha256Hex(bytes(prepared.chunks[0]?.text ?? ''))
    })
  })

  it('tiles the document with contiguous byte and line ranges', () => {
    const text = '# 标题\n\n第一段内容。\n\n第二段内容。\n'
    const prepared = prepareDocument('notes', {path: 'a.md', bytes: bytes(text)}, {maxChars: 8})
    let cursor = 0
    for (const chunk of prepared.chunks) {
      expect(chunk.ref.byteStart).toBe(cursor)
      expect(chunk.ref.byteEnd).toBeGreaterThan(chunk.ref.byteStart)
      expect(chunk.ref.lineEnd).toBeGreaterThanOrEqual(chunk.ref.lineStart)
      cursor = chunk.ref.byteEnd
      expect(chunk.ref.hash).toBe(sha256Hex(bytes(chunk.text)))
    }
    expect(cursor).toBe(prepared.meta.byteLength)
  })

  it('falls back to the file name when there is no heading', () => {
    const prepared = prepareDocument(
      'notes',
      {path: 'docs/readme.markdown', bytes: bytes('plain text')},
      {maxChars: 10}
    )
    expect(prepared.meta.title).toBe('readme')
  })

  it('prefers a declared title and ignores headings inside fences', () => {
    const fenced = prepareDocument(
      'notes',
      {path: 'a.md', bytes: bytes('```\n# Not a title\n```\nbody')},
      {maxChars: 10}
    )
    expect(fenced.meta.title).toBe('a')
    const declared = prepareDocument(
      'notes',
      {path: 'a.md', bytes: bytes('# Real\nbody'), title: '  Custom  '},
      {maxChars: 10}
    )
    expect(declared.meta.title).toBe('Custom')
  })

  it('clamps titles to the manifest limit without splitting a pair', () => {
    for (const title of ['😀'.repeat(150), `a${'😀'.repeat(150)}`]) {
      const prepared = prepareDocument('notes', {path: 'a.md', bytes: bytes('body'), title}, {maxChars: 10})
      expect(prepared.meta.title.length).toBeLessThanOrEqual(200)
      const last = prepared.meta.title.charCodeAt(prepared.meta.title.length - 1)
      expect(last).toBeGreaterThanOrEqual(0xdc00)
      expect(last).toBeLessThanOrEqual(0xdfff)
      const previous = prepared.meta.title.charCodeAt(prepared.meta.title.length - 2)
      expect(previous).toBeGreaterThanOrEqual(0xd800)
      expect(previous).toBeLessThanOrEqual(0xdbff)
    }
  })

  it('clamps a long heading path entry to the manifest limit', () => {
    const heading = `# ${'长'.repeat(250)}`
    const prepared = prepareDocument('notes', {path: 'a.md', bytes: bytes(`${heading}\n\nbody`)}, {maxChars: 20})
    expect(prepared.chunks[0]?.ref.headingPath?.[0]?.length).toBe(200)
  })

  it('keeps BOM and CRLF byte ranges consistent', () => {
    const text = '﻿# 标题\r\n\r\n正文\r\n'
    const prepared = prepareDocument('notes', {path: 'a.md', bytes: bytes(text)}, {maxChars: 6})
    const total = prepared.chunks.reduce((sum, chunk) => sum + chunk.text.length, 0)
    expect(total).toBe(text.length)
    expect(prepared.chunks.map(chunk => chunk.text).join('')).toBe(text)
  })

  it('rejects empty bytes, invalid UTF-8 and bad paths', async () => {
    expect(await codeOf(() => prepareDocument('notes', {path: 'a.md', bytes: new Uint8Array(0)}, {maxChars: 10}))).toBe(
      'invalid_document'
    )
    expect(
      await codeOf(() => prepareDocument('notes', {path: 'a.md', bytes: Uint8Array.from([0xff])}, {maxChars: 10}))
    ).toBe('invalid_document')
    expect(await codeOf(() => prepareDocument('notes', {path: '   ', bytes: bytes('x')}, {maxChars: 10}))).toBe(
      'invalid_document'
    )
    expect(
      await codeOf(() =>
        prepareDocument('notes', {path: 'a'.repeat(MAX_DOCUMENT_ID), bytes: bytes('x')}, {maxChars: 10})
      )
    ).toBe('invalid_document')
  })

  it('rejects absolute paths and parent segments', async () => {
    for (const path of [
      '/etc/passwd',
      '\\\\server\\share\\a.md',
      'C:/Users/a.md',
      'c:\\a.md',
      'C:foo',
      'c:',
      '../a.md',
      'docs/../../a.md'
    ]) {
      expect(await codeOf(() => prepareDocument('notes', {path, bytes: bytes('x')}, {maxChars: 10}))).toBe(
        'invalid_document'
      )
    }
  })

  it('rejects an oversized language tag', async () => {
    expect(
      await codeOf(() =>
        prepareDocument('notes', {path: 'a.md', bytes: bytes('x'), lang: 'x'.repeat(17)}, {maxChars: 10})
      )
    ).toBe('invalid_document')
  })
})

describe('overlapTail', () => {
  it('returns the last code points without splitting pairs', () => {
    expect(overlapTail('abcdef', 2)).toBe('ef')
    expect(overlapTail('abcdef', 0)).toBe('')
    expect(overlapTail('', 3)).toBe('')
    expect(overlapTail('知识库', 2)).toBe('识库')
    expect(overlapTail('a😀b', 2)).toBe('😀b')
    expect(overlapTail('a😀b', 1)).toBe('b')
  })

  it('rejects negative overlap', async () => {
    expect(await codeOf(() => overlapTail('x', -1))).toBe('invalid_config')
    expect(await codeOf(() => overlapTail('x', 1.5))).toBe('invalid_config')
  })
})
