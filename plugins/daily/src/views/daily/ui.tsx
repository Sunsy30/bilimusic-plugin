import {Artwork, Button, Input, Menu, Stack, Tabs, Text} from '@bilimusic/plugin-ui/preact'
import {defineStandardView} from '@bilimusic/vite-bmplugin/view'
import {
  NO_SONGS_TEXT,
  REPLACEMENT_PLACEHOLDER,
  REPLACEMENT_SAVING,
  SETTINGS_NOTE,
  type DailyNoticeView,
  type DailyReplacementView,
  type DailyRowView,
  type DailySettingsView,
  type DailyViewState
} from '../../viewState.ts'

type Action = string | {action: string; payload: unknown}

function send(action: string, payload?: unknown): Action {
  return payload === undefined ? action : {action, payload}
}

function emptyNotice(): DailyNoticeView {
  return {
    visible: false,
    message: '',
    tone: 'quiet',
    retryVisible: false,
    retryLabel: '重试',
    retryDisabled: false,
    confirmVisible: false,
    confirmDisabled: false,
    keepVisible: false,
    keepDisabled: false
  }
}

function emptySettings(): DailySettingsView {
  return {
    open: false,
    label: '',
    inputKey: 0,
    status: '',
    confirmVisible: false,
    confirmNote: '',
    saveDisabled: false,
    clearDisabled: false,
    removeDisabled: false,
    cancelConfirmDisabled: false,
    applyDisabled: false
  }
}

