import type {Json, Platform, Sdk} from '@bilimusic/plugin-sdk'
import {bmknowError} from '../contracts/errors.ts'
import type {KnowledgeStatus} from '../contracts/results.ts'
import {rebuildIndex, type RebuildResult} from '../index/rebuild.ts'
import {
  defaultReindexServicePolicy,
  isReindexServicePolicy,
  loadReindexServicePolicy,
  readHeapUsage,
  saveReindexServicePolicy,
  type HeapProbe,
  type RebuildMetricsReport,
  type ReindexGate,
  type ReindexServicePolicy
} from '../index/serving.ts'
import {statusKnowledge} from '../index/status.ts'
import {deleteSourceDocuments, loadSourceDocumentInfo, saveSourceDocuments} from '../sources/documents.ts'
import {pickLocalMarkdown} from '../sources/local.ts'
import {SourceConfigError, validateSourceConfig, type SourceConfig} from '../sources/model.ts'
import {loadSources, recoverSource, saveSources, upsertSource, type SourceStorage} from '../sources/store.ts'
import {
  DEFAULT_DRAFT,
  DRAFT_FIELDS,
  EMPTY_INDEX,
  type DraftField,
  type IndexSummary,
  type SettingsState,
  type SourceDraft,
  type SourceListItem
} from './defaults.ts'

/** One field edit sent by the view. */
export type FieldChange = {
  field: DraftField
  value: string
}

/** Actions the standard view can dispatch; payloads arrive from the host. */
export type SettingsActions = {
  change: FieldChange
  kind: string
  submit: null
  overwrite: null
  reset: null
  refresh: null
  edit: string
  toggle: string
  delete: string
  cancel: null
  importLocal: null
  rebuild: null
  setPolicy: string
}

/** Blob operations used by status, document storage and index builds. */
export type SettingsBlob = Pick<Sdk['blob'], 'get' | 'put' | 'delete' | 'list' | 'stat' | 'usage'>

/** Local file operations used by the Markdown importer. */
export type SettingsFiles = Pick<Sdk['files'], 'pick' | 'read' | 'release'>

/** Dependencies of {@link createSettings}. */
export interface SettingsDeps {
  /** KV namespace used to persist the source list and document metadata. */
  storage: SourceStorage
  /** Blob namespace used for documents, index generations and status. */
  blob: SettingsBlob
  /** Host file operations; omitted only when local import is unavailable. */
  files?: SettingsFiles
  /** Clock for index generations; defaults to `Date.now`. */
  now?: () => number
  /** Generation id generator; defaults to a time and random based id. */
  generation?: () => string
  /** Document batch id generator; defaults to a time and random based id. */
  batch?: () => string
  /** Host platform used for the policy default; omitted keeps the desktop default. */
  platform?: Platform
  /** Shared rebuild gate so paused searches coordinate with the search tool. */
  lifecycle?: ReindexGate
  /** Heap-usage probe for rebuild metrics; defaults to `readHeapUsage`. */
  heapProbe?: HeapProbe
  /** Heap ceiling for rebuilds; defaults to the 48 MiB Tier 0 limit. */
  memoryLimitBytes?: number
  /** Diagnostic logger for rebuild metrics; omitted skips logging. */
  diagnostics?: Pick<Sdk['diagnostics'], 'log'>
}

function isField(value: unknown): value is DraftField {
  return typeof value === 'string' && (DRAFT_FIELDS as readonly string[]).includes(value)
}

function readChange(value: unknown): FieldChange | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (!isField(record.field) || typeof record.value !== 'string') return undefined
  return {field: record.field, value: record.value}
}

function normalized(draft: SourceDraft): SourceConfig {
  return validateSourceConfig({
    ...draft,
    chunk: {maxChars: Number(draft.maxChars), overlap: Number(draft.overlap)},
    enabled: true
  })
}

type SaveFailure = {message: string; kind: 'recoverable' | 'conflict' | 'transient' | 'fatal'}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error ? (error as {code?: string}).code : undefined
}

function reasonOf(error: unknown): unknown {
  if (typeof error !== 'object' || error === null || !('details' in error)) return undefined
  const details = (error as {details?: unknown}).details
  return typeof details === 'object' && details !== null && 'reason' in details
    ? (details as {reason?: unknown}).reason
    : undefined
}

