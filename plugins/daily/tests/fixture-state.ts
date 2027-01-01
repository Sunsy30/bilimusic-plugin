import {
  TRACK_NOTICE,
  type DailyBusyView,
  type DailyDiagnosticView,
  type DailyNoticeView,
  type DailyReplacementPartView,
  type DailyReplacementResultView,
  type DailyReplacementView,
  type DailyRowView,
  type DailySettingsView,
  type DailySourceView,
  type DailyViewState
} from '../src/viewState.ts'
import {matchSummary} from '../src/business/match.ts'

export type FixtureTrackMatch = {status: 'matched' | 'pending' | 'not-found'; videoTitle?: string; videoId?: string}

export type FixtureTrack = {
  id: string
  index: number
  title: string
  artists: string[]
  album: string
  durationMs: number
  duration: string
  credit: string
  match: FixtureTrackMatch
  artworkRef: string | null
}

export type FixtureSource = {id: string; label: string; selected: boolean}

export type FixturePart = {
  index: number
  title: string
  durationMs: number
  duration: string
  selected: boolean
}

export type FixtureResult = {
  id: string
  title: string
  uploader: string
  playCount: number
  facts: string
  durationMs: number
  duration: string
  artworkRef: string | null
  parts: FixturePart[]
}

export type FixtureReplacement = {
  targetTrackId: string
  origin: {
    title: string
    artists: string[]
    durationMs: number
    artistLine: string
    currentVideo: string
    hasCurrentVideo: boolean
    artworkRef: string | null
  }
  query: string
  results: FixtureResult[]
}

export type FixtureFile = {
  schema: number
  clock: {now: string; timezone: string; dateDay: string; dateMonth: string; dateLabel: string}
  viewportMatrix: Record<string, {width: number; height: number; label: string}>
  themeMatrix: string[]
  seed: {sources: FixtureSource[]; tracks: FixtureTrack[]; replacement: FixtureReplacement}
  scenarios: FixtureScenario[]
}

export type ReplacementPatch = {
  open?: boolean
  results?: string[]
  partsOpenFor?: string
  query?: string
  queryDisabled?: boolean
  clearVisible?: boolean
  clearDisabled?: boolean
  searchDisabled?: boolean
  moreVisible?: boolean
  moreDisabled?: boolean
  closeDisabled?: boolean
  cancelDisabled?: boolean
  savingVisible?: boolean
  status?: string
  error?: string
}

export type FixtureStatePatch = {
  connection?: string
  showHero?: boolean
  showSources?: boolean
  showTracks?: boolean
  showNoSongs?: boolean
  showConnect?: boolean
  showTrackNotice?: boolean
  selectedSource?: string
  matchedCount?: number
  totalCount?: number
  busy?: Partial<DailyBusyView>
  notice?: Partial<DailyNoticeView>
  settings?: Partial<DailySettingsView>
  replacement?: ReplacementPatch
  syntheticTrackCount?: number
  artworkStates?: Record<string, string>
  artworkProvider?: Record<string, string>
  matchProgress?: Record<string, unknown>
}

export type FixtureSubstate = {
  name: string
  replacement?: ReplacementPatch
  settings?: Partial<DailySettingsView>
}

export type FixtureScenario = {
  id: string
  group: string
  phase: number
  seedTracks: string[]
  state?: FixtureStatePatch
  substates?: FixtureSubstate[]
  actions?: string[]
  expected?: string
  viewport: string[]
  themes: string[]
  covers: string
}

const defaultBusy: DailyBusyView = {
  connect: false,
  addSource: false,
  play: false,
  playlist: false,
  queue: false,
  refresh: false,
  matchAll: false,
  retry: false,
  confirm: false
}

const defaultNotice: DailyNoticeView = {
  visible: false,
  message: '',
  tone: 'quiet',
  retryVisible: false,
  retryLabel: '',
  retryDisabled: false,
  confirmVisible: false,
  confirmDisabled: false,
  keepVisible: false,
  keepDisabled: false
}

const defaultDiagnostic: DailyDiagnosticView = {
  open: false,
  accountStatus: 'unknown',
  songTotal: null,
  songMarked: null
}

const defaultSettings: DailySettingsView = {
  open: false,
  label: '',
  inputKey: 1,
  status: '',
  confirmVisible: false,
  confirmNote: '',
  saveDisabled: false,
  clearDisabled: false,
  removeDisabled: false,
  cancelConfirmDisabled: false,
  applyDisabled: false
}

export function fixtureTrackRow(track: FixtureTrack): DailyRowView {
  const matched = track.match.status === 'matched'
  const pending = track.match.status === 'pending'
  const videoTitle = track.match.videoTitle ?? ''
  let matchLabel: DailyRowView['matchLabel'] = '未找到'
  let matchTone: DailyRowView['matchTone'] = 'danger'
  if (matched) {
    matchLabel = '已匹配'
    matchTone = 'accent'
  } else if (pending) {
    matchLabel = '待匹配'
    matchTone = 'secondary'
  }
  return {
    id: track.id,
    title: track.title,
    credit: track.credit,
    duration: track.duration,
    matchLabel,
    matchTone,
    videoTitle,
    hasVideoTitle: matched && Boolean(videoTitle),
    artwork: track.artworkRef ?? '',
    hasArtwork: Boolean(track.artworkRef),
    playDisabled: false,
    queueDisabled: false,
    matchDisabled: false
  }
}

