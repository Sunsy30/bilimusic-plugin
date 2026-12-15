import {describe, expect, it} from 'vitest'
import {bmknowError} from '../src/contracts/errors.ts'
import {
  DEFAULT_FILE_CHUNK_BYTES,
  LOCAL_MARKDOWN_TYPES,
  MAX_LOCAL_SOURCE_BYTES,
  pickLocalMarkdown,
  type LocalFileApi
} from '../src/sources/local.ts'
import {utf8Encode} from '../src/index/utf8.ts'

interface FakeFile {
  name: string
  size?: number
  bytes?: Uint8Array
}

function fakeFiles(selected: readonly FakeFile[]) {
  const released: string[] = []
  const reads: {file: string; offset: number; length: number}[] = []
  const picks: unknown[] = []
  const contents = new Map<string, Uint8Array>()
  selected.forEach((file, index) => contents.set(`h${String(index)}`, file.bytes ?? new Uint8Array()))
  const api: LocalFileApi = {
    pick: async options => {
      picks.push(options)
      return selected.map((file, index) => ({
        file: `h${String(index)}`,
        name: file.name,
        ...(file.size === undefined ? {} : {size: file.size})
      }))
    },
    read: async (file, options = {}) => {
      const offset = options.offset ?? 0
      const length = options.length ?? DEFAULT_FILE_CHUNK_BYTES
      reads.push({file, offset, length})
      const bytes = contents.get(file) ?? new Uint8Array()
      return bytes.slice(offset, offset + length)
    },
    release: async file => {
      released.push(file)
    }
  }
  return {api, released, reads, picks}
}

async function codeOf(operation: () => unknown): Promise<string> {
  try {
    await operation()
  } catch (error) {
    return (error as {code?: string}).code ?? ''
  }
  throw new Error('expected the operation to fail')
}

