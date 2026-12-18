import {formatDuration, formatPlayCount} from '../viewState.ts'
import {dedupeSearchItems} from './dedupe.ts'

export const REPLACEMENT_QUERY_MAX = 512
export const SOURCE_LABEL_MAX = 40

export type ReplacementSearchItem = {
  candidate: string
  title: string
  uploader?: string
  durationMs?: number
  playCount?: number
  artwork?: string
}

export type ReplacementSearchPhase = 'idle' | 'searching' | 'loading-more' | 'results' | 'empty' | 'error'

export type ReplacementRetry = {kind: 'search'; query: string} | {kind: 'save'; candidate: string}

export type ReplacementSearchState = {
  phase: ReplacementSearchPhase
  query: string
  results: ReplacementSearchItem[]
  candidates: string[]
  cursor?: string
  operation: number
  error: string
  saving: boolean
  savingCandidate?: string
  retry?: ReplacementRetry
}

export type ReplacementSearchResult = {
  items: readonly ReplacementSearchItem[]
  next?: string
}

export function createReplacementSearch(): ReplacementSearchState {
  return {
    phase: 'idle',
    query: '',
    results: [],
    candidates: [],
    operation: 0,
    error: '',
    saving: false
  }
}

export function replacementQueryError(raw: string): string | undefined {
  const query = raw.trim()
  if (!query || query.length > REPLACEMENT_QUERY_MAX) return '请输入有效的搜索词。'
  return undefined
}

export function beginReplacementSearch(
  state: ReplacementSearchState,
  rawQuery: string,
  operation: number,
  append = false
): {state: ReplacementSearchState; error?: string} {
  if (state.saving || state.phase === 'searching' || state.phase === 'loading-more') return {state}
  if (append) {
    if (!state.cursor) return {state}
    const next: ReplacementSearchState = {...state, phase: 'loading-more', error: ''}
    delete next.retry
    return {state: next}
  }
  const error = replacementQueryError(rawQuery)
  if (error) return {state, error}
  const query = rawQuery.trim()
  return {
    state: {
      phase: 'searching',
      query,
      results: [],
      candidates: [],
      operation,
      error: '',
      saving: false
    }
  }
}

export function settleReplacementSearch(
  state: ReplacementSearchState,
  result: ReplacementSearchResult,
  append: boolean
): ReplacementSearchState {
  const seen = append ? state.candidates : []
  const deduped = dedupeSearchItems(seen, result.items)
  const results = append ? [...state.results, ...deduped.items] : deduped.items
  return {
    ...state,
    phase: results.length > 0 ? 'results' : 'empty',
    results,
    candidates: deduped.candidates,
    cursor: result.next,
    error: '',
    retry: undefined
  }
}

export function failReplacementSearch(
  state: ReplacementSearchState,
  message: string,
  query = state.query
): ReplacementSearchState {
  return {
    ...state,
    phase: 'error',
    error: message,
    retry: query ? {kind: 'search', query} : undefined
  }
}

export function validateSourceLabel(raw: string): {ok: true; label: string} | {ok: false; error: string} {
  const label = raw.trim()
  if (
    label.length > SOURCE_LABEL_MAX ||
    [...label].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  )
    return {ok: false, error: '名称最多 40 个字。'}
  return {ok: true, label}
}

export function beginReplacementSave(state: ReplacementSearchState, candidate: string): ReplacementSearchState {
  if (state.phase === 'searching' || state.phase === 'loading-more') return state
  return {
    ...state,
    saving: true,
    savingCandidate: candidate,
    error: '',
    retry: undefined
  }
}

export function failReplacementSave(state: ReplacementSearchState, message: string): ReplacementSearchState {
  const candidate = state.savingCandidate
  const next: ReplacementSearchState = {
    ...state,
    saving: false,
    error: message,
    retry: candidate ? {kind: 'save', candidate} : undefined
  }
  delete next.savingCandidate
  return next
}

export function settleReplacementSave(state: ReplacementSearchState): ReplacementSearchState {
  const next: ReplacementSearchState = {...state, saving: false, error: '', retry: undefined}
  delete next.savingCandidate
  return next
}

export function replacementResultFacts(playCount: unknown, durationMs: unknown): string {
  const views = formatPlayCount(playCount)
  const duration = typeof durationMs === 'number' && durationMs > 0 ? formatDuration(durationMs) : ''
  return [views, duration].filter(Boolean).join(' · ')
}
