import {readFileSync} from 'node:fs'
import {describe, expect, it} from 'vitest'
import {matchBadge} from '../src/business/match.ts'
import {
  dailyHeaderProps,
  noticeBarProps,
  replacementDialogProps,
  sourceSettingsDialogProps,
  trackSectionProps
} from '../src/business/props.ts'
import {
  buttonView,
  HOST_ICON_SLOTS,
  hostIcon,
  matchBadgeView,
  matchVideoTitle,
  menuViewItems,
  noticeButtons,
  noticeTone,
  noticeView,
  REPLACE_BUTTON_LABEL,
  surfaceProps,
  textProps
} from '../src/views/daily/wiring.ts'
import {buildFixtureState, type FixtureFile, type FixtureScenario} from './fixture-state.ts'

const fixturePath = new URL('./fixtures/parity-fixtures.json', import.meta.url)
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as FixtureFile

function scenario(id: string): FixtureScenario {
  const found = fixture.scenarios.find(item => item.id === id)
  if (!found) throw new Error(`missing fixture scenario ${id}`)
  return found
}

function fixtureState(id: string) {
  return buildFixtureState(fixture, scenario(id))
}

describe('daily standard UI wiring mappings', () => {
  it('maps every business icon alias to a host whitelist slot', () => {
    expect(HOST_ICON_SLOTS).toEqual({
      calendar: 'calendar-days',
      check: 'check',
      clock: 'clock',
      close: 'x',
      down: 'chevron-down',
      list: 'list-music',
      more: 'more-horizontal',
      music: 'music',
      play: 'play',
      plus: 'plus',
      refresh: 'refresh',
      repeat: 'repeat'
    })
    for (const [alias, id] of Object.entries(HOST_ICON_SLOTS)) {
      expect(hostIcon(alias)).toEqual({kind: 'host', id})
    }
    expect(() => hostIcon('missing')).toThrow('Unknown host icon alias: missing')
  })

  it('maps Notice tones and action buttons outside the status message', () => {
    expect(noticeTone('quiet')).toBe('info')
    expect(noticeTone('alert')).toBe('error')

    const quiet = noticeBarProps(fixtureState('F08-notice-quiet-retry').notice)
    const quietView = noticeView(quiet)
    expect(quietView).toBeDefined()
    expect(quietView?.tone).toBe('info')
    expect(quietView?.message).toBe(quiet.message)
    expect(quietView?.buttons.map(button => button.id)).toEqual(['retry'])
    expect(quietView?.buttons[0]).toMatchObject({
      label: quiet.retryButton?.label,
      tone: 'secondary',
      disabled: false,
      action: 'retry'
    })

    const alert = noticeView(noticeBarProps(fixtureState('F09-notice-alert-confirm').notice))
    expect(alert?.tone).toBe('error')
    expect(alert?.buttons.map(button => button.id)).toEqual(['confirm', 'keep'])
    expect(alert?.buttons[0]).toMatchObject({label: '清空今日列表', tone: 'danger', action: 'confirmEmpty'})
    expect(alert?.buttons[1]).toMatchObject({label: '保留', tone: 'secondary', action: 'keep'})

    const all = noticeBarProps(fixtureState('F09-notice-alert-confirm').notice)
    const keep = all.keepButton
    expect(keep).toBeDefined()
    const combined = {
      ...quiet,
      confirmButton: all.confirmButton,
      keepButton: {...keep!, disabled: true}
    }
    expect(noticeButtons(combined).map(button => button.id)).toEqual(['retry', 'confirm', 'keep'])
    expect(noticeButtons(combined)[2]?.disabled).toBe(true)

    expect(noticeView(noticeBarProps(fixtureState('F01-main-populated-wide').notice))).toBeUndefined()
  })

  it('maps header text, surface and menu items to contract props', () => {
    const state = fixtureState('F01-main-populated-wide')
    const header = dailyHeaderProps(state)
    expect(
      textProps({
        value: header.date.day,
        variant: 'display',
        semantic: 'time',
        accessibleLabel: header.date.ariaLabel
      })
    ).toEqual({
      value: header.date.day,
      variant: 'display',
      semantic: 'time',
      accessibleLabel: header.date.ariaLabel
    })
    expect(textProps({value: header.title, variant: 'heading', headingLevel: 2, tone: 'primary'})).toEqual({
      value: header.title,
      variant: 'heading',
      headingLevel: 2,
      tone: 'primary'
    })
    expect(textProps({value: '今日', variant: 'display', headingLevel: 2, semantic: 'time'})).toEqual({
      value: '今日',
      variant: 'display',
      semantic: 'time'
    })
    expect(textProps({value: '标题', accessibleLabel: ''})).toEqual({value: '标题'})
    expect(surfaceProps('featured', 'medium')).toEqual({variant: 'featured', padding: 'medium'})
    expect(buttonView(header.playAllButton)).toEqual({
      label: '播放全部',
      icon: {kind: 'host', id: 'play'},
      disabled: header.playAllButton.disabled,
      tone: 'primary'
    })

    const items = menuViewItems(header.moreMenu.items)
    expect(items.map(item => item.icon)).toEqual([
      {kind: 'host', id: 'list-music'},
      {kind: 'host', id: 'list-music'},
      {kind: 'host', id: 'refresh'},
      {kind: 'host', id: 'repeat'},
      {kind: 'host', id: 'check'},
      {kind: 'host', id: 'music'}
    ])
    expect(items.map(item => item.disabled)).toEqual(header.moreMenu.items.map(item => item.disabled))
    for (const item of items) {
      expect('description' in item).toBe(false)
      expect('triggerTitle' in item).toBe(false)
    }
  })

  it('maps match badge states to Badge props', () => {
    const matched = matchBadge({matched: true, videoTitle: '示例视频', pending: false})
    expect(matchBadgeView(matched)).toEqual({
      label: '已匹配',
      tone: 'accent',
      icon: {kind: 'host', id: 'check'}
    })
    expect(matchVideoTitle(matched)).toBe('示例视频')

    const pending = matchBadge({matched: false, videoTitle: '', pending: true})
    expect(matchBadgeView(pending)).toEqual({
      label: '待匹配',
      tone: 'neutral',
      icon: {kind: 'host', id: 'clock'}
    })
    expect(matchVideoTitle(pending)).toBeUndefined()

    const missing = matchBadge({matched: false, videoTitle: '', pending: false})
    const missingView = matchBadgeView(missing)
    expect(missingView).toEqual({label: '未找到', tone: 'danger'})
    expect('icon' in missingView).toBe(false)
    expect(matchVideoTitle(missing)).toBeUndefined()
  })

  it('maps track section rows, actions and replace button to contract props', () => {
    const tracks = trackSectionProps(fixtureState('F01-main-populated-wide'))
    expect(tracks.eyebrow).toBe("TODAY'S PICKS")
    expect(tracks.title).toBe('今日歌曲')
    const row = tracks.rows[0]
    expect(row).toBeDefined()
    if (!row) return

    expect(menuViewItems(row.actionsMenu.items).map(item => item.icon)).toEqual([
      {kind: 'host', id: 'list-music'},
      {kind: 'host', id: 'repeat'}
    ])
    expect(menuViewItems(row.actionsMenu.items).map(item => item.disabled)).toEqual(
      row.actionsMenu.items.map(item => item.disabled)
    )
    expect(buttonView(row.replaceButton, REPLACE_BUTTON_LABEL)).toEqual({
      label: '更换',
      icon: {kind: 'host', id: 'repeat'},
      disabled: false,
      tone: 'secondary'
    })
    expect(buttonView(row.playButton).label).toBe(String(row.index + 1))
    expect(textProps({value: row.title, variant: 'body', tone: 'primary', lines: 1})).toEqual({
      value: row.title,
      variant: 'body',
      tone: 'primary',
      lines: 1
    })
  })

  it('maps degraded settings and replacement controls without unsupported props', () => {
    const settings = sourceSettingsDialogProps(fixtureState('F22-settings-open').settings)
    expect(buttonView(settings.closeButton)).toEqual({
      label: '关闭',
      icon: {kind: 'host', id: 'x'},
      disabled: false
    })

    const replacement = replacementDialogProps(fixtureState('F16-replace-open-origin').replacement)
    expect(buttonView(replacement.closeButton).label).toBe('关闭')
    expect(buttonView(replacement.results.moreButton)).toMatchObject({
      label: '更多结果',
      icon: {kind: 'host', id: 'chevron-down'}
    })
    const error = textProps({value: replacement.error.text, tone: 'danger'})
    expect(error).toEqual({value: replacement.error.text, tone: 'danger'})
    expect('role' in error).toBe(false)
  })

  it('rejects buttons without a visible label', () => {
    expect(() => buttonView({icon: 'play', disabled: false, action: 'retry'})).toThrow('Button has no visible label')
  })
})
