import {readFileSync} from 'node:fs'
import {describe, expect, it} from 'vitest'
import {
  artworkFallbackOrder,
  presentOriginArtwork,
  presentReplacementThumbnail,
  presentTrackArtwork,
  type ProviderArtworkReference,
  type ProviderArtworkStatus
} from '../src/business/artwork.ts'
import {
  applyMatchOutcome,
  beginNextMatch,
  cancelMatchJob,
  createMatchJob,
  createMatchRows,
  matchBadge,
  matchSummary,
  pauseMatchJob,
  resumeMatchJob,
  settleMatch
} from '../src/business/match.ts'
import {
  connectStateProps,
  dailyHeaderProps,
  dailyPageProps,
  dailySongRowProps,
  moreMenuItems,
  noticeBarProps,
  replacementDialogProps,
  sourceSettingsDialogProps,
  sourceTabsProps,
  trackSectionProps
} from '../src/business/props.ts'
import {
  MATCH_RETRY_CEILING_MS,
  autoMatchDelay,
  matchRetryAt,
  refreshCooldownUntil,
  retryRemainingMs
} from '../src/business/retry.ts'
import {
  beginReplacementSave,
  beginReplacementSearch,
  createReplacementSearch,
  failReplacementSearch,
  replacementQueryError,
  settleReplacementSearch
} from '../src/business/replacement.ts'
import {NO_SONGS_TEXT, SETTINGS_CLEAR_NOTE, SETTINGS_REMOVE_NOTE} from '../src/viewState.ts'
import {buildFixtureState, fixtureTrackRow, type FixtureFile, type FixtureScenario} from './fixture-state.ts'

// Snapshot of `.local/docs/requirement/daily-recommend/fixtures/parity-fixtures.json`.
// Keep the two copies in sync when fixture seeds change.
const fixturePath = new URL('./fixtures/parity-fixtures.json', import.meta.url)
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as FixtureFile
const now = Date.parse(fixture.clock.now)

function scenario(id: string): FixtureScenario {
  const found = fixture.scenarios.find(item => item.id === id)
  if (!found) throw new Error(`missing fixture scenario ${id}`)
  return found
}

function stateFor(id: string, extra: {replacement?: Record<string, unknown>; settings?: Record<string, unknown>} = {}) {
  return buildFixtureState(fixture, scenario(id), extra as Parameters<typeof buildFixtureState>[2])
}

const matchSongs = fixture.seed.tracks.map(track => ({
  id: track.id,
  title: track.title,
  bvid: track.match.videoId,
  videoTitle: track.match.videoTitle
}))

const providerIssued = Object.fromEntries(
  fixture.seed.replacement.results.map((result, position) => [
    position + 1,
    {status: result.artworkRef ? 'issued' : 'absent', reference: result.artworkRef ?? undefined}
  ])
) as Record<number, ProviderArtworkReference>

type ScenarioCheck = {
  pure: () => void
  pendingUi: string
}

