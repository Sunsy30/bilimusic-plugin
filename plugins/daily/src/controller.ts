import {PluginError} from '@bilimusic/plugin-sdk'
import type {EnrichTrack, Handle, Json, LibraryAction, Sdk, Track} from '@bilimusic/plugin-sdk'
import {
  coverThumbnailUrl,
  identity,
  mergeBindings,
  parseSongs,
  recommendationDay,
  recommendationDays,
  type Song,
  type SongBinding,
  type StoredBindingMap,
  type StoredSnapshot
} from './daily.ts'
import {dailyDirectory} from './directory.ts'
import type {DailyActions} from './business/actions.ts'
import {dedupeSearchItems} from './business/dedupe.ts'
import {applyMatchOutcome, createMatchRows, matchBadge, matchSummary} from './business/match.ts'
import {replacementResultFacts} from './business/replacement.ts'
import {accountEntitlementStatus, dailySongsDiagnosticSummary} from './business/vipDiagnostic.ts'
import {
  MATCH_ALL_PAUSE_MS,
  MATCH_BUDGET_MS,
  MATCH_CONCURRENCY,
  matchRetryAt,
  refreshCooldownUntil
} from './business/retry.ts'
import {
  NOTICE_LOADING_SOURCES,
  REPLACEMENT_EMPTY_STATUS,
  REPLACEMENT_NO_PARTS,
  SETTINGS_CLEAR_NOTE,
  SETTINGS_REMOVE_NOTE,
  TRACK_NOTICE,
  formatDuration,
  replacementArtistLine,
  songCredit,
  type DailyDiagnosticView,
  type DailyRowView,
  type DailyViewState
} from './viewState.ts'

const VIEW = 'daily'
const MAX_BINDINGS = 500
const MAX_PLAYLIST_ENRICHMENTS = 199
const EVIDENCE_WAIT = 1_500
const HISTORY = 'daily-history-v1'
const PREFERENCE = 'source-selection-v1'
const ARTWORK_CONCURRENCY = 3
const DUPLICATE_WINDOW_MS = 250

type StoredRow = {key: string; value: Json; revision: string}
type SourceChange = {label?: string; selectedAt?: number; removed?: boolean}
type StoragePartition = {partition: {connection: Handle}}
type ConnectionChoice = {ref: Handle; label: string; state: string; preferred?: boolean}
type LegacyResponse = {data: Json; retryAtMs?: number}
type LoadResult = {items: Song[]; day: string; status: string}

type RowState = {matched: boolean; videoTitle: string; pending: boolean}

type ReplacementItem = {
  candidate: string
  title: string
  uploader?: string
  durationMs?: number
  playCount?: number
  artwork?: string
}

type ReplacementPart = {ref: string; title: string; durationMs?: number; selected: boolean}

type ReplacementSearch = {
  songId: string
  revision: number
  operation: number
  draftQuery: string
  searchQuery: string
  abort: AbortController
  candidates: Set<string>
  choices: Map<string, Track>
  next?: string
  cursor?: string
  results: ReplacementItem[]
  expanded?: number
  parts?: {index: number; items: ReplacementPart[]}
  busy: boolean
  saving: boolean
  status: string
  error: string
  queryKey: number
}

type NoticeState = {
  message: string
  tone: 'quiet' | 'alert'
  retryVisible: boolean
  confirmVisible: boolean
  keepVisible: boolean
}

type SettingsState = {
  open: boolean
  label: string
  inputKey: number
  status: string
  confirmVisible: boolean
  confirmNote: string
  confirmAction?: 'clear' | 'remove'
}

type DiagnosticState = DailyDiagnosticView

type WindowContext = {
  handle: Handle
  closed: boolean
  abort: AbortController
  tracks: Map<string, Track>
  attempted: Set<string>
  retryMatchAt: number
  connection: string
  loadedConnection?: string
  initialized: boolean
  sources: ConnectionChoice[]
  songs?: Song[]
  snapshotDay?: string
  displaySongs: Song[]
  rowState: Map<string, RowState>
  tracksVisible: boolean
  revision: number
  notice: NoticeState
  retryLabel: string
  dateDay: string
  dateMonth: string
  dateLabel: string
  settingsKey: number
  settings: SettingsState
  replacementKey: number
  replacementOperation: number
  replacement?: ReplacementSearch
  diagnostic: DiagnosticState
  diagnosticOperation: number
  artworks: Map<string, string>
  artworkLoading: Set<string>
  lastAction?: {key: string; at: number}
}

export type {DailyActions}

function emptySettings(): SettingsState {
  return {open: false, label: '', inputKey: 0, status: '', confirmVisible: false, confirmNote: ''}
}

function emptyNotice(): NoticeState {
  return {message: '', tone: 'quiet', retryVisible: false, confirmVisible: false, keepVisible: false}
}

function emptyDiagnostic(): DiagnosticState {
  return {open: false, accountStatus: 'unknown', songTotal: null, songMarked: null}
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function sourceCommitValues(rows: StoredRow[], change: SourceChange, clear: boolean) {
  const old = rows.find(item => item.key === PREFERENCE)
  const oldValue = old?.value
  if (asRecord(oldValue).removed && change.removed !== false)
    throw new PluginError('stale_context', '推荐账号已移除，请重新登录。')
  const expected: Record<string, string | null> = Object.fromEntries(rows.map(item => [item.key, item.revision]))
  expected[PREFERENCE] = old?.revision ?? null
  if (clear) for (const key of ['daily', 'manual-and-recent', HISTORY]) expected[key] ??= null
  const previous = asRecord(oldValue) as Record<string, Json>
  return {
    expected,
    set: {
      [PREFERENCE]: {...previous, ...change},
      ...(clear ? {[HISTORY]: []} : {})
    },
    ...(clear ? {delete: ['daily', 'manual-and-recent']} : {})
  }
}

function snapshotSongBinding(
  song: Song,
  binding: Record<string, SongBinding>,
  saved: StoredBindingMap,
  at: number
): SongBinding | undefined {
  if (!song.bvid || saved[song.id]) return undefined
  const mode = song.matchMode ?? 'automatic'
  if (mode !== 'manual' && binding[song.id]?.matchMode === 'manual') return undefined
  return {
    bvid: song.bvid,
    cid: song.cid ?? null,
    matchMode: typeof mode === 'string' ? mode : 'automatic',
    at
  }
}

function mergeSnapshotBindings(
  snapshots: Record<string, unknown>[],
  saved: StoredBindingMap
): Record<string, SongBinding> {
  const binding = Object.assign(Object.create(null) as Record<string, SongBinding>, saved)
  for (const snapshot of snapshots) {
    const at = typeof snapshot.fetchedAt === 'number' ? snapshot.fetchedAt : Date.parse(String(snapshot.day))
    for (const rawSong of snapshot.songs as unknown[]) {
      const song = rawSong as Song
      const value = snapshotSongBinding(song, binding, saved, at)
      if (value) binding[song.id] = value
    }
  }
  return binding
}

function archiveHistory(
  history: StoredRow | undefined,
  base: StoredRow | undefined,
  preserveDays: Set<string>
): Map<string, Json> {
  const archive = new Map<string, Json>()
  if (history && Array.isArray(history.value)) {
    for (const item of history.value) {
      const entry = asRecord(item)
      if (typeof entry.day === 'string' && preserveDays.has(entry.day)) archive.set(entry.day, item as Json)
    }
  }
  const baseDay = asRecord(base?.value).day
  if (base && typeof baseDay === 'string' && preserveDays.has(baseDay)) archive.set(baseDay, base.value)
  return archive
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  const code = (error as {code?: unknown}).code
  return typeof code === 'string' ? code : undefined
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as {message?: unknown}).message
    return typeof message === 'string' ? message : ''
  }
  return ''
}

function errorText(error: unknown): string {
  if (errorCode(error) === 'rate_limited') return '请求较多，请稍后重试。'
  return errorMessage(error) || '操作失败，请重试。'
}

function retryAfterMs(error: unknown): number {
  if (typeof error !== 'object' || error === null || !('retryAtMs' in error)) return 0
  return Number((error as {retryAtMs?: unknown}).retryAtMs) || 0
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function imageMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | undefined {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  )
    return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return 'image/webp'
  return undefined
}

