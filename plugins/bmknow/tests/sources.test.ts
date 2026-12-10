import {describe, expect, it} from 'vitest'
import {SourceConfigError, validateChunkConfig, validateSourceConfig, validateSourceList} from '../src/sources/model.ts'

const SOURCE = {
  id: 'manual-notes',
  title: '本地笔记',
  kind: 'manual',
  location: 'notes.md',
  chunk: {maxChars: 1200, overlap: 120}
}

function fieldOf(operation: () => unknown): string {
  try {
    operation()
  } catch (error) {
    expect(error).toBeInstanceOf(SourceConfigError)
    return (error as SourceConfigError).field
  }
  throw new Error('expected validation to fail')
}

describe('validateChunkConfig', () => {
  it('accepts the documented bounds', () => {
    expect(validateChunkConfig({maxChars: 200, overlap: 0})).toEqual({maxChars: 200, overlap: 0})
    expect(validateChunkConfig({maxChars: 8000, overlap: 4000})).toEqual({maxChars: 8000, overlap: 4000})
  })

  it('rejects out-of-range and non-integer values', () => {
    expect(fieldOf(() => validateChunkConfig({maxChars: 199, overlap: 0}))).toBe('chunk.maxChars')
    expect(fieldOf(() => validateChunkConfig({maxChars: 8001, overlap: 0}))).toBe('chunk.maxChars')
    expect(fieldOf(() => validateChunkConfig({maxChars: 1200.5, overlap: 0}))).toBe('chunk.maxChars')
    expect(fieldOf(() => validateChunkConfig({maxChars: 1200, overlap: -1}))).toBe('chunk.overlap')
    expect(fieldOf(() => validateChunkConfig({maxChars: 1200, overlap: 601}))).toBe('chunk.overlap')
  })
})

describe('validateSourceConfig', () => {
  it('normalizes a manual source and defaults enabled', () => {
    expect(validateSourceConfig({...SOURCE, title: '  本地笔记  ', location: ' notes.md '})).toEqual({
      ...SOURCE,
      enabled: true
    })
  })

  it('accepts an HTTPS source', () => {
    expect(validateSourceConfig({...SOURCE, kind: 'http', location: 'https://example.com/knowledge.md'})).toMatchObject(
      {
        kind: 'http',
        location: 'https://example.com/knowledge.md'
      }
    )
  })

  it('rejects invalid ids, titles and kinds', () => {
    expect(fieldOf(() => validateSourceConfig({...SOURCE, id: 'Manual'}))).toBe('source.id')
    expect(fieldOf(() => validateSourceConfig({...SOURCE, id: '1notes'}))).toBe('source.id')
    expect(fieldOf(() => validateSourceConfig({...SOURCE, id: 'a'.repeat(65)}))).toBe('source.id')
    expect(fieldOf(() => validateSourceConfig({...SOURCE, title: '   '}))).toBe('source.title')
    expect(fieldOf(() => validateSourceConfig({...SOURCE, kind: 'ftp'}))).toBe('source.kind')
  })

  it('rejects insecure or credential-bearing HTTP locations', () => {
    expect(fieldOf(() => validateSourceConfig({...SOURCE, kind: 'http', location: 'http://example.com/a.md'}))).toBe(
      'source.location'
    )
    const credentials = ['demo', 'secret'].join(':')
    expect(
      fieldOf(() =>
        validateSourceConfig({...SOURCE, kind: 'http', location: `https://${credentials}@example.com/a.md`})
      )
    ).toBe('source.location')
    expect(fieldOf(() => validateSourceConfig({...SOURCE, kind: 'http', location: 'not a url'}))).toBe(
      'source.location'
    )
  })

  it('rejects non-object input', () => {
    expect(fieldOf(() => validateSourceConfig(null, 'source'))).toBe('source')
    expect(fieldOf(() => validateSourceConfig([], 'source'))).toBe('source')
  })
})

describe('validateSourceList', () => {
  it('keeps declaration order and rejects duplicate ids', () => {
    const sources = validateSourceList([SOURCE, {...SOURCE, id: 'second', title: '第二来源'}])
    expect(sources.map(source => source.id)).toEqual(['manual-notes', 'second'])
    expect(fieldOf(() => validateSourceList([SOURCE, SOURCE]))).toBe('sources')
    expect(fieldOf(() => validateSourceList('nope'))).toBe('sources')
  })
})
