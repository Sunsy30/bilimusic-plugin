import {describe, expect, it} from 'vitest'
import {defineBmpluginConfig, normalizeBmpluginConfig} from './config.js'

describe('normalizeBmpluginConfig', () => {
  it('normalizes manifest, contributes and dependency entries', () => {
    const config = normalizeBmpluginConfig({
      manifest: {
        id: 'author.tool',
        platforms: ['windows', 'android'],
        hostApiVersion: 2,
        minAppVersion: '0.6.0',
        minWebView: {windows: '120.0.0'},
        permissions: ['player.read', {name: 'files.read', required: true, platforms: ['android']}],
        providers: [{id: 'radio', title: 'Radio', contract: 'radio/v1', version: 1}],
        contributes: {
          commands: [{id: 'play', title: 'Play', placements: ['commandPalette']}],
          views: [{id: 'player', title: 'Player', entry: 'views/player/index.html', presentation: 'page'}],
          themes: [{id: 'ocean', title: 'Ocean', entry: 'themes/ocean.json'}],
          iconThemes: [{id: 'minimal', title: 'Minimal', entry: 'icons/minimal.json'}],
          activationEvents: ['player.trackChanged'],
          deviceLayout: {safeArea: {title: 'Inset'}},
          configuration: {
            settingsVersion: 2,
            fields: [{key: 'enabled', label: 'Enabled', scope: 'device', type: 'boolean', default: true}]
          }
        }
      },
      dependencies: {
        'author.base': {range: '^1.0.0', optional: true, platforms: ['windows']},
        'author.util': '^2.0.0'
      },
      fallbackPaths: ['vendor', 'dist/vendor'],
      marketplace: {name: 'Tool', description: 'A tool', category: 'tool', keywords: ['music']},
      publish: {tag: 'latest', dryRun: true}
    })

    expect(config.manifest).toMatchObject({
      id: 'author.tool',
      platforms: ['windows', 'android'],
      hostApiVersion: 2,
      minAppVersion: '0.6.0',
      minWebView: {windows: '120.0.0'}
    })
    expect(config.manifest.permissions).toEqual([
      {name: 'player.read'},
      {name: 'files.read', required: true, platforms: ['android']}
    ])
    expect(config.manifest.providers).toEqual([{id: 'radio', title: 'Radio', contract: 'radio/v1', version: 1}])
    expect(config.manifest.contributes?.commands).toEqual([{id: 'play', title: 'Play', placements: ['commandPalette']}])
    expect(config.dependencies).toEqual({
      'author.base': {range: '^1.0.0', optional: true, platforms: ['windows']},
      'author.util': '^2.0.0'
    })
    expect(config.fallbackPaths).toEqual(['vendor', 'dist/vendor'])
    expect(Object.isFrozen(config)).toBe(true)
    expect(Object.isFrozen(config.manifest.contributes?.commands?.[0])).toBe(true)
  })

  it('does not reject unknown keys by silently dropping them', () => {
    expect(() => normalizeBmpluginConfig({manifest: {id: 'author.tool', typo: true}})).toThrow(
      /unknown field\(s\): typo/
    )
  })

  it('rejects fields derived from package.json or the build', () => {
    expect(() => normalizeBmpluginConfig({manifest: {version: '1.0.0'}})).toThrow(/version is read from package.json/)
    expect(() => normalizeBmpluginConfig({manifest: {entry: 'code/main.js'}})).toThrow(
      /entry is derived from the entry option/
    )
    expect(() => normalizeBmpluginConfig({manifest: {format: 'bmplugin/1'}})).toThrow(/format is fixed/)
    expect(() => normalizeBmpluginConfig({manifest: {dependencies: {}}})).toThrow(/belongs at the top level/)
  })

  it('validates manifest enums and nested values', () => {
    expect(() => normalizeBmpluginConfig({manifest: {hostApiVersion: 3}})).toThrow(/hostApiVersion must be 1 or 2/)
    expect(() => normalizeBmpluginConfig({manifest: {platforms: []}})).toThrow(/must not be empty/)
    expect(() => normalizeBmpluginConfig({manifest: {platforms: ['windows', 'windows']}})).toThrow(/duplicate/)
    expect(() => normalizeBmpluginConfig({manifest: {minWebView: {plan9: '1.0.0'}}})).toThrow(
      /minWebView key must be one of/
    )
    expect(() => normalizeBmpluginConfig({manifest: {minAppVersion: '1.0'}})).toThrow(/plain x.y.z version/)
  })

  it('validates contributes entries', () => {
    expect(() => normalizeBmpluginConfig({manifest: {contributes: {commands: [{id: 'play'}]}}})).toThrow(
      /commands\[0\]\.title must be a string/
    )
    expect(() =>
      normalizeBmpluginConfig({
        manifest: {contributes: {views: [{id: 'v', title: 'V', entry: 'x', presentation: 'tab'}]}}
      })
    ).toThrow(/presentation must be one of/)
    expect(() =>
      normalizeBmpluginConfig({
        manifest: {contributes: {activationEvents: ['player.trackChanged', 'player.trackChanged']}}
      })
    ).toThrow(/duplicate/)
  })

  it('validates slot placement, template and tabLabel combinations', () => {
    const valid = normalizeBmpluginConfig({
      manifest: {
        contributes: {
          slots: [{id: 'top', title: 'Top', placement: 'explore.rankings', template: 'rankedList', tabLabel: 'Top'}]
        }
      }
    })
    expect(valid.manifest.contributes?.slots).toEqual([
      {id: 'top', title: 'Top', placement: 'explore.rankings', template: 'rankedList', tabLabel: 'Top'}
    ])
    expect(() =>
      normalizeBmpluginConfig({
        manifest: {
          contributes: {slots: [{id: 'cards', title: 'Cards', placement: 'explore.cards', template: 'rankedList'}]}
        }
      })
    ).toThrow(/contributes\.slots\[0\]\.template must be 'card'.*placement is 'explore\.cards'/)
    expect(() =>
      normalizeBmpluginConfig({
        manifest: {
          contributes: {slots: [{id: 'rankings', title: 'Rankings', placement: 'explore.rankings', template: 'card'}]}
        }
      })
    ).toThrow(/contributes\.slots\[0\]\.template must be 'rankedList'/)
    expect(() =>
      normalizeBmpluginConfig({
        manifest: {
          contributes: {
            slots: [{id: 'cards', title: 'Cards', placement: 'explore.cards', template: 'card', tabLabel: 'X'}]
          }
        }
      })
    ).toThrow(/contributes\.slots\[0\]\.tabLabel is only allowed with template 'rankedList'/)
  })

  it('validates configuration settings through the shared validator', () => {
    expect(() =>
      normalizeBmpluginConfig({
        manifest: {
          contributes: {
            configuration: {
              settingsVersion: 1,
              fields: [{key: 'mode', label: 'Mode', scope: 'device', type: 'enum', values: ['a', 'b'], default: 'c'}]
            }
          }
        }
      })
    ).toThrow(/default must be one of its values/)
  })
})

