import {SourceConfigError, validateSourceConfig, type SourceConfig} from '../sources/model.ts'
import {recoverSource, upsertSource, type SourceStorage} from '../sources/store.ts'
import {DEFAULT_DRAFT, DRAFT_FIELDS, type DraftField, type SettingsState, type SourceDraft} from './defaults.ts'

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
}

/** Dependencies of {@link createSettings}. */
export interface SettingsDeps {
  /** KV namespace used to persist the source list. */
  storage: SourceStorage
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

function reasonOf(error: unknown): unknown {
  if (typeof error !== 'object' || error === null || !('details' in error)) return undefined
  const details = (error as {details?: unknown}).details
  return typeof details === 'object' && details !== null && 'reason' in details
    ? (details as {reason?: unknown}).reason
    : undefined
}

function saveError(error: unknown): SaveFailure {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? (error as {code?: unknown}).code : undefined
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

/**
 * Form state for the standard settings view. Handlers are registered through
 * `views.handle`; each returns the complete state so the host can re-render.
 * `submit` validates the draft and upserts it into the persisted source list.
 *
 * @param deps - KV storage used by submit.
 * @returns Action handlers for the settings view.
 */
export function createSettings({storage}: SettingsDeps) {
  let draft: SourceDraft = {...DEFAULT_DRAFT}
  let revision = 0
  let recoverable = false
  const state = (error = '', output = ''): SettingsState => ({revision, draft: {...draft}, error, output, recoverable})
  const fail = (caught: unknown): SettingsState => {
    const failure = saveError(caught)
    if (failure.kind === 'recoverable') recoverable = true
    else if (failure.kind === 'fatal') recoverable = false
    return state(failure.message)
  }

  return {
    change(value: FieldChange): SettingsState {
      const change = readChange(value)
      if (change !== undefined) draft = {...draft, [change.field]: change.value}
      return state()
    },
    kind(value: string): SettingsState {
      draft = {...draft, kind: value === 'http' ? 'http' : 'manual'}
      return state()
    },
    async submit(): Promise<SettingsState> {
      let config: SourceConfig
      try {
        config = normalized(draft)
      } catch (caught) {
        return state(caught instanceof SourceConfigError ? caught.message : '配置无法校验')
      }
      try {
        const saved = await upsertSource(storage, config, {preserveEnabled: true})
        recoverable = false
        return state('', `已保存 ${config.id}，共 ${String(saved.sources.length)} 个来源；重新激活插件后来源工具生效。`)
      } catch (caught) {
        return fail(caught)
      }
    },
    async overwrite(): Promise<SettingsState> {
      let config: SourceConfig
      try {
        config = normalized(draft)
      } catch (caught) {
        return state(caught instanceof SourceConfigError ? caught.message : '配置无法校验')
      }
      try {
        const saved = await recoverSource(storage, config)
        recoverable = false
        return state(
          '',
          `已覆盖损坏配置并保存 ${config.id}，共 ${String(saved.sources.length)} 个来源；重新激活插件后来源工具生效。`
        )
      } catch (caught) {
        return fail(caught)
      }
    },
    reset(): SettingsState {
      draft = {...DEFAULT_DRAFT}
      revision += 1
      return state()
    }
  }
}
