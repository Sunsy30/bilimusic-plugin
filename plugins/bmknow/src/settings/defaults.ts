/** How search behaves while a new index generation is being built. */
export type ReindexServicePolicy = 'pause' | 'serve-old'

/** Desktop default; mobile hosts default to `pause` in the backend. */
export const DEFAULT_REINDEX_POLICY: ReindexServicePolicy = 'serve-old'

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

/** One configured source as shown in the settings list. */
export type SourceListItem = {
  id: string
  title: string
  kind: SourceKind
  location: string
  enabled: boolean
  maxChars: number
  overlap: number
  /** Number of stored documents, or 0 when none were imported. */
  documents: number
  /** Total stored document bytes. */
  bytes: number
}

/** Read-only index summary shown above the source list. */
export type IndexSummary = {
  state: 'empty' | 'ready' | 'error'
  generation: string
  docs: number
  sources: number
  enabledSources: number
  chunks: number
  indexBytes: number
  quotaUsed: number
  quotaLimit: number
  error: string
}

/** Empty index summary shown before the backend answers. */
export const EMPTY_INDEX: IndexSummary = {
  state: 'empty',
  generation: '',
  docs: 0,
  sources: 0,
  enabledSources: 0,
  chunks: 0,
  indexBytes: 0,
  quotaUsed: 0,
  quotaLimit: 0,
  error: ''
}

/** State pushed to the standard view; `revision` invalidates cached input values. */
export type SettingsState = {
  revision: number
  draft: SourceDraft
  error: string
  output: string
  /** True when the stored configuration is unreadable and can be explicitly overwritten. */
  recoverable: boolean
  /** True after the backend has answered at least one load or action. */
  loaded: boolean
  sources: SourceListItem[]
  index: IndexSummary
  /** True when configuration or documents changed but the index was not rebuilt. */
  needsRebuild: boolean
  /** Source id awaiting inline delete confirmation, or an empty string. */
  confirmDelete: string
  /** True while an import would replace the existing documents of the draft source. */
  confirmImport: boolean
  /** User choice for how rebuilds treat searches. */
  reindexServicePolicy: ReindexServicePolicy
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

/** Human-readable labels matching {@link KIND_ITEMS}. */
export function kindLabel(kind: SourceKind): string {
  return kind === 'http' ? 'HTTPS 地址' : '本地文本'
}

/** Form fields a view may change; anything else is ignored. */
export const DRAFT_FIELDS = ['id', 'title', 'location', 'maxChars', 'overlap'] as const

export type DraftField = (typeof DRAFT_FIELDS)[number]
