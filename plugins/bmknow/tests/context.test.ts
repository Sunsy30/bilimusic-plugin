import {createMockBlobApi, createMockStorage} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {decodeBmknowEnvelope} from '../src/contracts/envelope.ts'
import {createGenerationStore} from '../src/index/generation.ts'
import {importSources} from '../src/index/import.ts'
import {contextDocument, readDocument} from '../src/index/read.ts'
import {utf8Encode} from '../src/index/utf8.ts'
import type {SourceConfig} from '../src/sources/model.ts'

const LINES = [
  '# Alpha',
  'alpha one',
  'alpha two',
  '',
  '# Beta',
  'beta one',
  'beta two',
  'beta three',
  '',
  '# Gamma',
  'gamma one',
  'gamma two',
  ''
]
const TEXT = LINES.join('\n')

function source(overrides: Partial<SourceConfig> = {}): SourceConfig {
  return {
    id: 'notes',
    title: 'Notes',
    kind: 'manual',
    location: 'notes',
    chunk: {maxChars: 24, overlap: 0},
    enabled: true,
    ...overrides
  }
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
  overrides: Partial<SourceConfig> = {}
): Promise<void> {
  await importSources({
    generation: 'g1',
    sources: [{source: source(overrides), documents: [{path: 'a.md', bytes: utf8Encode(TEXT)}]}],
    blob,
    storage
  })
}

async function docChunks(blob: ReturnType<typeof createMockBlobApi>, storage: ReturnType<typeof createMockStorage>) {
  const loaded = await createGenerationStore({blob, storage}).loadCurrent()
  if (loaded === null) throw new Error('expected a committed generation')
  const payload = decodeBmknowEnvelope(loaded.manifest)
  return payload.chunks
    .filter(chunk => chunk.docId === 'notes/a.md')
    .sort((left, right) => left.byteStart - right.byteStart)
}

function chunkAt(chunks: Awaited<ReturnType<typeof docChunks>>, index: number) {
  const chunk = chunks[index]
  if (chunk === undefined) throw new Error(`expected chunk ${String(index)}`)
  return chunk
}

async function codeOf(operation: () => unknown): Promise<string> {
  try {
    await operation()
  } catch (error) {
    return (error as {code?: string}).code ?? ''
  }
  throw new Error('expected the operation to fail')
}

