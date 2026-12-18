import {readFileSync, readdirSync} from 'node:fs'
import {describe, expect, it} from 'vitest'
import {
  dailyHeaderModel,
  dailyMoreMenuModel,
  dailyPageMode,
  dailyPageModel,
  dailyPageSections,
  noticeBarButtons,
  noticeBarModel,
  selectMenuItem,
  connectStateModel,
  sourceTabsModel,
  trackSectionModel,
  songRowModel,
  matchBadgeModel,
  sourceSettingsDialogModel,
  replaceDialogModel,
  replaceOriginModel,
  replaceSearchBarModel,
  replaceResultsModel,
  replaceFooterModel
} from '../src/views/daily/components/index.ts'
import {
  dailyHeaderProps,
  moreMenuItems,
  sourceTabsProps,
  noticeBarProps,
  connectStateProps,
  trackSectionProps,
  dailySongRowProps,
  sourceSettingsDialogProps,
  replacementDialogProps
} from '../src/business/props.ts'
import {buildFixtureState, fixtureTrackRow, type FixtureFile, type FixtureScenario} from './fixture-state.ts'
import type {DailyViewState} from '../src/viewState.ts'

const fixturePath = new URL('./fixtures/parity-fixtures.json', import.meta.url)
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as FixtureFile
const componentSourceDir = new URL('../src/views/daily/components/', import.meta.url)

function scenario(id: string): FixtureScenario {
  const found = fixture.scenarios.find(item => item.id === id)
  if (!found) throw new Error(`missing fixture scenario ${id}`)
  return found
}

function fixtureState(id: string, extraPatch: Parameters<typeof buildFixtureState>[2] = {}): DailyViewState {
  return buildFixtureState(fixture, scenario(id), extraPatch)
}

