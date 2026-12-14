import {createMockBlobApi, createMockStorage} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {decodeBmknowEnvelope} from '../src/contracts/envelope.ts'
import {createGenerationStore} from '../src/index/generation.ts'
import {importSources, type ImportSourceInput} from '../src/index/import.ts'
import {searchKnowledge} from '../src/index/search.ts'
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

async function importDocs(
  sources: readonly ImportSourceInput[],
  blob: ReturnType<typeof createMockBlobApi>,
  storage: ReturnType<typeof createMockStorage>
): Promise<void> {
  await importSources({generation: 'g1', sources, blob, storage})
}

async function codeOf(operation: () => unknown): Promise<string> {
  try {
    await operation()
  } catch (error) {
    return (error as {code?: string}).code ?? ''
  }
  throw new Error('expected the operation to fail')
}

const NOTES = '# Alpha\n\nAlpha beta gamma.\n\n# Beta\n\nDelta epsilon alpha.\n'

describe('searchKnowledge', () => {
  it('returns an empty result before the first import', async () => {
    const {blob, storage} = setup()
    expect(await searchKnowledge({blob, storage, query: 'alpha'})).toEqual({
      generation: null,
      hits: [],
      total: 0,
      truncated: false
    })
  })

  it('maps engine hits to the chunk, document, source and snippet', async () => {
    const {blob, storage} = setup()
    await importDocs(
      [
        {
          source: source({id: 'web', title: 'Web', kind: 'http', location: 'https://example.com/notes.md'}),
          documents: [document('guide.md', NOTES)]
        }
      ],
      blob,
      storage
    )
    const result = await searchKnowledge({blob, storage, query: 'alpha', limit: 5})
    expect(result.generation).toBe('g1')
    expect(result.hits.length).toBeGreaterThan(0)
    const hit = result.hits[0]
    expect(hit).toMatchObject({
      docId: 'web/guide.md',
      sourceId: 'web',
      sourceTitle: 'Web',
      documentTitle: 'Alpha',
      path: 'guide.md',
      url: 'https://example.com/notes.md',
      lineStart: 1,
      score: expect.any(Number)
    })
    expect(hit?.terms).toContain('alpha')
    expect(hit?.snippet).toContain('Alpha')
    expect(hit?.snippet).not.toContain('\n')
    expect(hit?.chunkId).toBe(hit?.docId + '#0')
    expect(result.total).toBe(result.hits.length)
  })

  it('removes disabled sources', async () => {
    const {blob, storage} = setup()
    await importDocs(
      [
        {
          source: source(),
          documents: [document('a.md', 'alpha\n\nalpha\n\nalpha\n'), document('b.md', 'alpha\n\nalpha\n')]
        },
        {
          source: source({id: 'off', title: 'Off', enabled: false}),
          documents: [document('c.md', 'alpha\n')]
        }
      ],
      blob,
      storage
    )
    const result = await searchKnowledge({blob, storage, query: 'alpha'})
    expect(result.total).toBeGreaterThan(0)
    expect(result.hits.every(hit => hit.sourceId === 'notes')).toBe(true)
  })

  it('paginates with limit and offset and reports truncation', async () => {
    const {blob, storage} = setup()
    const chunked = source({chunk: {maxChars: 8, overlap: 0}})
    await importDocs([{source: chunked, documents: [document('a.md', 'alpha\n\nalpha\n\nalpha\n')]}], blob, storage)
    const all = await searchKnowledge({blob, storage, query: 'alpha', limit: 50})
    expect(all.hits.length).toBeGreaterThan(1)
    const page = await searchKnowledge({blob, storage, query: 'alpha', limit: 1, offset: 1})
    expect(page.hits).toHaveLength(1)
    expect(page.hits[0]?.chunkId).toBe(all.hits[1]?.chunkId)
    expect(page.truncated).toBe(true)
    const last = await searchKnowledge({blob, storage, query: 'alpha', limit: 1, offset: all.hits.length - 1})
    expect(last.truncated).toBe(false)
  })

  it('returns no hits for a query without matches', async () => {
    const {blob, storage} = setup()
    await importDocs([{source: source(), documents: [document('a.md', NOTES)]}], blob, storage)
    const result = await searchKnowledge({blob, storage, query: 'zzzz-no-match'})
    expect(result.hits).toEqual([])
    expect(result.truncated).toBe(false)
  })

  it('ignores damaged objects of disabled sources and unread hits', async () => {
    const {blob, storage} = setup()
    await importDocs(
      [
        {
          source: source(),
          documents: [document('a.md', 'alpha x'), document('b.md', 'alpha y'), document('c.md', 'alpha z')]
        },
        {source: source({id: 'off', title: 'Off', enabled: false}), documents: [document('d.md', 'alpha off')]}
      ],
      blob,
      storage
    )
    const loaded = await createGenerationStore({blob, storage}).loadCurrent()
    const payload = decodeBmknowEnvelope(loaded?.manifest ?? new Uint8Array(0))
    const byId = new Map(payload.chunks.map(chunk => [chunk.id, chunk]))
    const all = await searchKnowledge({blob, storage, query: 'alpha', limit: 50})
    expect(all.hits).toHaveLength(3)
    const disabled = payload.chunks.find(chunk => chunk.sourceId === 'off')
    const unread = byId.get(all.hits[2]?.chunkId ?? '')
    expect(disabled).toBeDefined()
    expect(unread).toBeDefined()
    for (const chunk of [disabled, unread]) {
      if (chunk === undefined) continue
      const key = `${payload.docStore.prefix}/${chunk.hash}.bin`
      const objects = await blob.list({prefix: key})
      const item = objects.items.find(entry => entry.key === key)
      if (item !== undefined) await blob.delete({key, expected: item.revision})
    }
    const result = await searchKnowledge({blob, storage, query: 'alpha', limit: 1})
    expect(result.hits.map(hit => hit.chunkId)).toEqual([all.hits[0]?.chunkId])
  })

  it('finds normalized terms in the original snippet text', async () => {
    const {blob, storage} = setup()
    // More than the 120-unit no-match fallback window, in one chunk, so only
    // the normalized match can center the snippet on the full-width text.
    const text = 'x '.repeat(70) + 'ＡＢＣ\n'
    await importDocs(
      [{source: source({chunk: {maxChars: 8000, overlap: 0}}), documents: [document('a.md', text)]}],
      blob,
      storage
    )
    const result = await searchKnowledge({blob, storage, query: 'abc'})
    expect(result.hits[0]?.snippet).toContain('ＡＢＣ')
  })

  it('rejects an invalid limit or offset', async () => {
    const {blob, storage} = setup()
    expect(await codeOf(() => searchKnowledge({blob, storage, query: 'alpha', limit: 0}))).toBe('invalid_config')
    expect(await codeOf(() => searchKnowledge({blob, storage, query: 'alpha', offset: -1}))).toBe('invalid_config')
  })

  it('reports a missing chunk object as parse_error', async () => {
    const {blob, storage} = setup()
    await importDocs([{source: source(), documents: [document('a.md', NOTES)]}], blob, storage)
    const objects = await blob.list({prefix: 'bmknow/index/g1/doc/'})
    for (const item of objects.items) await blob.delete({key: item.key, expected: item.revision})
    expect(await codeOf(() => searchKnowledge({blob, storage, query: 'alpha'}))).toBe('parse_error')
  })
})
