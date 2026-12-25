import {createMockBlobApi, createMockStorage, type MockBlobApi, type MockStorage} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {createGenerationStore, POINTER_KEY} from '../src/index/generation.ts'
import {rebuildIndex, rollbackIndex} from '../src/index/rebuild.ts'
import {searchKnowledge} from '../src/index/search.ts'
import {
  createReindexGate,
  defaultReindexServicePolicy,
  isReindexServicePolicy,
  loadReindexServicePolicy,
  REINDEX_POLICY_KEY,
  saveReindexServicePolicy,
  type RebuildMetricsReport
} from '../src/index/serving.ts'
import {utf8Encode} from '../src/index/utf8.ts'
import {createSettings} from '../src/settings/editor.ts'
import {DEFAULT_REINDEX_POLICY} from '../src/settings/defaults.ts'
import {saveSourceDocuments} from '../src/sources/documents.ts'
import type {SourceConfig} from '../src/sources/model.ts'
import {SOURCES_KEY} from '../src/sources/store.ts'

const ALPHA = '# Alpha\n\nAlpha beta gamma.\n'
const BETA = '# Beta\n\nDelta epsilon zeta.\n'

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

function setup(): {storage: MockStorage; blob: MockBlobApi} {
  return {storage: createMockStorage(), blob: createMockBlobApi()}
}

async function seedDocs(
  storage: MockStorage,
  blob: MockBlobApi,
  text = ALPHA,
  path = 'a.md',
  config: SourceConfig = source()
): Promise<void> {
  await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [config]} as never}})
  await saveSourceDocuments({storage, blob}, config.id, [{path, bytes: utf8Encode(text)}])
}

async function codeOf(operation: () => unknown): Promise<string> {
  try {
    await operation()
  } catch (error) {
    return (error as {code?: string}).code ?? ''
  }
  throw new Error('expected the operation to fail')
}

/** Wraps storage so the next read of the source list blocks until released. */
function blockedSourcesStorage(storage: MockStorage) {
  let release!: () => void
  let entered!: () => void
  let block = true
  const enteredPromise = new Promise<void>(resolve => {
    entered = resolve
  })
  const wait = new Promise<void>(resolve => {
    release = resolve
  })
  const wrapped: MockStorage = {
    ...storage,
    async get(keys, options) {
      if (block && keys.includes(SOURCES_KEY)) {
        block = false
        entered()
        await wait
      }
      return storage.get(keys, options)
    }
  }
  return {storage: wrapped, entered: enteredPromise, release: () => release()}
}

/** Wraps storage so committing a pointer conflicts with the real revision. */
function conflictingPointerStorage(storage: MockStorage): MockStorage {
  return {
    ...storage,
    async commit(input) {
      if (input.set !== undefined && Object.hasOwn(input.set, POINTER_KEY)) {
        return storage.commit({...input, expected: {...(input.expected ?? {}), [POINTER_KEY]: 'stale-pointer'}})
      }
      return storage.commit(input)
    }
  }
}

type LogRecord = {level: string; event: string; fields: Record<string, unknown> | undefined}

function loggingDiagnostics(logs: LogRecord[]) {
  return {
    log: async (level: string, event: string, fields?: Record<string, unknown>) => {
      logs.push({level, event, fields})
    }
  } as NonNullable<Parameters<typeof createSettings>[0]['diagnostics']>
}

