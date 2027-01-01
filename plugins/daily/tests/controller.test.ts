import {describe, expect, it} from 'vitest'
import {recommendationDay, recommendationDays} from '../src/daily.ts'
import {NOTICE_LOADING_SOURCES, REPLACEMENT_EMPTY_STATUS, SETTINGS_CLEAR_NOTE, TRACK_NOTICE} from '../src/viewState.ts'
import {codedError, expectedSong, setup, type Account} from './harness.ts'

const manualBinding = {bvid: 'BV1example01', cid: 123, matchMode: 'manual'}

describe('daily controller', () => {
  it('shows the connect state until a source is added, then loads and auto-matches the list', async () => {
    const accounts: Account[] = []
    const harness = await setup({
      accounts,
      connect: async () => {
        const account: Account = {provider: 'netease', ref: 'connected-1', label: '我的网易云', state: 'connected'}
        accounts.push(account)
        return account
      }
    })
    const {handle, state} = await harness.open()
    expect(harness.opened[0]?.id).toBe('daily')
    expect(state.showConnect).toBe(true)
    expect(state.showHero).toBe(false)
    expect(state.showSources).toBe(false)
    expect(state.showTracks).toBe(false)
    expect(state.rows).toEqual([])
    expect(harness.posts).toHaveLength(1)
    expect(harness.opened[0]?.state).toMatchObject({notice: {visible: true, message: NOTICE_LOADING_SOURCES}})

    const connected = await harness.act(handle, 'connect', null)
    expect(connected.showConnect).toBe(false)
    expect(connected.showHero).toBe(true)
    expect(connected.showSources).toBe(true)
    expect(connected.showTracks).toBe(true)
    expect(connected.currentSource).toBe('我的网易云')
    expect(connected.selectedSource).toBe('connected-1')
    expect(connected.sources).toEqual([{id: 'connected-1', label: '我的网易云'}])
    expect(connected.rows).toHaveLength(1)
    expect(connected.rows[0]).toMatchObject({
      id: '123',
      title: '一首歌',
      credit: '歌手 · 专辑',
      duration: '4:00',
      matchLabel: '未找到',
      matchTone: 'danger',
      hasVideoTitle: false
    })
    expect(connected.matchedCount).toBe(0)
    expect(connected.totalCount).toBe(1)
    expect(connected.matchCount).toBe('0 / 1 首已匹配')
    expect(connected.showTrackNotice).toBe(false)
    expect(connected.trackNotice).toBe(TRACK_NOTICE)
    expect(connected.notice.visible).toBe(false)
    expect(harness.peek('source-selection-v1', 'connected-1')).toMatchObject({removed: false})
    expect(harness.peek('daily', 'connected-1')).toMatchObject({songs: [expectedSong]})
  })

  it('imports legacy daily snapshots once and reuses the saved day in later windows', async () => {
    const legacy = {day: recommendationDay(), fetchedAt: 100, songs: [{...expectedSong, ...manualBinding}]}
    const harness = await setup({legacy})
    const first = await harness.open()
    expect(first.state.showTracks).toBe(true)
    expect(first.state.rows[0]).toMatchObject({matchLabel: '已匹配', matchTone: 'accent', hasVideoTitle: false})
    expect(first.state.matchedCount).toBe(1)
    expect(first.state.showTrackNotice).toBe(false)
    expect(first.state.dateDay).toBe(recommendationDay().slice(8))
    expect(first.state.dateMonth).toBe(`/ ${recommendationDay().slice(5, 7)}`)
    expect(
      harness.requests
        .filter(request => request.route === 'netease.legacy-daily' && !request.query?.selectionOnly)
        .map(request => request.query?.day)
    ).toEqual(recommendationDays().reverse())
    expect(harness.peek('manual-and-recent')).toMatchObject({
      123: {matchMode: 'manual', bvid: 'BV1example01', cid: 123}
    })

    const second = await harness.open()
    expect(second.state.rows[0]?.matchLabel).toBe('已匹配')
    expect(
      harness.requests.filter(request => request.route === 'netease.legacy-daily' && !request.query?.selectionOnly)
    ).toHaveLength(7)
    expect(harness.requests.filter(request => request.route === 'netease.daily-songs')).toHaveLength(0)
  })

  it('imports the previous week atomically, protects manual picks and retains the latest day offline', async () => {
    const [today, yesterday, earlier, ...older] = recommendationDays()
    const manual = {bvid: 'BV1example01', cid: 123, matchMode: 'manual'}
    const automatic = {bvid: 'BV2example02', cid: 456, matchMode: 'automatic'}
    const snapshots = new Map<string, unknown>([
      [yesterday ?? '', {day: yesterday, fetchedAt: 200, songs: [{...expectedSong, ...automatic}]}],
      [earlier ?? '', {day: earlier, fetchedAt: 100, songs: [{...expectedSong, ...manual}]}],
      [older.at(-1) ?? '', {day: older.at(-1), fetchedAt: 10, songs: [{...expectedSong, id: '124'}]}]
    ])
    const harness = await setup({legacy: (day: string | undefined) => snapshots.get(day ?? ''), upstream: null})
    const {state} = await harness.open()
    expect(state.showTracks).toBe(true)
    expect(state.notice.visible).toBe(true)
    expect(state.notice.tone).toBe('alert')
    expect(state.notice.message).toBe('当前无法更新，正在显示上次加载的推荐。')
    expect(state.notice.retryVisible).toBe(true)
    expect(state.notice.retryLabel).toBe('重试')
    expect(state.dateDay).toBe((yesterday ?? '').slice(8))
    expect(state.rows[0]).toMatchObject({id: '123', matchLabel: '已匹配'})
    expect(harness.peek('daily-history-v1')).toEqual([
      {day: older.at(-1), fetchedAt: 10, songs: [{...expectedSong, id: '124'}]},
      {day: earlier, fetchedAt: 100, songs: [{...expectedSong, ...manual}]}
    ])
    const store = harness.stores.get('local-connection')
    expect(store?.get('daily-history-v1')?.revision).toBe(store?.get('manual-and-recent')?.revision)
    expect(store?.get('daily-history-v1')?.revision).toBe(store?.get('daily')?.revision)
    expect(harness.peek('manual-and-recent')).toMatchObject({123: {matchMode: 'manual'}})

    await harness.open()
    expect(
      harness.requests
        .filter(request => request.route === 'netease.legacy-daily' && !request.query?.selectionOnly)
        .map(request => request.query?.day)
    ).toEqual(recommendationDays(today).reverse())
  })

  it('selects a former preferred account and remembers an explicit change in its partition', async () => {
    const accounts: Account[] = [
      {provider: 'netease', ref: 'one', label: 'one', state: 'connected'},
      {provider: 'netease', ref: 'two', label: 'two', state: 'connected'}
    ]
    const harness = await setup({accounts, preferred: 'two'})
    const {handle, state} = await harness.open()
    expect(state.selectedSource).toBe('two')
    expect(state.currentSource).toBe('two')
    const selected = await harness.act(handle, 'selectSource', 'one')
    expect(selected.selectedSource).toBe('one')
    expect(selected.currentSource).toBe('one')
    expect(harness.stores.get('one')?.get('source-selection-v1')?.value).toMatchObject({selectedAt: expect.any(Number)})
    expect(Number((harness.peek('source-selection-v1', 'one') as {selectedAt: number}).selectedAt)).toBeGreaterThan(1)
    expect(harness.stores.get('two')?.get('source-selection-v1')).toBeUndefined()
  })

  it('renames, clears and removes a source inside the plugin without reimporting cleared legacy data', async () => {
    const legacy = {day: recommendationDay(), fetchedAt: 100, songs: [{...expectedSong, ...manualBinding}]}
    const harness = await setup({legacy})
    const first = await harness.open()
    let state = first.state
    const handle = first.handle
    expect(state.rows[0]?.matchLabel).toBe('已匹配')

    state = await harness.act(handle, 'openSettings', null)
    expect(state.settings).toMatchObject({open: true, label: 'Fixture', inputKey: 1, status: '', confirmVisible: false})
    state = await harness.act(handle, 'settingsInput', ' 主账号 ')
    expect(state.settings.label).toBe(' 主账号 ')
    state = await harness.act(handle, 'settingsSave', ' 主账号 ')
    expect(state.settings.status).toBe('已保存显示名称。')
    expect(state.sources).toEqual([{id: 'local-connection', label: '主账号'}])
    expect(state.currentSource).toBe('主账号')

    state = await harness.act(handle, 'settingsClear', null)
    expect(state.settings.confirmVisible).toBe(true)
    expect(state.settings.confirmNote).toBe(SETTINGS_CLEAR_NOTE)
    state = await harness.act(handle, 'settingsConfirmCancel', null)
    expect(state.settings.confirmVisible).toBe(false)

    await harness.act(handle, 'settingsClear', null)
    state = await harness.act(handle, 'settingsConfirmApply', null)
    expect(state.settings.open).toBe(false)
    expect(state.showHero).toBe(true)
    expect(harness.peek('daily')).toMatchObject({songs: [expectedSong]})
    expect(harness.peek('manual-and-recent')).toBeUndefined()
    expect(harness.peek('daily-history-v1')).toEqual([])
    expect(
      harness.requests.filter(request => request.route === 'netease.legacy-daily' && !request.query?.selectionOnly)
    ).toHaveLength(7)

    await harness.act(handle, 'openSettings', null)
    await harness.act(handle, 'settingsRemove', null)
    state = await harness.act(handle, 'settingsConfirmApply', null)
    expect(state.showConnect).toBe(true)
    expect(state.showHero).toBe(false)
    expect(state.sources).toEqual([])
    expect(harness.peek('source-selection-v1')).toMatchObject({removed: true, selectedAt: 0})

    state = await harness.act(handle, 'connect', null)
    expect(state.showHero).toBe(true)
    expect(state.sources).toEqual([{id: 'local-connection', label: 'Fixture'}])
    expect(harness.peek('source-selection-v1')).toMatchObject({removed: false})
  })

  it('asks before saving an empty daily list and keeps the old list meanwhile', async () => {
    const harness = await setup({
      storageSeed: {
        'local-connection': {
          daily: {day: recommendationDay(), fetchedAt: 100, songs: [expectedSong]},
          'daily-history-v1': []
        }
      },
      upstream: {recommend: []}
    })
    const {handle, state: initial} = await harness.open()
    expect(initial.rows).toHaveLength(1)
    expect(initial.notice.visible).toBe(false)

    const confirm = await harness.act(handle, 'refresh', null)
    expect(confirm.rows).toHaveLength(1)
    expect(confirm.notice).toMatchObject({
      visible: true,
      tone: 'alert',
      retryVisible: false,
      confirmVisible: true,
      keepVisible: true,
      message: '推荐源今天没有返回歌曲。保留现有列表，还是清空今天的推荐？'
    })
    expect(harness.peek('daily')).toMatchObject({songs: [expectedSong]})

    const kept = await harness.act(handle, 'keep', null)
    expect(kept.notice.visible).toBe(false)
    expect(kept.rows).toHaveLength(1)

    await new Promise(resolve => setTimeout(resolve, 260))
    const confirmAgain = await harness.act(handle, 'refresh', null)
    expect(confirmAgain.notice.confirmVisible).toBe(true)
    const accepted = await harness.act(handle, 'confirmEmpty', null)
    expect(accepted.showTracks).toBe(true)
    expect(accepted.rows).toEqual([])
    expect(accepted.showNoSongs).toBe(true)
    expect(accepted.notice.visible).toBe(false)
    expect(accepted.songCount).toBe('0 首')
    expect(harness.peek('daily')).toMatchObject({songs: []})
  })

  it('searches, pages, resolves parts, previews and binds a manual replacement', async () => {
    const first = {
      candidate: 'video-a',
      title: '完整现场',
      uploader: '示例 UP',
      durationMs: 540_000,
      playCount: 128_000,
      artwork: 'cover-a'
    }
    const second = {candidate: 'video-b', title: '另一首', uploader: '', durationMs: 180_000}
    const tracks = [
      {ref: 'first-part', title: '第一首', durationMs: 180_000, source: {videoId: 'BV1example01', partId: '123'}},
      {ref: 'chosen-part', title: '第二首', durationMs: 360_000, source: {videoId: 'BV1example01', partId: '456'}}
    ]
    const queries: {query: string; cursor?: string}[] = []
    const harness = await setup({
      legacy: {day: recommendationDay(), fetchedAt: 100, songs: [expectedSong]},
      catalog: {
        async search(input: {query: string; cursor?: string}) {
          if (input.query !== '不存在') queries.push(input)
          if (input.query === '不存在') return {items: []}
          return input.cursor ? {items: [first, second]} : {items: [first], next: '2'}
        },
        async resolve({candidate}: {candidate: string}) {
          return {tracks: candidate === first.candidate ? tracks : tracks.slice(0, 1)}
        }
      }
    })
    const {handle, state: initial} = await harness.open()
    expect(initial.rows[0]?.matchLabel).toBe('未找到')

    let state = await harness.act(handle, 'openReplacement', '123')
    expect(state.replacement).toMatchObject({
      open: true,
      title: '一首歌',
      artist: '歌手 · 4:00',
      currentVideo: '当前视频：一首歌',
      hasCurrentVideo: true,
      query: '一首歌 歌手',
      queryKey: 1,
      clearVisible: true,
      searchDisabled: false,
      moreVisible: true,
      error: '',
      status: ''
    })
    expect(state.replacement.results).toEqual([
      {
        index: 0,
        title: '完整现场',
        uploader: '示例 UP',
        hasUploader: true,
        facts: '12.8万 次播放 · 9:00',
        hasFacts: true,
        artwork: '',
        hasArtwork: false,
        previewDisabled: false,
        selectDisabled: false,
        partsOpen: false,
        parts: []
      }
    ])

    state = await harness.act(handle, 'replacementMore', null)
    expect(state.replacement.results.map(result => result.title)).toEqual(['完整现场', '另一首'])
    expect(state.replacement.moreVisible).toBe(false)
    expect(state.replacement.results[1]).toMatchObject({
      uploader: '',
      hasUploader: false,
      facts: '3:00',
      hasFacts: true
    })
    expect(queries).toEqual([
      {kind: 'video', query: '一首歌 歌手'},
      {kind: 'video', query: '一首歌 歌手', cursor: '2'}
    ])

    state = await harness.act(handle, 'replacementResultSelect', 0)
    expect(state.replacement.results[0]?.partsOpen).toBe(true)
    expect(state.replacement.results[0]?.parts).toEqual([
      {
        index: 0,
        title: '第一首',
        duration: '3:00',
        hasDuration: true,
        selectLabel: '使用',
        selected: false,
        previewDisabled: false,
        selectDisabled: false
      },
      {
        index: 1,
        title: '第二首',
        duration: '6:00',
        hasDuration: true,
        selectLabel: '使用',
        selected: false,
        previewDisabled: false,
        selectDisabled: false
      }
    ])
    expect(harness.peek('manual-and-recent')).toBeUndefined()

    state = await harness.act(handle, 'replacementPartPreview', 1)
    expect(harness.played).toEqual([{kind: 'play', tracks: ['chosen-part']}])
    expect(state.replacement.open).toBe(true)
    expect(harness.peek('manual-and-recent')).toBeUndefined()

    state = await harness.act(handle, 'replacementPartSelect', 1)
    expect(state.replacement.open).toBe(false)
    expect(state.rows[0]).toMatchObject({
      matchLabel: '已匹配',
      matchTone: 'accent',
      hasVideoTitle: true,
      videoTitle: '第二首'
    })
    expect(harness.peek('manual-and-recent')).toMatchObject({
      123: {bvid: 'BV1example01', cid: 456, matchMode: 'manual'}
    })

    state = await harness.act(handle, 'playRow', '123')
    expect(harness.played.at(-1)).toEqual({kind: 'play', tracks: ['chosen-part'], startAt: 0, enrich: []})
    expect(state.notice.visible).toBe(false)

    state = await harness.act(handle, 'openReplacement', '123')
    expect(state.replacement.query).toBe('一首歌 歌手')
    expect(state.replacement.currentVideo).toBe('当前视频：第二首')
    expect(state.replacement.hasCurrentVideo).toBe(true)

    state = await harness.act(handle, 'replacementClear', null)
    expect(state.replacement.query).toBe('')
    expect(state.replacement.clearVisible).toBe(false)
    expect(state.replacement.searchDisabled).toBe(true)
    expect(state.replacement.queryKey).toBe(3)

    await harness.act(handle, 'replacementSearch', '一首歌 歌手')
    await harness.act(handle, 'replacementMore', null)
    state = await harness.act(handle, 'replacementResultPreview', 1)
    expect(harness.played.at(-1)).toEqual({kind: 'play', tracks: ['first-part']})
    expect(state.replacement.open).toBe(true)
    expect(state.replacement.results[1]?.partsOpen).toBe(false)

    state = await harness.act(handle, 'replacementResultSelect', 1)
    expect(state.replacement.open).toBe(false)
    expect(state.rows[0]).toMatchObject({matchLabel: '已匹配', videoTitle: '第一首'})
    expect(harness.peek('manual-and-recent')).toMatchObject({
      123: {bvid: 'BV1example01', cid: 123, matchMode: 'manual'}
    })

    await harness.act(handle, 'openReplacement', '123')
    state = await harness.act(handle, 'replacementSearch', '不存在')
    expect(state.replacement.status).toBe(REPLACEMENT_EMPTY_STATUS)
    state = await harness.act(handle, 'replacementClose', null)
    expect(state.replacement.open).toBe(false)
  })

  it('uses restored bindings for batch play, queue and playlist before manual rematching', async () => {
    const first = {...expectedSong, ...manualBinding}
    const duplicate = {...first, id: '124', title: '同一个视频'}
    const unmatched = {...expectedSong, id: '125', title: '未匹配的歌曲'}
    const missing = {...first, id: '126', bvid: 'BV2example02'}
    const resolved: string[] = []
    const harness = await setup({
      legacy: {day: recommendationDay(), fetchedAt: 100, songs: [first, duplicate, unmatched, missing]},
      catalog: {
        async resolve({source}: {source: {videoId: string; partId?: string}}) {
          resolved.push(source.videoId)
          if (source.videoId === missing.bvid) throw codedError('not_found', 'missing')
          return {tracks: [{ref: 'saved-track', title: '已保存的视频', source}]}
        },
        matchExternal: async () => ({decision: 'unmatched'})
      }
    })
    const {handle, state: initial} = await harness.open()
    expect(initial.rows.map(item => item.id)).toEqual(['123', '124', '125', '126'])
    expect(initial.rows[2]).toMatchObject({matchLabel: '未找到', matchTone: 'danger'})
    expect(initial.matchedCount).toBe(3)
    expect(resolved).toEqual([])

    let state = await harness.act(handle, 'playAll', null)
    expect(harness.played).toEqual([{kind: 'play', tracks: ['saved-track'], enrich: []}])
    expect(state.notice.visible).toBe(false)

    state = await harness.act(handle, 'queueAll', null)
    expect(harness.queueEdits).toEqual([{revision: 'queue-revision', edit: {kind: 'add', tracks: ['saved-track']}}])
    expect(state.notice.message).toBe('已加入队列（1 首）')

    state = await harness.act(handle, 'playlistAll', null)
    expect(harness.libraryCommits).toEqual([
      {
        operationId: expect.stringMatching(/^daily-\d+-page-1$/),
        actions: [
          {
            kind: 'playlist.add',
            playlist: 'playlist-ref',
            revision: 'playlist-revision',
            tracks: ['saved-track']
          }
        ]
      }
    ])
    expect(state.notice.message).toBe('已添加到歌单（1 首）')
    expect(resolved).toEqual([first.bvid, missing.bvid, missing.bvid, missing.bvid])
  })

  it('starts row playback inside the deduplicated matched queue and excludes unresolved songs', async () => {
    const songs = [
      {...expectedSong, id: '1', bvid: 'BV1example01', cid: 100},
      {...expectedSong, id: '2'},
      {...expectedSong, id: '3', bvid: 'BV1example02', cid: 200, matchMode: 'manual'},
      {...expectedSong, id: '4', bvid: 'BV1example03', cid: 300},
      {...expectedSong, id: '5', bvid: 'BV1example02', cid: 200}
    ]
    const match: {current?: {ref: string; source: {videoId: string; partId: string}}} = {}
    const harness = await setup({
      legacy: {day: recommendationDay(), fetchedAt: 100, songs},
      capabilities: {'metadata.write': {granted: true}, 'lyrics.write': {granted: true}},
      catalog: {
        resolve: async ({source}: {source: {videoId: string; partId?: string}}) => ({
          tracks: [{ref: source.partId ?? '', source}]
        }),
        matchExternal: async (
          _song: unknown,
          {origin, candidate}: {origin: {recordId: string}; candidate?: string}
        ) => {
          if (candidate) return {enrichmentEvidence: origin.recordId, revision: 'preserve-existing-edits'}
          if (!match.current) return {decision: 'unmatched'}
          return {decision: 'matched', chosen: match.current.ref, candidates: [{track: match.current}]}
        }
      }
    })
    const {handle} = await harness.open()
    let state = await harness.act(handle, 'playRow', '2')
    expect(state.notice.message).toBe('没有匹配到可播放的视频。')
    expect(harness.played).toEqual([])

    state = await harness.act(handle, 'playRow', '3')
    const evidence = (track: string, id: string) => ({
      track,
      evidence: id,
      revision: 'preserve-existing-edits',
      fields: ['metadata', 'lyrics']
    })
    expect(harness.played).toEqual([
      {
        kind: 'play',
        tracks: ['100', '200', '300'],
        startAt: 1,
        enrich: [evidence('100', '1'), evidence('200', '3'), evidence('300', '4')]
      }
    ])
    expect(state.notice.visible).toBe(false)

    match.current = {ref: '400', source: {videoId: 'BV1example04', partId: '400'}}
    state = await harness.act(handle, 'playRow', '2')
    const second = harness.played[1] as {tracks: string[]; startAt: number; enrich: unknown[]}
    expect(second.tracks).toEqual(['100', '400', '200', '300'])
    expect(second.startAt).toBe(1)
    expect(second.enrich[1]).toEqual(evidence('400', '2'))
    expect(state.notice.visible).toBe(false)
    expect(harness.peek('manual-and-recent')).toMatchObject({
      '2': {bvid: 'BV1example04', cid: 400, matchMode: 'automatic'}
    })
  })

  it('keeps a duplicate song evidence when it is played directly', async () => {
    const first = {...expectedSong, ...manualBinding}
    const second = {...first, id: '124', title: '第二个歌曲条目'}
    const track = {ref: 'saved-track', title: '已保存的视频', source: {videoId: 'BV1example01', partId: '123'}}
    const songs: [string, string][] = []
    const harness = await setup({
      legacy: {day: recommendationDay(), songs: [first, second]},
      catalog: {
        resolve: async () => ({tracks: [track]}),
        matchExternal: async (song: unknown, {origin}: {origin: {recordId: string}}) => {
          songs.push([origin.recordId, (song as {title: string}).title])
          return {enrichmentEvidence: origin.recordId, revision: 'stored-revision'}
        }
      },
      capabilities: {'lyrics.write': {granted: true}}
    })
    const {handle} = await harness.open()
    await harness.act(handle, 'playAll', null)
    await harness.act(handle, 'playRow', '124')
    expect(songs).toEqual([
      ['123', '一首歌'],
      ['124', '第二个歌曲条目']
    ])
    const last = harness.played.at(-1) as {
      tracks: string[]
      startAt: number
      enrich: {evidence: string; fields: string[]}[]
    }
    expect(last.tracks).toEqual(['saved-track'])
    expect(last.startAt).toBe(0)
    expect(last.enrich).toEqual([
      {track: 'saved-track', evidence: '124', revision: 'stored-revision', fields: ['lyrics']}
    ])
  })

  it('reestablishes cached enrichment provenance once across queue, play and playlist', async () => {
    const track = {ref: 'saved-track', source: {videoId: 'BV1example01', partId: '123'}}
    const requestCounts: number[] = []
    const harness = await setup({
      storageSeed: {
        'local-connection': {
          daily: {day: recommendationDay(), fetchedAt: 100, songs: [expectedSong]},
          'manual-and-recent': {123: {bvid: track.source.videoId, cid: 123, matchMode: 'manual', at: 1}},
          'daily-history-v1': []
        }
      },
      capabilities: {'metadata.write': {granted: true}, 'lyrics.write': {granted: true}},
      upstream: {recommend: [expectedSong]},
      catalog: {
        resolve: async () => ({tracks: [track]}),
        matchExternal: async (
          song: unknown,
          options: {origin: {recordId: string; connection: string}; candidate?: string}
        ) => {
          expect(song).toEqual({title: '一首歌', artists: ['歌手'], album: '专辑', durationMs: 240000})
          expect(options.origin).toEqual({provider: 'netease', recordId: '123', connection: 'local-connection'})
          expect(options.candidate).toBe(track.ref)
          requestCounts.push(harness.requests.filter(request => request.route === 'netease.daily-songs').length)
          return requestCounts.at(-1) ? {enrichmentEvidence: 'verified', revision: 'stored-revision'} : {}
        }
      }
    })
    const {handle, state: initial} = await harness.open()
    expect(initial.rows[0]?.matchLabel).toBe('已匹配')
    expect(requestCounts).toEqual([])

    await harness.act(handle, 'rowQueue', '123')
    await harness.act(handle, 'playRow', '123')
    await harness.act(handle, 'playlistAll', null)
    const edit = {track: track.ref, evidence: 'verified', revision: 'stored-revision', fields: ['metadata', 'lyrics']}
    const queue = harness.queueEdits[0] as {edit: {enrich: unknown[]}}
    const play = harness.played[0] as {enrich: unknown[]}
    const commit = harness.libraryCommits[0] as {actions: unknown[]}
    expect(queue.edit.enrich).toEqual([edit])
    expect(play.enrich).toEqual([edit])
    expect(commit.actions[0]).toEqual({kind: 'track.enrich', ...edit, skipIfChanged: true})
    expect(requestCounts).toEqual([0, 0, 1, 1, 1])
    expect(harness.requests.filter(request => request.route === 'netease.daily-songs')).toHaveLength(1)
    expect(
      harness.requests.filter(request => request.route === 'netease.legacy-daily' && !request.query?.selectionOnly)
    ).toHaveLength(1)
  })

  it('prepares enrichment for the 31st matched song when saving the whole list', async () => {
    const songs = Array.from({length: 31}, (_, index) => ({
      ...expectedSong,
      id: String(index + 1),
      bvid: `BV1example${String(index).padStart(2, '0')}`,
      cid: 123,
      matchMode: 'manual'
    }))
    const harness = await setup({
      legacy: {day: recommendationDay(), songs},
      capabilities: {'metadata.write': {granted: true}, 'lyrics.write': {granted: true}},
      catalog: {
        resolve: async ({source}: {source: {videoId: string}}) => ({
          tracks: [{ref: source.videoId, source}]
        }),
        matchExternal: async (_song: unknown, {origin}: {origin: {recordId: string}}) => ({
          enrichmentEvidence: origin.recordId,
          revision: 'stored-revision'
        })
      }
    })
    const {handle} = await harness.open()
    const state = await harness.act(handle, 'playlistAll', null)
    expect(state.notice.message).toBe('已添加到歌单（31 首）')
    const commit = harness.libraryCommits[0] as {actions: {kind: string; evidence?: string; skipIfChanged?: boolean}[]}
    expect(commit.actions).toHaveLength(32)
    expect(commit.actions.slice(0, -1).map(action => [action.evidence, action.skipIfChanged])).toEqual(
      songs.map(({id}) => [id, true])
    )
    expect(commit.actions.at(-1)).toMatchObject({kind: 'playlist.add', tracks: songs.map(song => song.bvid)})
  })

  it('leaves songs pending when auto matching is rate limited and still allows explicit matching', async () => {
    const requested: string[] = []
    const track = {ref: 'result', title: '匹配成功', source: {videoId: 'BV2example02', partId: '456'}}
    const retryAtMs = Date.now() + 120_000
    const harness = await setup({
      legacy: {day: recommendationDay(), fetchedAt: 100, songs: [expectedSong]},
      catalog: {
        matchExternal: async (song: {title: string}) => {
          requested.push(song.title)
          if (requested.length === 1) throw codedError('rate_limited', 'limited', {retryAtMs})
          return {decision: 'matched', chosen: track.ref, candidates: [{track}]}
        }
      }
    })
    const {handle, state: initial} = await harness.open()
    expect(requested).toEqual(['一首歌'])
    expect(initial.rows[0]).toMatchObject({matchLabel: '待匹配', matchTone: 'secondary'})
    expect(initial.matchedCount).toBe(0)
    expect(initial.notice.visible).toBe(false)

    const matched = await harness.act(handle, 'rowMatch', '123')
    expect(matched.rows[0]).toMatchObject({
      matchLabel: '已匹配',
      matchTone: 'accent',
      hasVideoTitle: true,
      videoTitle: '匹配成功'
    })
    expect(matched.matchedCount).toBe(1)
    expect(harness.peek('manual-and-recent')).toMatchObject({
      123: {bvid: 'BV2example02', cid: 456, matchMode: 'automatic'}
    })
  })

  it('matches all songs explicitly and reports the final count', async () => {
    const legacy = {
      day: recommendationDay(),
      fetchedAt: 100,
      songs: [expectedSong, {...expectedSong, id: '124', title: '第二首'}]
    }
    const track = {ref: 'result', title: '匹配成功', source: {videoId: 'BV2example02', partId: '456'}}
    let allowMatch = false
    const harness = await setup({
      legacy,
      catalog: {
        matchExternal: async () => {
          if (!allowMatch) return {decision: 'unmatched'}
          return {decision: 'matched', chosen: track.ref, candidates: [{track}]}
        }
      }
    })
    const {handle, state: initial} = await harness.open()
    expect(initial.rows.every(item => item.matchLabel === '未找到')).toBe(true)
    allowMatch = true
    const state = await harness.act(handle, 'matchAll', null)
    expect(state.notice.message).toBe('已匹配 2 首歌曲。')
    expect(state.rows.every(item => item.matchLabel === '已匹配')).toBe(true)
    expect(state.matchedCount).toBe(2)
  })

  it('drops repeated dangerous clicks that arrive immediately after a completed action', async () => {
    const harness = await setup({
      legacy: {day: recommendationDay(), fetchedAt: 100, songs: [{...expectedSong, ...manualBinding}]}
    })
    const {handle} = await harness.open()
    await harness.act(handle, 'playAll', null)
    const duplicate = await harness.act(handle, 'playAll', null)
    expect(harness.played).toHaveLength(1)
    expect(duplicate.showHero).toBe(true)
  })

  it('hydrates album covers as artwork handles and falls back to resolved track artwork', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])
    const song = {...expectedSong, cover: 'https://p1.music.126.net/art/42.jpg'}
    const track = {
      ref: 'saved-track',
      title: '视频',
      artwork: 'video-artwork',
      source: {videoId: 'BV1example01', partId: '123'}
    }
    const harness = await setup({
      legacy: {day: recommendationDay(), fetchedAt: 100, songs: [song]},
      http: {
        request: async ({url}: {url: string}) => {
          if (!url.startsWith('https://p1.music.126.net/')) throw codedError('invalid_argument', 'bad url')
          return {status: 200, data: png}
        }
      },
      catalog: {
        resolve: async () => ({tracks: [track]}),
        matchExternal: async () => ({decision: 'unmatched'})
      }
    })
    const {state: initial} = await harness.open()
    expect(harness.httpRequests).toEqual(['https://p1.music.126.net/art/42.jpg?param=160y160'])
    expect(harness.artworkCalls).toEqual([{bytes: png, mime: 'image/png'}])
    expect(initial.rows[0]).toMatchObject({hasArtwork: true, artwork: 'artwork-1'})

    const denied = await setup({
      legacy: {
        day: recommendationDay(),
        fetchedAt: 100,
        songs: [{...expectedSong, ...manualBinding, cover: 'https://p1.music.126.net/art/42.jpg'}]
      },
      catalog: {
        resolve: async () => ({tracks: [track]}),
        matchExternal: async () => ({decision: 'unmatched'})
      }
    })
    const {handle, state: noAlbum} = await denied.open()
    expect(noAlbum.rows[0]).toMatchObject({hasArtwork: false, artwork: ''})
    expect(noAlbum.notice.visible).toBe(false)
    const played = await denied.act(handle, 'playRow', '123')
    expect(played.rows[0]).toMatchObject({hasArtwork: true, artwork: 'video-artwork', matchLabel: '已匹配'})

    const invalid = await setup({
      legacy: {
        day: recommendationDay(),
        fetchedAt: 100,
        songs: [{...expectedSong, cover: 'https://p5.music.126.net/art.jpg'}]
      }
    })
    await invalid.open()
    expect(invalid.httpRequests).toEqual([])
    expect(invalid.artworkCalls).toEqual([])
  })

  it('requests both read-only diagnostic routes and shows only a summary without persisting data', async () => {
    const harness = await setup()
    const {handle, state: initial} = await harness.open()
    const store = harness.stores.get('local-connection')
    const entriesBefore = [...(store ?? new Map()).entries()].map(([key, entry]) => [
      key,
      {revision: entry.revision, value: structuredClone(entry.value)}
    ])
    const httpBefore = harness.httpRequests.length

    const state = await harness.act(handle, 'diagnose', null)
    expect(state.diagnostic).toEqual({
      open: true,
      accountStatus: 'active',
      songTotal: 2,
      songMarked: 1
    })
    expect(state.notice).toEqual(initial.notice)
    expect(state.rows).toEqual(initial.rows)
    expect(JSON.stringify(state)).not.toMatch(/vipRights|cookie|token|dailySongs/)
    expect(harness.httpRequests).toHaveLength(httpBefore)
    expect(
      [...(harness.stores.get('local-connection') ?? new Map()).entries()].map(([key, entry]) => [
        key,
        {revision: entry.revision, value: structuredClone(entry.value)}
      ])
    ).toEqual(entriesBefore)
    const requests = harness.requests.filter(
      request => request.route === 'netease.account-entitlement' || request.route === 'netease.daily-songs-diagnostic'
    )
    expect(requests.map(request => request.route)).toEqual([
      'netease.account-entitlement',
      'netease.daily-songs-diagnostic'
    ])
    for (const request of requests) {
      expect(request.connection).toBe('local-connection')
      expect(request.query).toBeUndefined()
    }

    const closed = await harness.act(handle, 'diagnosticClose', null)
    expect(closed.diagnostic).toEqual({
      open: false,
      accountStatus: 'unknown',
      songTotal: null,
      songMarked: null
    })
  })

  it('degrades diagnostic summary fields independently when a route fails or returns malformed data', async () => {
    const denied = await setup({
      diagnostic: {
        entitlement: () => {
          throw codedError('permission_denied', 'denied')
        }
      }
    })
    const first = await denied.open()
    let state = await denied.act(first.handle, 'diagnose', null)
    expect(state.diagnostic).toEqual({
      open: true,
      accountStatus: 'unknown',
      songTotal: 2,
      songMarked: 1
    })
    expect(state.notice.visible).toBe(false)

    const songsFailed = await setup({
      diagnostic: {
        songs: async () => {
          throw codedError('rate_limited', 'busy')
        }
      }
    })
    const second = await songsFailed.open()
    state = await songsFailed.act(second.handle, 'diagnose', null)
    expect(state.diagnostic).toEqual({
      open: true,
      accountStatus: 'active',
      songTotal: null,
      songMarked: null
    })
    expect(state.notice.visible).toBe(false)

    const malformed = await setup({
      diagnostic: {
        entitlement: {profile: {vipType: 'unknown'}},
        songs: {data: {dailySongs: {}}}
      }
    })
    const third = await malformed.open()
    state = await malformed.act(third.handle, 'diagnose', null)
    expect(state.diagnostic).toEqual({
      open: true,
      accountStatus: 'unknown',
      songTotal: null,
      songMarked: null
    })
  })

  it('drops late diagnostic results and failures after switching sources', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const accounts: Account[] = [
      {provider: 'netease', ref: 'one', label: 'One', state: 'connected'},
      {provider: 'netease', ref: 'two', label: 'Two', state: 'connected'}
    ]
    const harness = await setup({
      accounts,
      preferred: 'one',
      diagnostic: {
        entitlement: async ({connection}) => {
          if (connection === 'one') {
            await gate
            throw codedError('auth_required', 'expired')
          }
          return {profile: {vipType: 0, vipRights: {associator: {rights: false}}}}
        },
        songs: async ({connection}) => {
          if (connection === 'one') {
            await gate
            throw codedError('stale_context', 'late')
          }
          return {
            data: {
              dailySongs: [
                {fee: 1, privilege: {fee: 1}},
                {fee: 0, privilege: {fee: 0}}
              ]
            }
          }
        }
      }
    })
    const {handle, state: opened} = await harness.open()
    expect(opened.selectedSource).toBe('one')

    const pending = harness.act(handle, 'diagnose', null)
    await Promise.resolve()
    const switched = await harness.act(handle, 'selectSource', 'two')
    expect(switched.selectedSource).toBe('two')
    expect(switched.diagnostic.open).toBe(false)
    release()
    const late = await pending
    expect(late.diagnostic).toEqual({
      open: false,
      accountStatus: 'unknown',
      songTotal: null,
      songMarked: null
    })
    expect(late.notice.visible).toBe(false)

    const current = await harness.act(handle, 'diagnose', null)
    expect(current.diagnostic).toEqual({
      open: true,
      accountStatus: 'inactive',
      songTotal: 2,
      songMarked: 1
    })
  })

  it('keeps the latest diagnostic response when concurrent requests finish out of order', async () => {
    let releaseFirst!: () => void
    const firstGate = new Promise<void>(resolve => {
      releaseFirst = resolve
    })
    let entitlementCalls = 0
    let songCalls = 0
    const harness = await setup({
      diagnostic: {
        entitlement: async () => {
          const call = ++entitlementCalls
          if (call === 1) {
            await firstGate
            return {profile: {vipType: 11}}
          }
          return {profile: {vipType: 0, vipRights: {associator: {rights: false}}}}
        },
        songs: async () => {
          const call = ++songCalls
          if (call === 1) return {data: {dailySongs: [{fee: 1, privilege: {fee: 1}}]}}
          return {
            data: {
              dailySongs: [
                {fee: 1, privilege: {fee: 1}},
                {fee: 0, privilege: {fee: 0}},
                {fee: 1, privilege: {fee: 0}}
              ]
            }
          }
        }
      }
    })
    const {handle} = await harness.open()
    const first = harness.act(handle, 'diagnose', null)
    await Promise.resolve()
    const second = await harness.act(handle, 'diagnose', null)
    expect(second.diagnostic).toEqual({
      open: true,
      accountStatus: 'inactive',
      songTotal: 3,
      songMarked: 2
    })
    releaseFirst()
    const late = await first
    expect(late.diagnostic).toEqual(second.diagnostic)
    expect(harness.requests.filter(request => request.route === 'netease.account-entitlement')).toHaveLength(2)
  })

  it('keeps the directory browse provider independent of the standard page', async () => {
    const played: unknown[] = []
    const protocols = {'standard-ui': 1, 'player.queue-entries': 1}
    const songs = [
      {...expectedSong, ...manualBinding},
      {...expectedSong, id: '456', title: '同一首歌', cover: 'https://p1.music.126.net/a/b.jpg'}
    ]
    const harness = await setup({
      protocols,
      legacy: {day: recommendationDay(), songs},
      player: {
        playList: async (value: unknown) => {
          played.push(value)
        }
      }
    })
    const {handle} = await harness.open()
    expect(harness.browse).toBeTypeOf('function')
    // The standard page opens first; the directory snapshot is remembered on playback.
    await harness.act(handle, 'playRow', '456')
    expect(played).toHaveLength(1)
    const request = played[0] as {snapshot: string; sourceEntryId: string}
    expect(request.sourceEntryId).toBe('456')
    const list = (await harness.browse?.({input: {directory: request.snapshot, limit: 1}})) as {
      total: number
      items: {sourceEntryId: string; playback: {kind: string; source?: {partId?: string}}; artworkUrls?: string[]}[]
      next?: string
    }
    expect(list.total).toBe(2)
    expect(list.items[0]?.playback.source?.partId).toBe('123')
    const tail = (await harness.browse?.({
      input: {directory: request.snapshot, cursor: list.next, limit: 1}
    })) as typeof list
    expect(tail.items[0]?.sourceEntryId).toBe('456')
    expect(tail.items[0]?.playback.kind).toBe('match')
    expect(tail.items[0]?.artworkUrls).toEqual(['https://p1.music.126.net/a/b.jpg?param=160y160'])
    expect(harness.slots).toEqual([])
    for (const listener of harness.events.get('slotVisibilityChanged') ?? [])
      listener({value: {id: 'daily', visible: true}})
    expect(harness.slots).toEqual([
      {
        title: '每日推荐',
        description: '网易云音乐',
        label: expect.stringMatching(/^\d{2}\/\d{2}$/),
        action: {command: 'open'}
      }
    ])
  })
})
