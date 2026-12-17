import {createMockBlobApi, createMockStorage} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {createGenerationStore, POINTER_KEY} from '../src/index/generation.ts'
import {utf8Encode} from '../src/index/utf8.ts'
import {createSettings, type SettingsFiles} from '../src/settings/editor.ts'
import {
  deleteSourceDocuments,
  documentsKey,
  loadSourceDocuments,
  saveSourceDocuments
} from '../src/sources/documents.ts'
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

function fakeFiles(files: readonly {name: string; text: string}[]) {
  const picks: unknown[] = []
  const contents = files.map(file => utf8Encode(file.text))
  const api: SettingsFiles = {
    pick: async options => {
      picks.push(options)
      return files.map((file, index) => ({
        file: `h${String(index)}`,
        name: file.name,
        size: contents[index]?.byteLength ?? 0
      }))
    },
    read: async (file, options = {}) => {
      const index = Number(String(file).slice(1))
      const offset = options.offset ?? 0
      const length = options.length ?? 512 * 1024
      return (contents[index] ?? new Uint8Array()).slice(offset, offset + length)
    },
    release: async () => undefined
  }
  return {api, picks}
}

function setup(seed?: readonly SourceConfig[]) {
  const storage = createMockStorage()
  const blob = createMockBlobApi()
  let generation = 0
  const settings = createSettings({
    storage,
    blob,
    now: () => 1234,
    generation: () => `g${String(++generation)}`
  })
  const seeded = async () => {
    if (seed !== undefined) await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: seed} as never}})
  }
  return {storage, blob, settings, seeded}
}