describe('reindex service policy', () => {
  it('defaults desktop hosts to serve-old and mobile hosts to pause', () => {
    expect(DEFAULT_REINDEX_POLICY).toBe('serve-old')
    expect(defaultReindexServicePolicy()).toBe('serve-old')
    expect(defaultReindexServicePolicy('macos')).toBe('serve-old')
    expect(defaultReindexServicePolicy('windows')).toBe('serve-old')
    expect(defaultReindexServicePolicy('linux')).toBe('serve-old')
    expect(defaultReindexServicePolicy('ios')).toBe('pause')
    expect(defaultReindexServicePolicy('android')).toBe('pause')
    expect(defaultReindexServicePolicy('harmony')).toBe('pause')
    expect(defaultReindexServicePolicy('car')).toBe('pause')
    expect(isReindexServicePolicy('pause')).toBe(true)
    expect(isReindexServicePolicy('serve-old')).toBe(true)
    expect(isReindexServicePolicy('never')).toBe(false)
  })

  it('loads the stored policy, falls back on damaged data, and fences saves', async () => {
    const {storage} = setup()
    expect(await loadReindexServicePolicy(storage, 'ios')).toBe('pause')
    expect(await storage.commit({set: {[REINDEX_POLICY_KEY]: {schema: 1, policy: 'pause'}}})).toBeDefined()
    expect(await loadReindexServicePolicy(storage, 'windows')).toBe('pause')

    await storage.commit({set: {[REINDEX_POLICY_KEY]: {schema: 1, policy: 'bogus'}}})
    expect(await loadReindexServicePolicy(storage, 'ios')).toBe('pause')

    expect(await saveReindexServicePolicy(storage, 'serve-old')).toBe('serve-old')
    expect(storage.snapshot().get(REINDEX_POLICY_KEY)?.value).toEqual({schema: 1, policy: 'serve-old'})
    expect(await codeOf(() => saveReindexServicePolicy(storage, 'never'))).toBe('invalid_config')

    await storage.commit({set: {[REINDEX_POLICY_KEY]: {schema: 2, policy: 'pause'}}})
    expect(await codeOf(() => saveReindexServicePolicy(storage, 'pause'))).toBe('invalid_config')
    await expect(saveReindexServicePolicy(storage, 'pause')).rejects.toMatchObject({
      details: {reason: 'unsupported_schema'}
    })

    const base = createMockStorage()
    await base.commit({set: {[REINDEX_POLICY_KEY]: {schema: 1, policy: 'pause'}}})
    const stale: MockStorage = {
      ...base,
      async get(keys, options) {
        return (await base.get(keys, options)).map(item => ({...item, revision: 'stale-revision'}))
      }
    }
    expect(await codeOf(() => saveReindexServicePolicy(stale, 'serve-old'))).toBe('config_mismatch')
    await expect(saveReindexServicePolicy(stale, 'serve-old')).rejects.toMatchObject({
      details: {reason: 'revision_changed'}
    })
    expect(await loadReindexServicePolicy(base, 'windows')).toBe('pause')
  })

  it('persists the settings policy and logs rebuild metrics', async () => {
    const {storage, blob} = setup()
    const logs: LogRecord[] = []
    const settings = createSettings({
      storage,
      blob,
      platform: 'ios',
      heapProbe: () => 2048,
      memoryLimitBytes: 4096,
      diagnostics: loggingDiagnostics(logs)
    })
    expect(settings.change({field: 'id', value: 'notes'}).reindexServicePolicy).toBe('pause')

    const updated = await settings.setPolicy('serve-old')
    expect(updated.reindexServicePolicy).toBe('serve-old')
    expect(updated.output).toBe('已更新重索引期间的搜索策略。')
    expect(storage.snapshot().get(REINDEX_POLICY_KEY)?.value).toEqual({schema: 1, policy: 'serve-old'})
    expect((await settings.setPolicy('bogus')).error).toContain('无效')
    expect((await settings.load()).reindexServicePolicy).toBe('serve-old')

    await seedDocs(storage, blob)
    const rebuilt = await settings.rebuild()
    expect(rebuilt.error).toBe('')
    expect(rebuilt.reindexServicePolicy).toBe('serve-old')
    expect(logs).toContainEqual({
      level: 'info',
      event: 'index.rebuild',
      fields: {
        policy: 'serve-old',
        ok: true,
        durationMs: expect.any(Number),
        downtimeMs: 0,
        memoryLimitBytes: 4096,
        peakHeapBytes: 2048
      }
    })
  })

  it('logs pause failures and keeps the old index searchable', async () => {
    const {storage, blob} = setup()
    await seedDocs(storage, blob)
    await rebuildIndex({storage, blob, generation: () => 'g1'})
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'b.md', bytes: utf8Encode(BETA)}])

    const logs: LogRecord[] = []
    const settings = createSettings({
      storage,
      blob,
      platform: 'android',
      heapProbe: () => 5000,
      memoryLimitBytes: 4096,
      diagnostics: loggingDiagnostics(logs)
    })
    expect((await settings.load()).reindexServicePolicy).toBe('pause')
    const failed = await settings.rebuild()
    expect(failed.error).toContain('内存不足')
    expect(failed.reindexServicePolicy).toBe('pause')
    expect(failed.index.generation).toBe('g1')
    expect(logs).toContainEqual({
      level: 'warning',
      event: 'index.rebuild',
      fields: expect.objectContaining({
        policy: 'pause',
        ok: false,
        errorCode: 'memory_limit',
        memoryLimitBytes: 4096,
        peakHeapBytes: 5000,
        unavailableSourceCount: 1,
        unavailableMs: expect.any(Number)
      })
    })
    expect(await searchKnowledge({blob, storage, query: 'alpha'})).toMatchObject({
      generation: 'g1',
      hits: [expect.objectContaining({sourceId: 'notes'})]
    })
  })
})