function saveError(error: unknown): SaveFailure {
  const code = errorCode(error)
  if (code === 'config_mismatch') return {message: '配置已被其它窗口修改，请重试。', kind: 'conflict'}
  if (code === 'invalid_config' && reasonOf(error) === 'unreadable_config') {
    return {message: '已存储的配置无法读取，未覆盖保存。可覆盖损坏配置以恢复。', kind: 'recoverable'}
  }
  if (code === 'invalid_config' && reasonOf(error) === 'unsupported_schema') {
    return {message: '已存储的配置版本不受支持，无法覆盖保存。', kind: 'fatal'}
  }
  if (code === 'invalid_config' && reasonOf(error) === 'not_recoverable') {
    return {message: '当前来源配置完好，无需覆盖保存。', kind: 'fatal'}
  }
  if (code === 'invalid_config') return {message: '来源配置无效，未保存。', kind: 'fatal'}
  return {
    message: error instanceof Error ? `配置保存失败：${error.message}` : '配置保存失败，请稍后重试。',
    kind: 'transient'
  }
}

const OPERATION_MESSAGES: Record<string, string> = {
  config_mismatch: '配置已被其它窗口修改，请刷新后重试。',
  storage_quota: '存储空间不足，未完成操作。',
  source_too_large: '来源内容超出大小限制。',
  invalid_document: '文档内容无效或为空。',
  permission_denied: '没有读取本地文件的权限。',
  user_cancelled: '已取消。',
  cancelled: '已取消。',
  parse_error: '已保存的数据无法读取，请重新导入来源文档。',
  memory_limit: '内存不足，已保留原索引；可改用暂停搜索策略或减少来源后重试。',
  timeout: '操作超时或正在重建，请稍后重试。'
}

function invalidConfigMessage(reason: unknown): string {
  if (reason === 'unreadable_config') return '已保存的数据无法读取，请检查来源配置或重新导入文档。'
  if (reason === 'unsupported_schema') return '已存储的配置版本不受支持。'
  return '来源配置无效，未保存。'
}

function operationMessage(error: unknown): string {
  const code = errorCode(error)
  if (code !== undefined) {
    if (code === 'duplicate_id') {
      return reasonOf(error) === 'pointer_changed' ? '索引已被其它操作更新，请重试。' : '目标已存在，未完成操作。'
    }
    if (code === 'invalid_config') return invalidConfigMessage(reasonOf(error))
    const known = OPERATION_MESSAGES[code]
    if (known !== undefined) return known
  }
  return error instanceof Error ? `操作失败：${error.message}` : '操作失败，请稍后重试。'
}

function summarizeStatus(status: KnowledgeStatus): IndexSummary {
  return {
    state: status.state,
    generation: status.generation ?? '',
    docs: status.docs,
    sources: status.sources,
    enabledSources: status.enabledSources,
    chunks: status.chunks,
    indexBytes: status.indexBytes,
    quotaUsed: status.quota.usedBytes,
    quotaLimit: status.quota.limitBytes,
    error: status.error?.message ?? ''
  }
}

function indexNote(result: RebuildResult): string {
  if (result.cleared) return result.hadIndex ? '索引已清空（没有可索引的文档）' : ''
  return `索引已重建：${String(result.documents)} 个文档、${String(result.chunks)} 个片段`
}

function sourceItem(source: SourceConfig, documents: number, bytes: number): SourceListItem {
  return {
    id: source.id,
    title: source.title,
    kind: source.kind,
    location: source.location,
    enabled: source.enabled,
    maxChars: source.chunk.maxChars,
    overlap: source.chunk.overlap,
    documents,
    bytes
  }
}

/**
 * Settings view handlers. Form state lives in memory; configuration, stored
 * documents and the index live in KV and Blob. Every action returns the full
 * state so the host can re-render the standard view. Configuration changes
 * rebuild the index from the stored documents so search and read always match
 * the saved source list; when no source has documents the index is cleared.
 *
 * @param deps - Storage, Blob, file and id/clock dependencies.
 * @returns Action handlers for the settings view.
 */
