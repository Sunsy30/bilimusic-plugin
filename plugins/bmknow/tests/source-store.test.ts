import {createMockStorage} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import type {SourceConfig} from '../src/sources/model.ts'
import {loadSources, recoverSource, saveSources, SOURCES_KEY, upsertSource} from '../src/sources/store.ts'

const SOURCE: SourceConfig = {
  id: 'notes',
  title: 'Notes',
  kind: 'manual',
  location: 'notes.md',
  chunk: {maxChars: 800, overlap: 0},
  enabled: true
}

const OTHER: SourceConfig = {
  ...SOURCE,
  id: 'manual',
  title: 'Manual'
}

describe('source store', () => {
  it('treats a missing key as an empty configuration', async () => {
    const storage = createMockStorage()
    await expect(loadSources(storage)).resolves.toEqual({sources: [], revision: null, problems: [], recoverable: false})
  })

  it('round-trips a saved list with its revision', async () => {
    const storage = createMockStorage()
    await expect(saveSources(storage, [SOURCE], null)).resolves.toEqual({sources: [SOURCE], revision: 'r1'})
    await expect(loadSources(storage)).resolves.toEqual({
      sources: [SOURCE],
      revision: 'r1',
      problems: [],
      recoverable: false
    })
  })

  it('reports invalid entries and keeps the valid ones', async () => {
    const storage = createMockStorage()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [SOURCE, {id: 'bad'}]} as never}})
    const loaded = await loadSources(storage)
    expect(loaded.sources).toEqual([SOURCE])
    expect(loaded.problems).toEqual(['sources[1].title: must be a string'])
    expect(loaded.recoverable).toBe(true)
  })

  it('keeps the first entry when ids are duplicated', async () => {
    const storage = createMockStorage()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [SOURCE, {...OTHER, id: 'notes'}]} as never}})
    const loaded = await loadSources(storage)
    expect(loaded.sources).toEqual([SOURCE])
    expect(loaded.problems).toEqual(['sources[1].id: duplicate id: notes'])
    expect(loaded.recoverable).toBe(true)
  })

  it.each([
    ['a non-object envelope', 'damaged', 'sources: must be an object', true],
    ['a future schema', {schema: 2, sources: []}, 'sources.schema: expected 1', false],
    ['a non-array list', {schema: 1, sources: {}}, 'sources: must be an array', true]
  ])('reports %s without rejecting', async (_name, value, problem, recoverable) => {
    const storage = createMockStorage()
    await storage.commit({set: {[SOURCES_KEY]: value as never}})
    await expect(loadSources(storage)).resolves.toEqual({
      sources: [],
      revision: 'r1',
      problems: [problem],
      recoverable
    })
  })

  it('rejects an invalid list before writing', async () => {
    const storage = createMockStorage()
    await expect(saveSources(storage, [{...SOURCE, id: 'Bad'}], null)).rejects.toMatchObject({
      code: 'invalid_config'
    })
    expect(storage.size).toBe(0)
  })

  it('refuses a save when another writer committed first', async () => {
    const storage = createMockStorage()
    const observed = await loadSources(storage)
    await saveSources(storage, [SOURCE], observed.revision)
    await expect(saveSources(storage, [OTHER], observed.revision)).rejects.toMatchObject({
      code: 'config_mismatch',
      details: {reason: 'revision_changed'}
    })
    await expect(loadSources(storage)).resolves.toMatchObject({sources: [SOURCE]})
  })

  it('appends and replaces by id', async () => {
    const storage = createMockStorage()
    await upsertSource(storage, SOURCE)
    const appended = await upsertSource(storage, OTHER)
    expect(appended.sources.map(source => source.id)).toEqual(['notes', 'manual'])
    const replaced = await upsertSource(storage, {...SOURCE, title: 'Renamed'})
    expect(replaced.sources).toEqual([{...SOURCE, title: 'Renamed'}, OTHER])
  })

  it('preserves the stored enabled flag only when asked', async () => {
    const storage = createMockStorage()
    await saveSources(storage, [{...SOURCE, enabled: false}], null)
    const preserved = await upsertSource(storage, {...SOURCE, title: 'Renamed'}, {preserveEnabled: true})
    expect(preserved.sources).toEqual([{...SOURCE, title: 'Renamed', enabled: false}])
    const replaced = await upsertSource(storage, {...SOURCE, enabled: true})
    expect(replaced.sources).toEqual([{...SOURCE, enabled: true}])
  })

  it('recovers a damaged envelope from its readable entries', async () => {
    const storage = createMockStorage()
    const disabled = {...SOURCE, enabled: false}
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [disabled, {id: 'bad'}]} as never}})
    const recovered = await recoverSource(storage, {...SOURCE, title: 'Renamed'})
    expect(recovered.sources).toEqual([{...SOURCE, title: 'Renamed', enabled: false}])
    await expect(loadSources(storage)).resolves.toMatchObject({problems: [], revision: recovered.revision})
  })

  it('refuses recovery when no configuration is stored', async () => {
    const storage = createMockStorage()
    await expect(recoverSource(storage, SOURCE)).rejects.toMatchObject({
      code: 'invalid_config',
      details: {reason: 'not_recoverable'}
    })
    expect(storage.size).toBe(0)
  })

  it('refuses to upsert over a damaged envelope', async () => {
    const storage = createMockStorage()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [SOURCE, {id: 'bad'}]} as never}})
    await expect(upsertSource(storage, OTHER)).rejects.toMatchObject({
      code: 'invalid_config',
      details: {reason: 'unreadable_config'}
    })
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toMatchObject({sources: [SOURCE, {id: 'bad'}]})
  })

  it('leaves future-schema envelopes intact on upsert and recovery', async () => {
    const storage = createMockStorage()
    const future = {schema: 2, sources: [SOURCE], futureField: true}
    await storage.commit({set: {[SOURCES_KEY]: future as never}})
    await expect(upsertSource(storage, OTHER)).rejects.toMatchObject({
      code: 'invalid_config',
      details: {reason: 'unsupported_schema'}
    })
    await expect(recoverSource(storage, OTHER)).rejects.toMatchObject({
      code: 'invalid_config',
      details: {reason: 'unsupported_schema'}
    })
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toEqual(future)
  })

  it('refuses recovery when the stored configuration is intact', async () => {
    const storage = createMockStorage()
    await saveSources(storage, [SOURCE], null)
    await expect(recoverSource(storage, OTHER)).rejects.toMatchObject({
      code: 'invalid_config',
      details: {reason: 'not_recoverable'}
    })
    await expect(loadSources(storage)).resolves.toMatchObject({sources: [SOURCE], problems: [], recoverable: false})
  })
})
