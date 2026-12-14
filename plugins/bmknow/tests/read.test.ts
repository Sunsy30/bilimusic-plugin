import {createMockBlobApi, createMockStorage} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {importSources, type ImportSourceInput} from '../src/index/import.ts'
import {readDocument} from '../src/index/read.ts'
import {utf8Encode} from '../src/index/utf8.ts'
import type {SourceConfig} from '../src/sources/model.ts'

function source(overrides: Partial<SourceConfig> = {}): SourceConfig {
  return {
    id: 'notes',
    title: 'Notes',
    kind: 'manual',
    location: 'notes',
    chunk: {maxChars: 80, overlap: 0},
    enabled: true,
    ...overrides
  }
}

function document(path: string, text: string): {path: string; bytes: Uint8Array} {
  return {path, bytes: utf8Encode(text)}
}

function setup(): {
  blob: ReturnType<typeof createMockBlobApi>
  storage: ReturnType<typeof createMockStorage>
} {
  return {blob: createMockBlobApi(), storage: createMockStorage()}
}

async function importDoc(
  blob: ReturnType<typeof createMockBlobApi>,
  storage: ReturnType<typeof createMockStorage>,
  text: string,
  overrides: Partial<SourceConfig> = {}
): Promise<void> {
  const input: ImportSourceInput = {source: source(overrides), documents: [document('a.md', text)]}
  await importSources({generation: 'g1', sources: [input], blob, storage})
}

async function codeOf(operation: () => unknown): Promise<string> {
  try {
    await operation()
  } catch (error) {
    return (error as {code?: string}).code ?? ''
  }
  throw new Error('expected the operation to fail')
}

const TEXT = 'one\ntwo\nthree\nfour\nfive\n'

describe('readDocument', () => {
  it('returns the whole document with its original line endings', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage, TEXT)
    expect(await readDocument({blob, storage, docId: 'notes/a.md'})).toMatchObject({
      generation: 'g1',
      docId: 'notes/a.md',
      sourceId: 'notes',
      title: 'a',
      lineStart: 1,
      lineEnd: 6,
      text: TEXT,
      truncated: false
    })
  })

  it('reads a line range across chunk boundaries', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage, TEXT, {chunk: {maxChars: 7, overlap: 0}})
    expect(
      await readDocument({blob, storage, docId: 'notes/a.md', lineStart: 2, lineEnd: 4, before: 0, after: 0})
    ).toMatchObject({
      lineStart: 2,
      lineEnd: 4,
      text: 'two\nthree\nfour',
      truncated: false
    })
    expect(
      await readDocument({blob, storage, docId: 'notes/a.md', lineStart: 5, lineEnd: 5, before: 0, after: 0})
    ).toMatchObject({
      lineStart: 5,
      lineEnd: 5,
      text: 'five',
      truncated: false
    })
  })

  it('expands an explicit range by before and after lines and clamps to the document', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage, TEXT)
    expect(await readDocument({blob, storage, docId: 'notes/a.md', lineStart: 3, lineEnd: 3})).toMatchObject({
      lineStart: 1,
      lineEnd: 5,
      text: 'one\ntwo\nthree\nfour\nfive',
      truncated: false
    })
    expect(
      await readDocument({blob, storage, docId: 'notes/a.md', lineStart: 3, lineEnd: 4, before: 1, after: 0})
    ).toMatchObject({lineStart: 2, lineEnd: 4, text: 'two\nthree\nfour'})
  })

  it('preserves CRLF line endings', async () => {
    const {blob, storage} = setup()
    const text = 'alpha\r\nbeta\r\ngamma\r\n'
    await importDoc(blob, storage, text, {chunk: {maxChars: 8, overlap: 0}})
    expect(
      await readDocument({blob, storage, docId: 'notes/a.md', lineStart: 2, lineEnd: 2, before: 0, after: 0})
    ).toMatchObject({
      text: 'beta\r',
      truncated: false
    })
  })

  it('truncates to maxChars and reports the returned range', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage, TEXT)
    const result = await readDocument({blob, storage, docId: 'notes/a.md', lineStart: 1, lineEnd: 2, maxChars: 4})
    expect(result).toMatchObject({lineStart: 1, lineEnd: 1, text: 'one\n', truncated: true})
  })

  it('does not spend the read budget on lines before the range', async () => {
    const {blob, storage} = setup()
    const text = '汉'.repeat(2799) + '\n' + '字'.repeat(4000) + '\n'
    await importDoc(blob, storage, text, {chunk: {maxChars: 5600, overlap: 0}})
    expect(
      await readDocument({blob, storage, docId: 'notes/a.md', lineStart: 2, lineEnd: 2, before: 0, after: 0})
    ).toMatchObject({
      lineStart: 2,
      lineEnd: 2,
      text: '字'.repeat(4000),
      truncated: false
    })
  })

  it('truncates by code point without splitting surrogate pairs', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage, '😀😀😀😀\n')
    expect(await readDocument({blob, storage, docId: 'notes/a.md', maxChars: 2})).toMatchObject({
      text: '😀😀',
      truncated: true
    })
  })

  it('returns source and citation metadata', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage, 'body\n', {
      id: 'web',
      title: 'Web',
      kind: 'http',
      location: 'https://example.com/a.md'
    })
    expect(await readDocument({blob, storage, docId: 'web/a.md'})).toMatchObject({
      path: 'a.md',
      url: 'https://example.com/a.md'
    })
  })

  it('rejects an unknown document, invalid range and empty index', async () => {
    const {blob, storage} = setup()
    expect(await codeOf(() => readDocument({blob, storage, docId: 'notes/a.md'}))).toBe('invalid_document')
    await importDoc(blob, storage, TEXT)
    expect(await codeOf(() => readDocument({blob, storage, docId: 'notes/missing.md'}))).toBe('invalid_document')
    expect(await codeOf(() => readDocument({blob, storage, docId: 'notes/a.md', lineStart: 0}))).toBe('invalid_config')
    expect(await codeOf(() => readDocument({blob, storage, docId: 'notes/a.md', lineStart: 3, lineEnd: 2}))).toBe(
      'invalid_config'
    )
    expect(await codeOf(() => readDocument({blob, storage, docId: 'notes/a.md', lineEnd: 99}))).toBe('invalid_config')
  })

  it('reports a missing chunk object as parse_error', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage, TEXT)
    const objects = await blob.list({prefix: 'bmknow/index/g1/doc/'})
    for (const item of objects.items) await blob.delete({key: item.key, expected: item.revision})
    expect(await codeOf(() => readDocument({blob, storage, docId: 'notes/a.md'}))).toBe('parse_error')
  })
})
