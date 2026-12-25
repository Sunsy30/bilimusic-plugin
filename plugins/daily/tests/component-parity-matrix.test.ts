import {readFileSync} from 'node:fs'
import {describe, expect, it} from 'vitest'
import {isDailyActionName} from '../src/business/actions.ts'
import {
  connectStateModel,
  dailyHeaderModel,
  dailyMoreMenuModel,
  dailyPageMode,
  dailyPageModel,
  dailyPageSections,
  matchBadgeModel,
  noticeBarButtons,
  noticeBarModel,
  replaceDialogModel,
  replaceFooterModel,
  replaceOriginModel,
  replaceResultsModel,
  replaceSearchBarModel,
  selectMenuItem,
  songRowModel,
  sourceSettingsDialogModel,
  sourceTabsModel,
  trackSectionModel
} from '../src/views/daily/components/index.ts'
import {buildFixtureState, type FixtureFile, type FixtureScenario} from './fixture-state.ts'
import type {ProviderArtworkReference, ProviderArtworkStatus} from '../src/business/artwork.ts'

const fixturePath = new URL('./fixtures/parity-fixtures.json', import.meta.url)
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as FixtureFile

type Variant = {
  label: string
  scenario: FixtureScenario
  substate?: string
  state: ReturnType<typeof buildFixtureState>
}

function fixtureVariants(): Variant[] {
  const variants: Variant[] = []
  for (const scenario of fixture.scenarios) {
    const base = buildFixtureState(fixture, scenario)
    variants.push({label: `${scenario.id}:base`, scenario, state: base})
    for (const substate of scenario.substates ?? []) {
      const state = buildFixtureState(fixture, scenario, {
        ...(substate.replacement ? {replacement: substate.replacement} : {}),
        ...(substate.settings ? {settings: substate.settings} : {})
      })
      variants.push({label: `${scenario.id}:${substate.name}`, scenario, substate: substate.name, state})
    }
  }
  return variants
}

function collectActions(value: unknown): string[] {
  const found: string[] = []
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const current = stack.pop()
    if (Array.isArray(current)) {
      stack.push(...current)
      continue
    }
    if (!current || typeof current !== 'object') continue
    for (const [key, child] of Object.entries(current)) {
      if (key === 'action' && typeof child === 'string') found.push(child)
      else stack.push(child)
    }
  }
  return found
}

function buildAllModels(state: ReturnType<typeof buildFixtureState>) {
  const firstRowId = state.rows[0]?.id
  const page = dailyPageModel(state, firstRowId)
  const header = dailyHeaderModel(state)
  const moreMenu = dailyMoreMenuModel(state)
  const tabs = sourceTabsModel(state)
  const notice = noticeBarModel(state)
  const connect = connectStateModel(state)
  const tracks = trackSectionModel(state, firstRowId)
  const settings = sourceSettingsDialogModel(state.settings)
  const replacement = replaceDialogModel(state.replacement)
  return {
    page,
    header,
    moreMenu,
    tabs,
    notice,
    connect,
    tracks,
    settings,
    replacement,
    rowModels: state.rows.map((row, index) => songRowModel(row, index, row.id === firstRowId)),
    noticeButtons: noticeBarButtons(notice),
    origin: replaceOriginModel(replacement),
    search: replaceSearchBarModel(replacement),
    results: replaceResultsModel(replacement),
    footer: replaceFooterModel(replacement)
  }
}

