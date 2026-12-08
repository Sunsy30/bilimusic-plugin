import {describe, expect, it} from 'vitest'
import {defineCommand} from './command.js'
import {defineActivationEvents} from './event.js'
import {defineIconTheme} from './icon-theme.js'
import {defineTheme} from './theme.js'
import {defineView} from './view.js'

describe('defineView', () => {
  it('returns a frozen view definition', () => {
    const view = defineView({id: 'player', title: 'Player', presentation: 'panel'})
    expect(view).toEqual({kind: 'view', id: 'player', title: 'Player', presentation: 'panel'})
    expect(Object.isFrozen(view)).toBe(true)
    expect(defineView({})).toEqual({kind: 'view'})
  })

  it('rejects fixed or invalid fields', () => {
    expect(() => defineView({entry: 'index.html'} as never)).toThrow(/view.entry is fixed/)
    expect(() => defineView({id: 'Bad Id'} as never)).toThrow(/must match/)
    expect(() => defineView({presentation: 'tab'} as never)).toThrow(/presentation must be one of/)
    expect(() => defineView({unknown: true} as never)).toThrow(/unknown field\(s\): unknown/)
  })
})

describe('defineTheme', () => {
  it('returns a frozen theme definition with its title', () => {
    const theme = defineTheme({title: 'Ocean', light: {background: '#ffffff'}})
    expect(theme).toEqual({kind: 'theme', title: 'Ocean', light: {background: '#ffffff'}})
    expect(Object.isFrozen(theme)).toBe(true)
  })

  it('rejects malformed themes', () => {
    expect(() => defineTheme({title: 'Ocean', unknown: true} as never)).toThrow(/unknown field\(s\): unknown/)
    expect(() => defineTheme({title: ''} as never)).toThrow(/must not be empty/)
    expect(() => defineTheme({title: 'Ocean', light: {background: 1}} as never)).toThrow()
  })
})

describe('defineIconTheme', () => {
  it('returns a frozen icon theme definition', () => {
    const theme = defineIconTheme({title: 'Minimal', icons: {play: ['M0 0h1v1z']}})
    expect(theme).toEqual({kind: 'icon-theme', title: 'Minimal', format: 'vector-v1', icons: {play: ['M0 0h1v1z']}})
    expect(Object.isFrozen(theme)).toBe(true)
  })

  it('rejects invalid slots, path data, empty icon sets and unknown fields', () => {
    for (const slot of ['play--icon', 'Play', '-play', 'play-']) {
      expect(() => defineIconTheme({title: 'Minimal', icons: {[slot]: ['M0 0']}})).toThrow(/not a valid icon slot name/)
    }
    expect(() => defineIconTheme({title: 'Minimal', icons: {play: ['<svg>']}})).toThrow(/unsupported SVG path data/)
    expect(() => defineIconTheme({title: 'Minimal', icons: {}})).toThrow(/at least one icon/)
    expect(() => defineIconTheme({title: 'Minimal', icons: {play: []}})).toThrow(/at least one path/)
    expect(() => defineIconTheme({title: 'Minimal', icons: {play: ['M0 0']}, unknown: true} as never)).toThrow(
      /unknown field\(s\): unknown/
    )
  })
})

describe('defineCommand', () => {
  it('returns a frozen command definition with a handler', () => {
    const handler = (): void => {}
    const command = defineCommand({title: 'Play', placements: ['commandPalette'], handler})
    expect(command).toEqual({
      kind: 'command',
      manifest: {title: 'Play', placements: ['commandPalette']},
      handler
    })
    expect(Object.isFrozen(command)).toBe(true)
    expect(Object.isFrozen(command.manifest)).toBe(true)
  })

  it('allows omitting the title', () => {
    const command = defineCommand({handler: () => {}})
    expect(command.manifest).toEqual({})
  })

  it('rejects malformed commands', () => {
    expect(() => defineCommand({handler: 'nope'} as never)).toThrow(/handler must be a function/)
    expect(() => defineCommand({handler: () => {}, unknown: true} as never)).toThrow(/unknown field\(s\): unknown/)
    expect(() => defineCommand({title: '', handler: () => {}})).toThrow(/must not be empty/)
    expect(() => defineCommand({placements: ['unknown'], handler: () => {}} as never)).toThrow(/must be one of/)
  })
})

describe('defineActivationEvents', () => {
  it('returns a frozen copy of known unique events', () => {
    const events = defineActivationEvents(['player.trackChanged', 'library.changed'])
    expect(events).toEqual(['player.trackChanged', 'library.changed'])
    expect(Object.isFrozen(events)).toBe(true)
  })

  it('rejects unknown, duplicate and excessive events', () => {
    expect(() => defineActivationEvents(['player.stopped'] as never)).toThrow(/must be one of/)
    expect(() => defineActivationEvents(['player.trackChanged', 'player.trackChanged'])).toThrow(/duplicate/)
    expect(() =>
      defineActivationEvents([
        'player.trackChanged',
        'library.changed',
        'accounts.connectionChanged',
        'workspace.visibilityChanged',
        'player.trackChanged'
      ])
    ).toThrow(/at most 4 entries/)
  })
})
