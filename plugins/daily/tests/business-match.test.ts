import {describe, expect, it} from 'vitest'
import {
  applyMatchOutcome,
  beginNextMatch,
  cancelMatchJob,
  createMatchJob,
  createMatchRows,
  eligibleMatchIds,
  initialMatchRow,
  matchBadge,
  matchSummary,
  pauseMatchJob,
  resumeMatchJob,
  settleMatch,
  waitForMatchRetry
} from '../src/business/match.ts'
import {MATCH_RETRY_CEILING_MS} from '../src/business/retry.ts'

const songs = [
  {id: 'track-1', title: '明日航标', bvid: 'BV1', videoTitle: '【Hi-Res】明日航标'},
  {id: 'track-2', title: '纸上月光'},
  {id: 'track-3', title: '无声车站'},
  {id: 'track-4', title: '长街晚风', bvid: 'BV4'}
]

describe('match row state', () => {
  it('creates rows from bvid presence and treats unknown outcomes as no-ops', () => {
    const rows = createMatchRows(songs)
    expect(rows.get('track-1')).toEqual({matched: true, videoTitle: '【Hi-Res】明日航标', pending: false})
    expect(rows.get('track-2')).toEqual({matched: false, videoTitle: '', pending: true})
    expect(applyMatchOutcome(rows, 'missing', 'x', true)).not.toBe(rows)
    expect(applyMatchOutcome(rows, 'missing', 'x', true).has('missing')).toBe(false)
  })

  it('applies outcomes immutably without mutating the input map', () => {
    const rows = createMatchRows(songs)
    const matched = applyMatchOutcome(rows, 'track-2', '纸上月光 MV', true)
    expect(rows.get('track-2')).toEqual({matched: false, videoTitle: '', pending: true})
    expect(matched.get('track-2')).toEqual({matched: true, videoTitle: '纸上月光 MV', pending: false})
    const unmatched = applyMatchOutcome(matched, 'track-3', undefined, false)
    expect(unmatched.get('track-3')).toEqual({matched: false, videoTitle: '', pending: false})
  })

  it('maps matched, pending and not-found rows to badges', () => {
    expect(matchBadge({matched: true, videoTitle: 'MV', pending: false})).toEqual({
      status: 'matched',
      label: '已匹配',
      tone: 'accent',
      icon: 'check',
      videoTitle: 'MV',
      hasVideoTitle: true
    })
    expect(matchBadge({matched: true, videoTitle: '', pending: false}).hasVideoTitle).toBe(false)
    expect(matchBadge({matched: false, videoTitle: '', pending: true})).toEqual({
      status: 'pending',
      label: '待匹配',
      tone: 'secondary',
      icon: 'clock',
      videoTitle: '',
      hasVideoTitle: false
    })
    expect(matchBadge({matched: false, videoTitle: 'ignored', pending: false})).toMatchObject({
      status: 'not-found',
      label: '未找到',
      tone: 'danger',
      icon: null,
      hasVideoTitle: false
    })
  })

  it('summarises counts and only shows the partial notice when some rows are unmatched', () => {
    const partial = createMatchRows(songs)
    expect(matchSummary(partial)).toEqual({
      matched: 2,
      total: 4,
      matchCount: '2 / 4 首已匹配',
      hasPartialNotice: true,
      trackNotice: '播放全部时会跳过尚未匹配的歌曲。'
    })
    expect(initialMatchRow({id: 'x'})).toEqual({matched: false, videoTitle: '', pending: true})
    const complete = new Map([['x', {matched: true, videoTitle: 'v', pending: false}]])
    expect(matchSummary(complete)).toMatchObject({
      matched: 1,
      matchCount: '1 / 1 首已匹配',
      hasPartialNotice: false,
      trackNotice: ''
    })
    expect(matchSummary(new Map())).toMatchObject({
      matched: 0,
      total: 0,
      matchCount: '',
      hasPartialNotice: false,
      trackNotice: ''
    })
  })
})

