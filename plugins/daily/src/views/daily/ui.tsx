import {
  Artwork,
  Badge,
  Button,
  Divider,
  Icon,
  Input,
  Menu,
  Notice as HostNotice,
  Stack,
  Surface,
  Tabs,
  Text
} from '@bilimusic/plugin-ui/preact'
import {defineStandardView} from '@bilimusic/vite-bmplugin/view'
import type {
  ButtonProps,
  ConnectStateProps,
  DailyHeaderProps,
  DiagnosticPanelProps,
  DailySongRowProps,
  MenuItemProps,
  NoticeBarProps,
  ReplacementDialogProps,
  ReplacementResultProps,
  SourceSettingsDialogProps,
  SourceTabsProps,
  TrackSectionProps
} from '../../business/props.ts'
import {SETTINGS_NOTE} from '../../viewState.ts'
import type {DailyViewState} from '../../viewState.ts'
import {dailyPageModel} from './components/daily-page.ts'
import {selectMenuItem} from './components/menu.ts'
import {
  buttonView,
  hostIcon,
  matchBadgeView,
  matchVideoTitle,
  menuViewItems,
  noticeView,
  REPLACE_BUTTON_LABEL,
  surfaceProps,
  textProps
} from './wiring.ts'

type Action = string | {action: string; payload: unknown}

function send(action: string, payload?: unknown): Action {
  return payload === undefined ? action : {action, payload}
}

function menuAction(items: readonly MenuItemProps[], selected: string): Action {
  const selection = selectMenuItem(items, selected)
  return selection === undefined ? send('keep') : send(selection.action, selection.payload)
}

function buttonAction(button: ButtonProps): () => Action {
  return () => send(button.action, button.payload)
}

function Hero({header}: {header: DailyHeaderProps}) {
  const play = buttonView(header.playAllButton)
  return (
    <Surface {...surfaceProps('featured', 'medium')}>
      <Stack direction="row" gap="medium" wrap>
        <Stack direction="column" gap="none">
          <Text
            {...textProps({
              value: header.date.day,
              variant: 'display',
              tone: 'primary',
              semantic: 'time',
              accessibleLabel: header.date.ariaLabel
            })}
          />
          <Text {...textProps({value: header.date.month, variant: 'caption', tone: 'secondary'})} />
        </Stack>
        <Stack direction="column" gap="small">
          <Text {...textProps({value: header.title, variant: 'heading', headingLevel: 2, tone: 'primary'})} />
          <Stack direction="row" gap="small" wrap>
            <Text {...textProps({value: header.source.label, variant: 'caption', tone: 'secondary', lines: 1})} />
            <Text {...textProps({value: header.matchCount, variant: 'caption', tone: 'secondary'})} />
          </Stack>
        </Stack>
        <Stack direction="row" gap="small" wrap>
          <Button {...play} onPress={buttonAction(header.playAllButton)} />
          <Menu
            label={header.moreMenu.label}
            items={menuViewItems(header.moreMenu.items)}
            onSelect={selected => menuAction(header.moreMenu.items, selected)}
          />
        </Stack>
      </Stack>
    </Surface>
  )
}

function Sources({sources}: {sources: SourceTabsProps}) {
  const add = buttonView(sources.addButton)
  return (
    <Stack direction="row" gap="small" wrap>
      <Tabs
        items={sources.items.map(item => ({id: item.id, label: item.label}))}
        selected={sources.items.find(item => item.selected)?.id ?? ''}
        onChange={value => send('selectSource', value)}
      />
      <Button {...add} onPress={buttonAction(sources.addButton)} />
    </Stack>
  )
}

function NoticeBar({notice}: {notice: NoticeBarProps}) {
  const view = noticeView(notice)
  if (view === undefined) return null
  return (
    <HostNotice tone={view.tone} message={view.message}>
      {view.buttons.length > 0 ? (
        <Stack direction="row" gap="small" wrap>
          {view.buttons.map(button => (
            <Button
              key={button.id}
              label={button.label}
              tone={button.tone}
              disabled={button.disabled}
              onPress={() => send(button.action, button.payload)}
            />
          ))}
        </Stack>
      ) : null}
    </HostNotice>
  )
}

