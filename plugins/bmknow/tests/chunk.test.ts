import {describe, expect, it} from 'vitest'
import {chunkDocument, countLines} from '../src/index/chunk.ts'
import {sha256Hex} from '../src/index/sha256.ts'
import {utf8Encode, utf8Length} from '../src/index/utf8.ts'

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

  it('rejects invalid maxChars', () => {
    for (const maxChars of [0, -1, 1.5, Number.NaN]) {
      expect(() => chunkDocument('text', {maxChars})).toThrowError(/maxChars/)
    }
  })
})
