import {createMockBlobApi, createMockStorage} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {createGenerationStore, POINTER_KEY} from '../src/index/generation.ts'
import {rebuildIndex} from '../src/index/rebuild.ts'
import {utf8Encode} from '../src/index/utf8.ts'
import {deleteSourceDocuments, saveSourceDocuments} from '../src/sources/documents.ts'
import type {SourceConfig} from '../src/sources/model.ts'
import {SOURCES_KEY} from '../src/sources/store.ts'

function source(overrides: Partial<SourceConfig> = {}): SourceConfig {
  return {
    id: 'notes',
    title: 'Notes',
    kind: 'manual',
    location: 'notes.md',
    chunk: {maxChars: 800, overlap: 0},
    enabled: true,
    ...overrides
  }
}

function setup() {
  return {storage: createMockStorage(), blob: createMockBlobApi()}
}

async function codeOf(operation: () => unknown): Promise<string> {
  try {
    await operation()
  } catch (error) {
    return (error as {code?: string}).code ?? ''
  }
  throw new Error('expected the operation to fail')
}

describe('rebuildIndex', () => {
  it('builds a generation from configured sources and their stored documents', async () => {
    const {storage, blob} = setup()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [source()]} as never}})
    await saveSourceDocuments({storage, blob}, 'notes', [
      {path: 'a.md', bytes: utf8Encode('# Alpha\n\nAlpha beta gamma.\n')},
      {path: 'b.md', bytes: utf8Encode('# Beta\n\nSecond document.\n')}
    ])
    const result = await rebuildIndex({storage, blob, generation: () => 'g1', now: () => 1234})
    expect(result).toMatchObject({generation: 'g1', documents: 2, chunks: 2, cleared: false})
    expect(result.status).toMatchObject({state: 'ready', generation: 'g1', docs: 2, sources: 1, enabledSources: 1})
  })

  it('skips sources without documents and clears the pointer when none remain', async () => {
    const {storage, blob} = setup()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [source()]} as never}})
    const empty = await rebuildIndex({storage, blob, generation: () => 'g1'})
    expect(empty).toMatchObject({cleared: true, hadIndex: false, generation: null})
    expect(empty.status.state).toBe('empty')

    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode('# Alpha\n\nalpha')}])
    const built = await rebuildIndex({storage, blob, generation: () => 'g2'})
    expect(built).toMatchObject({cleared: false, hadIndex: false, generation: 'g2', documents: 1})
    expect(storage.snapshot().has(POINTER_KEY)).toBe(true)

    await deleteSourceDocuments({storage, blob}, 'notes')
    const cleared = await rebuildIndex({storage, blob, generation: () => 'g3'})
    expect(cleared).toMatchObject({cleared: true, hadIndex: true, generation: null, documents: 0})
    expect(cleared.status.state).toBe('empty')
    expect(storage.snapshot().has(POINTER_KEY)).toBe(false)
    await expect(createGenerationStore({blob, storage}).loadCurrent()).resolves.toBeNull()
  })

  it('carries the enabled flag into the new generation', async () => {
    const {storage, blob} = setup()
    await storage.commit({
      set: {
        [SOURCES_KEY]: {
          schema: 1,
          sources: [source(), source({id: 'other', title: 'Other', enabled: false})]
        } as never
      }
    })
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode('# Alpha\n\nalpha')}])
    await saveSourceDocuments({storage, blob}, 'other', [{path: 'b.md', bytes: utf8Encode('# Beta\n\nbeta')}])
    const result = await rebuildIndex({storage, blob, generation: () => 'g1'})
    expect(result.status).toMatchObject({state: 'ready', sources: 2, enabledSources: 1, docs: 2})
  })

  it('refuses to rebuild from a damaged or future-schema configuration', async () => {
    const {storage, blob} = setup()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [{id: 'bad'}]} as never}})
    expect(await codeOf(() => rebuildIndex({storage, blob}))).toBe('invalid_config')
    await storage.commit({set: {[SOURCES_KEY]: {schema: 2, sources: []} as never}})
    expect(await codeOf(() => rebuildIndex({storage, blob}))).toBe('invalid_config')
  })

  it('keeps the previous generation when the new build fails', async () => {
    const {storage, blob} = setup()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [source()]} as never}})
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode('# Alpha\n\nalpha')}])
    await rebuildIndex({storage, blob, generation: () => 'g1'})
    await blob.delete({key: (await blob.list({prefix: 'bmknow/sources/notes/'})).items[0]?.key ?? ''})
    expect(await codeOf(() => rebuildIndex({storage, blob, generation: () => 'g2'}))).toBe('parse_error')
    const current = await createGenerationStore({blob, storage}).loadCurrent()
    expect(current?.pointer.generation).toBe('g1')
  })
})