describe('defineBmpluginConfig', () => {
  it('validates and freezes the author object', () => {
    const config = defineBmpluginConfig({
      manifest: {id: 'author.tool', platforms: ['windows']},
      marketplace: {category: 'tool'}
    })
    expect(Object.isFrozen(config)).toBe(true)
    expect(Object.isFrozen(config.manifest.platforms)).toBe(true)
    expect(config.manifest.id).toBe('author.tool')
  })

  it('rejects non-object input', () => {
    expect(() => defineBmpluginConfig(null as never)).toThrow(/bmplugin config must be an object/)
  })
})

describe('view and icon configuration', () => {
  const icon = {kind: 'plugin', id: 'songs'}
  const common = {id: 'music', title: 'Music', presentation: 'page', icon, skeleton: 'list'}
  const html = {...common, renderer: 'webview', entry: 'views/music/index.html'}
  const standard = {
    ...common,
    id: 'songs',
    renderer: 'standard',
    registration: 'songs',
    uiEntry: 'code/pages/songs.js',
    components: ['Text', 'TrackList'],
    fallback: 'music'
  }
  const slot = {id: 'music', title: 'Music', placement: 'explore.cards', template: 'card', icon}
  const declaration = {id: 'songs', entry: 'icons/music.json', name: 'music'}

  function normalize(contributes: unknown) {
    return normalizeBmpluginConfig({manifest: {contributes}}).manifest.contributes
  }

  it('preserves validated standard, webview, slot and icon fields', () => {
    const input = {views: [html, standard], slots: [slot], icons: [declaration]}
    expect(normalize(input)).toEqual(input)
  })

  it.each([
    [html, {title: ''}, 'title'],
    [html, {presentation: 'popup'}, 'presentation'],
    [html, {entry: 12}, 'entry'],
    [html, {renderer: undefined, id: 'A'}, 'id'],
    [html, {renderer: 'invalid'}, 'renderer'],
    [standard, {title: false}, 'title'],
    [standard, {presentation: 'popup'}, 'presentation'],
    [standard, {registration: 'a b'}, 'registration'],
    [standard, {components: []}, 'components'],
    [standard, {components: ['Button', 'Button']}, 'components'],
    [standard, {components: ['Text', 'Other']}, 'components[1]'],
    [standard, {fallback: {}}, 'fallback'],
    [standard, {skeleton: 'tiles'}, 'skeleton'],
    [standard, {icon: 'legacy'}, 'icon'],
    [html, {icon: {kind: 'remote', id: 'a'}}, 'icon.kind'],
    [html, {icon: {kind: 'host', id: 'a/b'}}, 'icon.id'],
    [html, {icon: {kind: 'host', id: 'media-play'}}, 'icon.id'],
    [standard, {icon: {kind: 'plugin', id: 'a/b'}}, 'icon.id']
  ] as const)('checks fields in %o with %o', (base, patch, field) => {
    expect(() => normalize({views: [{...base, ...patch}]})).toThrow('views[0].' + field)
  })

  it('accepts known host icon slots and rejects unknown ones in views and slots', () => {
    const hostIcon = {kind: 'host', id: 'calendar-days'}
    expect(normalize({views: [{...html, icon: hostIcon}]})).toMatchObject({views: [{icon: hostIcon}]})
    expect(normalize({slots: [{...slot, icon: hostIcon}]})).toMatchObject({slots: [{icon: hostIcon}]})
    expect(() => normalize({views: [{...html, icon: {kind: 'host', id: 'not-a-slot'}}]})).toThrow(
      /views\[0\]\.icon\.id must be a host icon slot/
    )
    expect(() => normalize({slots: [{...slot, icon: {kind: 'host', id: 'not-a-slot'}}]})).toThrow(
      /slots\[0\]\.icon\.id must be a host icon slot/
    )
  })

  it.each(['views/a.js', 'code/main.js', 'code/../../a.js', 'code/a.ts', 'code/.js'])(
    'rejects malformed entry %s',
    uiEntry => {
      expect(() => normalize({views: [{...standard, uiEntry}]})).toThrow('views[0].uiEntry')
    }
  )

  it('annotates slot and icon errors with their array index', () => {
    expect(() => normalize({slots: [{...slot, icon: 'cover'}]})).toThrow('slots[0].icon')
    for (const field of ['id', 'entry', 'name']) {
      expect(() => normalize({icons: [declaration, {...declaration, [field]: '???'}]})).toThrow('icons[1].' + field)
    }
  })
})