function assertModelAccessibility(models: ReturnType<typeof buildAllModels>): void {
  expect(models.header.date.ariaLabel.length).toBeGreaterThan(0)
  expect(models.tabs.ariaLabel).toBe('推荐源')
  expect(models.notice.role).toBe('status')
  expect(models.noticeButtons.every(button => isDailyActionName(button.action))).toBe(true)
  expect(models.tracks.ariaLabel).toBe('今日推荐歌曲')
  for (const row of models.tracks.rows) {
    expect(row.playButton.accessibilityLabel).toBe(`播放 ${row.title}`)
    expect(row.replaceButton.accessibilityLabel).toBe(`为 ${row.title} 更换 B 站视频`)
    expect(row.actionsMenu.label).toBe(`${row.title} 的歌曲操作`)
    expect(row.artwork.accessibilityLabel).toBe(row.title)
    expect(row.match.label.length).toBeGreaterThan(0)
  }
  expect(models.settings.closeButton.accessibilityLabel).toBe('关闭')
  expect(models.settings.form.label).toBe('显示名称')
  expect(models.replacement.closeButton.accessibilityLabel).toBe('关闭')
  expect(models.replacement.search.input.accessibilityLabel).toBe('搜索替换视频')
  expect(models.replacement.results.ariaLabel).toBe('视频搜索结果')
  for (const item of models.replacement.results.items) {
    expect(item.thumbnail.accessibilityLabel).toBe(item.title)
    expect(item.previewButton.accessibilityLabel).toBe(`试听 ${item.title}`)
    expect(item.selectButton.accessibilityLabel).toBe(`选择视频 ${item.title}`)
    for (const part of item.parts) {
      expect(part.previewButton.accessibilityLabel).toBe(`试听 ${part.title}`)
      expect(part.selectButton.accessibilityLabel).toContain(part.title)
    }
  }
}