function fixturePart(part: FixturePart): DailyReplacementPartView {
  return {
    index: part.index,
    title: part.title,
    duration: part.duration,
    hasDuration: part.durationMs > 0,
    selectLabel: part.selected ? '已选' : '使用',
    selected: part.selected,
    previewDisabled: false,
    selectDisabled: part.selected
  }
}

function fixtureResultRow(result: FixtureResult, index: number, partsOpen: boolean): DailyReplacementResultView {
  return {
    index,
    title: result.title,
    uploader: result.uploader,
    hasUploader: Boolean(result.uploader),
    facts: result.facts,
    hasFacts: Boolean(result.facts),
    artwork: result.artworkRef ?? '',
    hasArtwork: Boolean(result.artworkRef),
    previewDisabled: false,
    selectDisabled: false,
    partsOpen,
    parts: result.parts.map(fixturePart)
  }
}

export function buildFixtureState(
  fixture: FixtureFile,
  scenario: FixtureScenario,
  extraPatch: {replacement?: ReplacementPatch; settings?: Partial<DailySettingsView>} = {}
): DailyViewState {
  const patch: FixtureStatePatch = scenario.state ?? {}
  const replacementPatch = extraPatch.replacement ?? patch.replacement ?? {}
  const settingsPatch = {...patch.settings, ...extraPatch.settings}
  const tracks = scenario.seedTracks
    .map(id => fixture.seed.tracks.find(track => track.id === id))
    .filter((track): track is FixtureTrack => Boolean(track))
  const rows = tracks.map(fixtureTrackRow)
  const summary = matchSummary(
    new Map(
      rows.map(row => [
        row.id,
        {matched: row.matchLabel === '已匹配', videoTitle: row.videoTitle, pending: row.matchLabel === '待匹配'}
      ])
    )
  )
  const matchedCount = patch.matchedCount ?? summary.matched
  const totalCount = patch.totalCount ?? summary.total
  const selectedSource =
    patch.selectedSource ??
    fixture.seed.sources.find(source => source.selected)?.id ??
    fixture.seed.sources[0]?.id ??
    ''
  const sources: DailySourceView[] = fixture.seed.sources.map(source => ({id: source.id, label: source.label}))
  const currentSource = sources.find(source => source.id === selectedSource)?.label ?? ''
  const showTracks = patch.showTracks ?? false
  const seedReplacement = fixture.seed.replacement
  const requestedResults = replacementPatch.results ?? []
  const results = requestedResults
    .map(id => {
      const position = seedReplacement.results.findIndex(result => result.id === id)
      const result = seedReplacement.results[position]
      if (!result) return undefined
      return fixtureResultRow(result, position + 1, replacementPatch.partsOpenFor === id)
    })
    .filter((result): result is DailyReplacementResultView => Boolean(result))
  const replacement: DailyReplacementView = {
    open: replacementPatch.open ?? false,
    title: seedReplacement.origin.title,
    artist: seedReplacement.origin.artistLine,
    currentVideo: seedReplacement.origin.currentVideo,
    hasCurrentVideo: seedReplacement.origin.hasCurrentVideo,
    artwork: seedReplacement.origin.artworkRef ?? '',
    hasArtwork: Boolean(seedReplacement.origin.artworkRef),
    query: replacementPatch.query ?? seedReplacement.query,
    queryKey: 1,
    queryDisabled: replacementPatch.queryDisabled ?? false,
    clearVisible: replacementPatch.clearVisible ?? false,
    clearDisabled: replacementPatch.clearDisabled ?? false,
    searchDisabled: replacementPatch.searchDisabled ?? false,
    moreVisible: replacementPatch.moreVisible ?? false,
    moreDisabled: replacementPatch.moreDisabled ?? false,
    closeDisabled: replacementPatch.closeDisabled ?? false,
    cancelDisabled: replacementPatch.cancelDisabled ?? false,
    savingVisible: replacementPatch.savingVisible ?? false,
    status: replacementPatch.status ?? '',
    error: replacementPatch.error ?? '',
    results
  }
  const monthDigits = fixture.clock.dateMonth.replace(/\D/g, '')
  const partialNotice = matchedCount > 0 && matchedCount < totalCount
  return {
    revision: 1,
    connection: patch.connection ?? 'fixture-account-101',
    showHero: patch.showHero ?? false,
    showSources: patch.showSources ?? false,
    showConnect: patch.showConnect ?? patch.connection === 'empty',
    showTracks,
    showNoSongs: patch.showNoSongs ?? false,
    showTrackNotice: patch.showTrackNotice ?? (showTracks && partialNotice),
    trackNotice: partialNotice ? TRACK_NOTICE : '',
    sources,
    selectedSource,
    currentSource,
    dateDay: fixture.clock.dateDay,
    dateMonth: `/ ${monthDigits}`,
    dateLabel: fixture.clock.dateLabel,
    matchedCount,
    totalCount,
    matchCount: totalCount ? `${matchedCount} / ${totalCount} 首已匹配` : '',
    songCount: totalCount ? `${totalCount} 首` : '',
    rows,
    notice: {...defaultNotice, ...patch.notice},
    busy: {...defaultBusy, ...patch.busy},
    settings: {...defaultSettings, ...settingsPatch},
    replacement,
    diagnostic: {...defaultDiagnostic}
  }
}