function ConnectState({connect}: {connect: ConnectStateProps}) {
  const action = buttonView(connect.actionButton)
  return (
    <Surface {...surfaceProps('card', 'large')}>
      <Stack direction="column" gap="small">
        <Icon icon={hostIcon(connect.icon)} size="large" tone="secondary" />
        <Text {...textProps({value: connect.title, variant: 'title', tone: 'primary'})} />
        <Text {...textProps({value: connect.description, variant: 'body', tone: 'secondary'})} />
        <Button {...action} onPress={buttonAction(connect.actionButton)} />
      </Stack>
    </Surface>
  )
}

function Row({row}: {row: DailySongRowProps}) {
  const play = buttonView(row.playButton)
  const replace = buttonView(row.replaceButton, REPLACE_BUTTON_LABEL)
  const badge = matchBadgeView(row.match)
  const videoTitle = matchVideoTitle(row.match)
  const artwork = row.artwork
  return (
    <Stack direction="row" gap="small" align="center">
      <Button {...play} onPress={buttonAction(row.playButton)} />
      {artwork.kind === 'image' && artwork.handle ? (
        <Artwork artwork={artwork.handle} label={artwork.accessibilityLabel ?? row.title} shape="avatar" />
      ) : null}
      <Stack direction="column" gap="none">
        <Text {...textProps({value: row.title, variant: 'body', tone: 'primary', lines: 1})} />
        <Text {...textProps({value: row.credit, variant: 'caption', tone: 'secondary', lines: 1})} />
      </Stack>
      <Stack direction="column" gap="none">
        <Badge {...badge} />
        {videoTitle === undefined ? null : (
          <Text {...textProps({value: videoTitle, variant: 'caption', tone: 'secondary', lines: 1})} />
        )}
      </Stack>
      <Text {...textProps({value: row.duration, variant: 'caption', tone: 'secondary', nowrap: true})} />
      <Menu
        label={row.actionsMenu.label}
        items={menuViewItems(row.actionsMenu.items)}
        onSelect={selected => menuAction(row.actionsMenu.items, selected)}
      />
      <Button {...replace} onPress={buttonAction(row.replaceButton)} />
    </Stack>
  )
}

function Tracks({tracks}: {tracks: TrackSectionProps}) {
  return (
    <Stack direction="column" gap="small">
      <Stack direction="row" gap="small" align="center">
        <Stack direction="column" gap="none">
          <Text {...textProps({value: tracks.eyebrow, variant: 'eyebrow', tone: 'accent'})} />
          <Text {...textProps({value: tracks.title, variant: 'heading', headingLevel: 2, tone: 'primary'})} />
        </Stack>
        <Text {...textProps({value: tracks.count, variant: 'caption', tone: 'secondary'})} />
      </Stack>
      <Divider />
      {tracks.trackNotice.visible ? (
        <Text {...textProps({value: tracks.trackNotice.text, variant: 'caption', tone: 'secondary'})} />
      ) : null}
      {tracks.rows.map(row => (
        <Row key={row.id} row={row} />
      ))}
      {tracks.empty.visible ? (
        <Text {...textProps({value: tracks.empty.text, variant: 'caption', tone: 'secondary'})} />
      ) : null}
    </Stack>
  )
}

function Diagnostic({diagnostic}: {diagnostic: DiagnosticPanelProps}) {
  const close = buttonView(diagnostic.closeButton)
  return (
    <Surface {...surfaceProps('card', 'medium')}>
      <Stack direction="column" gap="small">
        <Stack direction="row" gap="small">
          <Text {...textProps({value: diagnostic.title, variant: 'title', tone: 'primary'})} />
          <Button {...close} onPress={buttonAction(diagnostic.closeButton)} />
        </Stack>
        <Text {...textProps({value: diagnostic.accountText, variant: 'body', tone: 'primary'})} />
        <Text {...textProps({value: diagnostic.songsText, variant: 'body', tone: 'primary'})} />
        <Text {...textProps({value: diagnostic.note, variant: 'caption', tone: 'secondary'})} />
      </Stack>
    </Surface>
  )
}

