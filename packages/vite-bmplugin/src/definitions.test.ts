import {describe, expect, it} from 'vitest'
import {defineCommand} from './command.js'
import {defineActivationEvents} from './event.js'
import {defineIconTheme} from './icon-theme.js'
import {defineTheme} from './theme.js'
import {defineStandardView, defineView, defineWebView} from './view.js'

const Button = Object.assign(() => null, {displayName: 'Button'})

describe('defineView', () => {
  it('returns a frozen standard view definition by default', () => {
    const view = defineView({id: 'player', title: 'Player', presentation: 'panel'})
    expect(view).toEqual({
      kind: 'view',
      renderer: 'standard',
      id: 'player',
      title: 'Player',
      presentation: 'panel'
    })
    expect(Object.isFrozen(view)).toBe(true)
    expect(defineView({})).toEqual({kind: 'view', renderer: 'standard'})
  })

  it('keeps an explicit webview renderer', () => {
    const view = defineView({renderer: 'webview', title: 'Home'})
    expect(view).toEqual({kind: 'view', renderer: 'webview', title: 'Home'})
  })

  it('rejects fixed or invalid fields', () => {
    expect(() => defineView({entry: 'index.html'} as never)).toThrow(/unknown field\(s\): entry/)
    expect(() => defineView({id: 'Bad Id'} as never)).toThrow(/must match/)
    expect(() => defineView({presentation: 'tab'} as never)).toThrow(/presentation must be one of/)
    expect(() => defineView({unknown: true} as never)).toThrow(/unknown field\(s\): unknown/)
    expect(() => defineView({components: ['Nope']} as never)).toThrow(/not a host component/)
    expect(() => defineView({icon: {kind: 'host', id: 'Media/Play'}} as never)).toThrow(
      /icon\.id must be a host icon slot/
    )
    expect(() => defineView({icon: {kind: 'host', id: 'media-play'}} as never)).toThrow(
      /icon\.id must be a host icon slot/
    )
    expect(() => defineView({icon: {kind: 'plugin', id: 'Media/Play'}} as never)).toThrow(/icon\.id must match/)
  })

  it('accepts host icon slots in view declarations', () => {
    const icon = {kind: 'host', id: 'calendar-days'} as const
    expect(defineView({icon}).icon).toEqual(icon)
  })
})

describe('defineWebView', () => {
  it('returns a frozen webview definition without an entry', () => {
    const view = defineWebView({id: 'home', title: 'Home'})
    expect(view).toEqual({kind: 'view', renderer: 'webview', id: 'home', title: 'Home'})
    expect(Object.isFrozen(view)).toBe(true)
    expect(() => defineWebView({entry: 'index.html'} as never)).toThrow(/unknown field\(s\): entry/)
    expect(() => defineWebView({components: ['Button']} as never)).toThrow(/unknown field\(s\): components/)
    expect(() => defineWebView({renderer: 'standard'} as never)).toThrow(/unknown field\(s\): renderer/)
  })
})

describe('defineStandardView', () => {
  it('returns a frozen standard definition with component names or objects', () => {
    const ui = (): null => null
    const view = defineStandardView({title: 'Songs', components: [Button, 'Text'], ui})
    expect(view).toMatchObject({
      kind: 'view',
      renderer: 'standard',
      title: 'Songs',
      components: [Button, 'Text'],
      ui
    })
    expect(Object.isFrozen(view)).toBe(true)
  })

  it('accepts auto-discovery switches, explicit arrays and a Preact component', () => {
    const ui = (): null => null
    expect(defineStandardView({ui})).toMatchObject({kind: 'view', renderer: 'standard', ui})
    expect(defineStandardView({components: true, ui}).components).toBe(true)
    expect(defineStandardView({components: false, ui}).components).toBe(false)
    expect(defineView({components: true})).toMatchObject({kind: 'view', renderer: 'standard', components: true})
    expect(defineView({components: false})).toMatchObject({kind: 'view', renderer: 'standard', components: false})
    expect(() => defineStandardView({components: 1, ui} as never)).toThrow(/must be an array/)
    expect(() => defineStandardView({components: ['Button'], ui: 'nope'} as never)).toThrow(
      /ui must be a Preact component/
    )
    expect(() => defineStandardView({components: ['Button'], ui: () => null, renderer: 'webview'} as never)).toThrow(
      /unknown field\(s\): renderer/
    )
    expect(() => defineStandardView({components: ['Button'], ui: () => null, metadata: {}} as never)).toThrow(
      /unknown field\(s\): metadata/
    )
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
  it('accepts host icon slots and rejects unknown host slots', () => {
    const handler = (): void => {}
    const icon = {kind: 'host', id: 'calendar-days'} as const
    expect(defineCommand({title: 'Play', icon, handler}).manifest.icon).toEqual(icon)
    expect(() => defineCommand({title: 'Play', icon: {kind: 'host', id: 'media-play'} as never, handler})).toThrow(
      /command\.icon\.id must be a host icon slot/
    )
  })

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