describe('business component skeleton: pure state and models', () => {
  it('routes main, diagnostic, settings and replacement modes with dialog priority', () => {
    const main = fixtureState('F01-main-populated-wide')
    expect(dailyPageMode(main)).toBe('main')
    expect(dailyPageModel(main).mode).toBe('main')

    const replacement = fixtureState('F16-replace-open-origin')
    expect(dailyPageMode(replacement)).toBe('replacement')

    const settings = fixtureState('F22-settings-open')
    expect(dailyPageMode(settings)).toBe('settings')

    const diagnostic: DailyViewState = {...main, diagnostic: {...main.diagnostic, open: true}}
    expect(dailyPageMode(diagnostic)).toBe('diagnostic')
    expect(dailyPageSections(diagnostic)).toEqual({
      header: false,
      sources: false,
      notice: false,
      connect: false,
      tracks: false
    })
    const diagnosticAndReplacement: DailyViewState = {...diagnostic, replacement: replacement.replacement}
    expect(dailyPageMode(diagnosticAndReplacement)).toBe('replacement')

    const both: DailyViewState = {...replacement, settings: {...replacement.settings, open: true}}
    expect(dailyPageMode(both)).toBe('settings')
  })

  it('derives main page sections and hides them behind dialogs', () => {
    const populated = fixtureState('F01-main-populated-wide')
    expect(dailyPageSections(populated)).toEqual({
      header: true,
      sources: true,
      notice: false,
      connect: false,
      tracks: true
    })

    const notice = fixtureState('F08-notice-quiet-retry')
    expect(dailyPageSections(notice).notice).toBe(true)

    const connect = fixtureState('F05-main-no-connection')
    expect(dailyPageSections(connect).connect).toBe(true)

    const replacement = fixtureState('F16-replace-open-origin')
    expect(dailyPageSections(replacement)).toEqual({
      header: false,
      sources: false,
      notice: false,
      connect: false,
      tracks: false
    })

    const model = dailyPageModel(populated, populated.rows[1]?.id)
    expect(model.sections.tracks).toBe(true)
    expect(model.props.tracks?.rows[1]?.current).toBe(true)
  })

  it('builds header and more-menu models from the pure props layer', () => {
    const state = fixtureState('F01-main-populated-wide')
    expect(dailyHeaderModel(state)).toEqual(dailyHeaderProps(state))
    expect(dailyMoreMenuModel(state)).toEqual(dailyHeaderProps(state).moreMenu)
    expect(dailyMoreMenuModel(state).items.map(item => item.id)).toEqual([
      'playlist',
      'queue',
      'refresh',
      'match',
      'diagnose',
      'manage'
    ])
    expect(dailyMoreMenuModel(state).items.map(item => item.action)).toEqual([
      'playlistAll',
      'queueAll',
      'refresh',
      'matchAll',
      'diagnose',
      'openSettings'
    ])
  })

  it('resolves only enabled menu items to their declared actions', () => {
    const items = moreMenuItems(fixtureState('F01-main-populated-wide'))
    expect(selectMenuItem(items, 'playlist')).toEqual({action: 'playlistAll'})
    expect(selectMenuItem(items, 'refresh')).toEqual({action: 'refresh'})
    expect(selectMenuItem(items, 'missing')).toBeUndefined()

    const empty = fixtureState('F04-main-empty-no-songs')
    expect(selectMenuItem(moreMenuItems(empty), 'playlist')).toBeUndefined()

    const busy = fixtureState('F11-refresh-in-flight')
    expect(selectMenuItem(moreMenuItems(busy), 'refresh')).toBeUndefined()
    expect(selectMenuItem(moreMenuItems(busy), 'manage')).toEqual({action: 'openSettings'})
  })

  it('builds source tabs and connect state models', () => {
    const overflow = fixtureState('F06-sources-overflow-add')
    const tabs = sourceTabsModel(overflow)
    expect(tabs).toEqual(sourceTabsProps(overflow))
    const selected = tabs.items.filter(item => item.selected)
    expect(selected).toHaveLength(1)
    expect(selected[0]?.id).toBe('source-road')
    expect(selected[0]?.pressed).toBe(true)
    expect(tabs.addButton.action).toBe('addSource')

    const connect = fixtureState('F05-main-no-connection')
    expect(connectStateModel(connect)).toEqual(connectStateProps(connect))
    expect(connectStateModel(connect).actionButton.action).toBe('connect')
  })

  it('collects notice actions in legacy slot order', () => {
    const quiet = fixtureState('F08-notice-quiet-retry')
    const quietModel = noticeBarModel(quiet)
    expect(quietModel).toEqual(noticeBarProps(quiet.notice))
    expect(noticeBarButtons(quietModel).map(button => button.action)).toEqual(['retry'])

    const alert = fixtureState('F09-notice-alert-confirm')
    const alertModel = noticeBarModel(alert)
    expect(alertModel.role).toBe('status')
    expect(noticeBarButtons(alertModel).map(button => button.action)).toEqual(['confirmEmpty', 'keep'])

    expect(noticeBarButtons(noticeBarModel(fixtureState('F01-main-populated-wide')))).toEqual([])
  })

  it('builds track, song row and match badge models with current-row state', () => {
    const state = fixtureState('F01-main-populated-wide')
    expect(trackSectionModel(state)).toEqual(trackSectionProps(state))
    const model = trackSectionModel(state, state.rows[1]?.id)
    expect(model.rows).toHaveLength(4)
    expect(model.rows[0]?.current).toBe(false)
    expect(model.rows[1]?.current).toBe(true)
    expect(model.rows[1]).toEqual(dailySongRowProps(state.rows[1]!, 1, true))

    const first = state.rows[0]!
    expect(songRowModel(first, 0)).toEqual(dailySongRowProps(first, 0, false))
    expect(matchBadgeModel({matched: true, videoTitle: '视频', pending: false})).toEqual({
      status: 'matched',
      label: '已匹配',
      tone: 'accent',
      icon: 'check',
      videoTitle: '视频',
      hasVideoTitle: true
    })

    const pendingRow = fixtureTrackRow({
      ...fixture.seed.tracks[1]!,
      match: {status: 'pending'}
    })
    expect(songRowModel(pendingRow, 1).match.label).toBe('待匹配')
  })

  it('handles large fixture row lists without truncating component models', () => {
    const base = fixtureState('F30-large-list-budget')
    const rows = Array.from({length: 200}, (_, index) => ({
      ...base.rows[index % base.rows.length]!,
      id: `synthetic-${index + 1}`
    }))
    const state: DailyViewState = {...base, rows, songCount: '200 首'}
    const model = trackSectionModel(state, state.rows[199]?.id)
    expect(model.rows).toHaveLength(200)
    expect(model.rows[199]?.index).toBe(199)
    expect(model.rows[199]?.current).toBe(true)
  })

  it('builds source settings dialog models for open, confirm and saving substates', () => {
    const open = fixtureState('F22-settings-open')
    const openModel = sourceSettingsDialogModel(open.settings)
    expect(openModel).toEqual(sourceSettingsDialogProps(open.settings))
    expect(openModel.open).toBe(true)
    expect(openModel.form.value).toBe('晨间轻音乐')
    expect(openModel.form.saveButton.action).toBe('settingsSave')

    const confirmScenario = scenario('F23-settings-confirm-clear-remove')
    const clearSubstate = confirmScenario.substates?.find(substate => substate.name === 'clear-confirm')
    expect(clearSubstate).toBeDefined()
    const confirm = buildFixtureState(fixture, confirmScenario, {settings: clearSubstate?.settings})
    const confirmModel = sourceSettingsDialogModel(confirm.settings)
    expect(confirmModel.confirm.visible).toBe(true)
    expect(confirmModel.confirm.cancelButton.action).toBe('settingsConfirmCancel')
    expect(confirmModel.confirm.applyButton.action).toBe('settingsConfirmApply')

    const savingSubstate = confirmScenario.substates?.find(substate => substate.name === 'saving')
    const saving = buildFixtureState(fixture, confirmScenario, {settings: savingSubstate?.settings})
    const savingModel = sourceSettingsDialogModel(saving.settings)
    expect(savingModel.form.saveButton.busy).toBe(true)
    expect(savingModel.status.visible).toBe(true)
  })

  it('builds replacement dialog models and component slices', () => {
    const state = fixtureState('F19-replace-results-thumbnails')
    const model = replaceDialogModel(state.replacement)
    expect(model).toEqual(replacementDialogProps(state.replacement))
    expect(model.results.items).toHaveLength(3)
    expect(model.results.items.map(item => item.thumbnail.kind)).toEqual(['image', 'image', 'placeholder'])
    expect(model.results.items.every(item => item.thumbnail.overlayPlay)).toBe(true)
    expect(replaceOriginModel(model)).toEqual(model.origin)
    expect(replaceSearchBarModel(model)).toEqual(model.search)
    expect(replaceResultsModel(model)).toEqual(model.results)
    expect(replaceFooterModel(model)).toEqual(model.footer)

    const issued = replaceDialogModel(state.replacement, {
      providerArtwork: {
        1: {status: 'issued', reference: 'provider-ref-1'},
        2: {status: 'expired', reference: 'provider-ref-2'}
      }
    })
    expect(issued.results.items[0]?.thumbnail.kind).toBe('image')
    expect(issued.results.items[0]?.thumbnail.handle).toBe('provider-ref-1')
    expect(issued.results.items[1]?.thumbnail.kind).toBe('placeholder')
    expect(issued.results.items[2]?.thumbnail.kind).toBe('placeholder')
  })

  it('keeps the component skeleton free of runtime UI, timers and unreleased APIs', () => {
    const files = readdirSync(componentSourceDir).filter(name => name.endsWith('.ts'))
    expect(files.length).toBeGreaterThan(0)
    const forbidden = [
      /from\s+['"]preact/,
      /from\s+['"]@bilimusic\/plugin-ui/,
      /standard-ui\.timers/,
      /standard-ui\.async-state/,
      /\buseEffect\b/,
      /\buseLayoutEffect\b/,
      /\bsetTimeout\b/,
      /\bsetInterval\b/,
      /\brequestAnimationFrame\b/,
      /\bdocument\./,
      /\bwindow\./,
      /\bDialog\b/
    ]
    for (const file of files) {
      const source = readFileSync(new URL(file, componentSourceDir), 'utf8')
      for (const pattern of forbidden) {
        expect(source, `${file} matches ${pattern}`).not.toMatch(pattern)
      }
    }
  })
})