function Settings({settings}: {settings: SourceSettingsDialogProps}) {
  const close = buttonView(settings.closeButton)
  const save = buttonView(settings.form.saveButton)
  const [clear, remove] = settings.actions
  return (
    <Surface {...surfaceProps('card', 'medium')}>
      <Stack direction="column" gap="small">
        <Stack direction="row" gap="small">
          <Text {...textProps({value: settings.title, variant: 'title', tone: 'primary'})} />
          <Button {...close} onPress={buttonAction(settings.closeButton)} />
        </Stack>
        <Stack direction="column" gap="none">
          {settings.form.resetKey % 2 === 1 ? <Stack direction="column" gap="none" /> : null}
          <Input
            key={settings.form.resetKey}
            label={settings.form.label}
            labelPosition={settings.form.labelPosition}
            value={settings.form.value}
            onInput={value => send('settingsInput', value)}
            onSubmit={value => send('settingsSave', value)}
          />
        </Stack>
        <Button {...save} onPress={buttonAction(settings.form.saveButton)} />
        <Text {...textProps({value: settings.note || SETTINGS_NOTE, variant: 'caption', tone: 'secondary'})} />
        <Stack direction="row" gap="small" wrap>
          <Button {...buttonView(clear)} onPress={buttonAction(clear)} />
          <Button {...buttonView(remove)} onPress={buttonAction(remove)} />
        </Stack>
        {settings.confirm.visible ? (
          <Stack direction="column" gap="small">
            <Text {...textProps({value: settings.confirm.note, variant: 'caption', tone: 'secondary'})} />
            <Stack direction="row" gap="small" wrap>
              <Button
                {...buttonView(settings.confirm.cancelButton)}
                onPress={buttonAction(settings.confirm.cancelButton)}
              />
              <Button
                {...buttonView(settings.confirm.applyButton)}
                onPress={buttonAction(settings.confirm.applyButton)}
              />
            </Stack>
          </Stack>
        ) : null}
        {settings.status.visible ? (
          <Text {...textProps({value: settings.status.text, variant: 'caption', tone: 'secondary'})} />
        ) : null}
      </Stack>
    </Surface>
  )
}

function ReplacementResult({result}: {result: ReplacementResultProps}) {
  const preview = buttonView(result.previewButton, '试听')
  const select = buttonView(result.selectButton)
  const thumbnail = result.thumbnail
  return (
    <Stack direction="column" gap="small">
      <Stack direction="row" gap="small" align="center">
        {thumbnail.kind === 'image' && thumbnail.handle ? (
          <Artwork artwork={thumbnail.handle} label={thumbnail.accessibilityLabel ?? result.title} shape="avatar" />
        ) : null}
        <Stack direction="column" gap="none">
          <Text {...textProps({value: result.title, variant: 'body', tone: 'primary', lines: 2})} />
          {result.uploader.visible ? (
            <Text {...textProps({value: result.uploader.text, variant: 'caption', tone: 'secondary', lines: 1})} />
          ) : null}
          {result.facts.visible ? (
            <Text {...textProps({value: result.facts.text, variant: 'caption', tone: 'secondary', lines: 1})} />
          ) : null}
        </Stack>
        <Button {...preview} onPress={buttonAction(result.previewButton)} />
        <Button {...select} onPress={buttonAction(result.selectButton)} />
      </Stack>
      {result.partsOpen ? (
        <Stack direction="column" gap="small">
          <Text {...textProps({value: result.partsLabel, variant: 'caption', tone: 'secondary'})} />
          {result.parts.map(part => (
            <Stack key={part.index} direction="row" gap="small" align="center">
              <Stack direction="column" gap="none">
                <Text {...textProps({value: part.title, variant: 'body', tone: 'primary', lines: 1})} />
                {part.duration.visible ? (
                  <Text {...textProps({value: part.duration.text, variant: 'caption', tone: 'secondary'})} />
                ) : null}
              </Stack>
              <Button {...buttonView(part.previewButton, '试听')} onPress={buttonAction(part.previewButton)} />
              <Button {...buttonView(part.selectButton)} onPress={buttonAction(part.selectButton)} />
            </Stack>
          ))}
        </Stack>
      ) : null}
    </Stack>
  )
}

