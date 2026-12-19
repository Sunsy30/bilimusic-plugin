import type {DailyActionName} from './actions.ts'
import {
  DIAGNOSTIC_NOTE,
  DIAGNOSTIC_SONGS_UNAVAILABLE,
  DIAGNOSTIC_TITLE,
  NO_SONGS_TEXT,
  REPLACEMENT_PLACEHOLDER,
  REPLACEMENT_SAVING,
  SETTINGS_NOTE,
  TRACK_NOTICE,
  type DailyDiagnosticView,
  type DailyNoticeView,
  type DailyReplacementPartView,
  type DailyReplacementResultView,
  type DailyReplacementView,
  type DailyRowView,
  type DailySettingsView,
  type DailyTone,
  type DailyViewState
} from '../viewState.ts'
import {
  presentOriginArtwork,
  presentReplacementThumbnail,
  presentTrackArtwork,
  type ArtworkPresentation,
  type ProviderArtworkReference
} from './artwork.ts'
import {matchBadge, type MatchBadgeProps} from './match.ts'
import {REPLACEMENT_QUERY_MAX, SOURCE_LABEL_MAX} from './replacement.ts'

export type MenuItemProps = {
  id: string
  label: string
  description?: string
  icon?: string
  disabled: boolean
  danger?: boolean
  action: DailyActionName
  payload?: unknown
}

export type ButtonProps = {
  label?: string
  accessibilityLabel?: string
  icon?: string
  tone?: 'primary' | 'secondary' | 'danger'
  disabled: boolean
  busy?: boolean
  title?: string
  action: DailyActionName
  payload?: unknown
}

export type MenuProps = {
  label: string
  triggerTitle?: string
  icon?: string
  items: MenuItemProps[]
}

export type DailyHeaderProps = {
  date: {day: string; month: string; iso?: string; ariaLabel: string}
  title: '今日歌单'
  source: {label: string; title: string}
  matchCount: string
  matchedCount: number
  totalCount: number
  playAllButton: ButtonProps
  moreMenu: MenuProps
}