describe('pickLocalMarkdown', () => {
  it('picks Markdown files, reads them in chunks and releases every handle', async () => {
    const a = utf8Encode('# A\n\nfirst document')
    const b = utf8Encode('# B\n\nsecond document')
    const fake = fakeFiles([
      {name: 'a.md', size: a.byteLength, bytes: a},
      {name: 'b.txt', size: b.byteLength, bytes: b}
    ])
    const documents = await pickLocalMarkdown(fake.api, {chunkBytes: 8})
    expect(fake.picks).toEqual([{mode: 'open', types: [...LOCAL_MARKDOWN_TYPES], multiple: true}])
    expect(fake.reads.map(read => read.offset)).toEqual([0, 8, 16, 19, 0, 8, 16, 20])
    expect(documents.map(document => document.path)).toEqual(['a.md', 'b.txt'])
    expect(documents.map(document => new TextDecoder().decode(document.bytes))).toEqual([
      '# A\n\nfirst document',
      '# B\n\nsecond document'
    ])
    expect(fake.released).toEqual(['h0', 'h1'])
  })

  it('reads until an empty chunk when the host omits the file size', async () => {
    const bytes = utf8Encode('abcdefghij')
    const fake = fakeFiles([{name: 'notes.md', bytes}])
    const documents = await pickLocalMarkdown(fake.api, {chunkBytes: 4})
    expect(fake.reads.map(read => [read.offset, read.length])).toEqual([
      [0, 4],
      [4, 4],
      [8, 4],
      [10, 4]
    ])
    expect(new TextDecoder().decode(documents[0]?.bytes)).toBe('abcdefghij')
    expect(fake.released).toEqual(['h0'])
  })

  it('returns no documents when the picker is cancelled with an empty selection', async () => {
    const fake = fakeFiles([])
    await expect(pickLocalMarkdown(fake.api)).resolves.toEqual([])
    expect(fake.released).toEqual([])
  })

  it('rejects an oversized declared file before reading and releases handles', async () => {
    const fake = fakeFiles([
      {name: 'a.md', size: 3, bytes: utf8Encode('abc')},
      {name: 'big.md', size: MAX_LOCAL_SOURCE_BYTES + 1}
    ])
    expect(await codeOf(() => pickLocalMarkdown(fake.api))).toBe('source_too_large')
    expect(fake.reads).toEqual([])
    expect(fake.released).toEqual(['h0', 'h1'])
  })

  it('rejects oversized cumulative bytes while streaming when sizes are unknown', async () => {
    const first = new Uint8Array(MAX_LOCAL_SOURCE_BYTES - 2).fill(0x61)
    const second = new Uint8Array(4).fill(0x62)
    const fake = fakeFiles([
      {name: 'a.md', bytes: first},
      {name: 'b.md', bytes: second}
    ])
    expect(await codeOf(() => pickLocalMarkdown(fake.api, {chunkBytes: 1024}))).toBe('source_too_large')
    expect(fake.released).toEqual(['h0', 'h1'])
  })

  it('rejects duplicate names in one selection before reading', async () => {
    const fake = fakeFiles([
      {name: 'same.md', size: 1},
      {name: ' same.md ', size: 1}
    ])
    expect(await codeOf(() => pickLocalMarkdown(fake.api))).toBe('duplicate_id')
    expect(fake.reads).toEqual([])
    expect(fake.released).toEqual(['h0', 'h1'])
  })

  it('rejects empty selections, empty files and invalid chunk sizes', async () => {
    const named = fakeFiles([{name: '   ', size: 1}])
    expect(await codeOf(() => pickLocalMarkdown(named.api))).toBe('invalid_document')
    expect(named.released).toEqual(['h0'])
    const empty = fakeFiles([{name: 'empty.md', size: 0}])
    expect(await codeOf(() => pickLocalMarkdown(empty.api))).toBe('invalid_document')
    expect(empty.released).toEqual(['h0'])
    const invalid = fakeFiles([{name: 'a.md', size: 1, bytes: utf8Encode('a')}])
    expect(await codeOf(() => pickLocalMarkdown(invalid.api, {chunkBytes: 0}))).toBe('invalid_config')
    expect(await codeOf(() => pickLocalMarkdown(invalid.api, {chunkBytes: DEFAULT_FILE_CHUNK_BYTES + 1}))).toBe(
      'invalid_config'
    )
    expect(invalid.released).toEqual([])
  })

  it('reads past a stale smaller declared size so the document is not truncated', async () => {
    const bytes = utf8Encode('abcdef')
    const fake = fakeFiles([{name: 'notes.md', size: 4, bytes}])
    const documents = await pickLocalMarkdown(fake.api, {chunkBytes: 4})
    expect(fake.reads.map(read => read.offset)).toEqual([0, 4, 6])
    expect(new TextDecoder().decode(documents[0]?.bytes)).toBe('abcdef')
    expect(fake.released).toEqual(['h0'])
  })

  it('rejects a read that returns more bytes than requested and still releases handles', async () => {
    const fake = fakeFiles([{name: 'a.md', size: 4, bytes: utf8Encode('abcdef')}])
    const api: LocalFileApi = {
      ...fake.api,
      read: async () => utf8Encode('antibyte')
    }
    expect(await codeOf(() => pickLocalMarkdown(api, {chunkBytes: 2}))).toBe('parse_error')
    expect(fake.released).toEqual(['h0'])
  })

  it('propagates host read failures and releases handles', async () => {
    const fake = fakeFiles([{name: 'a.md', size: 4, bytes: utf8Encode('abcd')}])
    const api: LocalFileApi = {
      ...fake.api,
      read: () => Promise.reject(bmknowError('parse_error', 'file read failed'))
    }
    await expect(pickLocalMarkdown(api)).rejects.toThrow('file read failed')
    expect(fake.released).toEqual(['h0'])
  })

  it('releases every handle when a later file fails to read', async () => {
    const fake = fakeFiles([
      {name: 'a.md', size: 4, bytes: utf8Encode('abcd')},
      {name: 'b.md', size: 4, bytes: utf8Encode('efgh')}
    ])
    const api: LocalFileApi = {
      ...fake.api,
      read: (file, options) =>
        file === 'h1' ? Promise.reject(bmknowError('parse_error', 'second read failed')) : fake.api.read(file, options)
    }
    await expect(pickLocalMarkdown(api)).rejects.toThrow('second read failed')
    expect(fake.released).toEqual(['h0', 'h1'])
  })
})