describe('business component model parity matrix (F01-F30 and substates)', () => {
  const variants = fixtureVariants()

  it('covers all fixture scenarios and every declared substate', () => {
    expect(fixture.scenarios).toHaveLength(30)
    const labels = new Set(variants.map(variant => variant.label))
    expect(labels.size).toBe(variants.length)
    expect(variants.filter(variant => variant.substate).map(variant => variant.label)).toEqual([
      'F18-replace-search-loading-error-empty:loading',
      'F18-replace-search-loading-error-empty:error',
      'F18-replace-search-loading-error-empty:empty',
      'F23-settings-confirm-clear-remove:clear-confirm',
      'F23-settings-confirm-clear-remove:remove-confirm',
      'F23-settings-confirm-clear-remove:saving',
      'F29-mobile-dialog-sheet:replace',
      'F29-mobile-dialog-sheet:settings'
    ])
  })

  for (const variant of variants) {
    it(`${variant.label}: skeleton models stay pure, typed and consistent with view state`, () => {
      const {state} = variant
      const models = buildAllModels(state)
      let expectedMode: 'main' | 'diagnostic' | 'replacement' | 'settings' = 'main'
      if (state.diagnostic.open) expectedMode = 'diagnostic'
      if (state.replacement.open) expectedMode = 'replacement'
      if (state.settings.open) expectedMode = 'settings'
      expect(dailyPageMode(state)).toBe(expectedMode)
      expect(models.page.mode).toBe(expectedMode)

      if (expectedMode !== 'main') {
        expect(dailyPageSections(state)).toEqual({
          header: false,
          sources: false,
          notice: false,
          connect: false,
          tracks: false
        })
      } else {
        expect(models.page.sections).toEqual({
          header: state.showHero,
          sources: state.showSources,
          notice: state.notice.visible,
          connect: state.showConnect,
          tracks: state.showTracks
        })
        expect(Boolean(models.page.props.header)).toBe(state.showHero)
        expect(Boolean(models.page.props.sources)).toBe(state.showSources)
        expect(Boolean(models.page.props.connect)).toBe(state.showConnect)
        expect(Boolean(models.page.props.tracks)).toBe(state.showTracks)
      }

      expect(models.page.props.notice).toEqual(models.notice)
      expect(models.header.moreMenu).toEqual(models.moreMenu)
      expect(models.page.props.settings).toEqual(models.settings)
      expect(models.page.props.replacement).toEqual(models.replacement)
      expect(models.page.props.diagnostic.open).toBe(state.diagnostic.open)
      expect(models.tracks.rows).toHaveLength(state.rows.length)
      expect(models.rowModels).toHaveLength(state.rows.length)
      if (state.rows[0]) {
        expect(models.rowModels[0]).toEqual(models.tracks.rows[0])
        expect(models.tracks.rows[0]?.current).toBe(true)
      }
      expect(models.tracks.rows.slice(1).every(row => !row.current)).toBe(true)

      assertModelAccessibility(models)
      expect(models.noticeButtons).toHaveLength(
        Number(Boolean(models.notice.retryButton)) +
          Number(Boolean(models.notice.confirmButton)) +
          Number(Boolean(models.notice.keepButton))
      )
      expect(models.replacement.search).toEqual(models.search)
      expect(models.replacement.origin).toEqual(models.origin)
      expect(models.replacement.results).toEqual(models.results)
      expect(models.replacement.footer).toEqual(models.footer)

      const actions = collectActions(models)
      expect(actions.length).toBeGreaterThan(0)
      expect(actions.filter(action => !isDailyActionName(action))).toEqual([])

      for (const item of models.moreMenu.items) {
        const selection = selectMenuItem(models.moreMenu.items, item.id)
        expect(selection === undefined).toBe(item.disabled)
      }
      expect(selectMenuItem(models.moreMenu.items, 'unknown-menu-item')).toBeUndefined()
      expect(itemActions(models.moreMenu.items)).toEqual([
        'playlistAll',
        'queueAll',
        'refresh',
        'matchAll',
        'diagnose',
        'openSettings'
      ])

      expect(JSON.stringify(models)).not.toMatch(/https?:\/\//)
      expect(JSON.stringify(models)).not.toContain('"presentation"')
    })
  }

  it('projects provider artwork references and safe fallbacks in replacement rows', () => {
    const scenario = fixture.scenarios.find(item => item.id === 'F25-artwork-provider-ref-failure')
    if (!scenario) throw new Error('missing F25')
    const state = buildFixtureState(fixture, scenario)
    const statuses = scenario.state?.artworkProvider ?? {}
    const providerArtwork: Record<number, ProviderArtworkReference> = {}
    fixture.seed.replacement.results.forEach((result, position) => {
      const status = statuses[result.id] as ProviderArtworkStatus | undefined
      if (status) providerArtwork[position + 1] = {status, reference: result.artworkRef ?? undefined}
    })
    const model = replaceDialogModel(state.replacement, {providerArtwork})
    expect(model.results.items.map(item => item.thumbnail.kind)).toEqual(['image', 'placeholder', 'placeholder'])
    expect(model.results.items[0]?.thumbnail.handle).toBe('fixture-art-video-1')
    expect(model.results.items[1]?.thumbnail).not.toHaveProperty('handle')
    expect(model.results.items[2]?.thumbnail).not.toHaveProperty('handle')
    const allResults = collectActions(model)
    expect(allResults.every(isDailyActionName)).toBe(true)
  })

  it('keeps match badge and row actions aligned with row state', () => {
    const scenario = fixture.scenarios.find(item => item.id === 'F01-main-populated-wide')
    if (!scenario) throw new Error('missing F01')
    const state = buildFixtureState(fixture, scenario)
    const models = buildAllModels(state)
    const first = models.rowModels[0]
    if (!first) throw new Error('missing row model')
    expect(first.match.label).toBe('已匹配')
    expect(first.match.icon).toBe('check')
    expect(first.playButton.accessibilityLabel).toBe(`播放 ${first.title}`)
    expect(first.replaceButton.accessibilityLabel).toBe(`为 ${first.title} 更换 B 站视频`)
    expect(matchBadgeModel({matched: false, videoTitle: '', pending: false})).toMatchObject({
      label: '未找到',
      tone: 'danger',
      icon: null
    })
  })
})

function itemActions(items: readonly {action: string}[]): string[] {
  return items.map(item => item.action)
}
