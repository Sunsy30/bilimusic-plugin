export type DailyTone = 'primary' | 'secondary' | 'accent' | 'danger'

export type DailyRowView = {
  id: string
  title: string
  credit: string
  duration: string
  matchLabel: string
  matchTone: DailyTone
  videoTitle: string
  hasVideoTitle: boolean
  artwork: string
  hasArtwork: boolean
  playDisabled: boolean
  queueDisabled: boolean
  matchDisabled: boolean
}

export type DailySourceView = {id: string; label: string}

export type DailyNoticeView = {
  visible: boolean
  message: string
  tone: 'quiet' | 'alert'
  retryVisible: boolean
  retryLabel: string
  retryDisabled: boolean
  confirmVisible: boolean
  confirmDisabled: boolean
  keepVisible: boolean
  keepDisabled: boolean
}

export type DailyBusyView = {
  connect: boolean
  addSource: boolean
  play: boolean
  playlist: boolean
  queue: boolean
  refresh: boolean
  matchAll: boolean
  retry: boolean
  confirm: boolean
}

export type DailyAccountStatus = 'active' | 'inactive' | 'unknown'

export type DailyDiagnosticView = {
  open: boolean
  accountStatus: DailyAccountStatus
  songTotal: number | null
  songMarked: number | null
}

export type DailySettingsView = {
  open: boolean
  label: string
  inputKey: number
  status: string
  confirmVisible: boolean
  confirmNote: string
  saveDisabled: boolean
  clearDisabled: boolean
  removeDisabled: boolean
  cancelConfirmDisabled: boolean
  applyDisabled: boolean
}

export type DailyReplacementPartView = {
  index: number
  title: string
  duration: string
  hasDuration: boolean
  selectLabel: string
  selected: boolean
  previewDisabled: boolean
  selectDisabled: boolean
}

export type DailyReplacementResultView = {
  index: number
  title: string
  uploader: string
  hasUploader: boolean
  facts: string
  hasFacts: boolean
  artwork: string
  hasArtwork: boolean
  previewDisabled: boolean
  selectDisabled: boolean
  partsOpen: boolean
  parts: DailyReplacementPartView[]
}

export type DailyReplacementView = {
  open: boolean
  title: string
  artist: string
  currentVideo: string
  hasCurrentVideo: boolean
  artwork: string
  hasArtwork: boolean
  query: string
  queryKey: number
  queryDisabled: boolean
  clearVisible: boolean
  clearDisabled: boolean
  searchDisabled: boolean
  moreVisible: boolean
  moreDisabled: boolean
  closeDisabled: boolean
  cancelDisabled: boolean
  savingVisible: boolean
  status: string
  error: string
  results: DailyReplacementResultView[]
}

export type DailyViewState = {
  revision: number
  connection: string
  showHero: boolean
  showSources: boolean
  showConnect: boolean
  showTracks: boolean
  showNoSongs: boolean
  showTrackNotice: boolean
  trackNotice: string
  sources: DailySourceView[]
  selectedSource: string
  currentSource: string
  dateDay: string
  dateMonth: string
  dateLabel: string
  matchedCount: number
  totalCount: number
  matchCount: string
  songCount: string
  rows: DailyRowView[]
  notice: DailyNoticeView
  busy: DailyBusyView
  settings: DailySettingsView
  replacement: DailyReplacementView
  diagnostic: DailyDiagnosticView
}

export const NOTICE_LOADING_SOURCES = '正在读取推荐源…'
export const NOTICE_LOADING_DAILY = '正在读取每日推荐…'
export const TRACK_NOTICE = '播放全部时会跳过尚未匹配的歌曲。'
export const NO_SONGS_TEXT = '今天还没有推荐歌曲。'
export const SETTINGS_NOTE = '移除账号会清除它在每日推荐中的缓存和匹配记录。'
export const SETTINGS_CLEAR_NOTE = '清除后，该账号的推荐歌单缓存和匹配记录将重新加载。'
export const SETTINGS_REMOVE_NOTE = '确定移除该账号的推荐记录？重新登录后可以再次使用。'
export const DIAGNOSTIC_TITLE = '推荐诊断'
export const DIAGNOSTIC_SONGS_UNAVAILABLE = '每日推荐诊断数据不可用'
export const DIAGNOSTIC_NOTE = '仅显示只读汇总，不保存原始诊断数据。'
export const REPLACEMENT_PLACEHOLDER = '搜索视频，或粘贴 BV / 链接'
export const REPLACEMENT_SAVING = '正在保存…'
export const REPLACEMENT_EMPTY_STATUS = '没有找到视频，试试其他关键词。'
export const REPLACEMENT_NO_PARTS = '这个视频暂时没有可用的分 P。'

export function formatDuration(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '--:--'
  const seconds = Math.floor(value / 1000)
  const minutes = Math.floor(seconds / 60)
  const remain = String(seconds % 60).padStart(2, '0')
  return minutes < 60
    ? `${minutes}:${remain}`
    : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${remain}`
}

export function formatPlayCount(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return ''
  let unit = ''
  let size = 1
  if (value >= 100_000_000) {
    unit = '亿'
    size = 100_000_000
  } else if (value >= 10_000) {
    unit = '万'
    size = 10_000
  }
  return `${(value / size).toFixed(size === 1 ? 0 : 1).replace(/\.0$/, '')}${unit} 次播放`
}

export function songCredit(artists: string[] | undefined, album: string | undefined): string {
  return [artists?.join(' / ') || '歌手未知', album].filter(Boolean).join(' · ')
}

export function replacementArtistLine(artists: string[] | undefined, durationMs: number | undefined): string {
  return [
    artists?.join(' / ') || '歌手未知',
    typeof durationMs === 'number' && durationMs > 0 && formatDuration(durationMs)
  ]
    .filter(Boolean)
    .join(' · ')
}