function Replacement({replacement}: {replacement: ReplacementDialogProps}) {
  const close = buttonView(replacement.closeButton)
  const clear = buttonView(replacement.search.clearButton)
  const submit = buttonView(replacement.search.submitButton)
  const more = buttonView(replacement.results.moreButton)
  const cancel = buttonView(replacement.footer.cancelButton)
  const origin = replacement.origin
  const input = replacement.search.input
  return (
    <Surface {...surfaceProps('card', 'medium')}>
      <Stack direction="column" gap="small">
        <Stack direction="row" gap="small">
          <Text {...textProps({value: replacement.title, variant: 'title', tone: 'primary'})} />
          <Button {...close} onPress={buttonAction(replacement.closeButton)} />
        </Stack>
        <Stack direction="row" gap="small" align="center">
          {origin.artwork.kind === 'image' && origin.artwork.handle ? (
            <Artwork
              artwork={origin.artwork.handle}
              label={origin.artwork.accessibilityLabel ?? origin.title}
              shape="avatar"
            />
          ) : null}
          <Stack direction="column" gap="none">
            <Text {...textProps({value: origin.title, variant: 'body', tone: 'primary', lines: 2})} />
            <Text {...textProps({value: origin.artist, variant: 'caption', tone: 'secondary'})} />
            {origin.currentVideo.visible ? (
              <Text {...textProps({value: origin.currentVideo.text, variant: 'caption', tone: 'secondary'})} />
            ) : null}
          </Stack>
        </Stack>
        <Stack direction="column" gap="none">
          {input.resetKey % 2 === 1 ? <Stack direction="column" gap="none" /> : null}
          <Input
            key={input.resetKey}
            label={input.accessibilityLabel}
            labelPosition="hidden"
            value={input.value}
            placeholder={input.placeholder}
            disabled={input.disabled}
            onInput={value => send('replacementInput', value)}
            onSubmit={value => send('replacementSearch', value)}
          />
        </Stack>
        <Stack direction="row" gap="small" wrap>
          <Button {...submit} onPress={buttonAction(replacement.search.submitButton)} />
          {replacement.search.clearButton.visible ? (
            <Button {...clear} onPress={buttonAction(replacement.search.clearButton)} />
          ) : null}
        </Stack>
        {replacement.error.visible ? (
          <Text {...textProps({value: replacement.error.text, variant: 'body', tone: 'danger'})} />
        ) : null}
        {replacement.results.items.map(result => (
          <ReplacementResult key={result.index} result={result} />
        ))}
        {replacement.results.status.visible ? (
          <Text {...textProps({value: replacement.results.status.text, variant: 'caption', tone: 'secondary'})} />
        ) : null}
        {replacement.results.moreButton.visible ? (
          <Button {...more} onPress={buttonAction(replacement.results.moreButton)} />
        ) : null}
        {replacement.footer.saving.visible ? (
          <Text {...textProps({value: replacement.footer.saving.text, variant: 'caption', tone: 'secondary'})} />
        ) : null}
        <Button {...cancel} onPress={buttonAction(replacement.footer.cancelButton)} />
      </Stack>
    </Surface>
  )
}

function DailyPage({state}: {state: DailyViewState}) {
  if (!state) return null
  const page = dailyPageModel(state)
  if (page.mode === 'settings') return <Settings settings={page.props.settings} />
  if (page.mode === 'replacement') return <Replacement replacement={page.props.replacement} />
  if (page.mode === 'diagnostic') return <Diagnostic diagnostic={page.props.diagnostic} />
  const {props, sections} = page
  return (
    <Stack direction="column" gap="medium" padding="medium">
      {sections.header && props.header ? <Hero header={props.header} /> : null}
      {sections.sources && props.sources ? <Sources sources={props.sources} /> : null}
      {sections.notice ? <NoticeBar notice={props.notice} /> : null}
      {sections.connect && props.connect ? <ConnectState connect={props.connect} /> : null}
      {sections.tracks && props.tracks ? <Tracks tracks={props.tracks} /> : null}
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