const checks: Record<string, ScenarioCheck> = {
  'F01-main-populated-wide': {
    pendingUi: 'Phase 1 系统组件渲染与宽屏/主题截图对照',
    pure: () => {
      const state = stateFor('F01-main-populated-wide')
      const header = dailyHeaderProps(state)
      expect(header.date).toEqual({day: '16', month: '/ 12', ariaLabel: '2026年12月16日，星期三'})
      expect(header.title).toBe('今日歌单')
      expect(header.matchCount).toBe('2 / 4 首已匹配')
      expect(header.playAllButton.disabled).toBe(false)
      const section = trackSectionProps(state)
      expect(section.rows.map(row => row.title)).toEqual(['明日航标', '纸上月光', '无声车站', '长街晚风'])
      expect(section.rows.map(row => row.match.label)).toEqual(['已匹配', '待匹配', '未找到', '已匹配'])
      expect(section.rows.map(row => row.playButton.label)).toEqual(['1', '2', '3', '4'])
      expect(section.rows.map(row => row.duration)).toEqual(['03:05', '03:51', '04:18', '05:12'])
      expect(section.trackNotice).toEqual({visible: true, text: '播放全部时会跳过尚未匹配的歌曲。'})
    }
  },
  'F02-main-narrow-680': {
    pendingUi: 'Phase 1 680px 断点布局与隐藏列截图对照',
    pure: () => {
      const state = stateFor('F02-main-narrow-680')
      expect(fixture.viewportMatrix.narrow?.width).toBe(680)
      const rows = trackSectionProps(state).rows
      expect(rows).toHaveLength(4)
      expect(rows.every(row => row.responsive.hideMatchOnCompact && row.responsive.hideDurationOnCompact)).toBe(true)
      expect(rows[3]?.playButton.accessibilityLabel).toBe('播放 长街晚风')
    }
  },
  'F03-main-mobile-390': {
    pendingUi: 'Phase 1 移动端整屏布局/安全区截图（含系统栏）',
    pure: () => {
      const state = stateFor('F03-main-mobile-390')
      expect(fixture.viewportMatrix.mobile?.width).toBe(390)
      const rows = trackSectionProps(state).rows
      expect(rows.every(row => row.responsive.hideMatchOnCompact)).toBe(true)
      expect(rows[1]?.artwork).toMatchObject({kind: 'image', shape: 'cover', accessibilityLabel: '纸上月光'})
    }
  },
  'F04-main-empty-no-songs': {
    pendingUi: 'Phase 1 空列表留白与文案截图',
    pure: () => {
      const state = stateFor('F04-main-empty-no-songs')
      const section = trackSectionProps(state)
      expect(section.rows).toEqual([])
      expect(section.empty).toEqual({visible: true, text: NO_SONGS_TEXT})
      expect(matchSummary(new Map())).toMatchObject({matched: 0, total: 0, hasPartialNotice: false})
    }
  },
  'F05-main-no-connection': {
    pendingUi: 'Phase 1 ConnectState 排版与截图',
    pure: () => {
      const state = stateFor('F05-main-no-connection')
      expect(dailyPageProps(state)).toMatchObject({
        connect: {
          icon: 'calendar',
          title: '连接网易云音乐',
          description: '在这里查看你的每日推荐。',
          actionButton: {label: '添加推荐源', tone: 'primary', action: 'connect'}
        }
      })
      const page = dailyPageProps(state)
      expect(page.header).toBeUndefined()
      expect(page.sources).toBeUndefined()
      expect(page.tracks).toBeUndefined()
      expect(connectStateProps(state).actionButton.disabled).toBe(false)
    }
  },
  'F06-sources-overflow-add': {
    pendingUi: 'Phase 1 SourceTabs 横向滚动/截断与截图',
    pure: () => {
      const state = stateFor('F06-sources-overflow-add')
      const tabs = sourceTabsProps(state)
      expect(tabs.items).toHaveLength(4)
      expect(tabs.scroll).toBe('x')
      const selected = tabs.items.find(item => item.id === 'source-road')
      expect(selected).toMatchObject({
        selected: true,
        pressed: true,
        title: '通勤路上听很长很长的推荐源名称用于验证截断和横向滚动'
      })
      expect(tabs.addButton).toMatchObject({label: '添加推荐源', disabled: false, action: 'addSource'})
    }
  },
  'F07-more-menu-open': {
    pendingUi: 'Phase 1 Menu 键盘/焦点/菜单截图',
    pure: () => {
      const state = stateFor('F07-more-menu-open')
      const items = moreMenuItems(state)
      expect(items.map(item => item.label)).toEqual([
        '添加到歌单',
        '加入队列',
        '刷新今日推荐',
        '匹配歌曲',
        '推荐诊断',
        '推荐源设置'
      ])
      expect(items.map(item => item.description)).toEqual([
        '保存已匹配的歌曲',
        '把已匹配的歌曲加入播放队列',
        '重新从推荐源获取列表',
        '为尚未匹配的歌曲查找视频',
        '查看会员状态与每日推荐标记摘要',
        '重命名或管理当前推荐源'
      ])
      expect(items.every(item => Boolean(item.icon))).toBe(true)
      expect(dailyHeaderProps(state).moreMenu.label).toBe('更多推荐操作')
    }
  },
  'F08-notice-quiet-retry': {
    pendingUi: 'Phase 1 Notice 布局/换行/截图',
    pure: () => {
      const props = noticeBarProps(stateFor('F08-notice-quiet-retry').notice)
      expect(props).toMatchObject({
        visible: true,
        tone: 'quiet',
        role: 'status',
        message: '部分歌曲匹配被限流，稍后将重试。',
        retryButton: {label: '立即重试', disabled: false, action: 'retry'}
      })
    }
  },
  'F09-notice-alert-confirm': {
    pendingUi: 'Phase 1 Notice alert 样式与宿主语义确认',
    pure: () => {
      const props = noticeBarProps(stateFor('F09-notice-alert-confirm').notice)
      expect(props).toMatchObject({
        visible: true,
        tone: 'alert',
        role: 'status',
        message: '推荐列表为空，是否清除当前账号的每日推荐缓存？',
        confirmButton: {label: '清空今日列表', tone: 'danger', action: 'confirmEmpty'},
        keepButton: {label: '保留', tone: 'secondary', action: 'keep'}
      })
      expect(props.retryButton).toBeUndefined()
    }
  },
  'F10-loading-daily': {
    pendingUi: 'Phase 4 中间状态推送与截图',
    pure: () => {
      const state = stateFor('F10-loading-daily')
      expect(noticeBarProps(state.notice)).toMatchObject({
        visible: true,
        message: '正在读取每日推荐…',
        tone: 'quiet',
        role: 'status'
      })
      expect(state.busy).toMatchObject({refresh: false, play: false})
    }
  },
  'F11-refresh-in-flight': {
    pendingUi: 'Phase 4 action pending 中间态捕获',
    pure: () => {
      const state = stateFor('F11-refresh-in-flight')
      expect(dailyHeaderProps(state).playAllButton).toMatchObject({disabled: true, busy: true})
      const items = moreMenuItems(state)
      expect(items.find(item => item.action === 'refresh')?.disabled).toBe(true)
      expect(items.find(item => item.action === 'playlistAll')?.disabled).toBe(false)
      expect(refreshCooldownUntil(now)).toBe(now + 60_000)
    }
  },
  'F12-auto-match-progress': {
    pendingUi: 'Phase 4 page job 与逐帧截图',
    pure: () => {
      const first = beginNextMatch(createMatchJob(), matchSongs, now)
      expect(first.id).toBe('track-2')
      expect(first.state.phase).toBe('running')
      const matched = settleMatch(first.state, matchSongs, {kind: 'matched', title: '纸上月光 官方 MV'}, now)
      expect(matched.row).toEqual({id: 'track-2', status: 'matched', title: '纸上月光 官方 MV'})
      const second = beginNextMatch(matched.state, matchSongs, now)
      expect(second.id).toBe('track-3')
      const done = settleMatch(second.state, matchSongs, {kind: 'unmatched'}, now)
      expect(done.row).toEqual({id: 'track-3', status: 'not-found', title: '无声车站'})
      expect(done.state.phase).toBe('done')
      expect(done.state.attempted).toEqual(['track-2', 'track-3'])
      expect(dailyHeaderProps(stateFor('F12-auto-match-progress')).matchedCount).toBe(2)
      expect(matchSongs.filter(song => !song.bvid && !done.state.attempted.includes(song.id))).toEqual([])
    }
  },
  'F13-auto-match-rate-limited': {
    pendingUi: 'Phase 4 UI 倒计时与自动重试',
    pure: () => {
      const fixtureState = scenario('F13-auto-match-rate-limited').state
      const retryAtRaw = fixtureState?.matchProgress?.retryAt
      expect(retryAtRaw).toBe('2026-12-16T09:31:30+08:00')
      expect(fixtureState?.matchProgress?.retrySeconds).toBe(90)
      const retryAtMs = Date.parse(retryAtRaw as string)
      expect(Number.isFinite(retryAtMs)).toBe(true)
      expect(retryRemainingMs(now, retryAtMs)).toBe(90_000)
      expect(retryRemainingMs(now, retryAtMs)).toBeLessThanOrEqual(MATCH_RETRY_CEILING_MS)
      expect(matchRetryAt(now, retryAtMs)).toBe(
        Math.min(now + MATCH_RETRY_CEILING_MS, Math.max(now + 60_000, retryAtMs))
      )
      expect(autoMatchDelay(now, retryAtMs)).toBeLessThanOrEqual(MATCH_RETRY_CEILING_MS)
      const props = noticeBarProps(stateFor('F13-auto-match-rate-limited').notice)
      expect(props.visible).toBe(true)
      expect(props.retryButton?.disabled).toBe(true)
      const started = beginNextMatch(createMatchJob(), matchSongs, now).state
      const limited = settleMatch(started, matchSongs, {kind: 'rate_limited', retryAtMs}, now)
      expect(limited.state).toMatchObject({phase: 'waiting', attempted: [], retryAt: retryAtMs})
      expect(beginNextMatch(limited.state, matchSongs, retryAtMs).id).toBe('track-2')
    }
  },
  'F14-match-all-progress-end': {
    pendingUi: 'Phase 4 批量匹配中间态/终态截图',
    pure: () => {
      const state = stateFor('F14-match-all-progress-end')
      expect(noticeBarProps(state.notice).message).toBe('正在匹配推荐歌曲…')
      expect(dailyHeaderProps(state).playAllButton).toMatchObject({busy: true, disabled: true})
      expect(moreMenuItems(state).find(item => item.action === 'matchAll')?.disabled).toBe(true)
      const finishedState = {
        ...state,
        busy: {...state.busy, matchAll: false, play: false},
        matchedCount: 3,
        totalCount: 4,
        matchCount: '3 / 4 首已匹配',
        notice: {...state.notice, message: '已匹配 3 首歌曲。'}
      }
      const finished = dailyPageProps(finishedState)
      expect(dailyHeaderProps(finishedState).playAllButton.busy).toBe(false)
      expect(finished.notice.message).toBe('已匹配 3 首歌曲。')
      expect(dailyHeaderProps(finishedState).matchCount).toBe('3 / 4 首已匹配')
      expect(trackSectionProps(finishedState).rows[2]?.match.status).toBe('not-found')
      expect(moreMenuItems(finishedState).find(item => item.action === 'matchAll')?.disabled).toBe(false)
    }
  },
  'F15-match-pause-lifecycle': {
    pendingUi: 'Phase 4 页面可见性/关闭/账号切换取消与迟到推送丢弃',
    pure: () => {
      const started = beginNextMatch(createMatchJob(), matchSongs, now)
      expect(started.id).toBe('track-2')
      const paused = pauseMatchJob(started.state, 'replace-open')
      expect(paused).toMatchObject({phase: 'paused', pauseReason: 'replace-open'})
      expect(beginNextMatch(paused, matchSongs, now).id).toBeUndefined()
      const resumed = resumeMatchJob(paused, now)
      expect(resumed.phase).toBe('running')
      expect(resumed.activeId).toBe('track-2')
      const hidden = pauseMatchJob(resumed, 'hidden')
      expect(hidden).toMatchObject({phase: 'paused', pauseReason: 'hidden'})
      const cancelled = cancelMatchJob(hidden)
      expect(cancelled.phase).toBe('cancelled')
      expect(cancelled.activeId).toBeUndefined()
      expect(settleMatch(cancelled, matchSongs, {kind: 'matched', title: '迟到推送'}, now)).toEqual({state: cancelled})
    }
  },
  'F16-replace-open-origin': {
    pendingUi: 'Phase 2 Dialog 模态/焦点/滚动与截图',
    pure: () => {
      const state = stateFor('F16-replace-open-origin')
      const props = replacementDialogProps(state.replacement)
      expect(props.open).toBe(true)
      expect(props.title).toBe('更换 B 站视频')
      expect(props.origin).toMatchObject({
        artwork: {kind: 'image', shape: 'origin', handle: 'fixture-art-track-2', accessibilityLabel: '纸上月光'},
        title: '纸上月光',
        artist: '北岸 · 03:51',
        currentVideo: {visible: false, text: '', tooltip: ''}
      })
      expect(props.search.input.autoFocus).toBe(true)
      expect(props.search.input.maxLength).toBe(512)
    }
  },
  'F17-replace-search-input': {
    pendingUi: 'Phase 2 Input IME/清空重置与真实键盘用例',
    pure: () => {
      const state = stateFor('F17-replace-search-input')
      const props = replacementDialogProps(state.replacement)
      expect(props.search.input).toMatchObject({
        accessibilityLabel: '搜索替换视频',
        autoFocus: true,
        maxLength: 512,
        value: '',
        disabled: false
      })
      expect(props.search.clearButton.visible).toBe(false)
      expect(props.search.submitButton.disabled).toBe(false)
      expect(replacementQueryError('')).toBe('请输入有效的搜索词。')
      expect(replacementQueryError('a'.repeat(512))).toBeUndefined()
      expect(replacementQueryError('a'.repeat(513))).toBe('请输入有效的搜索词。')
      const started = beginReplacementSearch(createReplacementSearch(), '纸上月光', 1)
      expect(started.state).toMatchObject({phase: 'searching', query: '纸上月光', results: []})
      const cleared = replacementDialogProps({...state.replacement, query: '', queryKey: 2, clearVisible: false})
      expect(cleared.search.input).toMatchObject({value: '', resetKey: 2})
      expect(cleared.search.clearButton.visible).toBe(false)
    }
  },
  'F18-replace-search-loading-error-empty': {
    pendingUi: 'Phase 4 搜索中间态与错误/空态截图',
    pure: () => {
      const scenarioState = scenario('F18-replace-search-loading-error-empty')
      expect(scenarioState.substates?.map(item => item.name)).toEqual(['loading', 'error', 'empty'])
      const substate = (name: string) => {
        const found = scenarioState.substates?.find(item => item.name === name)
        if (!found) throw new Error(`missing substate ${name}`)
        return buildFixtureState(fixture, scenarioState, {replacement: found.replacement})
      }
      const loading = replacementDialogProps(substate('loading').replacement)
      expect(loading.results.status).toMatchObject({visible: true, text: '正在搜索…', role: 'status'})
      expect(loading.search.submitButton.disabled).toBe(true)
      expect(loading.results.items).toEqual([])
      const error = replacementDialogProps(substate('error').replacement)
      expect(error.error).toEqual({visible: true, text: '搜索失败，请稍后重试。', role: 'alert'})
      expect(error.results.status.visible).toBe(false)
      const empty = substate('empty')
      expect(replacementDialogProps(empty.replacement).results.status).toEqual({
        visible: true,
        text: '没有找到视频，试试其他关键词。',
        role: 'status'
      })
      const started = beginReplacementSearch(createReplacementSearch(), '无结果', 1).state
      expect(settleReplacementSearch(started, {items: []}, false).phase).toBe('empty')
      expect(failReplacementSearch(started, '搜索失败，请稍后重试。').retry).toEqual({kind: 'search', query: '无结果'})
    }
  },
  'F19-replace-results-thumbnails': {
    pendingUi: 'Phase 3 宿主引用转发/缩略图叠加与截图',
    pure: () => {
      const state = stateFor('F19-replace-results-thumbnails')
      const props = replacementDialogProps(state.replacement, {providerArtwork: providerIssued})
      expect(props.results.items).toHaveLength(3)
      expect(props.results.items[0]?.thumbnail).toMatchObject({
        kind: 'image',
        handle: 'fixture-art-video-1',
        shape: 'thumbnail',
        aspect: '16:9',
        overlayPlay: true
      })
      expect(props.results.items[1]?.thumbnail).toMatchObject({kind: 'image', handle: 'fixture-art-video-2'})
      expect(props.results.items[2]?.thumbnail).toMatchObject({
        kind: 'placeholder',
        shape: 'thumbnail',
        overlayPlay: true
      })
      expect(props.results.items[2]?.thumbnail).not.toHaveProperty('handle')
      expect(props.results.items[0]?.previewButton.accessibilityLabel).toBe('试听 纸上月光 官方 MV')
      expect(props.results.items[0]?.selectButton.accessibilityLabel).toBe('选择视频 纸上月光 官方 MV')
      expect(JSON.stringify(props.results.items.map(item => item.thumbnail))).not.toContain('http')
    }
  },
  'F20-replace-more-and-parts': {
    pendingUi: 'Phase 2 分 P 面板展开/选中与截图',
    pure: () => {
      const state = stateFor('F20-replace-more-and-parts')
      const props = replacementDialogProps(state.replacement)
      expect(props.results.moreButton).toMatchObject({visible: true, label: '更多结果', action: 'replacementMore'})
      const withParts = props.results.items.find(item => item.partsOpen)
      expect(withParts?.title).toBe('纸上月光（Live 现场版，含完整乐队编制与幕后花絮的较长标题）')
      expect(withParts?.parts.map(part => part.title)).toEqual(['开场独白', '纸上月光（Live）'])
      expect(withParts?.parts[0]?.previewButton.accessibilityLabel).toBe('试听 开场独白')
      expect(withParts?.parts[1]?.selectButton).toMatchObject({
        label: '使用',
        accessibilityLabel: '使用 纸上月光（Live）',
        disabled: false
      })
      const selectedPart = replacementDialogProps({
        ...state.replacement,
        results: state.replacement.results.map(item => ({
          ...item,
          parts: item.parts.map(part => ({...part, selected: true, selectLabel: '已选', selectDisabled: true}))
        }))
      })
      expect(selectedPart.results.items.find(item => item.partsOpen)?.parts[1]?.selectButton).toMatchObject({
        label: '已选',
        accessibilityLabel: '当前分 P 纸上月光（Live）',
        disabled: true
      })
    }
  },
  'F21-replace-saving': {
    pendingUi: 'Phase 4 savingVisible 中间态与关闭保护',
    pure: () => {
      const state = stateFor('F21-replace-saving')
      const props = replacementDialogProps(state.replacement)
      expect(props.footer.saving).toEqual({visible: true, text: '正在保存…', role: 'status'})
      expect(props.closeButton.disabled).toBe(true)
      expect(props.footer.cancelButton.disabled).toBe(true)
      expect(props.search.submitButton.disabled).toBe(true)
      const ready = {
        ...createReplacementSearch(),
        phase: 'results' as const,
        query: '纸上月光',
        results: [{candidate: 'BV1', title: '纸上月光 官方 MV'}],
        candidates: ['BV1']
      }
      const saving = beginReplacementSave(ready, 'BV1')
      expect(saving).toMatchObject({saving: true, savingCandidate: 'BV1'})
      expect(beginReplacementSearch(saving, 'x', 2)).toEqual({state: saving})
    }
  },
  'F22-settings-open': {
    pendingUi: 'Phase 2 Dialog/Input 焦点与截图',
    pure: () => {
      const state = stateFor('F22-settings-open')
      const props = sourceSettingsDialogProps(state.settings)
      expect(props).toMatchObject({
        open: true,
        title: '推荐源设置',
        form: {
          label: '显示名称',
          labelPosition: 'above',
          maxLength: 40,
          value: '晨间轻音乐',
          autoFocus: true,
          autoComplete: 'off',
          saveButton: {label: '保存', disabled: false, busy: false}
        }
      })
      expect(props.closeButton).toMatchObject({label: '关闭', icon: 'close', action: 'settingsClose'})
      expect(props.actions.map(button => button.label)).toEqual(['清除推荐缓存', '移除此推荐账号'])
      expect(props.status).toEqual({visible: false, text: '', role: 'status'})
    }
  },
  'F23-settings-confirm-clear-remove': {
    pendingUi: 'Phase 4 保存中间态与确认区截图',
    pure: () => {
      const scenarioState = scenario('F23-settings-confirm-clear-remove')
      expect(scenarioState.substates?.map(item => item.name)).toEqual(['clear-confirm', 'remove-confirm', 'saving'])
      const substate = (name: string) => {
        const found = scenarioState.substates?.find(item => item.name === name)
        if (!found) throw new Error(`missing substate ${name}`)
        return buildFixtureState(fixture, scenarioState, {settings: found.settings})
      }
      const clear = sourceSettingsDialogProps(substate('clear-confirm').settings)
      expect(clear.confirm).toMatchObject({
        visible: true,
        note: SETTINGS_CLEAR_NOTE,
        cancelButton: {label: '取消', disabled: false},
        applyButton: {label: '确认', tone: 'danger', disabled: false}
      })
      const remove = sourceSettingsDialogProps(substate('remove-confirm').settings)
      expect(remove.confirm.note).toBe(SETTINGS_REMOVE_NOTE)
      const saving = sourceSettingsDialogProps(substate('saving').settings)
      expect(saving.form.saveButton).toMatchObject({disabled: true, busy: true})
      expect(saving.status).toEqual({visible: true, text: '正在保存…', role: 'status'})
      expect(saving.confirm.applyButton.disabled).toBe(true)
    }
  },
  'F24-covers-loading-loaded-fallback': {
    pendingUi: 'Phase 3 Artwork 懒加载/缓存/释放与截图',
    pure: () => {
      const state = stateFor('F24-covers-loading-loaded-fallback')
      expect(scenario('F24-covers-loading-loaded-fallback').state?.artworkStates).toEqual({
        'track-1': 'loaded',
        'track-2': 'loading',
        'track-3': 'none',
        'track-4': 'failed'
      })
      const track1 = state.rows.find(row => row.id === 'track-1')
      const track2 = state.rows.find(row => row.id === 'track-2')
      const track3 = state.rows.find(row => row.id === 'track-3')
      const track4 = state.rows.find(row => row.id === 'track-4')
      expect(presentTrackArtwork(track1?.artwork, false, track1?.title)).toMatchObject({
        kind: 'image',
        handle: 'fixture-art-track-1'
      })
      expect(presentTrackArtwork(track2?.artwork, false, track2?.title)).toMatchObject({
        kind: 'image',
        handle: 'fixture-art-track-2'
      })
      expect(presentTrackArtwork(track3?.hasArtwork ? track3.artwork : undefined, false, track3?.title)).toEqual({
        kind: 'placeholder',
        shape: 'cover',
        aspect: '1:1',
        placeholderIcon: 'music',
        overlayPlay: false,
        decorative: true,
        accessibilityLabel: '无声车站'
      })
      expect(presentTrackArtwork(track4?.artwork, true, track4?.title)).toMatchObject({
        kind: 'placeholder',
        shape: 'cover'
      })
      expect(presentOriginArtwork(track2?.artwork, false, track2?.title)).toMatchObject({
        kind: 'image',
        shape: 'origin'
      })
    }
  },
  'F25-artwork-provider-ref-failure': {
    pendingUi: 'Phase 3 宿主引用签发/过期回退与树断言',
    pure: () => {
      const scenarioState = scenario('F25-artwork-provider-ref-failure')
      const statuses = scenarioState.state?.artworkProvider ?? {}
      const providerArtwork: Record<number, ProviderArtworkReference> = {}
      fixture.seed.replacement.results.forEach((result, position) => {
        const status = statuses[result.id] as ProviderArtworkStatus | undefined
        if (status) providerArtwork[position + 1] = {status, reference: result.artworkRef ?? undefined}
      })
      const state = stateFor('F25-artwork-provider-ref-failure')
      const props = replacementDialogProps(state.replacement, {providerArtwork})
      expect(props.results.items.map(item => item.thumbnail.kind)).toEqual(['image', 'placeholder', 'placeholder'])
      expect(props.results.items[1]?.thumbnail).not.toHaveProperty('handle')
      expect(props.results.items[2]?.thumbnail).not.toHaveProperty('handle')
      expect(presentReplacementThumbnail({status: 'failed'}, '失败回退').kind).toBe('placeholder')
      expect(presentReplacementThumbnail({status: 'missing'}, '缺失回退').kind).toBe('placeholder')
      expect(artworkFallbackOrder(undefined, 'fixture-art-video-1', 'fixture-art-video-1')).toEqual([
        'fixture-art-video-1'
      ])
      expect(JSON.stringify(props.results.items.map(item => item.thumbnail))).not.toContain('http')
    }
  },
  'F26-keyboard-focus-tab-order': {
    pendingUi: 'Phase 2 模态焦点陷阱/Tab 顺序/Esc 恢复真实自动化',
    pure: () => {
      const state = stateFor('F26-keyboard-focus-tab-order')
      const props = dailyPageProps(state)
      expect(props.replacement.search.input.autoFocus).toBe(true)
      expect(props.replacement.closeButton.accessibilityLabel).toBe('关闭')
      expect(props.replacement.footer.cancelButton.label).toBe('取消')
      const firstRow = state.rows[0]
      if (!firstRow) throw new Error('missing first fixture row')
      const row = dailySongRowProps(firstRow, 0)
      expect(row.replaceButton.accessibilityLabel).toBe('为 明日航标 更换 B 站视频')
      expect(row.actionsMenu.label).toBe('明日航标 的歌曲操作')
      expect(moreMenuItems(state).every(item => Boolean(item.label))).toBe(true)
      expect(props.header).toBeUndefined()
    }
  },
  'F27-a11y-semantics': {
    pendingUi: 'Phase 1/4 DOM 可访问性与 live region 断言',
    pure: () => {
      const state = stateFor('F27-a11y-semantics')
      const props = dailyPageProps(state)
      expect(dailyHeaderProps(state).date.ariaLabel).toBe('2026年12月16日，星期三')
      expect(props.notice.role).toBe('status')
      expect(props.tracks?.rows.map(row => row.playButton.accessibilityLabel)).toEqual([
        '播放 明日航标',
        '播放 纸上月光',
        '播放 无声车站',
        '播放 长街晚风'
      ])
      expect(props.tracks?.rows.every(row => row.replaceButton.accessibilityLabel?.includes(row.title))).toBe(true)
      expect(props.tracks?.rows.every(row => row.artwork.accessibilityLabel === row.title)).toBe(true)
      expect(props.tracks?.rows[0]?.matchTitle).toEqual({
        text: '【Hi-Res】明日航标 - 林间电台',
        visible: true,
        tooltip: '【Hi-Res】明日航标 - 林间电台'
      })
      expect(moreMenuItems(state).find(item => item.action === 'matchAll')?.disabled).toBe(true)
      expect(replacementDialogProps({...state.replacement, error: '搜索失败，请稍后重试。'}).error.role).toBe('alert')
    }
  },
  'F28-theme-typography-layout': {
    pendingUi: 'Phase 1 浅深主题 token 与 1280/680/390 排版截图',
    pure: () => {
      const state = stateFor('F28-theme-typography-layout')
      expect(fixture.themeMatrix).toEqual(['light', 'dark'])
      expect(Object.keys(fixture.viewportMatrix)).toEqual(['wide', 'narrow', 'mobile'])
      const page = dailyPageProps(state)
      expect(page.header?.title).toBe('今日歌单')
      expect(page.sources?.ariaLabel).toBe('推荐源')
      expect(page.tracks).toMatchObject({
        ariaLabel: '今日推荐歌曲',
        eyebrow: "TODAY'S PICKS",
        title: '今日歌曲',
        count: '4 首'
      })
      expect(page.tracks?.rows).toHaveLength(4)
    }
  },
  'F29-mobile-dialog-sheet': {
    pendingUi: 'Phase 2 宿主 presentation:auto sheet 行为与整屏截图',
    pure: () => {
      const scenarioState = scenario('F29-mobile-dialog-sheet')
      const replace = buildFixtureState(fixture, scenarioState, {
        replacement: scenarioState.substates?.[0]?.replacement
      })
      const settings = buildFixtureState(fixture, scenarioState, {settings: scenarioState.substates?.[1]?.settings})
      expect(replacementDialogProps(replace.replacement)).toMatchObject({
        open: true,
        title: '更换 B 站视频',
        search: {input: {autoFocus: true}}
      })
      expect(sourceSettingsDialogProps(settings.settings)).toMatchObject({
        open: true,
        title: '推荐源设置',
        form: {autoFocus: true}
      })
      expect(replacementDialogProps(replace.replacement)).not.toHaveProperty('presentation')
    }
  },
  'F30-large-list-budget': {
    pendingUi: 'Phase 4 200 行协议节点/64KiB 批次预算与诊断策略',
    pure: () => {
      const count = scenario('F30-large-list-budget').state?.syntheticTrackCount ?? 0
      expect(count).toBe(200)
      const synthetic = Array.from({length: count}, (_, index) => ({
        id: `synthetic-${index + 1}`,
        title: `合成曲目 ${index + 1}`,
        credit: '合成歌手',
        duration: '03:00',
        matchLabel: '待匹配',
        matchTone: 'secondary' as const,
        videoTitle: '',
        hasVideoTitle: false,
        artwork: '',
        hasArtwork: false,
        playDisabled: false,
        queueDisabled: false,
        matchDisabled: false
      }))
      const rows = createMatchRows(synthetic)
      expect(rows.size).toBe(200)
      expect(matchSummary(rows)).toMatchObject({matched: 0, total: 200, matchCount: '0 / 200 首已匹配'})
      const last = synthetic[199]
      if (!last) throw new Error('missing last synthetic row')
      expect(dailySongRowProps(last, 199).playButton.label).toBe('200')
      expect(dailySongRowProps(last, 199).playButton.accessibilityLabel).toBe('播放 合成曲目 200')
      expect(matchBadge({matched: false, videoTitle: '', pending: true}).label).toBe('待匹配')
      expect(applyMatchOutcome(rows, 'synthetic-1', '合成视频', true).get('synthetic-1')?.matched).toBe(true)
    }
  }
}

