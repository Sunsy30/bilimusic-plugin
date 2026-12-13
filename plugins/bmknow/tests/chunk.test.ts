import {describe, expect, it} from 'vitest'
import {encodeBmknowEnvelope} from '../src/contracts/envelope.ts'
import {chunkDocument, countLines} from '../src/index/chunk.ts'
import {sha256Hex} from '../src/index/sha256.ts'
import {utf8Encode, utf8Length} from '../src/index/utf8.ts'
import {validPayload} from './contract-fixtures.ts'

function assertTiling(text: string, maxChars: number): ReturnType<typeof chunkDocument> {
  const chunks = chunkDocument(text, {maxChars})
  let bytes = 0
  for (const [index, chunk] of chunks.entries()) {
    expect(chunk.index).toBe(index)
    expect(chunk.byteStart).toBe(bytes)
    expect(chunk.byteEnd).toBe(bytes + utf8Length(chunk.text))
    expect(chunk.byteEnd).toBeGreaterThan(chunk.byteStart)
    expect(Array.from(chunk.text).length).toBeLessThanOrEqual(maxChars)
    expect(chunk.hash).toBe(sha256Hex(utf8Encode(chunk.text)))
    expect(chunk.lineEnd).toBeGreaterThanOrEqual(chunk.lineStart)
    bytes = chunk.byteEnd
  }
  for (let index = 0; index < chunks.length - 1; index += 1) {
    const current = chunks[index]?.text ?? ''
    const next = chunks[index + 1]?.text ?? ''
    const before = current.charCodeAt(current.length - 1)
    const after = next.charCodeAt(0)
    expect(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff).toBe(false)
  }
  expect(chunks.map(chunk => chunk.text).join('')).toBe(text)
  expect(bytes).toBe(utf8Length(text))
  return chunks
}

describe('countLines', () => {
  it('counts empty, single and trailing-newline documents', () => {
    expect(countLines('')).toBe(0)
    expect(countLines('one')).toBe(1)
    expect(countLines('one\ntwo')).toBe(2)
    expect(countLines('one\ntwo\n')).toBe(3)
  })
})

