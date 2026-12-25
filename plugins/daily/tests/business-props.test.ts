import {describe, expect, it} from 'vitest'
import {
  dailyHeaderProps,
  dailyPageProps,
  dailySongRowProps,
  moreMenuItems,
  noticeBarProps,
  replacementDialogProps,
  sourceSettingsDialogProps,
  sourceTabsProps,
  trackSectionProps,
  connectStateProps
} from '../src/business/props.ts'
import {
  NO_SONGS_TEXT,
  NOTICE_LOADING_SOURCES,
  REPLACEMENT_PLACEHOLDER,
  REPLACEMENT_SAVING,
  SETTINGS_NOTE,
  TRACK_NOTICE,
  type DailyReplacementPartView,
  type DailyReplacementResultView,
  type DailyReplacementView,
  type DailyRowView,
  type DailySettingsView,
  type DailyViewState
} from '../src/viewState.ts'

const row1: DailyRowView = {
  id: 'track-1',
  title: '明日航标',
  credit: '林间电台 · 潮汐地图',
  duration: '03:05',
  matchLabel: '已匹配',
  matchTone: 'accent',
  videoTitle: '【Hi-Res】明日航标 - 林间电台',
  hasVideoTitle: true,
  artwork: 'fixture-art-track-1',
  hasArtwork: true,
  playDisabled: false,
  queueDisabled: false,
  matchDisabled: false
}

const row2: DailyRowView = {
  ...row1,
  id: 'track-2',
  title: '纸上月光',
  credit: '北岸 · 纸页',
  duration: '03:51',
  matchLabel: '待匹配',
  matchTone: 'secondary',
  videoTitle: '',
  hasVideoTitle: false,
  artwork: '',
  hasArtwork: false,
  queueDisabled: true,
  matchDisabled: true
}

const part: DailyReplacementPartView = {
  index: 1,
  title: '纸上月光（Live）',
  duration: '03:51',
  hasDuration: true,
  selectLabel: '使用',
  selected: false,
  previewDisabled: false,
  selectDisabled: false
}

const result1: DailyReplacementResultView = {
  index: 1,
  title: '纸上月光 官方 MV',
  uploader: '北岸Official',
  hasUploader: true,
  facts: '12.8万 次播放',
  hasFacts: true,
  artwork: 'fixture-art-video-1',
  hasArtwork: true,
  previewDisabled: false,
  selectDisabled: false,
  partsOpen: false,
  parts: []
}

const result2: DailyReplacementResultView = {
  ...result1,
  index: 2,
  title: '纸上月光（Live 现场版）',
  artwork: '',
  hasArtwork: false,
  partsOpen: true,
  parts: [part]
}

const replacement: DailyReplacementView = {
  open: true,
  title: '纸上月光',
  artist: '北岸 · 03:51',
  currentVideo: '当前视频：旧视频 BV1OLD',
  hasCurrentVideo: true,
  artwork: 'fixture-art-track-2',
  hasArtwork: true,
  query: '纸上月光',
  queryKey: 3,
  queryDisabled: false,
  clearVisible: true,
  clearDisabled: false,
  searchDisabled: false,
  moreVisible: true,
  moreDisabled: false,
  closeDisabled: false,
  cancelDisabled: false,
  savingVisible: false,
  status: '没有找到视频，试试其他关键词。',
  error: '',
  results: [result1, result2]
}

const settings: DailySettingsView = {
  open: true,
  label: '晨间轻音乐',
  inputKey: 2,
  status: '',
  confirmVisible: true,
  confirmNote: '确定移除该账号的推荐记录？重新登录后可以再次使用。',
  saveDisabled: false,
  clearDisabled: false,
  removeDisabled: false,
  cancelConfirmDisabled: false,
  applyDisabled: false
}

function view(overrides: Partial<DailyViewState> = {}): DailyViewState {
  return {
    revision: 1,
    connection: 'fixture-account-101',
    showHero: true,
    showSources: true,
    showConnect: false,
    showTracks: true,
    showNoSongs: false,
    showTrackNotice: true,
    trackNotice: '',
    sources: [
      {id: 'source-morning', label: '晨间轻音乐'},
      {id: 'source-road', label: '通勤路上听很长很长的推荐源名称用于验证截断和横向滚动'}
    ],
    selectedSource: 'source-morning',
    currentSource: '晨间轻音乐',
    dateDay: '16',
    dateMonth: '/ 12',
    dateLabel: '',
    matchedCount: 1,
    totalCount: 2,
    matchCount: '1 / 2 首已匹配',
    songCount: '2 首',
    rows: [row1, row2],
    notice: {
      visible: true,
      message: '部分歌曲匹配被限流，稍后将重试。',
      tone: 'quiet',
      retryVisible: true,
      retryLabel: '立即重试',
      retryDisabled: false,
      confirmVisible: false,
      confirmDisabled: false,
      keepVisible: false,
      keepDisabled: false
    },
    busy: {
      connect: false,
      addSource: false,
      play: false,
      playlist: false,
      queue: false,
      refresh: false,
      matchAll: false,
      retry: false,
      confirm: false
    },
    settings,
    replacement,
    diagnostic: {open: false, accountStatus: 'unknown', songTotal: null, songMarked: null},
    ...overrides
  }
}