describe('settings source management', () => {
  it('loads sources with document counts and the index summary', async () => {
    const {storage, blob, settings, seeded} = setup([source()])
    await seeded()
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode('# Alpha\n\nalpha')}], {
      batch: () => 'b1'
    })
    const built = await settings.rebuild()
    expect(built.error).toBe('')
    const state = await settings.load()
    expect(state).toMatchObject({
      loaded: true,
      error: '',
      recoverable: false,
      needsRebuild: false,
      sources: [{id: 'notes', title: 'Notes', kind: 'manual', enabled: true, documents: 1, bytes: 14}],
      index: {state: 'ready', docs: 1, sources: 1, enabledSources: 1, chunks: 1}
    })
  })

  it('toggles a source, rebuilds the index and reports the new enabled count', async () => {
    const {storage, blob, settings, seeded} = setup([source()])
    await seeded()
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode('# Alpha\n\nalpha')}])
    await settings.rebuild()
    const disabled = await settings.toggle('notes')
    expect(disabled.error).toBe('')
    expect(disabled.output).toBe('已停用 notes；索引已重建：1 个文档、1 个片段。')
    expect(disabled.sources[0]?.enabled).toBe(false)
    expect(disabled.index.enabledSources).toBe(0)
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toMatchObject({sources: [{id: 'notes', enabled: false}]})
    const enabled = await settings.toggle('notes')
    expect(enabled.output).toBe('已启用 notes；索引已重建：1 个文档、1 个片段。')
    expect(enabled.index.enabledSources).toBe(1)
  })

  it('requires an inline confirmation before deleting a source and its documents', async () => {
    const {storage, blob, settings, seeded} = setup([source()])
    await seeded()
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode('# Alpha\n\nalpha')}])
    await settings.rebuild()
    const asked = await settings.delete('notes')
    expect(asked.confirmDelete).toBe('notes')
    expect(asked.output).toContain('确认删除')
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toMatchObject({sources: [{id: 'notes'}]})

    const cancelled = settings.cancel()
    expect(cancelled.confirmDelete).toBe('')

    await settings.delete('notes')
    const deleted = await settings.delete('notes')
    expect(deleted.error).toBe('')
    expect(deleted.confirmDelete).toBe('')
    expect(deleted.output).toBe('已删除 notes；索引已清空（没有可索引的文档）。')
    expect(deleted.sources).toEqual([])
    expect(deleted.index.state).toBe('empty')
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toEqual({schema: 1, sources: []})
    expect(storage.snapshot().has(documentsKey('notes'))).toBe(false)
    await expect(loadSourceDocuments({storage, blob}, 'notes')).resolves.toEqual([])
    expect(storage.snapshot().has(POINTER_KEY)).toBe(false)
  })

  it('edits a source through the draft while preserving its enabled flag', async () => {
    const {storage, settings, seeded} = setup([source({enabled: false})])
    await seeded()
    await settings.load()
    const editing = settings.edit('notes')
    expect(editing.draft).toMatchObject({id: 'notes', title: 'Notes', kind: 'manual', maxChars: '800', overlap: '0'})
    expect(editing.revision).toBe(1)
    settings.change({field: 'title', value: 'Renamed'})
    const saved = await settings.submit()
    expect(saved.error).toBe('')
    expect(saved.sources).toEqual([
      expect.objectContaining({id: 'notes', title: 'Renamed', enabled: false, maxChars: 800, overlap: 0})
    ])
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toMatchObject({
      sources: [{id: 'notes', title: 'Renamed', enabled: false}]
    })
  })

  it('imports local Markdown, stores the documents and rebuilds the index', async () => {
    const storage = createMockStorage()
    const blob = createMockBlobApi()
    const files = fakeFiles([
      {name: 'a.md', text: '# Alpha\n\nalpha beta'},
      {name: 'b.txt', text: '# Beta\n\ngamma'}
    ])
    let generation = 0
    const settings = createSettings({
      storage,
      blob,
      files: files.api,
      generation: () => `g${String(++generation)}`
    })
    settings.change({field: 'id', value: 'local'})
    const imported = await settings.importLocal()
    expect(imported.error).toBe('')
    expect(imported.output).toBe('已导入 2 个文档到 local，共 1 个来源；索引已重建：2 个文档、2 个片段。')
    expect(files.picks).toHaveLength(1)
    expect(imported.sources).toEqual([expect.objectContaining({id: 'local', enabled: true, documents: 2})])
    expect(imported.index).toMatchObject({state: 'ready', docs: 2, sources: 1, chunks: 2})
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toMatchObject({
      sources: [{id: 'local', title: '本地笔记', kind: 'manual', enabled: true}]
    })
    const stored = await loadSourceDocuments({storage, blob}, 'local')
    expect(stored.map(document => document.path)).toEqual(['a.md', 'b.txt'])
  })

  it('asks before replacing the documents of an existing source and can cancel', async () => {
    const storage = createMockStorage()
    const blob = createMockBlobApi()
    const files = fakeFiles([{name: 'a.md', text: '# Alpha\n\nalpha'}])
    let generation = 0
    const settings = createSettings({
      storage,
      blob,
      files: files.api,
      generation: () => `g${String(++generation)}`
    })
    await settings.importLocal()
    expect(files.picks).toHaveLength(1)
    const asked = await settings.importLocal()
    expect(asked.confirmImport).toBe(true)
    expect(asked.output).toContain('已有 1 个文档')
    expect(files.picks).toHaveLength(1)
    expect(settings.cancel().confirmImport).toBe(false)
    await settings.importLocal()
    const replaced = await settings.importLocal()
    expect(replaced.confirmImport).toBe(false)
    expect(replaced.error).toBe('')
    expect(files.picks).toHaveLength(2)
    expect(replaced.sources[0]?.documents).toBe(1)
  })

  it('leaves everything untouched when the picker is cancelled', async () => {
    const storage = createMockStorage()
    const blob = createMockBlobApi()
    const empty: SettingsFiles = {
      pick: async () => [],
      read: async () => new Uint8Array(),
      release: async () => undefined
    }
    const settings = createSettings({storage, blob, files: empty})
    const state = await settings.importLocal()
    expect(state).toMatchObject({error: '', output: '未选择文件，未做更改。'})
    expect(storage.size).toBe(0)
  })

  it('rejects local import for HTTPS sources and invalid drafts before picking files', async () => {
    const storage = createMockStorage()
    const blob = createMockBlobApi()
    const files = fakeFiles([{name: 'a.md', text: '# Alpha\n\nalpha'}])
    const settings = createSettings({storage, blob, files: files.api})
    settings.kind('http')
    const http = await settings.importLocal()
    expect(http.error).toContain('仅本地文本来源')
    expect(files.picks).toHaveLength(0)
    settings.kind('manual')
    settings.change({field: 'id', value: 'Bad Id'})
    const invalid = await settings.importLocal()
    expect(invalid.error).toContain('source.id')
    expect(files.picks).toHaveLength(0)
    expect(storage.size).toBe(0)
  })

  it('keeps the saved configuration when document storage fails after saving it', async () => {
    const storage = createMockStorage()
    const blob = createMockBlobApi({limitBytes: 1})
    const files = fakeFiles([{name: 'a.md', text: '# Alpha\n\nalpha'}])
    const settings = createSettings({storage, blob, files: files.api})
    const state = await settings.importLocal()
    expect(state.error).toBe('配置已保存，但文档保存失败：存储空间不足，未完成操作。')
    expect(state.needsRebuild).toBe(true)
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toMatchObject({sources: [{id: 'manual-notes'}]})
  })

  it('reports a failed rebuild, keeps the old index and marks the index stale', async () => {
    const {storage, blob, settings, seeded} = setup([source()])
    await seeded()
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode('# Alpha\n\nalpha')}])
    await settings.rebuild()
    const key = (await blob.list({prefix: 'bmknow/sources/notes/'})).items[0]?.key ?? ''
    await blob.delete({key})
    const failed = await settings.rebuild()
    expect(failed.error).toBe('重建索引失败：已保存的数据无法读取，请重新导入来源文档。')
    expect(failed.needsRebuild).toBe(true)
    expect(failed.index.state).toBe('ready')
    const current = await createGenerationStore({blob, storage}).loadCurrent()
    expect(current?.pointer.generation).toBe('g1')
  })

  it('reports when there is nothing to index', async () => {
    const {settings} = setup()
    const state = await settings.rebuild()
    expect(state.error).toBe('')
    expect(state.output).toBe('当前没有可索引的文档。')
    expect(state.index.state).toBe('empty')
  })

  it('reports a damaged configuration on load and recovers it on overwrite', async () => {
    const {storage, blob, settings} = setup()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: 'damaged'}}})
    const loaded = await settings.load()
    expect(loaded.error).toBe('已存储的配置无法读取，未覆盖保存。可覆盖损坏配置以恢复。')
    expect(loaded.recoverable).toBe(true)
    const recovered = await settings.overwrite()
    expect(recovered.error).toBe('')
    expect(recovered.recoverable).toBe(false)
    expect(recovered.output).toBe('已覆盖损坏配置并保存 manual-notes，共 1 个来源；重新激活插件后来源工具生效。')
    expect(storage.snapshot().get(SOURCES_KEY)?.value).toMatchObject({sources: [{id: 'manual-notes'}]})
    expect(blob).toBeDefined()
  })

  it('keeps document metadata problems visible on load', async () => {
    const {storage, blob, settings, seeded} = setup([source()])
    await seeded()
    await storage.commit({
      set: {[documentsKey('notes')]: {schema: 1, sourceId: 'notes', batch: 'b1', documents: 'bad'}}
    })
    const state = await settings.load()
    expect(state.error).toBe('来源 notes 的文档记录无法读取，请重新导入。')
    expect(state.sources[0]?.documents).toBe(0)
    await deleteSourceDocuments({storage, blob}, 'notes')
    expect(storage.snapshot().has(documentsKey('notes'))).toBe(false)
  })
})