const expectedIds = [
  'F01-main-populated-wide',
  'F02-main-narrow-680',
  'F03-main-mobile-390',
  'F04-main-empty-no-songs',
  'F05-main-no-connection',
  'F06-sources-overflow-add',
  'F07-more-menu-open',
  'F08-notice-quiet-retry',
  'F09-notice-alert-confirm',
  'F10-loading-daily',
  'F11-refresh-in-flight',
  'F12-auto-match-progress',
  'F13-auto-match-rate-limited',
  'F14-match-all-progress-end',
  'F15-match-pause-lifecycle',
  'F16-replace-open-origin',
  'F17-replace-search-input',
  'F18-replace-search-loading-error-empty',
  'F19-replace-results-thumbnails',
  'F20-replace-more-and-parts',
  'F21-replace-saving',
  'F22-settings-open',
  'F23-settings-confirm-clear-remove',
  'F24-covers-loading-loaded-fallback',
  'F25-artwork-provider-ref-failure',
  'F26-keyboard-focus-tab-order',
  'F27-a11y-semantics',
  'F28-theme-typography-layout',
  'F29-mobile-dialog-sheet',
  'F30-large-list-budget'
]

describe('daily parity fixtures and assertion skeleton', () => {
  it('loads schema 1 fixtures covering all 30 scenarios with deterministic clock and seed', () => {
    expect(fixture.schema).toBe(1)
    expect(fixture.clock).toEqual({
      now: '2026-12-16T09:30:00+08:00',
      timezone: 'Asia/Shanghai',
      dateDay: '16',
      dateMonth: '12月',
      dateLabel: '2026年12月16日，星期三'
    })
    expect(fixture.scenarios.map(item => item.id)).toEqual(expectedIds)
    expect(Object.keys(checks)).toEqual(expectedIds)
    const ids = fixture.scenarios.map(item => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const item of fixture.scenarios) {
      expect(item.viewport.length).toBeGreaterThan(0)
      expect(item.themes.length).toBeGreaterThan(0)
      expect(item.viewport.every(viewport => viewport in fixture.viewportMatrix)).toBe(true)
      expect(item.themes.every(theme => fixture.themeMatrix.includes(theme))).toBe(true)
      expect(item.covers.length).toBeGreaterThan(0)
      expect(checks[item.id]?.pendingUi.length).toBeGreaterThan(0)
    }
    expect(fixture.seed.tracks).toHaveLength(4)
    expect(fixture.seed.sources).toHaveLength(4)
    expect(new Set(fixture.seed.tracks.map(track => track.id)).size).toBe(4)
    expect(JSON.stringify(fixture)).not.toMatch(/https?:\/\//)
  })

  it('derives deterministic match and source state from the fixed seed', () => {
    const rows = fixture.seed.tracks.map(fixtureTrackRow)
    expect(rows.map(row => row.matchLabel)).toEqual(['已匹配', '待匹配', '未找到', '已匹配'])
    const summary = matchSummary(
      new Map(
        rows.map(row => [
          row.id,
          {matched: row.matchLabel === '已匹配', videoTitle: row.videoTitle, pending: row.matchLabel === '待匹配'}
        ])
      )
    )
    expect(summary).toMatchObject({matched: 2, total: 4, hasPartialNotice: true})
    expect(fixture.seed.tracks[2]?.artworkRef).toBeNull()
    expect(fixture.seed.sources.find(source => source.selected)?.id).toBe('source-morning')
  })

  for (const id of expectedIds) {
    it(`scenario ${id} pure assertions`, () => {
      const check = checks[id]
      if (!check) throw new Error(`missing check for ${id}`)
      expect(() => check.pure()).not.toThrow()
    })
  }
})