export function createSettings(deps: SettingsDeps) {
  const {storage, blob, files, now, generation, batch, lifecycle, memoryLimitBytes, diagnostics} = deps
  const platform = deps.platform
  const heapProbe = deps.heapProbe ?? readHeapUsage
  let policy: ReindexServicePolicy = defaultReindexServicePolicy(platform)
  let draft: SourceDraft = {...DEFAULT_DRAFT}
  let revision = 0
  let recoverable = false
  let loaded = false
  let needsRebuild = false
  let confirmDelete = ''
  let confirmImport = false
  let sourceItems: SourceListItem[] = []
  let indexSummary: IndexSummary = {...EMPTY_INDEX}

  const snapshot = (error = '', output = ''): SettingsState => ({
    revision,
    draft: {...draft},
    error,
    output,
    recoverable,
    loaded,
    sources: sourceItems.map(item => ({...item})),
    index: {...indexSummary},
    needsRebuild,
    confirmDelete,
    confirmImport,
    reindexServicePolicy: policy
  })

  const fail = (caught: unknown): SettingsState => {
    const failure = saveError(caught)
    if (failure.kind === 'recoverable') recoverable = true
    else if (failure.kind === 'fatal') recoverable = false
    return snapshot(failure.message)
  }

  const logRebuildMetrics = (report: RebuildMetricsReport): void => {
    if (diagnostics === undefined) return
    const {metrics} = report
    const fields: Record<string, Json> = {
      policy: metrics.policy,
      ok: report.ok,
      durationMs: metrics.durationMs,
      downtimeMs: metrics.downtimeMs,
      memoryLimitBytes: metrics.memoryLimitBytes
    }
    if (metrics.peakHeapBytes !== null) fields.peakHeapBytes = metrics.peakHeapBytes
    if (report.errorCode !== undefined) fields.errorCode = report.errorCode
    if (metrics.unavailable !== undefined) {
      fields.unavailableSourceCount = metrics.unavailable.sources.length
      fields.unavailableMs = metrics.unavailable.durationMs
    }
    diagnostics.log(report.ok ? 'info' : 'warning', 'index.rebuild', fields).catch(() => undefined)
  }

  const resolvePolicy = async (): Promise<ReindexServicePolicy> => {
    try {
      policy = await loadReindexServicePolicy(storage, platform)
    } catch {
      // A failed policy read keeps the last known choice.
    }
    return policy
  }

  const rebuildOptions = (effectivePolicy: ReindexServicePolicy) => ({
    storage,
    blob,
    policy: effectivePolicy,
    ...(now === undefined ? {} : {now}),
    ...(generation === undefined ? {} : {generation}),
    ...(lifecycle === undefined ? {} : {lifecycle}),
    heapProbe,
    ...(memoryLimitBytes === undefined ? {} : {memoryLimitBytes}),
    metricsSink: logRebuildMetrics
  })

  const readItems = async (sources: readonly SourceConfig[]): Promise<{items: SourceListItem[]; problem: string}> => {
    const items: SourceListItem[] = []
    let problem = ''
    for (const source of sources) {
      let documents = 0
      let bytes = 0
      try {
        const meta = await loadSourceDocumentInfo({storage}, source.id)
        documents = meta.length
        bytes = meta.reduce((sum, item) => sum + item.bytes, 0)
      } catch {
        if (problem.length === 0) problem = `来源 ${source.id} 的文档记录无法读取，请重新导入。`
      }
      items.push(sourceItem(source, documents, bytes))
    }
    return {items, problem}
  }

  const reloadSources = async (): Promise<string> => {
    try {
      const loadedSources = await loadSources(storage)
      if (loadedSources.problems.length > 0) {
        recoverable = loadedSources.recoverable
        sourceItems = (await readItems(loadedSources.sources)).items
        return loadedSources.recoverable
          ? '已存储的配置无法读取，未覆盖保存。可覆盖损坏配置以恢复。'
          : '已存储的配置版本不受支持，无法覆盖保存。'
      }
      recoverable = false
      const {items, problem} = await readItems(loadedSources.sources)
      sourceItems = items
      return problem
    } catch (caught) {
      sourceItems = []
      return `读取来源配置失败：${caught instanceof Error ? caught.message : '未知错误'}`
    }
  }

  const load = async (): Promise<SettingsState> => {
    loaded = true
    confirmDelete = ''
    confirmImport = false
    const error = await reloadSources()
    policy = await resolvePolicy()
    try {
      indexSummary = summarizeStatus(await statusKnowledge({storage, blob}))
    } catch (caught) {
      indexSummary = {...EMPTY_INDEX, state: 'error', error: operationMessage(caught)}
    }
    return snapshot(error)
  }

  const intactSources = async (): Promise<{sources: SourceConfig[]; revision: string | null}> => {
    const loadedSources = await loadSources(storage)
    if (loadedSources.problems.length > 0) {
      if (!loadedSources.recoverable) {
        throw bmknowError('invalid_config', 'source config: stored schema is not supported', {
          reason: 'unsupported_schema'
        })
      }
      throw bmknowError('invalid_config', 'source config: stored configuration is unreadable', {
        reason: 'unreadable_config'
      })
    }
    return {sources: loadedSources.sources, revision: loadedSources.revision}
  }

  const finishRebuild = async (prefix: string, suffix = ''): Promise<SettingsState> => {
    await reloadSources()
    try {
      const result = await rebuildIndex(rebuildOptions(await resolvePolicy()))
      indexSummary = summarizeStatus(result.status)
      needsRebuild = false
      const note = indexNote(result)
      const parts = [prefix]
      if (note.length > 0) parts.push(note)
      if (suffix.length > 0) parts.push(suffix)
      return snapshot('', `${parts.join('；')}。`)
    } catch (caught) {
      needsRebuild = true
      const parts = [prefix]
      if (suffix.length > 0) parts.push(suffix)
      return snapshot(`${parts.join('；')}；但索引重建失败：${operationMessage(caught)}`)
    }
  }

  return {
    load,

    change(value: FieldChange): SettingsState {
      const change = readChange(value)
      if (change !== undefined) {
        draft = {...draft, [change.field]: change.value}
        confirmImport = false
      }
      return snapshot()
    },

    kind(value: string): SettingsState {
      draft = {...draft, kind: value === 'http' ? 'http' : 'manual'}
      confirmImport = false
      return snapshot()
    },

    async submit(): Promise<SettingsState> {
      let config: SourceConfig
      try {
        config = normalized(draft)
      } catch (caught) {
        return snapshot(caught instanceof SourceConfigError ? caught.message : '配置无法校验')
      }
      confirmImport = false
      let saved: {sources: SourceConfig[]; revision: string}
      try {
        saved = await upsertSource(storage, config, {preserveEnabled: true})
        recoverable = false
      } catch (caught) {
        return fail(caught)
      }
      return finishRebuild(
        `已保存 ${config.id}，共 ${String(saved.sources.length)} 个来源`,
        '重新激活插件后来源工具生效'
      )
    },

    async overwrite(): Promise<SettingsState> {
      let config: SourceConfig
      try {
        config = normalized(draft)
      } catch (caught) {
        return snapshot(caught instanceof SourceConfigError ? caught.message : '配置无法校验')
      }
      confirmImport = false
      let saved: {sources: SourceConfig[]; revision: string}
      try {
        saved = await recoverSource(storage, config)
        recoverable = false
      } catch (caught) {
        return fail(caught)
      }
      return finishRebuild(
        `已覆盖损坏配置并保存 ${config.id}，共 ${String(saved.sources.length)} 个来源`,
        '重新激活插件后来源工具生效'
      )
    },

    reset(): SettingsState {
      draft = {...DEFAULT_DRAFT}
      revision += 1
      confirmDelete = ''
      confirmImport = false
      return snapshot()
    },

    async refresh(): Promise<SettingsState> {
      return load()
    },

    edit(value: string): SettingsState {
      const id = typeof value === 'string' ? value : ''
      const source = sourceItems.find(item => item.id === id)
      if (source === undefined) return snapshot('未找到来源。')
      draft = {
        id: source.id,
        title: source.title,
        kind: source.kind,
        location: source.location,
        maxChars: String(source.maxChars),
        overlap: String(source.overlap)
      }
      revision += 1
      confirmDelete = ''
      confirmImport = false
      return snapshot('', `已载入 ${source.id} 的配置，可编辑后保存或重新导入文档。`)
    },

    cancel(): SettingsState {
      confirmDelete = ''
      confirmImport = false
      return snapshot()
    },

    async toggle(value: string): Promise<SettingsState> {
      const id = typeof value === 'string' ? value : ''
      confirmDelete = ''
      confirmImport = false
      let loadedSources: {sources: SourceConfig[]; revision: string | null}
      try {
        loadedSources = await intactSources()
      } catch (caught) {
        return fail(caught)
      }
      const current = loadedSources.sources.find(source => source.id === id)
      if (current === undefined) {
        await reloadSources()
        return snapshot('未找到来源。')
      }
      const next = loadedSources.sources.map(source =>
        source.id === id ? {...source, enabled: !source.enabled} : source
      )
      try {
        await saveSources(storage, next, loadedSources.revision)
        recoverable = false
      } catch (caught) {
        return fail(caught)
      }
      return finishRebuild(`已${current.enabled ? '停用' : '启用'} ${id}`)
    },

    async delete(value: string): Promise<SettingsState> {
      const id = typeof value === 'string' ? value : ''
      if (!sourceItems.some(item => item.id === id)) {
        confirmDelete = ''
        return snapshot('未找到来源。')
      }
      if (confirmDelete !== id) {
        confirmDelete = id
        confirmImport = false
        return snapshot('', `再次点击“确认删除”将删除来源 ${id} 及其文档。`)
      }
      confirmDelete = ''
      let loadedSources: {sources: SourceConfig[]; revision: string | null}
      try {
        loadedSources = await intactSources()
      } catch (caught) {
        return fail(caught)
      }
      if (!loadedSources.sources.some(source => source.id === id)) {
        await reloadSources()
        return snapshot('未找到来源。')
      }
      const next = loadedSources.sources.filter(source => source.id !== id)
      try {
        await saveSources(storage, next, loadedSources.revision)
        recoverable = false
      } catch (caught) {
        return fail(caught)
      }
      try {
        await deleteSourceDocuments({storage, blob}, id)
      } catch {
        // Unreferenced document objects no longer appear in the index or tools.
      }
      return finishRebuild(`已删除 ${id}`)
    },

    async importLocal(): Promise<SettingsState> {
      confirmDelete = ''
      if (draft.kind !== 'manual') {
        return snapshot('仅本地文本来源支持导入本地 Markdown；HTTPS 来源导入尚未开放。')
      }
      let config: SourceConfig
      try {
        config = normalized(draft)
      } catch (caught) {
        return snapshot(caught instanceof SourceConfigError ? caught.message : '配置无法校验')
      }
      const existing = sourceItems.find(item => item.id === config.id)
      if (!confirmImport && existing !== undefined && existing.documents > 0) {
        confirmImport = true
        return snapshot(
          '',
          `来源 ${config.id} 已有 ${String(existing.documents)} 个文档；再次点击“确认导入”将替换现有文档。`
        )
      }
      confirmImport = false
      if (files === undefined) return snapshot('当前宿主不支持本地文件读取。')
      let documents
      try {
        documents = await pickLocalMarkdown(files)
      } catch (caught) {
        return snapshot(operationMessage(caught))
      }
      if (documents.length === 0) return snapshot('', '未选择文件，未做更改。')
      let saved: {sources: SourceConfig[]; revision: string}
      try {
        saved = await upsertSource(storage, config, {preserveEnabled: true})
        recoverable = false
      } catch (caught) {
        return fail(caught)
      }
      try {
        await saveSourceDocuments({storage, blob}, config.id, documents, {
          ...(now === undefined ? {} : {now}),
          ...(batch === undefined ? {} : {batch})
        })
      } catch (caught) {
        needsRebuild = true
        await reloadSources()
        return snapshot(`配置已保存，但文档保存失败：${operationMessage(caught)}`)
      }
      return finishRebuild(
        `已导入 ${String(documents.length)} 个文档到 ${config.id}，共 ${String(saved.sources.length)} 个来源`
      )
    },

    async setPolicy(value: string): Promise<SettingsState> {
      if (!isReindexServicePolicy(value)) {
        return snapshot('重索引服务策略无效，未保存。')
      }
      try {
        policy = await saveReindexServicePolicy(storage, value)
      } catch (caught) {
        return snapshot(operationMessage(caught))
      }
      revision += 1
      return snapshot('', '已更新重索引期间的搜索策略。')
    },

    async rebuild(): Promise<SettingsState> {
      confirmDelete = ''
      confirmImport = false
      await reloadSources()
      try {
        const result = await rebuildIndex(rebuildOptions(await resolvePolicy()))
        indexSummary = summarizeStatus(result.status)
        needsRebuild = false
        const note = indexNote(result)
        return snapshot('', `${note.length > 0 ? note : '当前没有可索引的文档'}。`)
      } catch (caught) {
        needsRebuild = true
        return snapshot(`重建索引失败：${operationMessage(caught)}`)
      }
    }
  }
}