describe('business component props', () => {
  it('maps the six more-menu items with legacy descriptions and disabled rules', () => {
    expect(moreMenuItems(view())).toEqual([
      {
        id: 'playlist',
        label: '添加到歌单',
        description: '保存已匹配的歌曲',
        icon: 'list',
        disabled: false,
        action: 'playlistAll'
      },
      {
        id: 'queue',
        label: '加入队列',
        description: '把已匹配的歌曲加入播放队列',
        icon: 'list',
        disabled: false,
        action: 'queueAll'
      },
      {
        id: 'refresh',
        label: '刷新今日推荐',
        description: '重新从推荐源获取列表',
        icon: 'refresh',
        disabled: false,
        action: 'refresh'
      },
      {
        id: 'match',
        label: '匹配歌曲',
        description: '为尚未匹配的歌曲查找视频',
        icon: 'repeat',
        disabled: false,
        action: 'matchAll'
      },
      {
        id: 'diagnose',
        label: '推荐诊断',
        description: '查看会员状态与每日推荐标记摘要',
        icon: 'check',
        disabled: false,
        action: 'diagnose'
      },
      {
        id: 'manage',
        label: '推荐源设置',
        description: '重命名或管理当前推荐源',
        icon: 'music',
        disabled: false,
        action: 'openSettings'
      }
    ])
    const busy = moreMenuItems(
      view({
        matchedCount: 0,
        totalCount: 2,
        busy: {...view().busy, playlist: true, queue: true, refresh: true, matchAll: true}
      })
    )
    expect(busy.map(item => item.disabled)).toEqual([true, true, true, true, false, false])
    const complete = moreMenuItems(view({matchedCount: 2, totalCount: 2}))
    expect(complete.find(item => item.id === 'match')?.disabled).toBe(true)
  })

  it('maps header and source tabs with accessible dates and truncation titles', () => {
    const state = view({dateLabel: '2026年12月16日，星期三'})
    expect(dailyHeaderProps(state)).toEqual({
      date: {day: '16', month: '/ 12', ariaLabel: '2026年12月16日，星期三'},
      title: '今日歌单',
      source: {label: '晨间轻音乐', title: '晨间轻音乐'},
      matchCount: '1 / 2 首已匹配',
      matchedCount: 1,
      totalCount: 2,
      playAllButton: {
        label: '播放全部',
        icon: 'play',
        tone: 'primary',
        disabled: false,
        busy: false,
        action: 'playAll'
      },
      moreMenu: {label: '更多推荐操作', triggerTitle: '更多推荐操作', icon: 'more', items: moreMenuItems(state)}
    })
    expect(dailyHeaderProps(view()).date.ariaLabel).toBe('12 月 16 日')
    expect(dailyHeaderProps(view({matchedCount: 0, busy: {...view().busy, play: true}})).playAllButton).toMatchObject({
      disabled: true,
      busy: true
    })
    expect(sourceTabsProps(view())).toEqual({
      ariaLabel: '推荐源',
      scroll: 'x',
      items: [
        {id: 'source-morning', label: '晨间轻音乐', title: '晨间轻音乐', icon: 'music', selected: true, pressed: true},
        {
          id: 'source-road',
          label: '通勤路上听很长很长的推荐源名称用于验证截断和横向滚动',
          title: '通勤路上听很长很长的推荐源名称用于验证截断和横向滚动',
          icon: 'music',
          selected: false,
          pressed: false
        }
      ],
      addButton: {
        label: '添加推荐源',
        icon: 'plus',
        tone: 'secondary',
        disabled: false,
        busy: false,
        action: 'addSource'
      }
    })
    expect(sourceTabsProps(view({busy: {...view().busy, addSource: true}})).addButton).toMatchObject({
      disabled: true,
      busy: true
    })
  })

  it('maps notice and connect states including live-region roles', () => {
    expect(noticeBarProps(view().notice)).toEqual({
      visible: true,
      message: '部分歌曲匹配被限流，稍后将重试。',
      tone: 'quiet',
      role: 'status',
      retryButton: {label: '立即重试', tone: 'secondary', disabled: false, action: 'retry'}
    })
    const alert = noticeBarProps({
      ...view().notice,
      tone: 'alert',
      retryVisible: false,
      confirmVisible: true,
      confirmDisabled: false,
      keepVisible: true,
      keepDisabled: false
    })
    expect(alert).toEqual({
      visible: true,
      message: '部分歌曲匹配被限流，稍后将重试。',
      tone: 'alert',
      role: 'status',
      confirmButton: {label: '清空今日列表', tone: 'danger', disabled: false, action: 'confirmEmpty'},
      keepButton: {label: '保留', tone: 'secondary', disabled: false, action: 'keep'}
    })
    expect(connectStateProps(view())).toEqual({
      icon: 'calendar',
      title: '连接网易云音乐',
      description: '在这里查看你的每日推荐。',
      actionButton: {label: '添加推荐源', tone: 'primary', disabled: false, busy: false, action: 'connect'}
    })
  })

  it('maps a song row with numbered playback, artwork and labelled actions', () => {
    const props = dailySongRowProps(row1, 0)
    expect(props).toMatchObject({
      id: 'track-1',
      index: 0,
      current: false,
      title: '明日航标',
      titleTooltip: '明日航标',
      credit: '林间电台 · 潮汐地图',
      creditTooltip: '林间电台 · 潮汐地图',
      duration: '03:05',
      playButton: {
        label: '1',
        accessibilityLabel: '播放 明日航标',
        icon: 'play',
        hoverIcon: 'play',
        disabled: false,
        action: 'playRow',
        payload: 'track-1'
      },
      artwork: {
        kind: 'image',
        handle: 'fixture-art-track-1',
        shape: 'cover',
        decorative: true,
        accessibilityLabel: '明日航标'
      },
      match: {
        status: 'matched',
        label: '已匹配',
        tone: 'accent',
        icon: 'check',
        videoTitle: '【Hi-Res】明日航标 - 林间电台',
        hasVideoTitle: true
      },
      matchTitle: {text: '【Hi-Res】明日航标 - 林间电台', visible: true, tooltip: '【Hi-Res】明日航标 - 林间电台'},
      actionsMenu: {label: '明日航标 的歌曲操作', triggerTitle: '歌曲操作', icon: 'more'},
      replaceButton: {
        accessibilityLabel: '为 明日航标 更换 B 站视频',
        title: '更换 B 站视频',
        icon: 'repeat',
        tone: 'secondary',
        disabled: false,
        action: 'openReplacement',
        payload: 'track-1'
      },
      doublePress: {action: 'playRow', payload: 'track-1'},
      responsive: {hideMatchOnCompact: true, hideDurationOnCompact: true}
    })
    expect(props.artwork).not.toHaveProperty('url')
    expect(props.actionsMenu.items).toEqual([
      {id: 'queue', label: '加入队列', icon: 'list', disabled: false, action: 'rowQueue', payload: 'track-1'},
      {id: 'match', label: '匹配歌曲', icon: 'repeat', disabled: false, action: 'rowMatch', payload: 'track-1'}
    ])
    const pending = dailySongRowProps(row2, 1, true)
    expect(pending.current).toBe(true)
    expect(pending.playButton.label).toBe('2')
    expect(pending.playButton.accessibilityLabel).toBe('播放 纸上月光')
    expect(pending.artwork).toMatchObject({kind: 'placeholder', shape: 'cover', decorative: true})
    expect(pending.artwork).not.toHaveProperty('handle')
    expect(pending.match).toMatchObject({status: 'pending', label: '待匹配', tone: 'secondary'})
    expect(pending.matchTitle).toEqual({text: '', visible: false, tooltip: ''})
    expect(pending.actionsMenu.items?.map(item => item.disabled)).toEqual([true, true])
  })

  it('maps track sections including empty state and current row', () => {
    const props = trackSectionProps(view({showNoSongs: true}), 'track-2')
    expect(props).toMatchObject({
      ariaLabel: '今日推荐歌曲',
      eyebrow: "TODAY'S PICKS",
      title: '今日歌曲',
      count: '2 首',
      trackNotice: {visible: true, text: TRACK_NOTICE},
      empty: {visible: true, text: NO_SONGS_TEXT}
    })
    expect(props.rows.map(row => row.current)).toEqual([false, true])
    expect(trackSectionProps(view({showTrackNotice: false})).trackNotice).toEqual({visible: false, text: TRACK_NOTICE})
    expect(trackSectionProps(view({trackNotice: '自定义提示'})).trackNotice.text).toBe('自定义提示')
  })

  it('maps source settings dialog props and saving state', () => {
    const props = sourceSettingsDialogProps(settings)
    expect(props).toMatchObject({
      open: true,
      title: '推荐源设置',
      closeButton: {label: '关闭', accessibilityLabel: '关闭', icon: 'close', disabled: false, action: 'settingsClose'},
      form: {
        label: '显示名称',
        labelPosition: 'above',
        maxLength: 40,
        value: '晨间轻音乐',
        resetKey: 2,
        autoFocus: true,
        autoComplete: 'off',
        saveButton: {
          label: '保存',
          tone: 'primary',
          disabled: false,
          busy: false,
          action: 'settingsSave',
          payload: '晨间轻音乐'
        }
      },
      note: SETTINGS_NOTE,
      confirm: {
        visible: true,
        note: '确定移除该账号的推荐记录？重新登录后可以再次使用。',
        cancelButton: {label: '取消', tone: 'secondary', disabled: false, action: 'settingsConfirmCancel'},
        applyButton: {label: '确认', tone: 'danger', disabled: false, action: 'settingsConfirmApply'}
      },
      status: {visible: false, text: '', role: 'status'}
    })
    expect(props.actions.map(button => button.label)).toEqual(['清除推荐缓存', '移除此推荐账号'])
    expect(props.actions.map(button => button.tone)).toEqual(['secondary', 'danger'])
    const saving = sourceSettingsDialogProps({...settings, status: REPLACEMENT_SAVING, saveDisabled: true})
    expect(saving.form.saveButton).toMatchObject({disabled: true, busy: true})
    expect(saving.status).toEqual({visible: true, text: '正在保存…', role: 'status'})
  })

  it('maps replacement dialog search, origin, results, parts and footer', () => {
    const props = replacementDialogProps(replacement)
    expect(props).toMatchObject({
      open: true,
      title: '更换 B 站视频',
      closeButton: {label: '关闭', accessibilityLabel: '关闭', disabled: false, action: 'replacementClose'},
      origin: {
        artwork: {
          kind: 'image',
          handle: 'fixture-art-track-2',
          shape: 'origin',
          decorative: true,
          accessibilityLabel: '纸上月光'
        },
        title: '纸上月光',
        artist: '北岸 · 03:51',
        currentVideo: {text: '当前视频：旧视频 BV1OLD', visible: true, tooltip: '旧视频 BV1OLD'}
      },
      search: {
        input: {
          accessibilityLabel: '搜索替换视频',
          placeholder: REPLACEMENT_PLACEHOLDER,
          value: '纸上月光',
          resetKey: 3,
          maxLength: 512,
          autoFocus: true,
          autoComplete: 'off',
          disabled: false
        },
        clearButton: {
          visible: true,
          label: '清空搜索',
          accessibilityLabel: '清空搜索',
          disabled: false,
          action: 'replacementClear'
        },
        submitButton: {
          label: '搜索',
          tone: 'primary',
          disabled: false,
          action: 'replacementSearch',
          payload: '纸上月光'
        }
      },
      error: {visible: false, text: '', role: 'alert'},
      results: {
        ariaLabel: '视频搜索结果',
        status: {visible: true, text: '没有找到视频，试试其他关键词。', role: 'status'},
        moreButton: {visible: true, label: '更多结果', icon: 'down', disabled: false, action: 'replacementMore'}
      },
      footer: {
        saving: {visible: false, text: REPLACEMENT_SAVING, role: 'status'},
        cancelButton: {label: '取消', tone: 'secondary', disabled: false, action: 'replacementClose'}
      }
    })
    const [first, second] = props.results.items
    expect(first).toMatchObject({
      index: 1,
      title: '纸上月光 官方 MV',
      thumbnail: {
        kind: 'image',
        handle: 'fixture-art-video-1',
        shape: 'thumbnail',
        overlayPlay: true,
        accessibilityLabel: '纸上月光 官方 MV'
      },
      previewButton: {
        accessibilityLabel: '试听 纸上月光 官方 MV',
        icon: 'play',
        action: 'replacementResultPreview',
        payload: 1
      },
      selectButton: {
        label: '选择',
        accessibilityLabel: '选择视频 纸上月光 官方 MV',
        disabled: false,
        action: 'replacementResultSelect',
        payload: 1
      }
    })
    expect(first?.previewButton).not.toHaveProperty('label')
    expect(second?.partsOpen).toBe(true)
    expect(second?.thumbnail).toMatchObject({kind: 'placeholder', shape: 'thumbnail', overlayPlay: true})
    expect(second?.parts[0]).toMatchObject({
      index: 1,
      title: '纸上月光（Live）',
      previewButton: {accessibilityLabel: '试听 纸上月光（Live）', action: 'replacementPartPreview', payload: 1},
      selectButton: {
        label: '使用',
        accessibilityLabel: '使用 纸上月光（Live）',
        selected: false,
        action: 'replacementPartSelect',
        payload: 1
      }
    })
    const selected = replacementDialogProps({
      ...replacement,
      results: [{...result2, parts: [{...part, selected: true, selectLabel: '已选', selectDisabled: true}]}]
    })
    expect(selected.results.items[0]?.parts[0]?.selectButton).toMatchObject({
      label: '已选',
      accessibilityLabel: '当前分 P 纸上月光（Live）',
      selected: true,
      disabled: true
    })
  })

  it('forwards provider-issued artwork references and falls back for expired or absent ones', () => {
    const props = replacementDialogProps(
      {
        ...replacement,
        results: [result1, {...result1, index: 2, title: '过期条目'}, {...result1, index: 3, title: '无引用条目'}]
      },
      {
        providerArtwork: {
          1: {status: 'issued', reference: 'fixture-art-video-1'},
          2: {status: 'expired', reference: 'fixture-art-video-2'},
          3: {status: 'absent'}
        }
      }
    )
    const [issued, expired, absent] = props.results.items
    expect(issued?.thumbnail).toMatchObject({
      kind: 'image',
      handle: 'fixture-art-video-1',
      accessibilityLabel: '纸上月光 官方 MV'
    })
    expect(expired?.thumbnail).toMatchObject({kind: 'placeholder', shape: 'thumbnail', accessibilityLabel: '过期条目'})
    expect(absent?.thumbnail).toMatchObject({kind: 'placeholder', shape: 'thumbnail', accessibilityLabel: '无引用条目'})
    expect(expired?.thumbnail).not.toHaveProperty('handle')
  })

  it('maps saving/error/search/output states and composes page sections conditionally', () => {
    const busy = replacementDialogProps({
      ...replacement,
      closeDisabled: true,
      cancelDisabled: true,
      queryDisabled: true,
      searchDisabled: true,
      savingVisible: true,
      error: '搜索失败，请稍后重试。'
    })
    expect(busy.closeButton.disabled).toBe(true)
    expect(busy.footer.cancelButton.disabled).toBe(true)
    expect(busy.search.input.disabled).toBe(true)
    expect(busy.search.submitButton.disabled).toBe(true)
    expect(busy.footer.saving).toEqual({visible: true, text: '正在保存…', role: 'status'})
    expect(busy.error).toEqual({visible: true, text: '搜索失败，请稍后重试。', role: 'alert'})
    expect(
      replacementDialogProps({...replacement, status: '', clearVisible: false, query: ''}).search.clearButton.visible
    ).toBe(false)

    const page = dailyPageProps(view(), 'track-2')
    expect(page.header).toBeDefined()
    expect(page.sources).toBeDefined()
    expect(page.tracks?.rows[1]?.current).toBe(true)
    expect(page.notice.visible).toBe(true)
    expect(page.settings.open).toBe(true)
    expect(page.replacement.open).toBe(true)
    expect(page.diagnostic).toEqual({
      open: false,
      title: '推荐诊断',
      accountText: '账号会员状态：未知',
      songsText: '每日推荐诊断数据不可用',
      note: '仅显示只读汇总，不保存原始诊断数据。',
      closeButton: {
        label: '关闭',
        accessibilityLabel: '关闭推荐诊断',
        icon: 'close',
        disabled: false,
        action: 'diagnosticClose'
      }
    })
    expect(page.connect).toBeUndefined()

    const disconnected = dailyPageProps(
      view({
        showHero: false,
        showSources: false,
        showTracks: false,
        showConnect: true,
        notice: {...view().notice, visible: true, message: NOTICE_LOADING_SOURCES, retryVisible: false}
      })
    )
    expect(disconnected).toMatchObject({
      notice: {visible: true, message: NOTICE_LOADING_SOURCES, role: 'status'},
      connect: {title: '连接网易云音乐'}
    })
    expect(disconnected.header).toBeUndefined()
    expect(disconnected.sources).toBeUndefined()
    expect(disconnected.tracks).toBeUndefined()
  })
})
