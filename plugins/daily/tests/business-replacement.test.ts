import {describe, expect, it} from 'vitest'
import {
  REPLACEMENT_QUERY_MAX,
  SOURCE_LABEL_MAX,
  beginReplacementSave,
  beginReplacementSearch,
  createReplacementSearch,
  failReplacementSave,
  failReplacementSearch,
  replacementQueryError,
  replacementResultFacts,
  settleReplacementSave,
  settleReplacementSearch,
  validateSourceLabel
} from '../src/business/replacement.ts'

const items = [
  {candidate: 'BV1', title: '纸上月光 官方 MV', uploader: '北岸Official', playCount: 128000, durationMs: 231000},
  {candidate: 'BV1', title: '重复条目'},
  {candidate: 'BV2', title: '纸上月光 Live', uploader: '北岸Live', playCount: 42000, durationMs: 241000}
]

describe('replacement search state machine', () => {
  it('starts idle and validates query text', () => {
    expect(createReplacementSearch()).toEqual({
      phase: 'idle',
      query: '',
      results: [],
      candidates: [],
      operation: 0,
      error: '',
      saving: false
    })
    expect(replacementQueryError('')).toBe('请输入有效的搜索词。')
    expect(replacementQueryError('   ')).toBe('请输入有效的搜索词。')
    expect(replacementQueryError('a'.repeat(REPLACEMENT_QUERY_MAX + 1))).toBe('请输入有效的搜索词。')
    expect(replacementQueryError('a'.repeat(REPLACEMENT_QUERY_MAX))).toBeUndefined()
    expect(REPLACEMENT_QUERY_MAX).toBe(512)
  })

  it('rejects empty queries without changing state', () => {
    const state = createReplacementSearch()
    const result = beginReplacementSearch(state, '  ', 1)
    expect(result.error).toBe('请输入有效的搜索词。')
    expect(result.state).toBe(state)
  })

  it('begins a new search, dedupes results and records the next cursor', () => {
    const started = beginReplacementSearch(createReplacementSearch(), '  纸上月光  ', 7)
    expect(started.state).toMatchObject({phase: 'searching', query: '纸上月光', operation: 7})
    expect(beginReplacementSearch(started.state, 'other', 8)).toEqual({state: started.state})
    const settled = settleReplacementSearch(started.state, {items, next: 'cursor-2'}, false)
    expect(settled.candidates).toEqual(['BV1', 'BV2'])
    expect(settled.results.map(item => item.title)).toEqual(['纸上月光 官方 MV', '纸上月光 Live'])
    expect(settled.phase).toBe('results')
    expect(settled.cursor).toBe('cursor-2')
  })

  it('loads more results only with a cursor and dedupes against existing candidates', () => {
    const state = {
      ...createReplacementSearch(),
      phase: 'results' as const,
      query: '纸上月光',
      results: [items[0]!],
      candidates: ['BV1'],
      cursor: 'cursor-2'
    }
    const withoutCursor = {
      phase: state.phase,
      query: state.query,
      results: state.results,
      candidates: state.candidates,
      operation: state.operation,
      error: state.error,
      saving: state.saving
    }
    expect(beginReplacementSearch(withoutCursor, '', 8, true)).toEqual({state: withoutCursor})
    expect(beginReplacementSearch(state, '', 8, true).state.phase).toBe('loading-more')
    const loading = beginReplacementSearch(state, '', 8, true).state
    expect(loading).toMatchObject({phase: 'loading-more', cursor: 'cursor-2'})
    expect(beginReplacementSearch(loading, '', 8, true)).toEqual({state: loading})
    const appended = settleReplacementSearch(
      loading,
      {
        items: [
          {candidate: 'BV2', title: '第二页'},
          {candidate: 'BV1', title: '重复'},
          {candidate: 'BV3', title: '第三页'}
        ]
      },
      true
    )
    expect(appended.results.map(item => item.candidate)).toEqual(['BV1', 'BV2', 'BV3'])
    expect(appended.candidates).toEqual(['BV1', 'BV2', 'BV3'])
    expect(appended.cursor).toBeUndefined()
    expect(appended.phase).toBe('results')
  })

  it('marks empty results while keeping the query for retries', () => {
    const started = beginReplacementSearch(createReplacementSearch(), '没有结果', 1).state
    const empty = settleReplacementSearch(started, {items: []}, false)
    expect(empty.phase).toBe('empty')
    expect(empty.results).toEqual([])
    const failed = failReplacementSearch(started, '搜索失败，请稍后重试。')
    expect(failed).toMatchObject({
      phase: 'error',
      error: '搜索失败，请稍后重试。',
      retry: {kind: 'search', query: '没有结果'}
    })
    expect(failReplacementSearch(createReplacementSearch(), 'boom').retry).toBeUndefined()
  })

  it('tracks save saving state, failure retry and completion', () => {
    const ready = {
      ...createReplacementSearch(),
      phase: 'results' as const,
      query: '纸上月光',
      results: [items[0]!],
      candidates: ['BV1']
    }
    const saving = beginReplacementSave(ready, 'BV1')
    expect(saving).toMatchObject({phase: 'results', saving: true, savingCandidate: 'BV1', error: ''})
    expect(beginReplacementSearch(saving, 'x', 2)).toEqual({state: saving})
    expect(beginReplacementSearch({...ready, phase: 'searching'}, 'x', 2).state.phase).toBe('searching')
    expect(beginReplacementSave({...ready, phase: 'loading-more'}, 'BV1')).toEqual({...ready, phase: 'loading-more'})

    const failed = failReplacementSave(saving, '保存失败，请稍后重试。')
    expect(failed).toMatchObject({
      saving: false,
      error: '保存失败，请稍后重试。',
      retry: {kind: 'save', candidate: 'BV1'}
    })
    expect(failed.savingCandidate).toBeUndefined()
    const retried = beginReplacementSave(failed, 'BV1')
    expect(retried).toMatchObject({saving: true, savingCandidate: 'BV1', error: ''})
    expect(retried.retry).toBeUndefined()
    const settled = settleReplacementSave(retried)
    expect(settled).toMatchObject({phase: 'results', saving: false, error: ''})
    expect(settled.savingCandidate).toBeUndefined()
    expect(settled.retry).toBeUndefined()
    expect(failReplacementSave(ready, 'error').retry).toBeUndefined()
  })
})

describe('source label and replacement facts', () => {
  it('trims and validates source labels up to 40 characters', () => {
    expect(SOURCE_LABEL_MAX).toBe(40)
    expect(validateSourceLabel('  晨间轻音乐  ')).toEqual({ok: true, label: '晨间轻音乐'})
    expect(validateSourceLabel('音'.repeat(40))).toEqual({ok: true, label: '音'.repeat(40)})
    expect(validateSourceLabel('音'.repeat(41))).toEqual({ok: false, error: '名称最多 40 个字。'})
    expect(validateSourceLabel('bad\nname')).toEqual({ok: false, error: '名称最多 40 个字。'})
    expect(validateSourceLabel('bad\u007fname')).toEqual({ok: false, error: '名称最多 40 个字。'})
    expect(validateSourceLabel('')).toEqual({ok: true, label: ''})
  })

  it('formats play count and duration with the shared WebView wording', () => {
    expect(replacementResultFacts(128000, 231000)).toBe('12.8万 次播放 · 3:51')
    expect(replacementResultFacts(0, 0)).toBe('0 次播放')
    expect(replacementResultFacts(undefined, undefined)).toBe('')
    expect(replacementResultFacts('bad', Number.NaN)).toBe('')
  })
})