describe('serve-old rebuilds', () => {
  it('serves the old generation while building, switches atomically, and rolls back', async () => {
    const seeded = setup()
    await seedDocs(seeded.storage, seeded.blob)
    await rebuildIndex({storage: seeded.storage, blob: seeded.blob, generation: () => 'g1'})
    await saveSourceDocuments({storage: seeded.storage, blob: seeded.blob}, 'notes', [
      {path: 'a.md', bytes: utf8Encode(BETA)}
    ])

    const {storage, blob} = seeded
    const blocked = blockedSourcesStorage(storage)
    const reports: RebuildMetricsReport[] = []
    const rebuilding = rebuildIndex({
      storage: blocked.storage,
      blob,
      policy: 'serve-old',
      generation: () => 'g2',
      heapProbe: () => 1024,
      metricsSink: report => reports.push(report)
    })
    await blocked.entered

    expect(await searchKnowledge({blob, storage, query: 'alpha'})).toMatchObject({
      generation: 'g1',
      hits: [expect.objectContaining({sourceId: 'notes'})]
    })
    blocked.release()
    const result = await rebuilding
    expect(result).toMatchObject({generation: 'g2', documents: 1, cleared: false})
    expect(result.metrics).toMatchObject({
      policy: 'serve-old',
      downtimeMs: 0,
      peakHeapBytes: 1024,
      memoryLimitBytes: 48 * 1024 * 1024
    })
    expect(result.metrics).not.toHaveProperty('unavailable')
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({ok: true, metrics: {policy: 'serve-old', downtimeMs: 0}})

    expect(await searchKnowledge({blob, storage, query: 'delta'})).toMatchObject({
      generation: 'g2',
      hits: [expect.objectContaining({sourceId: 'notes'})]
    })
    expect(await searchKnowledge({blob, storage, query: 'alpha'})).toMatchObject({
      generation: 'g2',
      hits: []
    })

    const firstRollback = await rollbackIndex({storage, blob})
    expect(firstRollback).toMatchObject({from: 'g2', generation: 'g1'})
    expect(firstRollback.status).toMatchObject({state: 'ready', generation: 'g1'})
    expect(await searchKnowledge({blob, storage, query: 'alpha'})).toMatchObject({
      generation: 'g1',
      hits: [expect.objectContaining({sourceId: 'notes'})]
    })
    const pointerAfterRollback = await createGenerationStore({blob, storage}).currentPointer()
    expect(pointerAfterRollback?.previous).toEqual(['g2'])

    const secondRollback = await rollbackIndex({storage, blob})
    expect(secondRollback).toMatchObject({from: 'g1', generation: 'g2'})
    expect(await searchKnowledge({blob, storage, query: 'delta'})).toMatchObject({generation: 'g2'})
  })

  it('finishes an in-flight old search across the pointer switch and serves the new generation next', async () => {
    const {storage, blob} = setup()
    await seedDocs(storage, blob)
    await rebuildIndex({storage, blob, generation: () => 'g1'})
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode(BETA)}])

    let releaseRead!: () => void
    let readEntered!: () => void
    const entered = new Promise<void>(resolve => {
      readEntered = resolve
    })
    const wait = new Promise<void>(resolve => {
      releaseRead = resolve
    })
    let block = true
    const wrappedBlob: MockBlobApi = {
      ...blob,
      async get(input) {
        if (block && input.key.startsWith('bmknow/index/g1/doc/')) {
          block = false
          readEntered()
          await wait
        }
        return blob.get(input)
      }
    }
    const inflight = searchKnowledge({blob: wrappedBlob, storage, query: 'alpha'})
    await entered
    const rebuilt = await rebuildIndex({storage, blob, policy: 'serve-old', generation: () => 'g2'})
    expect(rebuilt.generation).toBe('g2')
    releaseRead()
    expect(await inflight).toMatchObject({
      generation: 'g1',
      hits: [expect.objectContaining({sourceId: 'notes'})]
    })
    expect(await searchKnowledge({blob, storage, query: 'delta'})).toMatchObject({
      generation: 'g2',
      hits: [expect.objectContaining({sourceId: 'notes'})]
    })
  })

  it('keeps the old generation when a build fails or the pointer switch conflicts', async () => {
    const {storage, blob} = setup()
    await seedDocs(storage, blob)
    await rebuildIndex({storage, blob, generation: () => 'g1'})

    const reports: RebuildMetricsReport[] = []
    const conflict = conflictingPointerStorage(storage)
    const switched = rebuildIndex({
      storage: conflict,
      blob,
      policy: 'serve-old',
      generation: () => 'g2',
      metricsSink: report => reports.push(report)
    })
    await expect(switched).rejects.toMatchObject({
      code: 'duplicate_id',
      details: {reason: 'pointer_changed'}
    })
    expect(await searchKnowledge({blob, storage, query: 'alpha'})).toMatchObject({
      generation: 'g1',
      hits: [expect.objectContaining({sourceId: 'notes'})]
    })
    expect((await createGenerationStore({blob, storage}).currentPointer())?.generation).toBe('g1')
    expect(reports[0]).toMatchObject({
      ok: false,
      errorCode: 'duplicate_id',
      metrics: {policy: 'serve-old', downtimeMs: 0}
    })
    expect((await blob.list({prefix: 'bmknow/index/g2/'})).items).toHaveLength(0)

    const docKey = (await blob.list({prefix: 'bmknow/sources/notes/'})).items[0]?.key
    if (docKey === undefined) throw new Error('expected a stored document object')
    await blob.delete({key: docKey})
    const failed = rebuildIndex({
      storage,
      blob,
      policy: 'serve-old',
      generation: () => 'g3',
      metricsSink: report => reports.push(report)
    })
    await expect(failed).rejects.toMatchObject({code: 'parse_error'})
    expect(await searchKnowledge({blob, storage, query: 'alpha'})).toMatchObject({generation: 'g1'})
    expect(reports[1]).toMatchObject({ok: false, errorCode: 'parse_error', metrics: {downtimeMs: 0}})
  })

  it('aborts a new generation at the memory limit and keeps the old one', async () => {
    const {storage, blob} = setup()
    await seedDocs(storage, blob)
    await rebuildIndex({storage, blob, generation: () => 'g1'})
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode(BETA)}])

    const samples: number[] = []
    const reports: RebuildMetricsReport[] = []
    let call = 0
    const aborted = rebuildIndex({
      storage,
      blob,
      policy: 'serve-old',
      generation: () => 'g2',
      memoryLimitBytes: 64,
      heapProbe: () => {
        call += 1
        const value = call >= 4 ? 100 : call * 10
        samples.push(value)
        return value
      },
      metricsSink: report => reports.push(report)
    })
    await expect(aborted).rejects.toMatchObject({
      code: 'memory_limit',
      details: {phase: 'serialized', limitBytes: 64}
    })
    expect(samples).toEqual([10, 20, 30, 100])
    expect(reports).toEqual([
      {
        ok: false,
        errorCode: 'memory_limit',
        metrics: {
          policy: 'serve-old',
          durationMs: expect.any(Number),
          downtimeMs: 0,
          peakHeapBytes: 100,
          memoryLimitBytes: 64
        }
      }
    ])
    expect(await searchKnowledge({blob, storage, query: 'alpha'})).toMatchObject({generation: 'g1'})
    expect((await createGenerationStore({blob, storage}).currentPointer())?.generation).toBe('g1')
    expect((await blob.list({prefix: 'bmknow/index/g2/'})).items).toHaveLength(0)

    let callBeforeCommit = 0
    const abortedLate = rebuildIndex({
      storage,
      blob,
      policy: 'serve-old',
      generation: () => 'g3',
      memoryLimitBytes: 64,
      heapProbe: () => {
        callBeforeCommit += 1
        return callBeforeCommit >= 5 ? 100 : callBeforeCommit * 10
      }
    })
    await expect(abortedLate).rejects.toMatchObject({
      code: 'memory_limit',
      details: {phase: 'before-commit', limitBytes: 64}
    })
    expect(await searchKnowledge({blob, storage, query: 'alpha'})).toMatchObject({generation: 'g1'})
    expect((await createGenerationStore({blob, storage}).currentPointer())?.generation).toBe('g1')
    expect((await blob.list({prefix: 'bmknow/index/g3/'})).items).toHaveLength(0)
  })
})

