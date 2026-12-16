import type {DailyTone} from '../viewState.ts'
import {matchRetryAt} from './retry.ts'

export type MatchStatus = 'matched' | 'pending' | 'not-found'

export type MatchRowState = {
  matched: boolean
  videoTitle: string
  pending: boolean
}

export type MatchSong = {
  id: string
  title?: string
  bvid?: string
  videoTitle?: string
}

export type MatchBadgeProps = {
  status: MatchStatus
  label: '已匹配' | '待匹配' | '未找到'
  tone: DailyTone
  icon: 'check' | 'clock' | null
  videoTitle: string
  hasVideoTitle: boolean
}

export function initialMatchRow(song: MatchSong): MatchRowState {
  return {
    matched: Boolean(song.bvid),
    videoTitle: song.videoTitle ?? '',
    pending: !song.bvid
  }
}

export function createMatchRows(songs: readonly MatchSong[]): Map<string, MatchRowState> {
  const rows = new Map<string, MatchRowState>()
  for (const song of songs) rows.set(song.id, initialMatchRow(song))
  return rows
}

/** Returns a new map with the row outcome applied; leaves unknown ids untouched. */
export function applyMatchOutcome(
  rows: ReadonlyMap<string, MatchRowState>,
  id: string,
  title: string | undefined,
  available: boolean
): Map<string, MatchRowState> {
  const next = new Map(rows)
  const row = next.get(id)
  if (!row) return next
  next.set(id, {
    matched: available,
    videoTitle: title ?? '',
    pending: false
  })
  return next
}

export function matchBadge(row: MatchRowState): MatchBadgeProps {
  let status: MatchStatus = 'not-found'
  let label: MatchBadgeProps['label'] = '未找到'
  let tone: DailyTone = 'danger'
  let icon: MatchBadgeProps['icon'] = null
  if (row.matched) {
    status = 'matched'
    label = '已匹配'
    tone = 'accent'
    icon = 'check'
  } else if (row.pending) {
    status = 'pending'
    label = '待匹配'
    tone = 'secondary'
    icon = 'clock'
  }
  return {
    status,
    label,
    tone,
    icon,
    videoTitle: row.videoTitle,
    hasVideoTitle: Boolean(row.matched && row.videoTitle)
  }
}

export function matchSummary(rows: ReadonlyMap<string, MatchRowState>): {
  matched: number
  total: number
  matchCount: string
  hasPartialNotice: boolean
  trackNotice: string
} {
  const total = rows.size
  let matched = 0
  for (const row of rows.values()) if (row.matched) matched++
  return {
    matched,
    total,
    matchCount: total ? `${matched} / ${total} 首已匹配` : '',
    hasPartialNotice: matched < total,
    trackNotice: matched < total ? '播放全部时会跳过尚未匹配的歌曲。' : ''
  }
}

export type MatchPauseReason = 'hidden' | 'replace-open' | 'manual'
export type MatchPhase = 'idle' | 'running' | 'waiting' | 'paused' | 'done' | 'cancelled'

export type MatchJobState = {
  phase: MatchPhase
  attempted: readonly string[]
  activeId?: string
  retryAt: number
  pauseReason?: MatchPauseReason
}

export type MatchJobOutcome =
  | {kind: 'matched'; title?: string}
  | {kind: 'unmatched'; title?: string}
  | {kind: 'error'}
  | {kind: 'rate_limited'; retryAtMs?: number}

export type MatchJobResult = {
  state: MatchJobState
  row?: {
    id: string
    status: 'matched' | 'not-found' | 'error' | 'rate-limited'
    title?: string
  }
}

export function createMatchJob(): MatchJobState {
  return {phase: 'idle', attempted: [], retryAt: 0}
}

export function eligibleMatchIds(state: MatchJobState, songs: readonly MatchSong[]): string[] {
  const attempted = new Set(state.attempted)
  return songs.filter(song => !song.bvid && !attempted.has(song.id)).map(song => song.id)
}

export function pauseMatchJob(state: MatchJobState, reason: MatchPauseReason): MatchJobState {
  if (state.phase === 'done' || state.phase === 'cancelled') return state
  return {...state, phase: 'paused', pauseReason: reason}
}

export function resumeMatchJob(state: MatchJobState, now: number): MatchJobState {
  if (state.phase !== 'paused') return state
  const next: MatchJobState = {...state, phase: now < state.retryAt ? 'waiting' : 'running'}
  delete next.pauseReason
  return next
}

export function cancelMatchJob(state: MatchJobState): MatchJobState {
  if (state.phase === 'cancelled') return state
  const next: MatchJobState = {...state, phase: 'cancelled'}
  delete next.activeId
  delete next.pauseReason
  return next
}

export function waitForMatchRetry(state: MatchJobState, now: number): MatchJobState {
  if (state.phase === 'done' || state.phase === 'cancelled' || state.phase === 'paused') return state
  return now < state.retryAt ? {...state, phase: 'waiting'} : state
}

/** Selects the next song to attempt, matching the WebView's one-song-per-tick loop. */
export function beginNextMatch(
  state: MatchJobState,
  songs: readonly MatchSong[],
  now: number
): {state: MatchJobState; id?: string} {
  if (state.phase === 'done' || state.phase === 'cancelled') return {state}
  if (state.phase === 'paused') return {state}
  if (state.activeId) return {state}
  if (now < state.retryAt) return {state: state.phase === 'waiting' ? state : {...state, phase: 'waiting'}}
  const [id] = eligibleMatchIds(state, songs)
  if (!id) return {state: {...state, phase: 'done', retryAt: 0}}
  return {
    id,
    state: {
      ...state,
      phase: 'running',
      attempted: [...state.attempted, id],
      activeId: id,
      retryAt: 0
    }
  }
}

export function settleMatch(
  state: MatchJobState,
  songs: readonly MatchSong[],
  outcome: MatchJobOutcome,
  now: number
): MatchJobResult {
  const id = state.activeId
  if (!id) return {state}
  if (state.phase === 'cancelled') return {state}
  const withoutActive: MatchJobState = {...state}
  delete withoutActive.activeId
  if (outcome.kind === 'rate_limited') {
    return {
      state: {
        ...withoutActive,
        phase: 'waiting',
        attempted: state.attempted.filter(item => item !== id),
        retryAt: matchRetryAt(now, outcome.retryAtMs)
      },
      row: {id, status: 'rate-limited'}
    }
  }
  const song = songs.find(item => item.id === id)
  const more = eligibleMatchIds({...withoutActive, attempted: state.attempted}, songs).length > 0
  let nextPhase: MatchPhase = more ? 'running' : 'done'
  if (state.phase === 'paused') nextPhase = 'paused'
  const base: MatchJobState = {
    ...withoutActive,
    attempted: state.attempted,
    retryAt: 0,
    phase: nextPhase
  }
  if (outcome.kind === 'error') return {state: base, row: {id, status: 'error'}}
  if (outcome.kind === 'matched') {
    const title = outcome.title ?? song?.videoTitle
    return {state: base, row: {id, status: 'matched', ...(title !== undefined && {title})}}
  }
  const title = outcome.title ?? song?.title ?? song?.videoTitle
  return {state: base, row: {id, status: 'not-found', ...(title !== undefined && {title})}}
}