describe('chunkDocument', () => {
  it('returns no chunks for an empty document', () => {
    expect(chunkDocument('', {maxChars: 100})).toEqual([])
  })

  it('covers a short document with one chunk', () => {
    const chunks = chunkDocument('hello world', {maxChars: 100})
    expect(chunks).toHaveLength(1)
    expect(chunks[0]).toMatchObject({
      index: 0,
      text: 'hello world',
      byteStart: 0,
      byteEnd: 11,
      lineStart: 1,
      lineEnd: 1,
      hash: sha256Hex(utf8Encode('hello world'))
    })
  })

  it('tiles the document without gaps or overlaps', () => {
    const text = [
      '# Notes',
      '',
      'First paragraph with some words. '.repeat(10),
      '',
      '## Details',
      '',
      '第二段包含中文和 emoji 😀。'.repeat(20),
      '',
      '```ts',
      'const value = 1',
      '```',
      '',
      'tail'
    ].join('\n')
    const chunks = assertTiling(text, 200)
    expect(chunks.length).toBeGreaterThan(1)
  })

  it('prefers a paragraph break over a hard cut', () => {
    const text = `${'a'.repeat(60)}\n\n${'b'.repeat(60)}`
    const [first, second] = chunkDocument(text, {maxChars: 100})
    expect(first?.text).toBe(`${'a'.repeat(60)}\n\n`)
    expect(second?.text).toBe('b'.repeat(60))
    expect(first?.lineEnd).toBe(2)
    expect(second?.lineStart).toBe(3)
  })

  it('prefers a CRLF paragraph break', () => {
    const text = `${'a'.repeat(60)}\r\n\r\n${'b'.repeat(60)}`
    const [first, second] = chunkDocument(text, {maxChars: 100})
    expect(first?.text).toBe(`${'a'.repeat(60)}\r\n\r\n`)
    expect(second?.text).toBe('b'.repeat(60))
  })

  it('falls back to a line break', () => {
    const text = `${'a'.repeat(60)}\n${'b'.repeat(60)}`
    const [first, second] = chunkDocument(text, {maxChars: 100})
    expect(first?.text).toBe(`${'a'.repeat(60)}\n`)
    expect(second?.text).toBe('b'.repeat(60))
  })

  it('hard cuts when no break is available', () => {
    const chunks = chunkDocument('a'.repeat(250), {maxChars: 100})
    expect(chunks.map(chunk => chunk.text.length)).toEqual([100, 100, 50])
    expect(chunks.map(chunk => chunk.lineStart)).toEqual([1, 1, 1])
  })

  it('computes byte offsets for multi-byte text', () => {
    const text = '知识库知识库'
    const chunks = chunkDocument(text, {maxChars: 3})
    expect(chunks.map(chunk => chunk.text)).toEqual(['知识库', '知识库'])
    expect(chunks.map(chunk => chunk.byteStart)).toEqual([0, 9])
    expect(chunks.map(chunk => chunk.byteEnd)).toEqual([9, 18])
  })

  it('tracks heading paths and resets on a higher level', () => {
    const chunks = chunkDocument('# A\n## B\nbody\n# C\nmore\n### D\ndeep', {maxChars: 1000})
    expect(chunks[0]?.headingPath).toEqual(['A'])

    const multi = chunkDocument('# A\ntext one\n\n## B\ntext two\n\n# C\ntext three', {maxChars: 10})
    expect(multi[0]?.headingPath).toEqual(['A'])
    expect(multi.some(chunk => chunk.headingPath?.join('/') === 'A/B')).toBe(true)
    expect(multi.some(chunk => chunk.headingPath?.join('/') === 'C')).toBe(true)
  })

  it('keeps a trailing hash attached to the heading text', () => {
    const [chunk] = chunkDocument('## C# notes\nbody', {maxChars: 100})
    expect(chunk?.headingPath).toEqual(['C# notes'])
    const [stripped] = chunkDocument('## C# notes ##\nbody', {maxChars: 100})
    expect(stripped?.headingPath).toEqual(['C# notes'])
  })

  it('ignores heading-like lines inside fenced code', () => {
    const text = '```\n# not a heading\n```\n\n# Real\ntext'
    const chunks = chunkDocument(text, {maxChars: 1000})
    expect(chunks[0]?.headingPath).toBeUndefined()
    expect(chunks[0]?.lineStart).toBe(1)
  })

  it('keeps CRLF bytes while counting lines by LF', () => {
    const text = 'one\r\ntwo\r\n'
    const [chunk] = chunkDocument(text, {maxChars: 100})
    expect(chunk?.text).toBe(text)
    expect(chunk?.byteEnd).toBe(10)
    expect(chunk?.lineEnd).toBe(3)
    expect(countLines(text)).toBe(3)
  })

  it('keeps surrogate pairs intact when a hard cut lands between them', () => {
    const chunks = chunkDocument('😀😀😀', {maxChars: 1})
    expect(chunks.map(chunk => chunk.text)).toEqual(['😀', '😀', '😀'])
    expect(chunks.map(chunk => chunk.byteEnd)).toEqual([4, 8, 12])
  })

  it('tiles arbitrary mixed text within the document line count', () => {
    let seed = 7
    const random = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) >>> 0
      return seed
    }
    const alphabet = ['a', 'b', '\n', '\r', ' ', '知', '😀', '#', '`']
    for (let trial = 0; trial < 25; trial += 1) {
      let text = ''
      const length = random() % 500
      for (let index = 0; index < length; index += 1) text += alphabet[random() % alphabet.length] ?? 'a'
      const maxChars = 1 + (random() % 120)
      const chunks = assertTiling(text, maxChars)
      const lines = countLines(text)
      let previousStart = 1
      for (const chunk of chunks) {
        expect(chunk.lineStart).toBeGreaterThanOrEqual(previousStart)
        expect(chunk.lineEnd).toBeLessThanOrEqual(lines)
        previousStart = chunk.lineStart
      }
    }
  })

  it('clamps heading paths to the manifest limit without splitting a pair', () => {
    const long = chunkDocument(`# ${'x'.repeat(201)}\nbody`, {maxChars: 8000})
    expect(long[0]?.headingPath).toEqual(['x'.repeat(200)])
    const pair = chunkDocument(`# a${'😀'.repeat(100)}\nbody`, {maxChars: 8000})
    expect(pair[0]?.headingPath?.[0]?.length).toBe(199)
  })

  it('tracks the fence character and run length', () => {
    const mixed = '~~~\n```ts\n# fake\n~~~\n# Real\nbody'
    const mixedChunks = chunkDocument(mixed, {maxChars: 1})
    expect(mixedChunks.find(chunk => chunk.lineStart === 3)?.headingPath).toBeUndefined()
    expect(mixedChunks.find(chunk => chunk.lineStart === 5)?.headingPath).toEqual(['Real'])

    const nested = '````\n```\n# fake\n```\n````\n# Real'
    const nestedChunks = chunkDocument(nested, {maxChars: 1})
    expect(nestedChunks.find(chunk => chunk.lineStart === 3)?.headingPath).toBeUndefined()
    expect(nestedChunks.find(chunk => chunk.lineStart === 6)?.headingPath).toEqual(['Real'])
  })

  it('does not close a fence with trailing info', () => {
    const text = '```\n# fake\n``` x\n# still fake\n```\n# Real'
    const chunks = chunkDocument(text, {maxChars: 1})
    expect(chunks.find(chunk => chunk.lineStart === 2)?.headingPath).toBeUndefined()
    expect(chunks.find(chunk => chunk.lineStart === 4)?.headingPath).toBeUndefined()
    expect(chunks.find(chunk => chunk.lineStart === 6)?.headingPath).toEqual(['Real'])
  })

  it('recognizes indented headings and skips a leading BOM', () => {
    expect(chunkDocument('   # Title\nbody', {maxChars: 100})[0]?.headingPath).toEqual(['Title'])
    expect(chunkDocument('\uFEFF# Title\nbody', {maxChars: 100})[0]?.headingPath).toEqual(['Title'])
  })

  it('reports exact line ranges across hard cuts and CRLF', () => {
    const chunks = chunkDocument('a\nbb\nccc', {maxChars: 2})
    expect(chunks.map(chunk => [chunk.lineStart, chunk.lineEnd])).toEqual([
      [1, 1],
      [2, 2],
      [2, 3],
      [3, 3]
    ])
    expect(chunks.at(-1)?.lineEnd).toBe(countLines('a\nbb\nccc'))

    const crlf = chunkDocument('ab\r\ncd', {maxChars: 3})
    expect(crlf.map(chunk => chunk.text)).toEqual(['ab\r', '\ncd'])
    expect(crlf.map(chunk => [chunk.lineStart, chunk.lineEnd])).toEqual([
      [1, 1],
      [1, 2]
    ])
  })

  it('produces chunks accepted by the manifest encoder', () => {
    const text = `# ${'x'.repeat(201)}\n${'body '.repeat(60)}`
    const chunks = chunkDocument(text, {maxChars: 200})
    const payload = validPayload()
    payload.documents = [
      {
        id: 'doc-1',
        sourceId: 'notes',
        title: 'Doc',
        hash: sha256Hex(utf8Encode(text)),
        lineCount: countLines(text),
        byteLength: utf8Length(text)
      }
    ]
    payload.chunks = chunks.map((chunk, index) => ({
      id: `doc-1:${index}`,
      sourceId: 'notes',
      docId: 'doc-1',
      byteStart: chunk.byteStart,
      byteEnd: chunk.byteEnd,
      lineStart: chunk.lineStart,
      lineEnd: chunk.lineEnd,
      hash: chunk.hash,
      ...(chunk.headingPath === undefined ? {} : {headingPath: chunk.headingPath})
    }))
    expect(() => encodeBmknowEnvelope(payload, {documents: 1, terms: 3, bytes: 512})).not.toThrow()
  })

  it('rejects invalid maxChars', () => {
    for (const maxChars of [0, -1, 1.5, Number.NaN]) {
      expect(() => chunkDocument('text', {maxChars})).toThrowError(/maxChars/)
    }
  })
})
