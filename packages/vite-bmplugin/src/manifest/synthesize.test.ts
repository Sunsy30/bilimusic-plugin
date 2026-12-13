import {describe, expect, it} from 'vitest'
import {DEFAULT_MIN_APP_VERSION, DESKTOP_PLATFORMS, PACKAGE_FORMAT, PLUGIN_PLATFORMS} from '../contract.js'
import {normalizeBmpluginConfig} from '../config.js'
import type {DiscoveredContributions} from './discover.js'
import {synthesizeManifest} from './synthesize.js'

const baseContributions = (overrides: Partial<DiscoveredContributions> = {}): DiscoveredContributions => ({
  views: [],
  standardPages: [],
  themes: [],
  iconThemes: [],
  commands: [],
  ...overrides
})

const booleanField = {
  key: 'enabled',
  label: 'Enabled',
  scope: 'device' as const,
  type: 'boolean' as const,
  default: true
}
const integerField = {
  key: 'count',
  label: 'Count',
  scope: 'device' as const,
  type: 'integer' as const,
  min: 1,
  max: 9,
  default: 3
}

function synthesize(
  manifest: unknown,
  contributions: Partial<DiscoveredContributions> = {},
  options: {entrySourceExists?: boolean; packageJson?: unknown; config?: Record<string, unknown>} = {}
) {
  return synthesizeManifest({
    packageJson: options.packageJson ?? {name: 'author.tool', version: '1.2.3'},
    config: normalizeBmpluginConfig({...options.config, manifest}),
    contributions: baseContributions(contributions),
    entrySourceExists: options.entrySourceExists ?? true
  })
}