describe('pause rebuilds', () => {
  it('pauses search during the rebuild, records downtime, and resumes after success', async () => {
    const {storage, blob} = setup()
    await seedDocs(storage, blob)
    await rebuildIndex({storage, blob, generation: () => 'g1'})
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode(BETA)}])

    const blocked = blockedSourcesStorage(storage)
    const lifecycle = createReindexGate()
    let clock = 1000
    let heap = 0
    const reports: RebuildMetricsReport[] = []
    const rebuilding = rebuildIndex({
      storage: blocked.storage,
      blob,
      policy: 'pause',
      lifecycle,
      generation: () => 'g2',
      now: () => clock,
      heapProbe: () => {
        heap += 100
        return heap
      },
      metricsSink: report => reports.push(report)
    })
    await blocked.entered
    expect(lifecycle.state()).toEqual({policy: 'pause', rebuilding: true, paused: true})
    expect(await searchKnowledge({blob, storage, lifecycle, query: 'alpha'})).toEqual({
      generation: null,
      hits: [],
      total: 0,
      truncated: false
    })

    clock = 1450
    blocked.release()
    const result = await rebuilding
    expect(lifecycle.state()).toEqual({policy: null, rebuilding: false, paused: false})
    expect(result.generation).toBe('g2')
    expect(result.metrics).toEqual({
      policy: 'pause',
      durationMs: 450,
      downtimeMs: 450,
      unavailable: {sources: ['notes'], durationMs: 450},
      peakHeapBytes: 600,
      memoryLimitBytes: 48 * 1024 * 1024
    })
    expect(reports[0]).toMatchObject({ok: true, metrics: {policy: 'pause', downtimeMs: 450}})
    expect(await searchKnowledge({blob, storage, lifecycle, query: 'delta'})).toMatchObject({
      generation: 'g2',
      hits: [expect.objectContaining({sourceId: 'notes'})]
    })
  })

  it('waits for an in-flight search before loading sources and resumes it after failure', async () => {
    const {storage, blob} = setup()
    await seedDocs(storage, blob)
    const lifecycle = createReindexGate()
    const admission = lifecycle.enterSearch()
    let probes = 0
    const rebuilding = rebuildIndex({
      storage,
      blob,
      policy: 'pause',
      lifecycle,
      generation: () => 'g1',
      heapProbe: () => {
        probes += 1
        return 10
      }
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(lifecycle.state()).toEqual({policy: 'pause', rebuilding: true, paused: true})
    expect(probes).toBe(0)
    expect(await searchKnowledge({blob, storage, lifecycle, query: 'alpha'})).toEqual({
      generation: null,
      hits: [],
      total: 0,
      truncated: false
    })

    admission.done()
    const result = await rebuilding
    expect(result.generation).toBe('g1')
    expect(probes).toBeGreaterThan(0)
    expect(lifecycle.state()).toEqual({policy: null, rebuilding: false, paused: false})
    expect(await searchKnowledge({blob, storage, lifecycle, query: 'alpha'})).toMatchObject({generation: 'g1'})

    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'b.md', bytes: utf8Encode(BETA)}])
    const reports: RebuildMetricsReport[] = []
    await expect(
      rebuildIndex({
        storage,
        blob,
        policy: 'pause',
        lifecycle,
        generation: () => 'g2',
        memoryLimitBytes: 10,
        heapProbe: () => 10,
        metricsSink: report => reports.push(report)
      })
    ).rejects.toMatchObject({code: 'memory_limit'})
    expect(lifecycle.state()).toEqual({policy: null, rebuilding: false, paused: false})
    expect(await searchKnowledge({blob, storage, lifecycle, query: 'alpha'})).toMatchObject({
      generation: 'g1',
      hits: [expect.objectContaining({sourceId: 'notes'})]
    })
    expect(reports[0]).toMatchObject({
      ok: false,
      errorCode: 'memory_limit',
      metrics: {policy: 'pause', unavailable: {sources: ['notes'], durationMs: expect.any(Number)}}
    })
  })

  it('rejects a concurrent rebuild while one is active', async () => {
    const {storage, blob} = setup()
    await seedDocs(storage, blob)
    const gate = createReindexGate()
    const admission = gate.enterSearch()
    const first = rebuildIndex({storage, blob, policy: 'pause', lifecycle: gate, generation: () => 'g1'})
    await Promise.resolve()
    await expect(
      rebuildIndex({storage, blob, policy: 'serve-old', lifecycle: gate, generation: () => 'g2'})
    ).rejects.toMatchObject({code: 'timeout', details: {reason: 'rebuild_in_progress'}})
    admission.done()
    await first
    expect(gate.state()).toEqual({policy: null, rebuilding: false, paused: false})
  })
})

