import {createMockBlobApi, createMockStorage} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {createSettings} from '../src/settings/editor.ts'
import {DEFAULT_DRAFT} from '../src/settings/defaults.ts'
import type {SourceConfig} from '../src/sources/model.ts'
import {SOURCES_KEY} from '../src/sources/store.ts'

function editor() {
  const storage = createMockStorage()
  const blob = createMockBlobApi()
  return {settings: createSettings({storage, blob}), storage, blob}
}

describe('settings editor', () => {
  it('echoes the whole draft after a field change', () => {
    const {settings} = editor()
    const state = settings.change({field: 'id', value: 'notes-2026'})
    expect(state.draft.id).toBe('notes-2026')
    expect(state.draft.maxChars).toBe(DEFAULT_DRAFT.maxChars)
    expect(state.error).toBe('')
    expect(state.output).toBe('')
  })

  it('ignores unknown fields and non-string values', () => {
    const {settings} = editor()
    const state = settings.change({field: 'bogus', value: 'x'} as never)
    expect(state.draft).toEqual(DEFAULT_DRAFT)
    const wrong = settings.change({field: 'id', value: 7} as never)
    expect(wrong.draft.id).toBe(DEFAULT_DRAFT.id)
  })

  it('ignores kind coming through the textual field action', () => {
    const {settings} = editor()
    const state = settings.change({field: 'kind', value: 'http'} as never)
    expect(state.draft.kind).toBe('manual')
  })

  it('normalizes the kind and rejects unknown kinds', () => {
    const {settings} = editor()
    expect(settings.kind('http').draft.kind).toBe('http')
    expect(settings.kind('ftp').draft.kind).toBe('manual')
  })

  it('persists the normalized source on submit', async () => {
    const {settings, storage} = editor()
    settings.change({field: 'id', value: 'notes-2026'})
    const state = await settings.submit()
    expect(state.error).toBe('')
    expect(state.output).toBe('已保存 notes-2026，共 1 个来源；重新激活插件后来源工具生效。')
    const entry = storage.snapshot().get(SOURCES_KEY)
    expect(entry?.value).toEqual({
      schema: 1,
      sources: [
        {
          id: 'notes-2026',
          title: DEFAULT_DRAFT.title,
          kind: 'manual',
          location: DEFAULT_DRAFT.location,
          chunk: {maxChars: 1200, overlap: 120},
          enabled: true
        }
      ]
    })
  })

  it('replaces the entry with the same id instead of appending', async () => {
    const {settings, storage} = editor()
    await settings.submit()
    settings.change({field: 'title', value: 'Renamed'})
    const state = await settings.submit()
    expect(state.output).toBe('已保存 manual-notes，共 1 个来源；重新激活插件后来源工具生效。')
    const entry = storage.snapshot().get(SOURCES_KEY)
    expect(entry?.value).toMatchObject({sources: [{id: 'manual-notes', title: 'Renamed'}]})
  })

  it('preserves the enabled flag when replacing an existing source', async () => {
    const {settings, storage} = editor()
    const disabled: SourceConfig = {
      id: DEFAULT_DRAFT.id,
      title: DEFAULT_DRAFT.title,
      kind: 'manual',
      location: DEFAULT_DRAFT.location,
      chunk: {maxChars: 1200, overlap: 120},
      enabled: false
    }
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [disabled]} as never}})
    settings.change({field: 'title', value: 'Renamed'})
    const state = await settings.submit()
    expect(state.error).toBe('')
    const entry = storage.snapshot().get(SOURCES_KEY)
    expect(entry?.value).toMatchObject({sources: [{id: DEFAULT_DRAFT.id, title: 'Renamed', enabled: false}]})
  })

  it('refuses to overwrite a partially damaged stored configuration', async () => {
    const {settings, storage} = editor()
    const valid: SourceConfig = {
      id: 'existing',
      title: 'Existing',
      kind: 'manual',
      location: 'existing.md',
      chunk: {maxChars: 800, overlap: 0},
      enabled: true
    }
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [valid, {id: 'bad'}]} as never}})
    const state = await settings.submit()
    expect(state.error).toBe('已存储的配置无法读取，未覆盖保存。可覆盖损坏配置以恢复。')
    expect(state.recoverable).toBe(true)
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toMatchObject({sources: [valid, {id: 'bad'}]})
  })

  it('reports a concurrent save as a retriable conflict', async () => {
    const storage = createMockStorage()
    const racing = {
      get: (keys: Parameters<typeof storage.get>[0]) => storage.get(keys),
      commit: async (input: Parameters<typeof storage.commit>[0]) => {
        await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: []}}})
        return storage.commit(input)
      }
    }
    const settings = createSettings({storage: racing, blob: createMockBlobApi()})
    const state = await settings.submit()
    expect(state.error).toBe('配置已被其它窗口修改，请重试。')
    expect(state.output).toBe('')
  })

  it('reports a save that races between reading and writing as a conflict', async () => {
    const storage = createMockStorage()
    let raced = false
    const racing = {
      get: async (keys: Parameters<typeof storage.get>[0]) => {
        const result = await storage.get(keys)
        if (!raced) {
          raced = true
          await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: []}}})
        }
        return result
      },
      commit: (input: Parameters<typeof storage.commit>[0]) => storage.commit(input)
    }
    const settings = createSettings({storage: racing, blob: createMockBlobApi()})
    const state = await settings.submit()
    expect(state.error).toBe('配置已被其它窗口修改，请重试。')
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toEqual({schema: 1, sources: []})
  })

  it('reports validation errors and clears stale output', async () => {
    const {settings, storage} = editor()
    settings.change({field: 'maxChars', value: '100'})
    const state = await settings.submit()
    expect(state.error).toContain('source.chunk.maxChars')
    expect(state.output).toBe('')
    expect(storage.size).toBe(0)
  })

  it('refuses to overwrite a damaged stored configuration', async () => {
    const {settings, storage} = editor()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: 'damaged'}}})
    const state = await settings.submit()
    expect(state.error).toBe('已存储的配置无法读取，未覆盖保存。可覆盖损坏配置以恢复。')
    expect(state.recoverable).toBe(true)
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toEqual({schema: 1, sources: 'damaged'})
  })

  it('overwrites a damaged configuration, discarding unreadable entries', async () => {
    const {settings, storage} = editor()
    const valid: SourceConfig = {
      id: 'existing',
      title: 'Existing',
      kind: 'manual',
      location: 'existing.md',
      chunk: {maxChars: 800, overlap: 0},
      enabled: false
    }
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [valid, {id: 'bad'}]} as never}})
    settings.change({field: 'id', value: 'recovered'})
    expect((await settings.submit()).recoverable).toBe(true)
    const state = await settings.overwrite()
    expect(state.error).toBe('')
    expect(state.recoverable).toBe(false)
    expect(state.output).toBe('已覆盖损坏配置并保存 recovered，共 2 个来源；重新激活插件后来源工具生效。')
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toEqual({
      schema: 1,
      sources: [
        valid,
        {
          id: 'recovered',
          title: DEFAULT_DRAFT.title,
          kind: 'manual',
          location: DEFAULT_DRAFT.location,
          chunk: {maxChars: 1200, overlap: 120},
          enabled: true
        }
      ]
    })
  })

  it('keeps the recovery affordance after editing the draft', async () => {
    const {settings, storage} = editor()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: 'damaged'}}})
    expect((await settings.submit()).recoverable).toBe(true)
    const edited = settings.change({field: 'title', value: 'Fixed'})
    expect(edited.recoverable).toBe(true)
    expect(edited.error).toBe('')
    const reset = settings.reset()
    expect(reset.recoverable).toBe(true)
  })

  it('keeps recovery across a save conflict and server-gates overwrite', async () => {
    const storage = createMockStorage()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: 'damaged'}}})
    let race = false
    const racing = {
      get: async (keys: Parameters<typeof storage.get>[0]) => {
        const result = await storage.get(keys)
        if (race) {
          race = false
          await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: 'damaged'}}})
        }
        return result
      },
      commit: (input: Parameters<typeof storage.commit>[0]) => storage.commit(input)
    }
    const settings = createSettings({storage: racing, blob: createMockBlobApi()})
    expect((await settings.submit()).recoverable).toBe(true)
    race = true
    const conflicted = await settings.overwrite()
    expect(conflicted.error).toBe('配置已被其它窗口修改，请重试。')
    expect(conflicted.recoverable).toBe(true)

    const intact = createMockStorage()
    await intact.commit({set: {[SOURCES_KEY]: {schema: 1, sources: []}}})
    const fresh = createSettings({storage: intact, blob: createMockBlobApi()})
    const rejected = await fresh.overwrite()
    expect(rejected.error).toBe('当前来源配置完好，无需覆盖保存。')
    expect(rejected.recoverable).toBe(false)
    expect(intact.snapshot().get(SOURCES_KEY)?.value).toEqual({schema: 1, sources: []})
  })

  it('keeps recovery after a transient storage failure', async () => {
    const storage = createMockStorage()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: 'damaged'}}})
    let offline = true
    const flaky = {
      get: (keys: Parameters<typeof storage.get>[0]) => storage.get(keys),
      commit: async (input: Parameters<typeof storage.commit>[0]) => {
        if (offline) throw new Error('storage offline')
        return storage.commit(input)
      }
    }
    const settings = createSettings({storage: flaky, blob: createMockBlobApi()})
    expect((await settings.submit()).recoverable).toBe(true)
    const failed = await settings.overwrite()
    expect(failed.error).toBe('配置保存失败：storage offline')
    expect(failed.recoverable).toBe(true)
    offline = false
    expect((await settings.overwrite()).recoverable).toBe(false)
  })

  it('clears recovery when the stored envelope becomes a future schema', async () => {
    const storage = createMockStorage()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: 'damaged'}}})
    const settings = createSettings({storage, blob: createMockBlobApi()})
    expect((await settings.submit()).recoverable).toBe(true)
    await storage.commit({set: {[SOURCES_KEY]: {schema: 2, sources: []} as never}})
    const rejected = await settings.overwrite()
    expect(rejected.error).toBe('已存储的配置版本不受支持，无法覆盖保存。')
    expect(rejected.recoverable).toBe(false)
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toEqual({schema: 2, sources: []})
  })

  it('refuses to overwrite a future-schema configuration', async () => {
    const {settings, storage} = editor()
    const future = {schema: 2, sources: [{id: 'new'}]}
    await storage.commit({set: {[SOURCES_KEY]: future as never}})
    const submitted = await settings.submit()
    expect(submitted.error).toBe('已存储的配置版本不受支持，无法覆盖保存。')
    expect(submitted.recoverable).toBe(false)
    const overwritten = await settings.overwrite()
    expect(overwritten.error).toBe('已存储的配置版本不受支持，无法覆盖保存。')
    expect(overwritten.recoverable).toBe(false)
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toEqual(future)
  })

  it('resets the draft and bumps the revision so cached inputs are rebuilt', async () => {
    const {settings} = editor()
    settings.change({field: 'title', value: 'changed'})
    const before = (await settings.submit()).revision
    const state = settings.reset()
    expect(state.draft).toEqual(DEFAULT_DRAFT)
    expect(state.revision).toBe(before + 1)
    expect(state.error).toBe('')
  })
})