describe('synthesizeManifest', () => {
  it('builds a code plugin from package.json and discovered contributions', () => {
    const manifest = synthesize(
      {},
      {
        views: [{id: 'player', title: 'Player', entry: 'views/player/index.html', presentation: 'page'}],
        commands: [{id: 'play', file: 'src/commands/play.ts', manifest: {id: 'play', title: 'Play'}}]
      }
    )

    expect(manifest).toMatchObject({
      format: PACKAGE_FORMAT,
      id: 'author.tool',
      version: '1.2.3',
      hostApiVersion: 2,
      minAppVersion: DEFAULT_MIN_APP_VERSION,
      platforms: [...DESKTOP_PLATFORMS],
      entry: 'code/main.js',
      permissions: []
    })
    expect(manifest.contributes?.views).toEqual([
      {id: 'player', title: 'Player', entry: 'views/player/index.html', presentation: 'page'}
    ])
    expect(manifest.contributes?.commands).toEqual([{id: 'play', title: 'Play'}])
  })

  it('resolves slot commands against discovered commands', () => {
    const manifest = synthesize(
      {
        contributes: {
          slots: [{id: 'top', title: 'Top', placement: 'explore.cards', template: 'card', command: 'play'}]
        }
      },
      {commands: [{id: 'play', file: 'src/commands/play.ts', manifest: {id: 'play', title: 'Play'}}]}
    )

    expect(manifest.contributes?.slots).toEqual([
      {id: 'top', title: 'Top', placement: 'explore.cards', template: 'card', command: 'play'}
    ])
    expect(manifest.contributes?.commands).toEqual([{id: 'play', title: 'Play'}])
  })

  it('resolves slot commands against explicit commands', () => {
    const manifest = synthesize({
      contributes: {
        commands: [{id: 'play', title: 'Play'}],
        slots: [
          {id: 'top', title: 'Top', placement: 'explore.rankings', template: 'rankedList', command: 'play'},
          {id: 'fresh', title: 'Fresh', placement: 'explore.cards', template: 'card', command: 'play'}
        ]
      }
    })

    expect(manifest.contributes?.slots).toEqual([
      {id: 'top', title: 'Top', placement: 'explore.rankings', template: 'rankedList', command: 'play'},
      {id: 'fresh', title: 'Fresh', placement: 'explore.cards', template: 'card', command: 'play'}
    ])
  })

  it('rejects a slot command that is not contributed', () => {
    expect(() =>
      synthesize({
        contributes: {
          slots: [{id: 'top', title: 'Top', placement: 'explore.cards', template: 'card', command: 'play'}]
        }
      })
    ).toThrow(/contributes\.slots\[0\]\.command must reference a command of this plugin: play/)
  })

  it('rejects duplicate slot ids', () => {
    expect(() =>
      synthesize({
        contributes: {
          slots: [
            {id: 'top', title: 'Top', placement: 'explore.cards', template: 'card'},
            {id: 'top', title: 'Again', placement: 'explore.rankings', template: 'rankedList'}
          ]
        }
      })
    ).toThrow(/contributes\.slots\[1\]\.id duplicates contributes\.slots\[0\]\.id: top/)
  })

  it('targets every platform for a pure theme plugin', () => {
    const manifest = synthesize({}, {themes: [{id: 'ocean', title: 'Ocean', document: {}}]}, {entrySourceExists: false})

    expect(manifest.platforms).toEqual([...PLUGIN_PLATFORMS])
    expect(manifest.entry).toBeNull()
    expect(manifest.contributes?.themes).toEqual([{id: 'ocean', title: 'Ocean', entry: 'themes/ocean.json'}])
    expect(manifest.contributes?.iconThemes).toBeUndefined()
  })

  it('requires an entry module when executable contributions exist', () => {
    expect(() =>
      synthesize(
        {},
        {commands: [{id: 'play', file: 'src/commands/play.ts', manifest: {id: 'play', title: 'Play'}}]},
        {entrySourceExists: false}
      )
    ).toThrow(/no entry module/)
  })

  it('lets explicit contributions replace generated entries by id and appends the rest', () => {
    const manifest = synthesize(
      {
        contributes: {
          commands: [
            {id: 'play', title: 'Play (menu)'},
            {id: 'stop', title: 'Stop'}
          ]
        }
      },
      {
        commands: [
          {id: 'play', file: 'src/commands/play.ts', manifest: {id: 'play', title: 'Play'}},
          {id: 'next', file: 'src/commands/next.ts', manifest: {id: 'next', title: 'Next'}}
        ]
      }
    )

    expect(manifest.contributes?.commands).toEqual([
      {id: 'play', title: 'Play (menu)'},
      {id: 'next', title: 'Next'},
      {id: 'stop', title: 'Stop'}
    ])
  })

  it('rejects duplicate explicit contribution ids', () => {
    expect(() =>
      synthesize({
        contributes: {
          commands: [
            {id: 'play', title: 'A'},
            {id: 'play', title: 'B'}
          ]
        }
      })
    ).toThrow(/duplicate id: play/)
  })

  it('normalizes dependencies, sorts them and strips local paths', () => {
    const manifest = synthesize(
      {platforms: ['windows', 'android']},
      {},
      {
        entrySourceExists: false,
        config: {
          dependencies: {
            'author.b': {
              range: '^2.0.0',
              optional: true,
              platforms: ['android'],
              path: '../b',
              fallbackPath: 'vendor/b'
            },
            'author.a': '^1.0.0'
          }
        }
      }
    )

    expect(manifest.dependencies).toEqual([
      {id: 'author.a', range: '^1.0.0'},
      {id: 'author.b', range: '^2.0.0', optional: true, platforms: ['android']}
    ])
  })

  it('rejects dependencies that target undeclared platforms or the plugin itself', () => {
    expect(() =>
      synthesize(
        {platforms: ['windows']},
        {},
        {config: {dependencies: {'author.b': {range: '^1.0.0', platforms: ['android']}}}}
      )
    ).toThrow(/targets an undeclared platform: android/)
    expect(() => synthesize({}, {}, {config: {dependencies: {'author.tool': '^1.0.0'}}})).toThrow(
      /must not contain the plugin itself/
    )
  })

  it('normalizes permissions and rejects undeclared permission platforms', () => {
    const manifest = synthesize({
      platforms: ['windows', 'android'],
      permissions: ['player.read', {name: 'files.read', required: true, platforms: ['android']}]
    })
    expect(manifest.permissions).toEqual([
      {name: 'player.read'},
      {name: 'files.read', required: true, platforms: ['android']}
    ])

    expect(() =>
      synthesize({platforms: ['windows'], permissions: [{name: 'files.read', platforms: ['android']}]})
    ).toThrow(/Permission files.read targets an undeclared platform: android/)
  })

  it('lets explicit activationEvents replace discovered events', () => {
    const merged = synthesize(
      {contributes: {activationEvents: ['library.changed']}},
      {activationEvents: ['player.trackChanged']}
    )
    expect(merged.contributes?.activationEvents).toEqual(['library.changed'])

    const generated = synthesize({}, {activationEvents: ['player.trackChanged']})
    expect(generated.contributes?.activationEvents).toEqual(['player.trackChanged'])
  })

  it('merges configuration fields by key and takes the explicit settingsVersion', () => {
    const manifest = synthesize(
      {
        contributes: {
          configuration: {settingsVersion: 2, fields: [booleanField, integerField]}
        }
      },
      {configuration: {settingsVersion: 1, fields: [booleanField]}}
    )

    expect(manifest.contributes?.configuration).toEqual({
      settingsVersion: 2,
      fields: [booleanField, integerField]
    })
  })

  it('requires hostApiVersion 2 for v2 contributions', () => {
    expect(() => synthesize({hostApiVersion: 1}, {}, {config: {dependencies: {'author.base': '^1.0.0'}}})).toThrow(
      /hostApiVersion must be 2/
    )
  })

  it('includes deviceLayout and enforces its minimum app version', () => {
    const manifest = synthesize({contributes: {deviceLayout: {safeArea: {title: 'Inset'}}}})
    expect(manifest.contributes?.deviceLayout).toEqual({safeArea: {title: 'Inset'}})

    expect(() =>
      synthesize({minAppVersion: '0.5.1', contributes: {deviceLayout: {safeArea: {title: 'Inset'}}}})
    ).toThrow(/deviceLayout requires minAppVersion 0.5.2/)
  })

  it('resolves the id from manifest.id before package.json.name', () => {
    const manifest = synthesize({id: 'author.explicit'}, {}, {packageJson: {name: 'not a plugin', version: '1.0.0'}})
    expect(manifest.id).toBe('author.explicit')
  })

  it('rejects a package name that is not a plugin id', () => {
    expect(() => synthesize({}, {}, {packageJson: {name: 'not-a-plugin', version: '1.0.0'}})).toThrow(
      /package.json.name is not a plugin id/
    )
  })

  it('copies minWebView declarations', () => {
    const manifest = synthesize({minWebView: {windows: '120.0.0', android: '120.0.0'}})
    expect(manifest.minWebView).toEqual({windows: '120.0.0', android: '120.0.0'})
  })
})
