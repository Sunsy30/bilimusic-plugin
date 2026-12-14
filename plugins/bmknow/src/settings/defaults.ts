/** How a source is read; mirrors the backend model. */
export type SourceKind = 'manual' | 'http'

/** Draft values as typed in the form; numbers stay strings until validation. */
export type SourceDraft = {
  id: string
  title: string
  kind: SourceKind
  location: string
  maxChars: string
  overlap: string
}

/** State pushed to the standard view; `revision` invalidates cached input values. */
export type SettingsState = {
  revision: number
  draft: SourceDraft
  error: string
  output: string
  /** True when the stored configuration is unreadable and can be explicitly overwritten. */
  recoverable: boolean
}

/** Defaults shown before the backend answers and after a reset. */
export const DEFAULT_DRAFT: SourceDraft = {
  id: 'manual-notes',
  title: '本地笔记',
  kind: 'manual',
  location: 'notes.md',
  maxChars: '1200',
  overlap: '120'
}

export const KIND_ITEMS = [
  {id: 'manual', label: '本地文本'},
  {id: 'http', label: 'HTTPS 地址'}
] as const

/** Form fields a view may change; anything else is ignored. */
export const DRAFT_FIELDS = ['id', 'title', 'location', 'maxChars', 'overlap'] as const

export type DraftField = (typeof DRAFT_FIELDS)[number]