function emptyBusy(): DailyViewState['busy'] {
  return {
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
}

/** Builds the backend controller for one activation of the daily plugin. */
export function createDailyController(sdk: Sdk) {
  const connections = new Map<Handle, {ref: Handle; label: string; state: string}>()
  const windows = new Map<Handle, WindowContext>()
  const refreshing = new Map<string, Promise<Song[]>>()
  const verifiedDaily = new Set<string>()
  const restoredEvidence = new Map<string, Promise<LegacyResponse | null>>()
  const evidenceRetryAt = new Map<string, number>()
  let nextRefreshAt = 0
  let preferenceTime = 0
  let persistTail: Promise<unknown> = Promise.resolve()

  const directory = dailyDirectory(sdk)

  function jsonState(ctx: WindowContext): Json {
    return renderState(ctx) as unknown as Json
  }

  function createContext(handle: Handle): WindowContext {
    return {
      handle,
      closed: false,
      abort: new AbortController(),
      tracks: new Map(),
      attempted: new Set(),
      retryMatchAt: 0,
      connection: '',
      initialized: false,
      sources: [],
      displaySongs: [],
      rowState: new Map(),
      tracksVisible: false,
      revision: 0,
      notice: emptyNotice(),
      retryLabel: '重试',
      dateDay: '--',
      dateMonth: '/ --',
      dateLabel: '',
      settingsKey: 0,
      settings: emptySettings(),
      replacementKey: 0,
      replacementOperation: 0,
      diagnostic: emptyDiagnostic(),
      diagnosticOperation: 0,
      artworks: new Map(),
      artworkLoading: new Set()
    }
  }

  function stateFor(handle: Handle): WindowContext {
    let ctx = windows.get(handle)
    if (!ctx) {
      ctx = createContext(handle)
      windows.set(handle, ctx)
    }
    return ctx
  }

  function selected(ctx: WindowContext): WindowContext {
    if (!ctx.loadedConnection || !connections.has(ctx.loadedConnection)) throw new Error('先选择网易云账号')
    return ctx
  }

  function opts(connection: Handle) {
    return {partition: {connection}}
  }

  function setNotice(ctx: WindowContext, message = '', options: {retry?: boolean; confirm?: boolean} = {}) {
    ctx.notice = {
      message,
      tone: options.retry || options.confirm ? 'alert' : 'quiet',
      retryVisible: Boolean(options.retry),
      confirmVisible: Boolean(options.confirm),
      keepVisible: Boolean(options.confirm)
    }
  }

  function reportError(ctx: WindowContext, error: unknown) {
    if (errorCode(error) === 'user_cancelled') return
    setNotice(ctx, errorText(error), {retry: Boolean(ctx.connection)})
  }

  function resetDiagnostic(ctx: WindowContext) {
    ctx.diagnosticOperation += 1
    ctx.diagnostic = emptyDiagnostic()
  }

  function stringPayload(payload: unknown): string {
    return typeof payload === 'string' ? payload : ''
  }

  function indexPayload(payload: unknown): number | undefined {
    return typeof payload === 'number' && Number.isSafeInteger(payload) ? payload : undefined
  }

  function beginAction(ctx: WindowContext, key: string): boolean {
    const last = ctx.lastAction
    return Boolean(last && last.key === key && Date.now() - last.at < DUPLICATE_WINDOW_MS)
  }

  function endAction(ctx: WindowContext, key: string) {
    ctx.lastAction = {key, at: Date.now()}
  }

  async function sources(): Promise<ConnectionChoice[]> {
    const rows = await sdk.accounts.list('netease')
    const choices: (ConnectionChoice & {chosen: number; connection: {ref: Handle; label: string; state: string}})[] = []
    for (const connection of rows) {
      const {ref, label, state} = connection
      const storedRow = (await sdk.storage.get([PREFERENCE], opts(ref)))[0]
      const stored = storedRow?.value
      const record = asRecord(stored)
      if (record.removed) continue
      let chosen = Number(record.selectedAt) || 0
      if (!stored) {
        const legacy = await sdk.accounts
          .request({
            route: 'netease.legacy-daily',
            connection: ref,
            query: {day: recommendationDay(), selectionOnly: true}
          })
          .catch(() => null)
        if (asRecord(legacy?.data).selected) chosen = 1
      }
      const storedLabel = record.label
      const display = typeof storedLabel === 'string' && storedLabel ? storedLabel : label
      choices.push({ref, label: display, state, chosen, connection})
    }
    connections.clear()
    for (const item of choices) connections.set(item.ref, item.connection)
    const preferred = choices.reduce<(typeof choices)[number] | undefined>(
      (best, item) => (item.chosen > (best?.chosen ?? 0) ? item : best),
      undefined
    )
    preferenceTime = Math.max(preferenceTime, preferred?.chosen ?? 0)
    return choices.map(({ref, label, state}) => ({
      ref,
      label,
      state,
      ...(ref === preferred?.ref ? {preferred: true} : {})
    }))
  }

  async function changeSource(connection: Handle, change: SourceChange, clear = false) {
    const partition = opts(connection)
    for (let attempt = 0; attempt < 2; attempt++) {
      const rows: StoredRow[] = await sdk.storage.get(
        clear ? [PREFERENCE, 'daily', 'manual-and-recent', HISTORY] : [PREFERENCE],
        partition
      )
      const values = sourceCommitValues(rows, change, clear)
      try {
        await sdk.storage.commit({...partition, ...values})
        return
      } catch (error) {
        if (errorCode(error) !== 'conflict' || attempt === 1) throw error
      }
    }
  }

  async function selectBackend(connection: Handle) {
    if (!connections.has(connection)) throw new PluginError('stale_context', '账号连接已失效。')
    preferenceTime = Math.max(Date.now(), preferenceTime + 1)
    await changeSource(connection, {selectedAt: preferenceTime})
  }

  function closeReplacementInternal(ctx: WindowContext) {
    const search = ctx.replacement
    if (search) {
      search.abort.abort()
      ctx.replacement = undefined
    }
  }

  async function manageSource(input: {
    connection: Handle
    action: string
    label?: string
  }): Promise<ConnectionChoice[]> {
    const {connection, action} = input
    if (!connections.has(connection)) throw new PluginError('stale_context', '账号连接已失效。')
    if (action === 'rename') {
      const label = typeof input.label === 'string' ? input.label.trim() : ''
      if (
        label.length > 40 ||
        [...label].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
      )
        throw new PluginError('invalid_argument', '名称最多 40 个字。')
      await changeSource(connection, {label})
    } else if (action === 'clear' || action === 'remove') {
      for (const [handle, current] of windows) {
        if (current.loadedConnection !== connection) continue
        closeReplacementInternal(current)
        current.abort.abort()
        windows.delete(handle)
      }
      await changeSource(connection, action === 'remove' ? {label: '', selectedAt: 0, removed: true} : {}, true)
    } else throw new PluginError('invalid_argument', '请选择推荐账号操作。')
    return sources()
  }

  function boundedBindings(bindings: Record<string, SongBinding>): Record<string, SongBinding> {
    const sorted = Object.entries(bindings).sort(
      ([, a], [, b]) => Number(b.matchMode === 'manual') - Number(a.matchMode === 'manual') || b.at - a.at
    )
    return Object.fromEntries(sorted.slice(0, MAX_BINDINGS))
  }

  function readBindingMap(value: Json | undefined): StoredBindingMap {
    return asRecord(value) as unknown as StoredBindingMap
  }

  function readSnapshot(value: Json | undefined): StoredSnapshot | undefined {
    const record = asRecord(value)
    if (typeof record.day !== 'string' || !Array.isArray(record.songs)) return undefined
    return record as unknown as StoredSnapshot
  }

  async function legacySnapshots(connection: Handle, day: string, signal: AbortSignal) {
    const snapshots: Record<string, unknown>[] = []
    for (const date of recommendationDays(day).reverse()) {
      const response = await sdk.accounts.request(
        {route: 'netease.legacy-daily', connection, query: {day: date}},
        {signal}
      )
      signal.throwIfAborted()
      const data = asRecord(response.data)
      if (data.day === date && Array.isArray(data.songs)) snapshots.push(data)
    }
    return snapshots
  }

  async function migrateSnapshots(connection: Handle, day: string, signal: AbortSignal) {
    const partition = opts(connection)
    const rows: StoredRow[] = await sdk.storage.get(['daily', 'manual-and-recent', HISTORY], partition, {signal})
    const existing = rows.find(item => item.key === 'daily')
    const mapping = rows.find(item => item.key === 'manual-and-recent')
    const history = rows.find(item => item.key === HISTORY)
    if (history) return {existing, mapping, history}
    const snapshots = await legacySnapshots(connection, day, signal)
    const binding = mergeSnapshotBindings(snapshots, readBindingMap(mapping?.value))
    const last = existing?.value ?? snapshots.at(-1)
    const lastDay = asRecord(last).day
    await sdk.storage.commit(
      {
        ...partition,
        set: {
          [HISTORY]: snapshots.filter(item => item.day !== lastDay) as unknown as Json,
          ...(!existing && last ? {daily: last as Json} : {}),
          ...(Object.keys(binding).length > 0 ? {'manual-and-recent': boundedBindings(binding) as unknown as Json} : {})
        },
        expected: {daily: existing?.revision ?? null, 'manual-and-recent': mapping?.revision ?? null, [HISTORY]: null}
      },
      {signal}
    )
    const migrated: StoredRow[] = await sdk.storage.get(['daily', 'manual-and-recent', HISTORY], partition, {signal})
    return {
      existing: migrated.find(item => item.key === 'daily'),
      mapping: migrated.find(item => item.key === 'manual-and-recent'),
      history: migrated.find(item => item.key === HISTORY)
    }
  }

  function applySnapshot(
    current: WindowContext,
    songs: Song[],
    binding: StoredBindingMap,
    day: string,
    status: string
  ): LoadResult {
    current.songs = mergeBindings(songs, binding)
    current.snapshotDay = day
    return {items: current.songs, day, status}
  }

  function providerDaily(connection: Handle, day: string): Promise<Song[]> {
    const key = connection + ':' + day
    let request = refreshing.get(key)
    if (!request) {
      request = sdk.accounts
        .request({route: 'netease.daily-songs', connection})
        .then(result => {
          const songs = parseSongs(result.data)
          verifiedDaily.add(key)
          return songs
        })
        .finally(() => refreshing.delete(key))
      refreshing.set(key, request)
    }
    return request
  }

  function prepareLoadContext(handle: Handle, connection: Handle): WindowContext {
    const current = stateFor(handle)
    closeReplacementInternal(current)
    if (current.loadedConnection !== connection) {
      current.abort.abort()
      current.abort = new AbortController()
      current.tracks.clear()
      current.attempted.clear()
      current.retryMatchAt = 0
      current.artworks.clear()
    }
    current.loadedConnection = connection
    current.connection = connection
    return current
  }

  async function loadSnapshotRows(
    connection: Handle,
    day: string,
    partition: StoragePartition,
    signal: AbortSignal
  ): Promise<{existing?: StoredRow; mapping?: StoredRow; history?: StoredRow}> {
    try {
      return await migrateSnapshots(connection, day, signal)
    } catch {
      signal.throwIfAborted()
      const rows: StoredRow[] = await sdk.storage.get(['daily', 'manual-and-recent'], partition, {signal})
      return {
        existing: rows.find(item => item.key === 'daily'),
        mapping: rows.find(item => item.key === 'manual-and-recent')
      }
    }
  }

  function refreshedMappingBinding(mappingRow: StoredRow | undefined): StoredBindingMap | undefined {
    if (!mappingRow) return undefined
    return typeof mappingRow.value === 'object' && mappingRow.value !== null && !Array.isArray(mappingRow.value)
      ? readBindingMap(mappingRow.value)
      : undefined
  }

  async function commitFreshDaily(
    partition: StoragePartition,
    day: string,
    items: Song[],
    signal: AbortSignal
  ): Promise<StoredRow | undefined> {
    const fresh = {day, fetchedAt: Date.now(), songs: items}
    const latest: StoredRow[] = await sdk.storage.get(['daily', HISTORY, 'manual-and-recent'], partition, {signal})
    const base = latest.find(item => item.key === 'daily')
    const history = latest.find(item => item.key === HISTORY)
    const baseFetchedAt =
      typeof asRecord(base?.value).fetchedAt === 'number' ? (asRecord(base?.value).fetchedAt as number) : 0
    if (baseFetchedAt > fresh.fetchedAt) throw Object.assign(new Error('旧刷新请求'), {code: 'conflict'})
    const archive = archiveHistory(history, base, new Set(recommendationDays(day).slice(1)))
    await sdk.storage.commit(
      {
        ...partition,
        set: {
          daily: fresh as unknown as Json,
          ...(history ? {[HISTORY]: [...archive.values()]} : {})
        },
        expected: {daily: base?.revision ?? null, ...(history ? {[HISTORY]: history.revision} : {})}
      },
      {signal}
    )
    return latest.find(item => item.key === 'manual-and-recent')
  }

  async function loadData(
    handle: Handle,
    connection: Handle,
    force = false,
    confirmEmpty = false
  ): Promise<LoadResult> {
    if (!connections.has(connection)) throw new Error('账号连接已失效')
    const current = prepareLoadContext(handle, connection)
    const signal = current.abort.signal
    const day = recommendationDay()
    const partition = opts(connection)
    const {existing, mapping} = await loadSnapshotRows(connection, day, partition, signal)
    const snapshot = readSnapshot(existing?.value)
    const binding = readBindingMap(mapping?.value)
    signal.throwIfAborted()
    if (!force && snapshot?.day === day) return applySnapshot(current, snapshot.songs, binding, day, 'ready')

    try {
      const key = connection + ':' + day
      if (Date.now() < nextRefreshAt && !confirmEmpty && !refreshing.has(key))
        throw Object.assign(new Error('刷新受限'), {code: 'rate_limited'})
      const items = await providerDaily(connection, day)
      signal.throwIfAborted()
      if (!items.length && !confirmEmpty) {
        return {...applySnapshot(current, snapshot?.songs ?? [], binding, snapshot?.day ?? day, 'confirm_empty'), day}
      }
      const mappingRow = await commitFreshDaily(partition, day, items, signal)
      signal.throwIfAborted()
      current.attempted.clear()
      const refreshed = refreshedMappingBinding(mappingRow)
      return applySnapshot(current, items, refreshed ?? binding, day, items.length ? 'ready' : 'empty')
    } catch (error) {
      signal.throwIfAborted()
      if (errorCode(error) === 'rate_limited') nextRefreshAt = refreshCooldownUntil(Date.now())
      const songs = snapshot?.songs ?? []
      return applySnapshot(
        current,
        songs,
        binding,
        snapshot?.day ?? day,
        songs.length ? 'stale' : (errorCode(error) ?? 'error')
      )
    }
  }

  async function persistInternal(
    current: WindowContext,
    song: Song,
    track: Track,
    mode: 'automatic' | 'manual',
    signal: AbortSignal = current.abort.signal
  ): Promise<boolean> {
    const partition = opts(current.loadedConnection ?? '')
    for (let attempt = 0; attempt < 2; attempt++) {
      const base = (await sdk.storage.get(['manual-and-recent'], partition, {signal}))[0]
      const map = Object.assign(Object.create(null) as StoredBindingMap, readBindingMap(base?.value))
      if (mode === 'automatic' && map[song.id]?.matchMode === 'manual') return false
      map[song.id] = {
        bvid: track.source.videoId ?? '',
        cid: Number(track.source.partId) || null,
        matchMode: mode,
        at: Date.now()
      }
      try {
        await sdk.storage.commit(
          {
            ...partition,
            set: {'manual-and-recent': boundedBindings(map) as unknown as Json},
            expected: {'manual-and-recent': base?.revision ?? null}
          },
          {signal}
        )
        signal.throwIfAborted()
        current.tracks.set(song.id, track)
        Object.assign(song, map[song.id])
        return true
      } catch (error) {
        if (errorCode(error) !== 'conflict' || attempt === 1) throw error
      }
    }
    return false
  }

  function persist(
    current: WindowContext,
    song: Song,
    track: Track,
    mode: 'automatic' | 'manual',
    signal: AbortSignal = current.abort.signal
  ): Promise<boolean> {
    const next = persistTail.then(() => persistInternal(current, song, track, mode, signal))
    persistTail = next.catch(() => undefined)
    return next
  }

  function findSong(current: WindowContext, id: string): Song {
    const song = current.songs?.find(item => item.id === id)
    if (!song) throw new Error('歌曲已失效')
    return song
  }

  function requireActiveReplacement(current: WindowContext, search: ReplacementSearch, operation: number) {
    if (current.replacement !== search || search.operation !== operation)
      throw new PluginError('stale_context', '搜索结果已失效，请重新搜索。')
  }

  async function resolveBinding(
    current: WindowContext,
    song: Song,
    options: {signal: AbortSignal}
  ): Promise<Track | undefined> {
    const existing = current.tracks.get(song.id)
    if (
      existing &&
      existing.source.videoId === song.bvid &&
      String(existing.source.partId) === String(song.cid || existing.source.partId)
    )
      return existing
    if (!song.bvid) return undefined
    const result = await sdk.catalog.resolve(
      {source: {provider: 'bilibili', videoId: song.bvid, ...(song.cid ? {partId: String(song.cid)} : {})}},
      options
    )
    options.signal.throwIfAborted()
    const track = result.tracks[0]
    if (!track) return undefined
    current.tracks.set(song.id, track)
    return track
  }

  async function trackFor(current: WindowContext, song: Song): Promise<Track | null> {
    const options = {signal: current.abort.signal}
    const bound = await resolveBinding(current, song, options)
    if (bound || song.matchMode === 'manual') return bound ?? null
    const match = await sdk.catalog.matchExternal(
      identity(song),
      {origin: {provider: 'netease', recordId: song.id, connection: current.loadedConnection}},
      options
    )
    options.signal.throwIfAborted()
    if (match.decision !== 'matched' || !match.chosen) return null
    const track = match.candidates.find(item => item.track.ref === match.chosen)?.track
    return track && (await persist(current, song, track, 'automatic')) ? track : null
  }

  function trackSource(track: Track): string {
    return `${track.source.videoId}:${track.source.partId ?? ''}`
  }

  async function tracksFor(current: WindowContext, id?: string): Promise<{track: Track; song: Song}[]> {
    if (id) {
      const song = findSong(current, id)
      const track = await trackFor(current, song)
      return track ? [{track, song}] : []
    }
    const options = {signal: current.abort.signal}
    const result: {track: Track; song: Song}[] = []
    const references = new Set<string>()
    const sourcesSet = new Set<string>()
    for (const song of current.songs ?? []) {
      if (!song.bvid && !current.tracks.has(song.id)) continue
      if (song.cid && sourcesSet.has(`${song.bvid}:${song.cid}`)) continue
      const track = await resolveBinding(current, song, options).catch(error => {
        if (errorCode(error) === 'not_found') return undefined
        throw error
      })
      if (!track || references.has(track.ref) || sourcesSet.has(trackSource(track))) continue
      references.add(track.ref)
      sourcesSet.add(trackSource(track))
      result.push({track, song})
    }
    return result
  }

  async function playDaily(current: WindowContext, id?: string): Promise<number> {
    const {signal} = current.abort
    const snapshot = current.songs
    const {protocols} = await sdk.host.getInfo({signal})
    signal.throwIfAborted()
    if (current.songs !== snapshot) throw new PluginError('stale_context', '推荐列表已更新，请重新选择。')
    if (protocols?.['player.queue-entries'] === 1) return directory.play(snapshot ?? [], id, signal)
    const [selection] = id ? await tracksFor(current, id) : []
    if (id && !selection) return 0
    const entries = await tracksFor(current)
    const startAt =
      selection &&
      entries.findIndex(
        ({track}) => track.ref === selection.track.ref || trackSource(track) === trackSource(selection.track)
      )
    if (startAt === -1 || !entries.length) return 0
    if (selection && typeof startAt === 'number') entries[startAt] = selection
    const enrich = await enrichment(current, entries, signal)
    signal.throwIfAborted()
    if (current.songs !== snapshot || entries.some(({song, track}) => current.tracks.get(song.id) !== track)) {
      throw new PluginError('stale_context', '推荐列表已更新，请重新选择。')
    }
    await sdk.player.run(
      {
        kind: 'play',
        tracks: entries.map(({track}) => track.ref),
        ...(selection ? {startAt} : {}),
        enrich
      },
      {signal}
    )
    return entries.length
  }

  function restoreEvidence(connection: Handle, day: string): Promise<LegacyResponse | null> {
    const key = connection + ':' + day
    let request = restoredEvidence.get(key)
    if (!request) {
      request = sdk.accounts.request({route: 'netease.legacy-daily', connection, query: {day}}).catch(() => null)
      restoredEvidence.set(key, request)
    }
    return request
  }

  async function waitForEvidence(request: Promise<unknown>, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    let timer: ReturnType<typeof setTimeout> | undefined
    let stop: (() => void) | undefined
    const limit = new Promise<null>(resolve => {
      stop = () => resolve(null)
      signal.addEventListener('abort', stop, {once: true})
      timer = setTimeout(stop, EVIDENCE_WAIT)
    })
    try {
      await Promise.race([request, limit])
    } finally {
      if (stop) signal.removeEventListener('abort', stop)
      if (timer !== undefined) clearTimeout(timer)
    }
    signal.throwIfAborted()
  }

  type EnrichEntry = {track: Track; song: Song}

  async function proveTrackEnrichment(
    current: WindowContext,
    snapshot: Song[] | undefined,
    songs: Set<Song>,
    connection: string,
    fields: ('metadata' | 'lyrics')[],
    actions: Map<string, EnrichTrack>,
    track: Track,
    song: Song,
    signal: AbortSignal
  ): Promise<boolean> {
    signal.throwIfAborted()
    if (current.songs !== snapshot || !songs.has(song) || current.tracks.get(song.id) !== track) return false
    const proof = await sdk.catalog
      .matchExternal(
        identity(song),
        {origin: {provider: 'netease', recordId: song.id, connection}, candidate: track.ref},
        {signal}
      )
      .catch(() => null)
    signal.throwIfAborted()
    if (!proof?.enrichmentEvidence || !proof.revision || current.tracks.get(song.id) !== track) return false
    actions.set(track.ref, {
      track: track.ref,
      evidence: proof.enrichmentEvidence,
      revision: proof.revision,
      fields
    })
    return true
  }

  async function provePendingEnrichment(
    current: WindowContext,
    snapshot: Song[] | undefined,
    songs: Set<Song>,
    connection: string,
    fields: ('metadata' | 'lyrics')[],
    actions: Map<string, EnrichTrack>,
    pending: EnrichEntry[],
    signal: AbortSignal
  ): Promise<EnrichEntry[]> {
    const unverified: EnrichEntry[] = []
    for (const {track, song} of pending) {
      const proven = await proveTrackEnrichment(
        current,
        snapshot,
        songs,
        connection,
        fields,
        actions,
        track,
        song,
        signal
      )
      if (!proven) unverified.push({track, song})
    }
    return unverified
  }

  async function recoverPendingEnrichment(
    current: WindowContext,
    snapshot: Song[] | undefined,
    songs: Set<Song>,
    connection: string,
    day: string,
    fields: ('metadata' | 'lyrics')[],
    actions: Map<string, EnrichTrack>,
    pending: EnrichEntry[],
    signal: AbortSignal
  ): Promise<void> {
    await waitForEvidence(restoreEvidence(connection, day), signal)
    const unverified = await provePendingEnrichment(
      current,
      snapshot,
      songs,
      connection,
      fields,
      actions,
      pending,
      signal
    )
    const key = connection + ':' + day
    const retryAt = Math.max(nextRefreshAt, evidenceRetryAt.get(key) ?? 0)
    const canRefresh =
      unverified.length > 0 && day === recommendationDay() && !verifiedDaily.has(key) && Date.now() >= retryAt
    if (!canRefresh) return
    const refresh = providerDaily(connection, day).catch(error => {
      evidenceRetryAt.set(key, matchRetryAt(Date.now(), retryAfterMs(error)))
    })
    await waitForEvidence(refresh, signal)
    if (verifiedDaily.has(key)) {
      await provePendingEnrichment(current, snapshot, songs, connection, fields, actions, unverified, signal)
    }
  }

  async function enrichment(
    current: WindowContext,
    entries: EnrichEntry[],
    signal: AbortSignal
  ): Promise<EnrichTrack[]> {
    const info = await sdk.host.getInfo()
    signal.throwIfAborted()
    const fields = (['metadata', 'lyrics'] as const).filter(field => info.capabilities[`${field}.write`]?.granted)
    if (!fields.length) return []
    const fieldsList: ('metadata' | 'lyrics')[] = [...fields]
    const snapshot = current.songs
    const songs = new Set(snapshot ?? [])
    const connection = current.loadedConnection ?? ''
    const day = current.snapshotDay
    const actions = new Map<string, EnrichTrack>()
    const pending = await provePendingEnrichment(
      current,
      snapshot,
      songs,
      connection,
      fieldsList,
      actions,
      entries,
      signal
    )
    if (day && pending.length) {
      await recoverPendingEnrichment(current, snapshot, songs, connection, day, fieldsList, actions, pending, signal)
    }
    if (current.songs !== snapshot) return []
    return entries
      .filter(({track, song}) => current.tracks.get(song.id) === track)
      .map(({track}) => actions.get(track.ref))
      .filter((item): item is EnrichTrack => Boolean(item))
  }

  async function connectSource(): Promise<ConnectionChoice[]> {
    const connection = await sdk.accounts.connect('netease')
    preferenceTime = Math.max(Date.now(), preferenceTime + 1)
    await changeSource(connection.ref, {removed: false, selectedAt: preferenceTime})
    return sources()
  }

  function applySources(ctx: WindowContext, rows: ConnectionChoice[]) {
    ctx.sources = rows
    ctx.connection = rows.find(row => row.preferred)?.ref ?? rows[0]?.ref ?? ''
    ctx.initialized = true
    if (!ctx.connection) setNotice(ctx)
  }

  function show(ctx: WindowContext, rows: Song[], ready: boolean) {
    ctx.displaySongs = rows
    ctx.tracksVisible = ready
    ctx.rowState = createMatchRows(rows)
  }

  function setDate(ctx: WindowContext, value: unknown) {
    const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(typeof value === 'string' ? value : '')
    if (!match) return
    const month = match[1] ?? ''
    const day = match[2] ?? ''
    ctx.dateDay = day
    ctx.dateMonth = `/ ${month}`
    ctx.dateLabel = `${month} 月 ${day} 日`
  }

  function artworkFor(ctx: WindowContext, song: Song): string {
    const album = ctx.artworks.get(song.id)
    if (album) return album
    const track = ctx.tracks.get(song.id)
    return typeof track?.artwork === 'string' ? track.artwork : ''
  }

  function paintMatch(ctx: WindowContext, id: string, title: string | undefined, available: boolean) {
    ctx.rowState = applyMatchOutcome(ctx.rowState, id, title, available)
  }

  async function hydrateArtworks(ctx: WindowContext, songs: Song[]): Promise<void> {
    const targets: {song: Song; url: string}[] = []
    for (const song of songs) {
      if (ctx.artworks.has(song.id) || ctx.artworkLoading.has(song.id)) continue
      const url = coverThumbnailUrl(song.cover)
      if (!url) continue
      targets.push({song, url})
    }
    if (!targets.length) return
    let next = 0
    const signal = ctx.abort.signal
    const worker = async () => {
      while (true) {
        if (signal.aborted) return
        const target = targets[next++]
        if (!target) return
        const {song, url} = target
        ctx.artworkLoading.add(song.id)
        try {
          const response = await sdk.http.request({url, method: 'GET', responseType: 'bytes'}, {signal})
          if (signal.aborted || response.status < 200 || response.status >= 300) continue
          const data = response.data
          if (!(data instanceof Uint8Array)) continue
          const mime = imageMime(data)
          if (!mime) continue
          const ref = await sdk.views.createArtwork({bytes: data, mime}, {signal})
          if (signal.aborted || typeof ref !== 'string' || !ref) continue
          ctx.artworks.set(song.id, ref)
        } catch {
          /* Cover artwork is optional; permission_denied and aborts stay silent. */
        } finally {
          ctx.artworkLoading.delete(song.id)
        }
      }
    }
    await Promise.all(Array.from({length: Math.min(ARTWORK_CONCURRENCY, targets.length)}, () => worker()))
  }

  async function autoMatch(ctx: WindowContext): Promise<void> {
    if (ctx.closed || Date.now() < ctx.retryMatchAt) return
    const snapshot = ctx.songs
    if (!snapshot) return
    const queue = snapshot.filter(song => !song.bvid && !ctx.attempted.has(song.id))
    if (!queue.length) return
    const signal = ctx.abort.signal
    const deadline = Date.now() + MATCH_BUDGET_MS
    let next = 0
    let stopped = false
    const worker = async () => {
      while (!stopped) {
        if (signal.aborted || Date.now() > deadline) return
        const song = queue[next++]
        if (!song) return
        ctx.attempted.add(song.id)
        try {
          const track = await trackFor(ctx, song)
          signal.throwIfAborted()
          paintMatch(ctx, song.id, track?.title ?? song.title, Boolean(track))
        } catch (error) {
          if (signal.aborted) return
          if (errorCode(error) === 'rate_limited') {
            ctx.attempted.delete(song.id)
            ctx.retryMatchAt = matchRetryAt(Date.now(), retryAfterMs(error))
            stopped = true
            return
          }
          /* Leave the row pending; it can be matched again explicitly. */
        }
      }
    }
    await Promise.all(Array.from({length: Math.min(MATCH_CONCURRENCY, queue.length)}, () => worker()))
  }

  async function runLoad(ctx: WindowContext, force = false, confirmEmpty = false): Promise<void> {
    const token = ++ctx.revision
    closeReplacementInternal(ctx)
    resetDiagnostic(ctx)
    if (!ctx.connection) {
      show(ctx, [], false)
      setNotice(ctx)
      return
    }
    if (!force) show(ctx, [], false)
    let result: LoadResult
    try {
      result = await loadData(ctx.handle, ctx.connection, force, confirmEmpty)
    } catch (error) {
      if (token === ctx.revision) setNotice(ctx, errorMessage(error) || '暂时无法获取推荐。', {retry: true})
      return
    }
    if (token !== ctx.revision) return
    setDate(ctx, result.day)
    const status = result.status
    const messages: Record<string, string> = {
      ready: '',
      stale: '当前无法更新，正在显示上次加载的推荐。',
      empty: '',
      confirm_empty: '推荐源今天没有返回歌曲。保留现有列表，还是清空今天的推荐？',
      rate_limited: '刷新较频繁，请稍后重试。',
      auth_required: '推荐源登录已失效，需要重新登录。',
      verification_required: '推荐源要求安全验证，请稍后重试或重新登录。'
    }
    const message = messages[status] ?? '暂时无法获取推荐。'
    const requiresLogin = status === 'auth_required' || status === 'verification_required'
    ctx.retryLabel = requiresLogin ? '重新登录' : '重试'
    setNotice(ctx, message, {
      retry: Boolean(message) && status !== 'confirm_empty',
      confirm: status === 'confirm_empty'
    })
    show(ctx, result.items, result.items.length > 0 || status === 'ready' || status === 'empty')
    const shouldMatch = status === 'ready' && result.items.some(item => !item.bvid)
    await Promise.all([hydrateArtworks(ctx, result.items), shouldMatch ? autoMatch(ctx) : Promise.resolve()])
  }

  async function initialize(ctx: WindowContext): Promise<void> {
    try {
      const rows = await sources()
      applySources(ctx, rows)
      if (ctx.connection) await runLoad(ctx)
    } catch (error) {
      if (ctx.closed) return
      setNotice(ctx, errorMessage(error) || '操作失败，请重试。', {retry: Boolean(ctx.connection)})
    }
  }

  async function postState(ctx: WindowContext): Promise<void> {
    if (ctx.closed || !ctx.handle) return
    await sdk.views.post(ctx.handle, 'state', jsonState(ctx))
  }

  async function searchCatalogBackend(
    ctx: WindowContext,
    search: ReplacementSearch,
    operation: number,
    query: string | undefined,
    cursor: string | undefined
  ): Promise<{items: ReplacementItem[]; next?: string}> {
    const current = selected(ctx)
    findSong(current, search.songId)
    if (current.replacement !== search) throw new PluginError('stale_context', '搜索结果已失效，请重新搜索。')
    if (!cursor) {
      const trimmed = typeof query === 'string' ? query.trim() : ''
      if (!trimmed || trimmed.length > 512 || !Number.isSafeInteger(operation))
        throw new PluginError('invalid_argument', '请输入有效的搜索词。')
      search.abort.abort()
      search.abort = new AbortController()
      search.operation = operation
      search.searchQuery = trimmed
      search.candidates = new Set()
      search.choices = new Map()
      search.next = undefined
    } else {
      requireActiveReplacement(current, search, operation)
      if (cursor !== search.next) throw new PluginError('stale_context', '搜索结果已失效，请重新搜索。')
    }
    const {signal} = search.abort
    const results = await sdk.catalog.search(
      {kind: 'video', query: search.searchQuery, ...(cursor ? {cursor} : {})},
      {signal}
    )
    signal.throwIfAborted()
    search.next = results.next
    const deduped = dedupeSearchItems(search.candidates, results.items)
    search.candidates = new Set(deduped.candidates)
    const items: ReplacementItem[] = deduped.items.map(
      ({candidate, title, uploader, durationMs, playCount, artwork}) => ({
        candidate,
        title,
        uploader,
        durationMs,
        playCount,
        artwork
      })
    )
    return {items, next: search.next}
  }

  function replacementIsOpen(ctx: WindowContext, search: ReplacementSearch): boolean {
    return ctx.replacement === search && search.revision === ctx.revision && !ctx.closed
  }

  function resetReplacementSearch(ctx: WindowContext, search: ReplacementSearch): void {
    search.operation = ++ctx.replacementOperation
    search.cursor = undefined
    search.expanded = undefined
    search.parts = undefined
    search.results = []
  }

  function applyReplacementSearchResult(
    ctx: WindowContext,
    search: ReplacementSearch,
    result: {items: ReplacementItem[]; next?: string},
    append: boolean
  ): void {
    if (!replacementIsOpen(ctx, search)) return
    search.cursor = result.next ?? undefined
    if (append) search.results.push(...result.items)
    else search.results = [...result.items]
    search.status = search.results.length > 0 ? '' : REPLACEMENT_EMPTY_STATUS
  }

  async function performReplacementSearch(
    ctx: WindowContext,
    search: ReplacementSearch,
    rawQuery: string,
    append: boolean
  ): Promise<void> {
    if (!replacementIsOpen(ctx, search) || search.busy || search.saving) return
    const query = rawQuery.trim()
    if (append ? !search.cursor : !query) return
    search.busy = true
    search.error = ''
    if (!append) resetReplacementSearch(ctx, search)
    search.status = '正在搜索…'
    try {
      const result = await searchCatalogBackend(
        ctx,
        search,
        search.operation,
        append ? undefined : query,
        append ? search.cursor : undefined
      )
      applyReplacementSearchResult(ctx, search, result, append)
    } catch (error) {
      if (replacementIsOpen(ctx, search)) {
        search.status = ''
        if (errorCode(error) !== 'cancelled') search.error = errorText(error)
      }
    } finally {
      search.busy = false
    }
  }

  async function partsBackend(
    ctx: WindowContext,
    search: ReplacementSearch,
    operation: number,
    candidate: string,
    preview: boolean
  ): Promise<ReplacementPart[]> {
    const current = selected(ctx)
    requireActiveReplacement(current, search, operation)
    const song = findSong(current, search.songId)
    if (!search.candidates.has(candidate)) throw new PluginError('stale_context', '候选视频已失效。')
    const {signal} = search.abort
    const result = await sdk.catalog.resolve({candidate}, {signal})
    signal.throwIfAborted()
    if (current.replacement !== search) throw new PluginError('cancelled', '搜索已关闭')
    search.choices = new Map(result.tracks.map(track => [track.ref, track]))
    if (preview && result.tracks.length === 1)
      await sdk.player.run({kind: 'play', tracks: [result.tracks[0]?.ref ?? '']}, {signal})
    return result.tracks.map(({ref, title, durationMs, source}) => ({
      ref,
      title,
      ...(typeof durationMs === 'number' ? {durationMs} : {}),
      selected: source.videoId === song.bvid && String(source.partId) === String(song.cid)
    }))
  }

  async function previewBackend(
    ctx: WindowContext,
    search: ReplacementSearch,
    operation: number,
    ref: string
  ): Promise<void> {
    const current = selected(ctx)
    requireActiveReplacement(current, search, operation)
    const track = search.choices.get(ref)
    if (!track) throw new PluginError('stale_context', '候选视频已失效。')
    await sdk.player.run({kind: 'play', tracks: [track.ref]}, {signal: search.abort.signal})
  }

  async function bindBackend(
    ctx: WindowContext,
    search: ReplacementSearch,
    operation: number,
    ref: string
  ): Promise<{title: string; bvid: string; cid: number | null}> {
    const current = selected(ctx)
    requireActiveReplacement(current, search, operation)
    const track = search.choices.get(ref)
    if (!track) throw new PluginError('stale_context', '候选视频已失效。')
    await persist(current, findSong(current, search.songId), track, 'manual', search.abort.signal)
    return {title: track.title, bvid: track.source.videoId ?? '', cid: Number(track.source.partId) || null}
  }

  async function bindPartFlow(
    ctx: WindowContext,
    search: ReplacementSearch,
    operation: number,
    part: ReplacementPart
  ): Promise<void> {
    search.saving = true
    try {
      const match = await bindBackend(ctx, search, operation, part.ref)
      if (!replacementIsOpen(ctx, search)) return
      const song = ctx.songs?.find(item => item.id === search.songId)
      if (song) Object.assign(song, {videoTitle: match.title, bvid: match.bvid, cid: match.cid})
      paintMatch(ctx, search.songId, match.title, true)
      closeReplacementInternal(ctx)
    } finally {
      search.saving = false
    }
  }

  async function resolveReplacementFlow(
    ctx: WindowContext,
    search: ReplacementSearch,
    index: number,
    preview: boolean
  ): Promise<void> {
    if (!replacementIsOpen(ctx, search) || search.busy || search.saving) return
    const item = search.results[index]
    if (!item) return
    const operation = search.operation
    search.busy = true
    search.error = ''
    search.expanded = index
    search.parts = undefined
    try {
      const parts = await partsBackend(ctx, search, operation, item.candidate, preview)
      if (!replacementIsOpen(ctx, search)) return
      if (!parts.length) search.error = REPLACEMENT_NO_PARTS
      else if (parts.length > 1) search.parts = {index, items: parts}
      else if (!preview) await bindPartFlow(ctx, search, operation, parts[0] as ReplacementPart)
    } catch (error) {
      if (replacementIsOpen(ctx, search) && errorCode(error) !== 'cancelled') search.error = errorText(error)
    } finally {
      search.busy = false
    }
  }

  async function replacementPartFlow(
    ctx: WindowContext,
    search: ReplacementSearch,
    index: number,
    preview: boolean
  ): Promise<void> {
    if (!replacementIsOpen(ctx, search) || search.busy || search.saving) return
    const part = search.parts?.items[index]
    if (!part) return
    const operation = search.operation
    search.busy = true
    search.error = ''
    try {
      if (preview) await previewBackend(ctx, search, operation, part.ref)
      else await bindPartFlow(ctx, search, operation, part)
    } catch (error) {
      if (replacementIsOpen(ctx, search) && errorCode(error) !== 'cancelled') search.error = errorText(error)
    } finally {
      search.busy = false
    }
  }

  async function matchAllBackend(current: WindowContext): Promise<number> {
    const signal = current.abort.signal
    const songs = current.songs ?? []
    let count = 0
    for (const song of songs) {
      signal.throwIfAborted()
      if (song.bvid) {
        count++
        continue
      }
      const track = await trackFor(current, song).catch(error => {
        if (errorCode(error) === 'rate_limited') throw error
        signal.throwIfAborted()
        return null
      })
      if (track) {
        count++
        paintMatch(current, song.id, track.title, true)
      }
      await sleep(MATCH_ALL_PAUSE_MS)
    }
    return count
  }

  async function queueEntries(current: WindowContext, id?: string): Promise<number> {
    const {signal} = current.abort
    const entries = await tracksFor(current, id)
    signal.throwIfAborted()
    if (entries.length) {
      const enrich = await enrichment(current, entries, signal)
      const player = await sdk.player.getState()
      signal.throwIfAborted()
      await sdk.player.editQueue(
        {
          revision: player.queueRevision,
          edit: {
            kind: 'add',
            tracks: entries.map(({track}) => track.ref),
            ...(enrich.length ? {enrich} : {})
          }
        },
        {signal}
      )
    }
    return entries.length
  }

  async function playlistEntries(current: WindowContext, id?: string): Promise<number> {
    const {signal} = current.abort
    const entries = await tracksFor(current, id)
    signal.throwIfAborted()
    if (!entries.length) return 0
    const playlist = await sdk.library.choosePlaylist({allowCreate: true}, {signal})
    if (!playlist) throw new PluginError('user_cancelled', '已取消选择歌单。')
    const enrich = await enrichment(current, entries, signal)
    const prepared: LibraryAction[] = enrich
      .slice(0, MAX_PLAYLIST_ENRICHMENTS)
      .map(action => ({kind: 'track.enrich', ...action, skipIfChanged: true}))
    const result = await sdk.library.commit(
      {
        operationId: `daily-${Date.now()}-${current.handle}`,
        actions: [
          ...prepared,
          {
            kind: 'playlist.add',
            playlist: playlist.ref,
            revision: playlist.revision,
            tracks: entries.map(({track}) => track.ref)
          }
        ]
      },
      {signal}
    )
    const addition = result.applied.find(item => item.index === prepared.length)
    if (!addition) {
      const error = result.rejected.find(item => item.code !== 'cancelled')
      throw new PluginError(error?.code ?? 'conflict', '歌单未更新，请重新选择后再试。')
    }
    if (addition.items) {
      const failed = addition.items.filter(item => item.code)
      if (failed.length)
        throw new PluginError(failed[0]?.code ?? 'conflict', `有 ${failed.length} 个视频未能加入 B 站收藏夹。`)
      return addition.items.length
    }
    return entries.length
  }

  function renderNotice(ctx: WindowContext): DailyViewState['notice'] {
    const {notice} = ctx
    return {
      visible: Boolean(notice.message),
      message: notice.message,
      tone: notice.tone,
      retryVisible: notice.retryVisible,
      retryLabel: ctx.retryLabel,
      retryDisabled: false,
      confirmVisible: notice.confirmVisible,
      confirmDisabled: false,
      keepVisible: notice.keepVisible,
      keepDisabled: false
    }
  }

  function renderSettings(ctx: WindowContext): DailyViewState['settings'] {
    const {settings} = ctx
    return {
      open: settings.open,
      label: settings.label,
      inputKey: settings.inputKey,
      status: settings.status,
      confirmVisible: settings.confirmVisible,
      confirmNote: settings.confirmNote,
      saveDisabled: false,
      clearDisabled: false,
      removeDisabled: false,
      cancelConfirmDisabled: false,
      applyDisabled: false
    }
  }

  function renderReplacement(ctx: WindowContext): DailyViewState['replacement'] {
    const search = ctx.replacement
    if (!search) {
      return {
        open: false,
        title: '',
        artist: '',
        currentVideo: '',
        hasCurrentVideo: false,
        artwork: '',
        hasArtwork: false,
        query: '',
        queryKey: 0,
        queryDisabled: false,
        clearVisible: false,
        clearDisabled: false,
        searchDisabled: false,
        moreVisible: false,
        moreDisabled: false,
        closeDisabled: false,
        cancelDisabled: false,
        savingVisible: false,
        status: '',
        error: '',
        results: []
      }
    }
    const song = ctx.songs?.find(item => item.id === search.songId)
    const row = ctx.rowState.get(search.songId)
    const videoTitle = row?.videoTitle || song?.videoTitle || song?.bvid
    const artwork = song ? artworkFor(ctx, song) : ''
    return {
      open: true,
      title: song?.title ?? '',
      artist: replacementArtistLine(song?.artists, song?.durationMs),
      currentVideo: videoTitle ? `当前视频：${videoTitle}` : '',
      hasCurrentVideo: Boolean(videoTitle),
      artwork,
      hasArtwork: Boolean(artwork),
      query: search.draftQuery,
      queryKey: search.queryKey,
      queryDisabled: search.saving,
      clearVisible: search.draftQuery.length > 0,
      clearDisabled: search.saving,
      searchDisabled: search.busy || search.saving || !search.draftQuery.trim(),
      moreVisible: Boolean(search.cursor),
      moreDisabled: search.busy || search.saving,
      closeDisabled: search.saving,
      cancelDisabled: search.saving,
      savingVisible: search.saving,
      status: search.status,
      error: search.error,
      results: search.results.map((item, index) => {
        const partsOpen = search.parts?.index === index && search.expanded === index
        const facts = replacementResultFacts(item.playCount, item.durationMs)
        return {
          index,
          title: item.title,
          uploader: item.uploader ?? '',
          hasUploader: Boolean(item.uploader),
          facts,
          hasFacts: Boolean(facts),
          artwork: '',
          hasArtwork: false,
          previewDisabled: search.busy || search.saving,
          selectDisabled: search.busy || search.saving,
          partsOpen,
          parts:
            partsOpen && search.parts
              ? search.parts.items.map((part, partIndex) => ({
                  index: partIndex,
                  title: part.title,
                  duration: formatDuration(part.durationMs),
                  hasDuration: typeof part.durationMs === 'number' && part.durationMs > 0,
                  selectLabel: part.selected ? '已选' : '使用',
                  selected: part.selected,
                  previewDisabled: search.busy || search.saving,
                  selectDisabled: search.busy || search.saving || part.selected
                }))
              : []
        }
      })
    }
  }

  function renderState(ctx: WindowContext): DailyViewState {
    const rows: DailyRowView[] = ctx.displaySongs.map(song => {
      const state = ctx.rowState.get(song.id) ?? {
        matched: Boolean(song.bvid),
        videoTitle: song.videoTitle ?? '',
        pending: !song.bvid
      }
      const artwork = artworkFor(ctx, song)
      const badge = matchBadge(state)
      return {
        id: song.id,
        title: song.title,
        credit: songCredit(song.artists, song.album),
        duration: formatDuration(song.durationMs),
        matchLabel: badge.label,
        matchTone: badge.tone,
        videoTitle: state.videoTitle,
        hasVideoTitle: badge.hasVideoTitle,
        artwork,
        hasArtwork: Boolean(artwork),
        playDisabled: false,
        queueDisabled: false,
        matchDisabled: false
      }
    })
    const summary = matchSummary(ctx.rowState)
    const {matched, total} = summary
    const hasConnection = Boolean(ctx.connection)
    return {
      revision: ctx.revision,
      connection: ctx.connection,
      showHero: hasConnection,
      showSources: hasConnection,
      showConnect: ctx.initialized && !hasConnection,
      showTracks: ctx.tracksVisible,
      showNoSongs: ctx.tracksVisible && ctx.displaySongs.length === 0,
      showTrackNotice: matched > 0 && summary.hasPartialNotice,
      trackNotice: summary.hasPartialNotice ? TRACK_NOTICE : '',
      sources: ctx.sources.map(row => ({id: row.ref, label: row.label})),
      selectedSource: ctx.connection,
      currentSource: ctx.sources.find(row => row.ref === ctx.connection)?.label ?? '',
      dateDay: ctx.dateDay,
      dateMonth: ctx.dateMonth,
      dateLabel: ctx.dateLabel,
      matchedCount: matched,
      totalCount: total,
      matchCount: summary.matchCount,
      songCount: `${ctx.displaySongs.length} 首`,
      rows,
      notice: renderNotice(ctx),
      busy: emptyBusy(),
      settings: renderSettings(ctx),
      replacement: renderReplacement(ctx),
      diagnostic: {...ctx.diagnostic}
    }
  }

  function model(): {
    handlers: {[K in keyof DailyActions]: (payload: DailyActions[K], window: Handle) => Promise<Json> | Json}
  } {
    const connectAction =
      (flag: 'connect' | 'addSource') =>
      async (_payload: null, window: Handle): Promise<Json> => {
        const ctx = stateFor(window)
        if (beginAction(ctx, flag)) return jsonState(ctx)
        try {
          const rows = await connectSource()
          applySources(ctx, rows)
          if (ctx.connection) await runLoad(ctx)
        } catch (error) {
          reportError(ctx, error)
        } finally {
          endAction(ctx, flag)
        }
        return jsonState(ctx)
      }

    const mainAction =
      (flag: 'play' | 'queue' | 'playlist', command: (current: WindowContext) => Promise<number>) =>
      async (_payload: null, window: Handle): Promise<Json> => {
        const ctx = stateFor(window)
        if (beginAction(ctx, flag)) return jsonState(ctx)
        try {
          const count = await command(selected(ctx))
          if (flag === 'play') setNotice(ctx, count ? '' : '请先匹配歌曲。')
          else if (flag === 'queue') setNotice(ctx, count ? `已加入队列（${count} 首）` : '请先匹配歌曲。')
          else setNotice(ctx, count ? `已添加到歌单（${count} 首）` : '请先匹配歌曲。')
        } catch (error) {
          reportError(ctx, error)
        } finally {
          endAction(ctx, flag)
        }
        return jsonState(ctx)
      }

    const startSettingsConfirm =
      (action: 'clear' | 'remove') =>
      (_payload: null, window: Handle): Json => {
        const ctx = stateFor(window)
        if (!ctx.settings.open) return jsonState(ctx)
        ctx.settings.confirmAction = action
        ctx.settings.confirmNote = action === 'clear' ? SETTINGS_CLEAR_NOTE : SETTINGS_REMOVE_NOTE
        ctx.settings.confirmVisible = true
        return jsonState(ctx)
      }

    const resultAction =
      (preview: boolean) =>
      async (payload: number, window: Handle): Promise<Json> => {
        const ctx = stateFor(window)
        const index = indexPayload(payload)
        const key = `${preview ? 'resultPreview' : 'resultSelect'}:${index ?? ''}`
        if (beginAction(ctx, key)) return jsonState(ctx)
        try {
          const search = ctx.replacement
          if (search && index !== undefined) await resolveReplacementFlow(ctx, search, index, preview)
        } finally {
          endAction(ctx, key)
        }
        return jsonState(ctx)
      }

    const partAction =
      (preview: boolean) =>
      async (payload: number, window: Handle): Promise<Json> => {
        const ctx = stateFor(window)
        const index = indexPayload(payload)
        const key = `${preview ? 'partPreview' : 'partSelect'}:${index ?? ''}`
        if (beginAction(ctx, key)) return jsonState(ctx)
        try {
          const search = ctx.replacement
          if (search && index !== undefined) await replacementPartFlow(ctx, search, index, preview)
        } finally {
          endAction(ctx, key)
        }
        return jsonState(ctx)
      }

    return {
      handlers: {
        selectSource: async (payload, window) => {
          const ctx = stateFor(window)
          const ref = stringPayload(payload)
          if (ctx.connection === ref) return jsonState(ctx)
          const previous = ctx.connection
          ctx.connection = ref
          const token = ++ctx.revision
          show(ctx, [], false)
          try {
            await selectBackend(ref)
          } catch (error) {
            if (token !== ctx.revision) return jsonState(ctx)
            ctx.connection = previous
            await runLoad(ctx)
            if (ctx.revision === token + 1) setNotice(ctx, errorMessage(error) || '暂时无法切换推荐源。', {retry: true})
            return jsonState(ctx)
          }
          if (token === ctx.revision) await runLoad(ctx)
          return jsonState(ctx)
        },
        connect: connectAction('connect'),
        addSource: connectAction('addSource'),
        playAll: mainAction('play', current => playDaily(current)),
        playRow: async (payload, window) => {
          const ctx = stateFor(window)
          const id = stringPayload(payload)
          const key = `playRow:${id}`
          if (beginAction(ctx, key)) return jsonState(ctx)
          try {
            const count = await playDaily(selected(ctx), id)
            setNotice(ctx, count ? '' : '没有匹配到可播放的视频。')
          } catch (error) {
            reportError(ctx, error)
          } finally {
            endAction(ctx, key)
          }
          return jsonState(ctx)
        },
        queueAll: mainAction('queue', current => queueEntries(current)),
        playlistAll: mainAction('playlist', current => playlistEntries(current)),
        refresh: async (_payload, window) => {
          const ctx = stateFor(window)
          if (beginAction(ctx, 'refresh')) return jsonState(ctx)
          try {
            await runLoad(ctx, true, false)
          } finally {
            endAction(ctx, 'refresh')
          }
          return jsonState(ctx)
        },
        matchAll: async (_payload, window) => {
          const ctx = stateFor(window)
          if (beginAction(ctx, 'matchAll')) return jsonState(ctx)
          try {
            const current = selected(ctx)
            const count = await matchAllBackend(current)
            setNotice(ctx, `已匹配 ${count} 首歌曲。`)
          } catch (error) {
            reportError(ctx, error)
          } finally {
            endAction(ctx, 'matchAll')
          }
          return jsonState(ctx)
        },
        openSettings: (_payload, window) => {
          const ctx = stateFor(window)
          ctx.settings = {
            open: true,
            label: ctx.sources.find(row => row.ref === ctx.connection)?.label ?? '',
            inputKey: ++ctx.settingsKey,
            status: '',
            confirmVisible: false,
            confirmNote: ''
          }
          return jsonState(ctx)
        },
        settingsInput: (payload, window) => {
          const ctx = stateFor(window)
          if (ctx.settings.open && typeof payload === 'string') ctx.settings.label = payload
          return jsonState(ctx)
        },
        settingsSave: async (payload, window) => {
          const ctx = stateFor(window)
          const label = typeof payload === 'string' ? payload : ctx.settings.label
          const key = `settingsSave:${label}`
          if (!ctx.settings.open || beginAction(ctx, key)) return jsonState(ctx)
          ctx.settings.label = label
          try {
            const rows = await manageSource({connection: ctx.connection, action: 'rename', label})
            applySources(ctx, rows)
            ctx.settings.status = '已保存显示名称。'
          } catch (error) {
            ctx.settings.status = errorText(error)
          } finally {
            endAction(ctx, key)
          }
          return jsonState(ctx)
        },
        settingsClear: startSettingsConfirm('clear'),
        settingsRemove: startSettingsConfirm('remove'),
        settingsConfirmCancel: (_payload, window) => {
          const ctx = stateFor(window)
          if (ctx.settings.open) ctx.settings.confirmVisible = false
          return jsonState(ctx)
        },
        settingsConfirmApply: async (_payload, window) => {
          const ctx = stateFor(window)
          const action = ctx.settings.confirmAction
          const key = `settingsApply:${action ?? ''}`
          if (!ctx.settings.open || !ctx.settings.confirmVisible || !action || beginAction(ctx, key))
            return jsonState(ctx)
          let resultCtx = ctx
          try {
            const rows = await manageSource({connection: ctx.connection, action})
            const next = windows.get(window) ?? stateFor(window)
            applySources(next, rows)
            next.settings.open = false
            await runLoad(next)
            resultCtx = next
          } catch (error) {
            ctx.settings.status = errorText(error)
            resultCtx = ctx
          } finally {
            endAction(resultCtx === ctx ? ctx : resultCtx, key)
          }
          return jsonState(resultCtx)
        },
        settingsClose: (_payload, window) => {
          const ctx = stateFor(window)
          ctx.settings.open = false
          return jsonState(ctx)
        },
        diagnose: async (_payload, window) => {
          const ctx = stateFor(window)
          if (beginAction(ctx, 'diagnose')) return jsonState(ctx)
          resetDiagnostic(ctx)
          const operation = ctx.diagnosticOperation
          try {
            const current = selected(ctx)
            const connection = current.loadedConnection
            if (!connection) throw new Error('先选择网易云账号')
            const signal = current.abort.signal
            const [entitlement, songs] = await Promise.allSettled([
              sdk.accounts.request({route: 'netease.account-entitlement', connection}, {signal}),
              sdk.accounts.request({route: 'netease.daily-songs-diagnostic', connection}, {signal})
            ])
            if (ctx.closed || ctx.diagnosticOperation !== operation || ctx.loadedConnection !== connection)
              return jsonState(ctx)
            const accountStatus =
              entitlement.status === 'fulfilled' ? accountEntitlementStatus(entitlement.value.data) : 'unknown'
            const summary = songs.status === 'fulfilled' ? dailySongsDiagnosticSummary(songs.value.data) : null
            ctx.diagnostic = {
              open: true,
              accountStatus,
              songTotal: summary?.total ?? null,
              songMarked: summary?.marked ?? null
            }
          } catch (error) {
            reportError(ctx, error)
          } finally {
            if (ctx.diagnosticOperation === operation) endAction(ctx, 'diagnose')
          }
          return jsonState(ctx)
        },
        diagnosticClose: (_payload, window) => {
          const ctx = stateFor(window)
          resetDiagnostic(ctx)
          return jsonState(ctx)
        },
        rowQueue: async (payload, window) => {
          const ctx = stateFor(window)
          const id = stringPayload(payload)
          const key = `rowQueue:${id}`
          if (beginAction(ctx, key)) return jsonState(ctx)
          try {
            const current = selected(ctx)
            const count = await queueEntries(current, id)
            setNotice(ctx, count ? '已加入队列。' : '没有匹配到可加入队列的视频。')
          } catch (error) {
            reportError(ctx, error)
          } finally {
            endAction(ctx, key)
          }
          return jsonState(ctx)
        },
        rowMatch: async (payload, window) => {
          const ctx = stateFor(window)
          const id = stringPayload(payload)
          const key = `rowMatch:${id}`
          if (beginAction(ctx, key)) return jsonState(ctx)
          try {
            const current = selected(ctx)
            const song = findSong(current, id)
            const track = await trackFor(current, song)
            paintMatch(ctx, id, track?.title, Boolean(track))
          } catch (error) {
            reportError(ctx, error)
          } finally {
            endAction(ctx, key)
          }
          return jsonState(ctx)
        },
        openReplacement: async (payload, window) => {
          const ctx = stateFor(window)
          const id = stringPayload(payload)
          const key = `openReplacement:${id}`
          if (beginAction(ctx, key)) return jsonState(ctx)
          try {
            const song = ctx.songs?.find(item => item.id === id)
            if (!song) return jsonState(ctx)
            closeReplacementInternal(ctx)
            const query = [song.title, song.artists?.[0]].filter(Boolean).join(' ').slice(0, 512)
            const search: ReplacementSearch = {
              songId: id,
              revision: ctx.revision,
              operation: 0,
              draftQuery: query,
              searchQuery: '',
              abort: new AbortController(),
              candidates: new Set(),
              choices: new Map(),
              results: [],
              busy: false,
              saving: false,
              status: '',
              error: '',
              queryKey: ++ctx.replacementKey
            }
            ctx.replacement = search
            await Promise.all([hydrateArtworks(ctx, [song]), performReplacementSearch(ctx, search, query, false)])
          } finally {
            endAction(ctx, key)
          }
          return jsonState(ctx)
        },
        replacementClose: (_payload, window) => {
          const ctx = stateFor(window)
          if (!ctx.replacement || ctx.replacement.saving) return jsonState(ctx)
          closeReplacementInternal(ctx)
          return jsonState(ctx)
        },
        replacementInput: (payload, window) => {
          const ctx = stateFor(window)
          if (ctx.replacement && !ctx.replacement.saving && typeof payload === 'string')
            ctx.replacement.draftQuery = payload
          return jsonState(ctx)
        },
        replacementClear: (_payload, window) => {
          const ctx = stateFor(window)
          if (ctx.replacement && !ctx.replacement.saving) {
            ctx.replacement.draftQuery = ''
            ctx.replacement.queryKey = ++ctx.replacementKey
          }
          return jsonState(ctx)
        },
        replacementSearch: async (payload, window) => {
          const ctx = stateFor(window)
          const search = ctx.replacement
          if (!search) return jsonState(ctx)
          const raw = typeof payload === 'string' ? payload : search.draftQuery
          const key = `replacementSearch:${raw}`
          if (beginAction(ctx, key)) return jsonState(ctx)
          try {
            if (!search.saving && typeof payload === 'string') search.draftQuery = raw
            await performReplacementSearch(ctx, search, raw, false)
          } finally {
            endAction(ctx, key)
          }
          return jsonState(ctx)
        },
        replacementMore: async (_payload, window) => {
          const ctx = stateFor(window)
          const search = ctx.replacement
          if (!search || beginAction(ctx, 'replacementMore')) return jsonState(ctx)
          try {
            await performReplacementSearch(ctx, search, search.draftQuery, true)
          } finally {
            endAction(ctx, 'replacementMore')
          }
          return jsonState(ctx)
        },
        replacementResultPreview: resultAction(true),
        replacementResultSelect: resultAction(false),
        replacementPartPreview: partAction(true),
        replacementPartSelect: partAction(false),
        retry: async (_payload, window) => {
          const ctx = stateFor(window)
          if (beginAction(ctx, 'retry')) return jsonState(ctx)
          try {
            if (ctx.retryLabel === '重新登录') {
              const rows = await connectSource()
              applySources(ctx, rows)
              if (ctx.connection) await runLoad(ctx)
            } else {
              await runLoad(ctx, true, false)
            }
          } catch (error) {
            reportError(ctx, error)
          } finally {
            endAction(ctx, 'retry')
          }
          return jsonState(ctx)
        },
        confirmEmpty: async (_payload, window) => {
          const ctx = stateFor(window)
          if (beginAction(ctx, 'confirmEmpty')) return jsonState(ctx)
          try {
            await runLoad(ctx, true, true)
          } finally {
            endAction(ctx, 'confirmEmpty')
          }
          return jsonState(ctx)
        },
        keep: (_payload, window) => {
          const ctx = stateFor(window)
          setNotice(ctx)
          return jsonState(ctx)
        }
      }
    }
  }

  return {
    async activate() {
      sdk.commands.bind('open', async () => {
        const seed = createContext('')
        setNotice(seed, NOTICE_LOADING_SOURCES)
        const handle = await sdk.views.open(VIEW, jsonState(seed))
        const ctx = createContext(handle)
        windows.set(handle, ctx)
        await initialize(ctx)
        await postState(ctx)
        return handle
      })
      sdk.views.handle<DailyActions>(VIEW, model().handlers as never)
      sdk.views.on('slotVisibilityChanged', ({value}) => {
        if (value.id !== VIEW || !value.visible) return
        const [, month, day] = recommendationDay().split('-')
        try {
          void Promise.resolve(
            sdk.views.publishSlot(VIEW, {
              title: '每日推荐',
              description: '网易云音乐',
              label: `${month}/${day}`,
              action: {command: 'open'}
            })
          ).catch(() => undefined)
        } catch {
          /* The published permission set has no views.contribute; keep the static slot contribution. */
        }
      })
      sdk.views.on('closed', ({value}) => {
        if (value.id !== VIEW) return
        const current = windows.get(value.instance)
        if (!current) return
        closeReplacementInternal(current)
        current.abort.abort()
        current.closed = true
        windows.delete(value.instance)
      })
    }
  }
}

export function activate(sdk: Sdk): void {
  void createDailyController(sdk).activate()
}

export type {DailyViewState}