describe('match job state machine', () => {
  const now = Date.UTC(2026, 11, 16, 1, 30)

  it('walks eligible songs one tick at a time until done', () => {
    const job = createMatchJob()
    expect(eligibleMatchIds(job, songs)).toEqual(['track-2', 'track-3'])
    const first = beginNextMatch(job, songs, now)
    expect(first.id).toBe('track-2')
    expect(first.state).toMatchObject({phase: 'running', activeId: 'track-2', attempted: ['track-2']})
    expect(beginNextMatch(first.state, songs, now).id).toBeUndefined()
    const settled = settleMatch(first.state, songs, {kind: 'matched', title: '纸上月光 MV'}, now)
    expect(settled.row).toEqual({id: 'track-2', status: 'matched', title: '纸上月光 MV'})
    expect(settled.state).toMatchObject({phase: 'running', attempted: ['track-2']})
    expect(settled.state.activeId).toBeUndefined()

    const second = beginNextMatch(settled.state, songs, now)
    expect(second.id).toBe('track-3')
    const done = settleMatch(second.state, songs, {kind: 'unmatched'}, now)
    expect(done.row).toEqual({id: 'track-3', status: 'not-found', title: '无声车站'})
    expect(done.state).toMatchObject({phase: 'done', attempted: ['track-2', 'track-3']})
  })

  it('returns errors and falls back to the song title when the outcome omits one', () => {
    const started = beginNextMatch(createMatchJob(), songs, now)
    const failed = settleMatch(started.state, songs, {kind: 'error'}, now)
    expect(failed.row).toEqual({id: 'track-2', status: 'error'})
    const unmatched = settleMatch(started.state, songs, {kind: 'unmatched'}, now)
    expect(unmatched.row).toEqual({id: 'track-2', status: 'not-found', title: '纸上月光'})
    const matched = settleMatch(started.state, songs, {kind: 'matched'}, now)
    expect(matched.row).toEqual({id: 'track-2', status: 'matched'})
  })

  it('requeues rate-limited songs with a bounded retry window and waits until then', () => {
    const started = beginNextMatch(createMatchJob(), songs, now)
    const limited = settleMatch(started.state, songs, {kind: 'rate_limited', retryAtMs: now + 120_000}, now)
    expect(limited.row).toEqual({id: 'track-2', status: 'rate-limited'})
    expect(limited.state).toMatchObject({phase: 'waiting', attempted: [], retryAt: now + 120_000})
    expect(beginNextMatch(limited.state, songs, now + 60_000)).toEqual({state: limited.state})
    expect(beginNextMatch(limited.state, songs, now + 120_000).id).toBe('track-2')

    const capped = settleMatch(
      started.state,
      songs,
      {kind: 'rate_limited', retryAtMs: now + MATCH_RETRY_CEILING_MS * 5},
      now
    )
    expect(capped.state.retryAt).toBe(now + MATCH_RETRY_CEILING_MS)
    expect(waitForMatchRetry(capped.state, now).phase).toBe('waiting')
  })

  it('pauses, resumes and cancels without leaking an active song', () => {
    const started = beginNextMatch(createMatchJob(), songs, now)
    const paused = pauseMatchJob(started.state, 'replace-open')
    expect(paused).toMatchObject({phase: 'paused', pauseReason: 'replace-open'})
    expect(beginNextMatch(paused, songs, now)).toEqual({state: paused})
    const settledWhilePaused = settleMatch(paused, songs, {kind: 'matched', title: 'MV'}, now)
    expect(settledWhilePaused.state.phase).toBe('paused')
    expect(resumeMatchJob(settledWhilePaused.state, now)).toMatchObject({phase: 'running'})
    expect(resumeMatchJob(settledWhilePaused.state, now).pauseReason).toBeUndefined()

    const waiting = resumeMatchJob({...paused, retryAt: now + 10_000}, now)
    expect(waiting.phase).toBe('waiting')
    expect(waitForMatchRetry({...waiting, retryAt: now + 10_000}, now + 5_000).phase).toBe('waiting')

    const cancelled = cancelMatchJob(started.state)
    expect(cancelled.phase).toBe('cancelled')
    expect(cancelled.activeId).toBeUndefined()
    expect(settleMatch(cancelled, songs, {kind: 'matched'}, now)).toEqual({state: cancelled})
    expect(cancelMatchJob(cancelled)).toBe(cancelled)
    expect(beginNextMatch(cancelled, songs, now)).toEqual({state: cancelled})
    expect(pauseMatchJob(createMatchJob(), 'hidden').phase).toBe('paused')
  })

  it('pauses without changing done jobs and cleans up retry on done', () => {
    const idle = createMatchJob()
    const done = {...idle, phase: 'done' as const, activeId: 'track-2'}
    expect(pauseMatchJob(done, 'hidden')).toBe(done)
    expect(cancelMatchJob(done)).toMatchObject({phase: 'cancelled'})
    expect(cancelMatchJob(done).activeId).toBeUndefined()
    expect(settleMatch(idle, songs, {kind: 'matched'}, now)).toEqual({state: idle})
  })
})