export function moreMenuItems(state: DailyViewState): MenuItemProps[] {
  const {busy, matchedCount, totalCount} = state
  return [
    {
      id: 'playlist',
      label: '添加到歌单',
      description: '保存已匹配的歌曲',
      icon: 'list',
      disabled: matchedCount === 0 || busy.playlist,
      action: 'playlistAll'
    },
    {
      id: 'queue',
      label: '加入队列',
      description: '把已匹配的歌曲加入播放队列',
      icon: 'list',
      disabled: matchedCount === 0 || busy.queue,
      action: 'queueAll'
    },
    {
      id: 'refresh',
      label: '刷新今日推荐',
      description: '重新从推荐源获取列表',
      icon: 'refresh',
      disabled: busy.refresh,
      action: 'refresh'
    },
    {
      id: 'match',
      label: '匹配歌曲',
      description: '为尚未匹配的歌曲查找视频',
      icon: 'repeat',
      disabled: matchedCount === totalCount || busy.matchAll,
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
  ]
}

export function dailyHeaderProps(state: DailyViewState): DailyHeaderProps {
  const month = state.dateMonth.replace(/^\/\s*/, '')
  const ariaLabel = state.dateLabel || `${month} 月 ${state.dateDay} 日`
  return {
    date: {
      day: state.dateDay,
      month: state.dateMonth,
      ariaLabel
    },
    title: '今日歌单',
    source: {label: state.currentSource, title: state.currentSource},
    matchCount: state.matchCount,
    matchedCount: state.matchedCount,
    totalCount: state.totalCount,
    playAllButton: {
      label: '播放全部',
      icon: 'play',
      tone: 'primary',
      disabled: state.matchedCount === 0 || state.busy.play,
      busy: state.busy.play,
      action: 'playAll'
    },
    moreMenu: {
      label: '更多推荐操作',
      triggerTitle: '更多推荐操作',
      icon: 'more',
      items: moreMenuItems(state)
    }
  }
}

export type SourceTabsProps = {
  ariaLabel: '推荐源'
  scroll: 'x'
  items: {id: string; label: string; title: string; icon: 'music'; selected: boolean; pressed: boolean}[]
  addButton: ButtonProps
}

export function sourceTabsProps(state: DailyViewState): SourceTabsProps {
  return {
    ariaLabel: '推荐源',
    scroll: 'x',
    items: state.sources.map(source => ({
      id: source.id,
      label: source.label,
      title: source.label,
      icon: 'music',
      selected: source.id === state.selectedSource,
      pressed: source.id === state.selectedSource
    })),
    addButton: {
      label: '添加推荐源',
      icon: 'plus',
      tone: 'secondary',
      disabled: state.busy.addSource,
      busy: state.busy.addSource,
      action: 'addSource'
    }
  }
}

export type NoticeBarProps = {
  visible: boolean
  message: string
  tone: 'quiet' | 'alert'
  role: 'status'
  retryButton?: ButtonProps
  confirmButton?: ButtonProps
  keepButton?: ButtonProps
}

export function noticeBarProps(notice: DailyNoticeView): NoticeBarProps {
  return {
    visible: notice.visible,
    message: notice.message,
    tone: notice.tone,
    role: 'status',
    ...(notice.retryVisible
      ? {
          retryButton: {
            label: notice.retryLabel,
            tone: 'secondary' as const,
            disabled: notice.retryDisabled,
            action: 'retry'
          }
        }
      : {}),
    ...(notice.confirmVisible
      ? {
          confirmButton: {
            label: '清空今日列表',
            tone: 'danger' as const,
            disabled: notice.confirmDisabled,
            action: 'confirmEmpty'
          }
        }
      : {}),
    ...(notice.keepVisible
      ? {
          keepButton: {
            label: '保留',
            tone: 'secondary' as const,
            disabled: notice.keepDisabled,
            action: 'keep'
          }
        }
      : {})
  }
}

export type ConnectStateProps = {
  icon: 'calendar'
  title: '连接网易云音乐'
  description: '在这里查看你的每日推荐。'
  actionButton: ButtonProps
}

export function connectStateProps(state: DailyViewState): ConnectStateProps {
  return {
    icon: 'calendar',
    title: '连接网易云音乐',
    description: '在这里查看你的每日推荐。',
    actionButton: {
      label: '添加推荐源',
      tone: 'primary',
      disabled: state.busy.connect,
      busy: state.busy.connect,
      action: 'connect'
    }
  }
}

export type DailySongRowProps = {
  id: string
  index: number
  current: boolean
  title: string
  titleTooltip: string
  credit: string
  creditTooltip: string
  duration: string
  playButton: ButtonProps & {hoverIcon: 'play'}
  artwork: ArtworkPresentation
  match: MatchBadgeProps
  matchTitle: {text: string; visible: boolean; tooltip: string}
  actionsMenu: MenuProps
  replaceButton: ButtonProps
  doublePress: {action: 'playRow'; payload: string}
  responsive: {hideMatchOnCompact: boolean; hideDurationOnCompact: boolean}
}

export type TrackSectionProps = {
  ariaLabel: '今日推荐歌曲'
  eyebrow: "TODAY'S PICKS"
  title: '今日歌曲'
  count: string
  trackNotice: {visible: boolean; text: string}
  rows: DailySongRowProps[]
  empty: {visible: boolean; text: string}
}

function rowMatchRow(row: DailyRowView): {matched: boolean; pending: boolean; videoTitle: string} {
  return {
    matched: row.matchLabel === '已匹配',
    pending: row.matchLabel === '待匹配',
    videoTitle: row.videoTitle
  }
}

export function dailySongRowProps(row: DailyRowView, index: number, current = false): DailySongRowProps {
  const badge = matchBadge(rowMatchRow(row))
  return {
    id: row.id,
    index,
    current,
    title: row.title,
    titleTooltip: row.title,
    credit: row.credit,
    creditTooltip: row.credit,
    duration: row.duration,
    playButton: {
      label: String(index + 1),
      accessibilityLabel: `播放 ${row.title}`,
      icon: 'play',
      hoverIcon: 'play',
      disabled: row.playDisabled,
      action: 'playRow',
      payload: row.id
    },
    artwork: presentTrackArtwork(row.hasArtwork ? row.artwork : undefined, false, row.title),
    match: badge,
    matchTitle: {
      text: row.videoTitle,
      visible: row.hasVideoTitle,
      tooltip: row.videoTitle
    },
    actionsMenu: {
      label: `${row.title} 的歌曲操作`,
      triggerTitle: '歌曲操作',
      icon: 'more',
      items: [
        {
          id: 'queue',
          label: '加入队列',
          icon: 'list',
          disabled: row.queueDisabled,
          action: 'rowQueue',
          payload: row.id
        },
        {
          id: 'match',
          label: '匹配歌曲',
          icon: 'repeat',
          disabled: row.matchDisabled,
          action: 'rowMatch',
          payload: row.id
        }
      ]
    },
    replaceButton: {
      accessibilityLabel: `为 ${row.title} 更换 B 站视频`,
      title: '更换 B 站视频',
      icon: 'repeat',
      tone: 'secondary',
      disabled: false,
      action: 'openReplacement',
      payload: row.id
    },
    doublePress: {action: 'playRow', payload: row.id},
    responsive: {hideMatchOnCompact: true, hideDurationOnCompact: true}
  }
}

export function trackSectionProps(state: DailyViewState, currentSongId?: string): TrackSectionProps {
  return {
    ariaLabel: '今日推荐歌曲',
    eyebrow: "TODAY'S PICKS",
    title: '今日歌曲',
    count: state.songCount,
    trackNotice: {visible: state.showTrackNotice, text: state.trackNotice || TRACK_NOTICE},
    rows: state.rows.map((row, index) => dailySongRowProps(row, index, row.id === currentSongId)),
    empty: {visible: state.showNoSongs, text: NO_SONGS_TEXT}
  }
}

export type SourceSettingsDialogProps = {
  open: boolean
  title: '推荐源设置'
  closeButton: ButtonProps
  form: {
    label: '显示名称'
    labelPosition: 'above'
    maxLength: number
    value: string
    resetKey: number
    autoFocus: boolean
    autoComplete: 'off'
    saveButton: ButtonProps
  }
  note: string
  actions: [ButtonProps, ButtonProps]
  confirm: {
    visible: boolean
    note: string
    cancelButton: ButtonProps
    applyButton: ButtonProps
  }
  status: {visible: boolean; text: string; role: 'status'}
}

export function sourceSettingsDialogProps(settings: DailySettingsView): SourceSettingsDialogProps {
  const saving = settings.status === REPLACEMENT_SAVING
  return {
    open: settings.open,
    title: '推荐源设置',
    closeButton: {
      label: '关闭',
      accessibilityLabel: '关闭',
      icon: 'close',
      disabled: false,
      action: 'settingsClose'
    },
    form: {
      label: '显示名称',
      labelPosition: 'above',
      maxLength: SOURCE_LABEL_MAX,
      value: settings.label,
      resetKey: settings.inputKey,
      autoFocus: true,
      autoComplete: 'off',
      saveButton: {
        label: '保存',
        tone: 'primary',
        disabled: settings.saveDisabled,
        busy: saving,
        action: 'settingsSave',
        payload: settings.label
      }
    },
    note: SETTINGS_NOTE,
    actions: [
      {
        label: '清除推荐缓存',
        tone: 'secondary',
        disabled: settings.clearDisabled,
        action: 'settingsClear'
      },
      {
        label: '移除此推荐账号',
        tone: 'danger',
        disabled: settings.removeDisabled,
        action: 'settingsRemove'
      }
    ],
    confirm: {
      visible: settings.confirmVisible,
      note: settings.confirmNote,
      cancelButton: {
        label: '取消',
        tone: 'secondary',
        disabled: settings.cancelConfirmDisabled,
        action: 'settingsConfirmCancel'
      },
      applyButton: {
        label: '确认',
        tone: 'danger',
        disabled: settings.applyDisabled,
        action: 'settingsConfirmApply'
      }
    },
    status: {visible: Boolean(settings.status), text: settings.status, role: 'status'}
  }
}

export type ReplacementPartProps = {
  index: number
  title: string
  duration: {text: string; visible: boolean}
  previewButton: ButtonProps
  selectButton: ButtonProps & {selected: boolean}
}

export type ReplacementResultProps = {
  index: number
  title: string
  titleTooltip: string
  uploader: {text: string; visible: boolean}
  facts: {text: string; visible: boolean}
  thumbnail: ArtworkPresentation
  previewButton: ButtonProps
  selectButton: ButtonProps
  partsOpen: boolean
  partsLabel: '选择分 P'
  parts: ReplacementPartProps[]
}

export type ReplacementDialogProps = {
  open: boolean
  title: '更换 B 站视频'
  closeButton: ButtonProps
  origin: {
    artwork: ArtworkPresentation
    title: string
    titleTooltip: string
    artist: string
    currentVideo: {text: string; visible: boolean; tooltip: string}
  }
  search: {
    input: {
      accessibilityLabel: '搜索替换视频'
      placeholder: string
      value: string
      resetKey: number
      maxLength: number
      autoFocus: boolean
      autoComplete: 'off'
      disabled: boolean
    }
    clearButton: ButtonProps & {visible: boolean}
    submitButton: ButtonProps
  }
  error: {visible: boolean; text: string; role: 'alert'}
  results: {
    ariaLabel: '视频搜索结果'
    items: ReplacementResultProps[]
    status: {visible: boolean; text: string; role: 'status'}
    moreButton: ButtonProps & {visible: boolean}
  }
  footer: {
    saving: {visible: boolean; text: string; role: 'status'}
    cancelButton: ButtonProps
  }
}

function replacementPartProps(part: DailyReplacementPartView): ReplacementPartProps {
  return {
    index: part.index,
    title: part.title,
    duration: {text: part.duration, visible: part.hasDuration},
    previewButton: {
      accessibilityLabel: `试听 ${part.title}`,
      icon: 'play',
      tone: 'secondary',
      disabled: part.previewDisabled,
      action: 'replacementPartPreview',
      payload: part.index
    },
    selectButton: {
      label: part.selectLabel,
      accessibilityLabel: part.selected ? `当前分 P ${part.title}` : `使用 ${part.title}`,
      icon: 'check',
      tone: part.selected ? 'secondary' : 'primary',
      disabled: part.selectDisabled,
      selected: part.selected,
      action: 'replacementPartSelect',
      payload: part.index
    }
  }
}

function replacementResultProps(
  result: DailyReplacementResultView,
  providerArtwork?: ProviderArtworkReference
): ReplacementResultProps {
  const reference: ProviderArtworkReference | undefined =
    providerArtwork ?? (result.hasArtwork ? {status: 'issued', reference: result.artwork} : undefined)
  return {
    index: result.index,
    title: result.title,
    titleTooltip: result.title,
    uploader: {text: result.uploader, visible: result.hasUploader},
    facts: {text: result.facts, visible: result.hasFacts},
    thumbnail: presentReplacementThumbnail(reference, result.title),
    previewButton: {
      accessibilityLabel: `试听 ${result.title}`,
      icon: 'play',
      tone: 'secondary',
      disabled: result.previewDisabled,
      action: 'replacementResultPreview',
      payload: result.index
    },
    selectButton: {
      label: '选择',
      accessibilityLabel: `选择视频 ${result.title}`,
      icon: 'check',
      tone: 'primary',
      disabled: result.selectDisabled,
      action: 'replacementResultSelect',
      payload: result.index
    },
    partsOpen: result.partsOpen,
    partsLabel: '选择分 P',
    parts: result.parts.map(replacementPartProps)
  }
}

export function replacementDialogProps(
  replacement: DailyReplacementView,
  options: {providerArtwork?: Readonly<Record<number, ProviderArtworkReference>>} = {}
): ReplacementDialogProps {
  return {
    open: replacement.open,
    title: '更换 B 站视频',
    closeButton: {
      label: '关闭',
      accessibilityLabel: '关闭',
      icon: 'close',
      disabled: replacement.closeDisabled,
      action: 'replacementClose'
    },
    origin: {
      artwork: presentOriginArtwork(replacement.hasArtwork ? replacement.artwork : undefined, false, replacement.title),
      title: replacement.title,
      titleTooltip: replacement.title,
      artist: replacement.artist,
      currentVideo: {
        text: replacement.currentVideo,
        visible: replacement.hasCurrentVideo,
        tooltip: replacement.currentVideo.replace(/^当前视频：/, '')
      }
    },
    search: {
      input: {
        accessibilityLabel: '搜索替换视频',
        placeholder: REPLACEMENT_PLACEHOLDER,
        value: replacement.query,
        resetKey: replacement.queryKey,
        maxLength: REPLACEMENT_QUERY_MAX,
        autoFocus: true,
        autoComplete: 'off',
        disabled: replacement.queryDisabled
      },
      clearButton: {
        visible: replacement.clearVisible,
        label: '清空搜索',
        accessibilityLabel: '清空搜索',
        icon: 'close',
        tone: 'secondary',
        disabled: replacement.clearDisabled,
        action: 'replacementClear'
      },
      submitButton: {
        label: '搜索',
        tone: 'primary',
        disabled: replacement.searchDisabled,
        action: 'replacementSearch',
        payload: replacement.query
      }
    },
    error: {visible: Boolean(replacement.error), text: replacement.error, role: 'alert'},
    results: {
      ariaLabel: '视频搜索结果',
      items: replacement.results.map(result => replacementResultProps(result, options.providerArtwork?.[result.index])),
      status: {visible: Boolean(replacement.status), text: replacement.status, role: 'status'},
      moreButton: {
        visible: replacement.moreVisible,
        label: '更多结果',
        icon: 'down',
        tone: 'secondary',
        disabled: replacement.moreDisabled,
        action: 'replacementMore'
      }
    },
    footer: {
      saving: {visible: replacement.savingVisible, text: REPLACEMENT_SAVING, role: 'status'},
      cancelButton: {
        label: '取消',
        tone: 'secondary',
        disabled: replacement.cancelDisabled,
        action: 'replacementClose'
      }
    }
  }
}

export type DiagnosticPanelProps = {
  open: boolean
  title: typeof DIAGNOSTIC_TITLE
  accountText: string
  songsText: string
  note: string
  closeButton: ButtonProps
}

const ACCOUNT_STATUS_TEXT = {
  active: '生效',
  inactive: '未生效',
  unknown: '未知'
} as const

export function diagnosticPanelProps(diagnostic: DailyDiagnosticView): DiagnosticPanelProps {
  return {
    open: diagnostic.open,
    title: DIAGNOSTIC_TITLE,
    accountText: `账号会员状态：${ACCOUNT_STATUS_TEXT[diagnostic.accountStatus]}`,
    songsText:
      diagnostic.songTotal !== null && diagnostic.songMarked !== null
        ? `本次 ${diagnostic.songTotal} 首中带会员标记 ${diagnostic.songMarked} 首`
        : DIAGNOSTIC_SONGS_UNAVAILABLE,
    note: DIAGNOSTIC_NOTE,
    closeButton: {
      label: '关闭',
      accessibilityLabel: '关闭推荐诊断',
      icon: 'close',
      disabled: false,
      action: 'diagnosticClose'
    }
  }
}

export type DailyPageProps = {
  header?: DailyHeaderProps
  sources?: SourceTabsProps
  notice: NoticeBarProps
  connect?: ConnectStateProps
  tracks?: TrackSectionProps
  settings: SourceSettingsDialogProps
  replacement: ReplacementDialogProps
  diagnostic: DiagnosticPanelProps
}

export function dailyPageProps(state: DailyViewState, currentSongId?: string): DailyPageProps {
  return {
    ...(state.showHero ? {header: dailyHeaderProps(state)} : {}),
    ...(state.showSources ? {sources: sourceTabsProps(state)} : {}),
    notice: noticeBarProps(state.notice),
    ...(state.showConnect ? {connect: connectStateProps(state)} : {}),
    ...(state.showTracks ? {tracks: trackSectionProps(state, currentSongId)} : {}),
    settings: sourceSettingsDialogProps(state.settings),
    replacement: replacementDialogProps(state.replacement),
    diagnostic: diagnosticPanelProps(state.diagnostic)
  }
}

export type {DailyTone}
