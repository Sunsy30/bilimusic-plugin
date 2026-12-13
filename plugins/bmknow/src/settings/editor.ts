import {SourceConfigError, validateSourceConfig} from '../sources/model.ts'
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
  reset: null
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

/**
 * Form state for the standard settings view. Handlers are registered through
 * `views.handle`; each returns the complete state so the host can re-render.
 */
export function createSettings() {
  let draft: SourceDraft = {...DEFAULT_DRAFT}
  let revision = 0
  const state = (error = '', output = ''): SettingsState => ({revision, draft: {...draft}, error, output})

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
    submit(): SettingsState {
      try {
        const config = validateSourceConfig({
          ...draft,
          chunk: {maxChars: Number(draft.maxChars), overlap: Number(draft.overlap)},
          enabled: true
        })
        return state('', JSON.stringify(config))
      } catch (caught) {
        return state(caught instanceof SourceConfigError ? caught.message : '配置无法校验')
      }
    },
    reset(): SettingsState {
      draft = {...DEFAULT_DRAFT}
      revision += 1
      return state()
    }
  }
}