describe('contextDocument', () => {
  it('merges the anchor heading section, neighbouring chunks and line range', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage)
    const chunks = await docChunks(blob, storage)
    expect(
      chunks.map(chunk => ({lineStart: chunk.lineStart, lineEnd: chunk.lineEnd, headingPath: chunk.headingPath}))
    ).toEqual([
      {lineStart: 1, lineEnd: 2, headingPath: ['Alpha']},
      {lineStart: 3, lineEnd: 5, headingPath: ['Alpha']},
      {lineStart: 6, lineEnd: 7, headingPath: ['Beta']},
      {lineStart: 8, lineEnd: 10, headingPath: ['Beta']},
      {lineStart: 11, lineEnd: 13, headingPath: ['Gamma']}
    ])
    const anchor = chunkAt(chunks, 2)
    const result = await contextDocument({blob, storage, docId: 'notes/a.md', chunkId: anchor.id})
    expect(result).toMatchObject({
      generation: 'g1',
      docId: 'notes/a.md',
      sourceId: 'notes',
      title: 'Alpha',
      chunkId: anchor.id,
      headingPath: ['Beta'],
      lineStart: 3,
      lineEnd: 13,
      truncated: false
    })
    expect(result.text).toBe(LINES.slice(2).join('\n'))
    expect(result.text).not.toContain('# Alpha')
  })

  it('includes the previous chunk when the anchor starts a new heading', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage)
    const chunks = await docChunks(blob, storage)
    const anchor = chunkAt(chunks, 4)
    const result = await contextDocument({blob, storage, docId: 'notes/a.md', chunkId: anchor.id})
    expect(result).toMatchObject({
      chunkId: anchor.id,
      headingPath: ['Gamma'],
      lineStart: 8,
      lineEnd: 13,
      truncated: false
    })
    expect(result.text).toBe(LINES.slice(7).join('\n'))
  })

  it('restarts at the anchor when truncating would drop it from the merged context', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage)
    const anchor = chunkAt(await docChunks(blob, storage), 2)
    const limited = await contextDocument({blob, storage, docId: 'notes/a.md', chunkId: anchor.id, maxChars: 20})
    expect(limited).toMatchObject({chunkId: anchor.id, headingPath: ['Beta'], lineStart: 6, truncated: true})
    expect([...limited.text].length).toBeLessThanOrEqual(20)
    expect(limited.text.startsWith('beta one')).toBe(true)
  })

  it('keeps the merged prefix when truncating still covers the anchor', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage)
    const anchor = chunkAt(await docChunks(blob, storage), 2)
    const full = await contextDocument({blob, storage, docId: 'notes/a.md', chunkId: anchor.id})
    const limited = await contextDocument({blob, storage, docId: 'notes/a.md', chunkId: anchor.id, maxChars: 40})
    expect(limited).toMatchObject({chunkId: anchor.id, headingPath: ['Beta'], lineStart: 3, truncated: true})
    expect(limited.lineEnd).toBeGreaterThanOrEqual(anchor.lineEnd)
    expect(full.text.startsWith(limited.text)).toBe(true)
  })

  it('truncates inside the anchor when the anchor alone exceeds maxChars', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage)
    const anchor = chunkAt(await docChunks(blob, storage), 2)
    const limited = await contextDocument({blob, storage, docId: 'notes/a.md', chunkId: anchor.id, maxChars: 5})
    expect(limited).toMatchObject({chunkId: anchor.id, headingPath: ['Beta'], lineStart: 6, truncated: true})
    expect(limited.text).toBe('beta ')
  })

  it('starts from the anchor chunk when chunks share one long line', async () => {
    const {blob, storage} = setup()
    const longLine = 'abcdefghijklmnopqrstuvwxyz'
    await importSources({
      generation: 'g1',
      sources: [
        {
          source: source({chunk: {maxChars: 8, overlap: 0}}),
          documents: [{path: 'a.md', bytes: utf8Encode(longLine)}]
        }
      ],
      blob,
      storage
    })
    const chunks = await docChunks(blob, storage)
    expect(chunks.every(chunk => chunk.lineStart === 1 && chunk.lineEnd === 1)).toBe(true)
    const anchor = chunkAt(chunks, 1)
    const limited = await contextDocument({
      blob,
      storage,
      docId: 'notes/a.md',
      chunkId: anchor.id,
      maxChars: 12
    })
    expect(limited).toMatchObject({chunkId: anchor.id, lineStart: 1, truncated: true})
    expect(limited.text).toBe('ijklmnopqrst')
  })

  it('reads the heading path of a line range through readDocument', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage)
    expect(
      await readDocument({blob, storage, docId: 'notes/a.md', lineStart: 6, lineEnd: 7, before: 0, after: 0})
    ).toMatchObject({
      headingPath: ['Beta'],
      text: 'beta one\nbeta two'
    })
  })

  it('anchors read on a chunk and expands by before and after lines', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage)
    const anchor = chunkAt(await docChunks(blob, storage), 2)
    expect(await readDocument({blob, storage, docId: 'notes/a.md', chunkId: anchor.id})).toMatchObject({
      chunkId: anchor.id,
      headingPath: ['Beta'],
      lineStart: 4,
      lineEnd: 9,
      text: LINES.slice(3, 9).join('\n'),
      truncated: false
    })
    expect(
      await readDocument({blob, storage, docId: 'notes/a.md', chunkId: anchor.id, before: 0, after: 0})
    ).toMatchObject({chunkId: anchor.id, lineStart: 6, lineEnd: 7, text: 'beta one\nbeta two'})
  })

  it('rejects chunk anchors combined with line bounds or from another document', async () => {
    const {blob, storage} = setup()
    await importSources({
      generation: 'g1',
      sources: [
        {
          source: source(),
          documents: [
            {path: 'a.md', bytes: utf8Encode(TEXT)},
            {path: 'plain.md', bytes: utf8Encode('plain one\nplain two\n')}
          ]
        }
      ],
      blob,
      storage
    })
    const anchor = chunkAt(await docChunks(blob, storage), 0)
    expect(
      await codeOf(() => readDocument({blob, storage, docId: 'notes/a.md', chunkId: anchor.id, lineStart: 1}))
    ).toBe('invalid_config')
    expect(await codeOf(() => readDocument({blob, storage, docId: 'notes/a.md', chunkId: anchor.id, lineEnd: 1}))).toBe(
      'invalid_config'
    )
    expect(
      await codeOf(() => readDocument({blob, storage, docId: 'notes/missing.md', chunkId: anchor.id, lineStart: 1}))
    ).toBe('invalid_config')
    expect(await codeOf(() => readDocument({blob, storage, docId: 'notes/a.md', chunkId: 'missing'}))).toBe(
      'invalid_document'
    )
    expect(await codeOf(() => readDocument({blob, storage, docId: 'notes/plain.md', chunkId: anchor.id}))).toBe(
      'invalid_document'
    )
    expect(await codeOf(() => readDocument({blob, storage, docId: 'notes/a.md', before: -1}))).toBe('invalid_config')
    expect(await codeOf(() => readDocument({blob, storage, docId: 'notes/a.md', after: 1.5}))).toBe('invalid_config')
  })

  it('clears headingPath for an anchorless chunk and truncates anchored reads', async () => {
    const {blob, storage} = setup()
    await importSources({
      generation: 'g1',
      sources: [
        {
          source: source(),
          documents: [{path: 'plain.md', bytes: utf8Encode('plain one\nplain two\n')}]
        }
      ],
      blob,
      storage
    })
    const loaded = await createGenerationStore({blob, storage}).loadCurrent()
    if (loaded === null) throw new Error('expected a committed generation')
    const anchor = decodeBmknowEnvelope(loaded.manifest).chunks.find(chunk => chunk.docId === 'notes/plain.md')
    if (anchor === undefined) throw new Error('expected a chunk')
    const result = await readDocument({blob, storage, docId: 'notes/plain.md', chunkId: anchor.id})
    expect(result.chunkId).toBe(anchor.id)
    expect(result.headingPath).toBeUndefined()
    const limited = await readDocument({
      blob,
      storage,
      docId: 'notes/plain.md',
      chunkId: anchor.id,
      maxChars: 1
    })
    expect(limited).toMatchObject({chunkId: anchor.id, truncated: true})
  })

  it('rejects an unknown document or chunk and an empty index', async () => {
    const {blob, storage} = setup()
    expect(await codeOf(() => contextDocument({blob, storage, docId: 'notes/a.md', chunkId: 'x'}))).toBe(
      'invalid_document'
    )
    await importDoc(blob, storage)
    expect(await codeOf(() => contextDocument({blob, storage, docId: 'notes/missing.md', chunkId: 'x'}))).toBe(
      'invalid_document'
    )
    expect(await codeOf(() => contextDocument({blob, storage, docId: 'notes/a.md', chunkId: 'missing'}))).toBe(
      'invalid_document'
    )
  })

  it('rejects a disabled source for context and read', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage, {enabled: false})
    const anchor = chunkAt(await docChunks(blob, storage), 0)
    expect(await codeOf(() => contextDocument({blob, storage, docId: 'notes/a.md', chunkId: anchor.id}))).toBe(
      'invalid_document'
    )
    expect(await codeOf(() => readDocument({blob, storage, docId: 'notes/a.md'}))).toBe('invalid_document')
  })

  it('reports missing chunk objects as parse_error', async () => {
    const {blob, storage} = setup()
    await importDoc(blob, storage)
    const anchor = chunkAt(await docChunks(blob, storage), 2)
    const objects = await blob.list({prefix: 'bmknow/index/g1/doc/'})
    for (const item of objects.items) await blob.delete({key: item.key, expected: item.revision})
    expect(await codeOf(() => contextDocument({blob, storage, docId: 'notes/a.md', chunkId: anchor.id}))).toBe(
      'parse_error'
    )
  })
})