describe('rollbackIndex', () => {
  it('reports missing current or previous generations without changing the pointer', async () => {
    const {storage, blob} = setup()
    await expect(rollbackIndex({storage, blob})).rejects.toMatchObject({
      code: 'invalid_config',
      details: {reason: 'no_current_generation'}
    })
    await seedDocs(storage, blob)
    await rebuildIndex({storage, blob, generation: () => 'g1'})
    await expect(rollbackIndex({storage, blob})).rejects.toMatchObject({
      code: 'invalid_config',
      details: {reason: 'no_previous_generation'}
    })
    expect(await searchKnowledge({blob, storage, query: 'alpha'})).toMatchObject({generation: 'g1'})
  })

  it('keeps the current generation when the previous one is damaged or the fence is stale', async () => {
    const {storage, blob} = setup()
    await seedDocs(storage, blob)
    await rebuildIndex({storage, blob, generation: () => 'g1'})
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode(BETA)}])
    await rebuildIndex({storage, blob, generation: () => 'g2'})

    await expect(rollbackIndex({storage, blob, expectedRevision: 'stale-revision'})).rejects.toMatchObject({
      code: 'duplicate_id',
      details: {reason: 'pointer_changed'}
    })
    expect(await searchKnowledge({blob, storage, query: 'delta'})).toMatchObject({generation: 'g2'})

    await blob.delete({key: 'bmknow/index/g1/engine.bin'})
    await expect(rollbackIndex({storage, blob})).rejects.toMatchObject({code: 'parse_error'})
    expect(await searchKnowledge({blob, storage, query: 'delta'})).toMatchObject({
      generation: 'g2',
      hits: [expect.objectContaining({sourceId: 'notes'})]
    })
    expect((await createGenerationStore({blob, storage}).currentPointer())?.generation).toBe('g2')
  })
})