function emptyReplacement(): DailyReplacementView {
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

function Notice({notice}: {notice: DailyNoticeView}) {
  if (!notice.visible) return null
  return (
    <Stack direction="row" gap="small">
      <Text value={notice.message} tone={notice.tone === 'alert' ? 'danger' : 'secondary'} />
      {notice.retryVisible ? (
        <Button
          label={notice.retryLabel}
          tone="secondary"
          disabled={notice.retryDisabled}
          onPress={() => send('retry')}
        />
      ) : null}
      {notice.confirmVisible ? (
        <Button
          label="清空今日列表"
          tone="danger"
          disabled={notice.confirmDisabled}
          onPress={() => send('confirmEmpty')}
        />
      ) : null}
      {notice.keepVisible ? (
        <Button label="保留" tone="secondary" disabled={notice.keepDisabled} onPress={() => send('keep')} />
      ) : null}
    </Stack>
  )
}

function Hero({state}: {state: DailyViewState}) {
  const busy = state.busy
  const matched = state.matchedCount
  const menuItems = [
    {id: 'playlist', label: '添加到歌单', disabled: matched === 0 || busy.playlist},
    {id: 'queue', label: '加入队列', disabled: matched === 0 || busy.queue},
    {id: 'refresh', label: '刷新今日推荐', disabled: busy.refresh},
    {id: 'match', label: '匹配歌曲', disabled: state.totalCount === matched || busy.matchAll},
    {id: 'manage', label: '推荐源设置'}
  ]
  const onMenu = (selected: string) => {
    if (selected === 'playlist') return send('playlistAll')
    if (selected === 'queue') return send('queueAll')
    if (selected === 'refresh') return send('refresh')
    if (selected === 'match') return send('matchAll')
    if (selected === 'manage') return send('openSettings')
    return send('keep')
  }
  return (
    <Stack direction="row" gap="medium" padding="medium">
      <Stack direction="column" gap="none">
        <Text value={state.dateDay} tone="primary" />
        <Text value={state.dateMonth} tone="secondary" />
      </Stack>
      <Stack direction="column" gap="small">
        <Text value="今日歌单" tone="primary" />
        <Stack direction="row" gap="small">
          <Text value={state.currentSource} tone="secondary" />
          <Text value={state.matchCount} tone="secondary" />
        </Stack>
      </Stack>
      <Stack direction="row" gap="small">
        <Button label="播放全部" tone="primary" disabled={matched === 0 || busy.play} onPress={() => send('playAll')} />
        <Menu label="更多推荐操作" items={menuItems} onSelect={onMenu} />
      </Stack>
    </Stack>
  )
}

function Sources({state}: {state: DailyViewState}) {
  return (
    <Stack direction="row" gap="small">
      <Tabs
        items={state.sources.map(source => ({id: source.id, label: source.label}))}
        selected={state.selectedSource}
        onChange={value => send('selectSource', value)}
      />
      <Button label="添加推荐源" tone="secondary" disabled={state.busy.addSource} onPress={() => send('addSource')} />
    </Stack>
  )
}

function ConnectState({state}: {state: DailyViewState}) {
  return (
    <Stack direction="column" gap="small" padding="large">
      <Text value="连接网易云音乐" tone="primary" />
      <Text value="在这里查看你的每日推荐。" tone="secondary" />
      <Button label="添加推荐源" tone="primary" disabled={state.busy.connect} onPress={() => send('connect')} />
    </Stack>
  )
}

function Row({row, index}: {row: DailyRowView; index: number}) {
  return (
    <Stack key={row.id} direction="row" gap="small" padding="small">
      <Button
        label={String(index + 1)}
        tone="secondary"
        disabled={row.playDisabled}
        onPress={() => send('playRow', row.id)}
      />
      {row.hasArtwork ? <Artwork artwork={row.artwork} label={row.title} shape="avatar" /> : null}
      <Stack direction="column" gap="none">
        <Text value={row.title} tone="primary" lines={1} />
        <Text value={row.credit} tone="secondary" lines={1} />
      </Stack>
      <Stack direction="column" gap="none">
        <Text value={row.matchLabel} tone={row.matchTone} />
        {row.hasVideoTitle ? <Text value={row.videoTitle} tone="secondary" lines={1} /> : null}
      </Stack>
      <Text value={row.duration} tone="secondary" />
      <Menu
        label="歌曲操作"
        items={[
          {id: 'queue', label: '加入队列', disabled: row.queueDisabled},
          {id: 'match', label: '匹配歌曲', disabled: row.matchDisabled}
        ]}
        onSelect={selected => (selected === 'queue' ? send('rowQueue', row.id) : send('rowMatch', row.id))}
      />
      <Button label="更换" tone="secondary" onPress={() => send('openReplacement', row.id)} />
    </Stack>
  )
}

function Tracks({state}: {state: DailyViewState}) {
  return (
    <Stack direction="column" gap="small">
      <Stack direction="row" gap="small">
        <Stack direction="column" gap="none">
          <Text value="TODAY'S PICKS" tone="secondary" />
          <Text value="今日歌曲" tone="primary" />
        </Stack>
        <Text value={state.songCount} tone="secondary" />
      </Stack>
      {state.showTrackNotice ? <Text value={state.trackNotice} tone="secondary" /> : null}
      {state.rows.map((row, index) => (
        <Row key={row.id} row={row} index={index} />
      ))}
      {state.showNoSongs ? <Text value={NO_SONGS_TEXT} tone="secondary" /> : null}
    </Stack>
  )
}

function Settings({settings}: {settings: DailySettingsView}) {
  return (
    <Stack direction="column" gap="small" padding="medium">
      <Stack direction="row" gap="small">
        <Text value="推荐源设置" tone="primary" />
        <Button label="关闭" tone="secondary" onPress={() => send('settingsClose')} />
      </Stack>
      <Stack direction="column" gap="none">
        {settings.inputKey % 2 === 1 ? <Stack direction="column" gap="none" /> : null}
        <Input
          key={settings.inputKey}
          label="显示名称"
          labelPosition="above"
          value={settings.label}
          onInput={value => send('settingsInput', value)}
          onSubmit={value => send('settingsSave', value)}
        />
      </Stack>
      <Button
        label="保存"
        tone="primary"
        disabled={settings.saveDisabled}
        onPress={() => send('settingsSave', settings.label)}
      />
      <Text value={SETTINGS_NOTE} tone="secondary" />
      <Stack direction="row" gap="small">
        <Button
          label="清除推荐缓存"
          tone="secondary"
          disabled={settings.clearDisabled}
          onPress={() => send('settingsClear')}
        />
        <Button
          label="移除此推荐账号"
          tone="danger"
          disabled={settings.removeDisabled}
          onPress={() => send('settingsRemove')}
        />
      </Stack>
      {settings.confirmVisible ? (
        <Stack direction="column" gap="small">
          <Text value={settings.confirmNote} tone="secondary" />
          <Stack direction="row" gap="small">
            <Button
              label="取消"
              tone="secondary"
              disabled={settings.cancelConfirmDisabled}
              onPress={() => send('settingsConfirmCancel')}
            />
            <Button
              label="确认"
              tone="danger"
              disabled={settings.applyDisabled}
              onPress={() => send('settingsConfirmApply')}
            />
          </Stack>
        </Stack>
      ) : null}
      {settings.status ? <Text value={settings.status} tone="secondary" /> : null}
    </Stack>
  )
}

function Replacement({replacement}: {replacement: DailyReplacementView}) {
  return (
    <Stack direction="column" gap="small" padding="medium">
      <Stack direction="row" gap="small">
        <Text value="更换 B 站视频" tone="primary" />
        <Button
          label="关闭"
          tone="secondary"
          disabled={replacement.closeDisabled}
          onPress={() => send('replacementClose')}
        />
      </Stack>
      <Stack direction="row" gap="small">
        {replacement.hasArtwork ? (
          <Artwork artwork={replacement.artwork} label={replacement.title} shape="avatar" />
        ) : null}
        <Stack direction="column" gap="none">
          <Text value={replacement.title} tone="primary" lines={2} />
          <Text value={replacement.artist} tone="secondary" />
          {replacement.hasCurrentVideo ? <Text value={replacement.currentVideo} tone="secondary" /> : null}
        </Stack>
      </Stack>
      <Stack direction="column" gap="none">
        {replacement.queryKey % 2 === 1 ? <Stack direction="column" gap="none" /> : null}
        <Input
          key={replacement.queryKey}
          label="搜索替换视频"
          labelPosition="hidden"
          value={replacement.query}
          placeholder={REPLACEMENT_PLACEHOLDER}
          disabled={replacement.queryDisabled}
          onInput={value => send('replacementInput', value)}
          onSubmit={value => send('replacementSearch', value)}
        />
      </Stack>
      <Stack direction="row" gap="small">
        <Button
          label="搜索"
          tone="primary"
          disabled={replacement.searchDisabled}
          onPress={() => send('replacementSearch', replacement.query)}
        />
        {replacement.clearVisible ? (
          <Button
            label="清空搜索"
            tone="secondary"
            disabled={replacement.clearDisabled}
            onPress={() => send('replacementClear')}
          />
        ) : null}
      </Stack>
      {replacement.error ? <Text value={replacement.error} tone="danger" /> : null}
      {replacement.results.map(result => (
        <Stack key={result.index} direction="column" gap="small">
          <Stack direction="row" gap="small">
            {result.hasArtwork ? <Artwork artwork={result.artwork} label={result.title} shape="avatar" /> : null}
            <Stack direction="column" gap="none">
              <Text value={result.title} tone="primary" lines={2} />
              {result.hasUploader ? <Text value={result.uploader} tone="secondary" lines={1} /> : null}
              {result.hasFacts ? <Text value={result.facts} tone="secondary" lines={1} /> : null}
            </Stack>
            <Button
              label="试听"
              tone="secondary"
              disabled={result.previewDisabled}
              onPress={() => send('replacementResultPreview', result.index)}
            />
            <Button
              label="选择"
              tone="primary"
              disabled={result.selectDisabled}
              onPress={() => send('replacementResultSelect', result.index)}
            />
          </Stack>
          {result.partsOpen ? (
            <Stack direction="column" gap="small">
              <Text value="选择分 P" tone="secondary" />
              {result.parts.map(part => (
                <Stack key={part.index} direction="row" gap="small">
                  <Stack direction="column" gap="none">
                    <Text value={part.title} tone="primary" lines={1} />
                    {part.hasDuration ? <Text value={part.duration} tone="secondary" /> : null}
                  </Stack>
                  <Button
                    label="试听"
                    tone="secondary"
                    disabled={part.previewDisabled}
                    onPress={() => send('replacementPartPreview', part.index)}
                  />
                  <Button
                    label={part.selectLabel}
                    tone={part.selected ? 'secondary' : 'primary'}
                    disabled={part.selectDisabled}
                    onPress={() => send('replacementPartSelect', part.index)}
                  />
                </Stack>
              ))}
            </Stack>
          ) : null}
        </Stack>
      ))}
      {replacement.status ? <Text value={replacement.status} tone="secondary" /> : null}
      {replacement.moreVisible ? (
        <Button
          label="更多结果"
          tone="secondary"
          disabled={replacement.moreDisabled}
          onPress={() => send('replacementMore')}
        />
      ) : null}
      {replacement.savingVisible ? <Text value={REPLACEMENT_SAVING} tone="secondary" /> : null}
      <Button
        label="取消"
        tone="secondary"
        disabled={replacement.cancelDisabled}
        onPress={() => send('replacementClose')}
      />
    </Stack>
  )
}

function DailyPage({state}: {state: DailyViewState}) {
  if (!state) return null
  const notice = state.notice ?? emptyNotice()
  const settings = state.settings ?? emptySettings()
  const replacement = state.replacement ?? emptyReplacement()
  if (settings.open) return <Settings settings={settings} />
  if (replacement.open) return <Replacement replacement={replacement} />
  return (
    <Stack direction="column" gap="medium" padding="medium">
      {state.showHero ? <Hero state={state} /> : null}
      {state.showSources ? <Sources state={state} /> : null}
      <Notice notice={notice} />
      {state.showConnect ? <ConnectState state={state} /> : null}
      {state.showTracks ? <Tracks state={state} /> : null}
    </Stack>
  )
}

export default defineStandardView<DailyViewState>({
  title: '每日推荐',
  presentation: 'page',
  skeleton: 'list',
  icon: {kind: 'plugin', id: 'entry'},
  ui: DailyPage
})
