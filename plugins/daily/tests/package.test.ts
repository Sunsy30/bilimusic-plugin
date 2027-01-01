import {readFile, readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readPluginArchive} from '@bilimusic/plugin-tools/core'
import {beforeAll, describe, expect, it} from 'vitest'
import {createBuilder} from 'vite'

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const archiveDirectory = fileURLToPath(new URL('../dist/plugin/production', import.meta.url))
let archiveBytes: Uint8Array
let archive: ReturnType<typeof readPluginArchive>

beforeAll(async () => {
  const builder = await createBuilder({
    root: projectRoot,
    configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    logLevel: 'silent'
  })
  await builder.buildApp()
  const archives = (await readdir(archiveDirectory)).filter(file => file.endsWith('.bmplugin'))
  expect(archives).toHaveLength(1)
  archiveBytes = new Uint8Array(await readFile(join(archiveDirectory, archives[0] ?? '')))
  archive = readPluginArchive(archiveBytes)
}, 120_000)

describe('daily plugin package', () => {
  it('builds one standard-only archive at the same plugin identity', () => {
    expect(archive.manifest.format).toBe('bmplugin/1')
    expect(archive.manifest.id).toBe('bilimusic.daily')
    expect(archive.manifest.version).toBe('2.2.0')
    expect(archive.manifest.entry).toBe('code/main.js')
    expect(archive.manifest.minAppVersion).toBe('0.6.0')
    expect(archive.files.has('manifest.json')).toBe(true)
    expect(archive.files.has('code/main.js')).toBe(true)
    expect(archive.files.has('code/daily/ui.js')).toBe(true)
    expect(archive.files.has('icons/entry.json')).toBe(true)
  })

  it('declares the standard page with auto-discovered host components', () => {
    expect(archive.manifest.permissions).toEqual([
      {name: 'views.open', scope: {renderers: ['standard']}},
      {name: 'accounts.connect', scope: {providers: ['netease']}},
      {
        name: 'accounts.request',
        scope: {
          routes: [
            'netease.daily-songs',
            'netease.legacy-daily',
            'netease.account-entitlement',
            'netease.daily-songs-diagnostic'
          ]
        }
      },
      {
        name: 'http.request',
        required: false,
        scope: {
          allow: [
            'https://p1.music.126.net',
            'https://p2.music.126.net',
            'https://p3.music.126.net',
            'https://p4.music.126.net'
          ].map(origin => ({origin, pathPrefix: '/', methods: ['GET']}))
        }
      },
      {name: 'catalog.search', scope: {providers: ['bilibili'], kinds: ['video']}},
      {name: 'player.control', scope: {actions: ['play']}},
      {name: 'player.read'},
      {name: 'player.queue.write', scope: {actions: ['add']}},
      {name: 'library.write', scope: {actions: ['playlist.add', 'playlist.create']}},
      {name: 'metadata.write', required: false},
      {name: 'lyrics.write', required: false},
      {name: 'extensions.provide', scope: {contracts: ['bilimusic.content.browse']}}
    ])
    expect(archive.manifest.contributes?.views).toEqual([
      {
        id: 'daily',
        title: '每日推荐',
        presentation: 'page',
        renderer: 'standard',
        registration: 'daily',
        uiEntry: 'code/daily/ui.js',
        components: [
          'Artwork',
          'Badge',
          'Button',
          'Divider',
          'Icon',
          'Input',
          'Menu',
          'Notice',
          'Stack',
          'Surface',
          'Tabs',
          'Text'
        ],
        skeleton: 'list',
        icon: {kind: 'plugin', id: 'entry'}
      }
    ])
    expect(archive.manifest.contributes?.commands).toEqual([
      {id: 'open', title: '每日推荐', icon: {kind: 'plugin', id: 'entry'}, placements: ['plugin.tools']}
    ])
    expect(archive.manifest.contributes?.providers).toEqual([
      {id: 'songs', contract: 'bilimusic.content.browse', version: 1, title: '每日推荐'}
    ])
  })

  it('ships no WebView fallback or recommendations view', () => {
    expect(archive.manifest.contributes?.views?.some(view => view.renderer === 'webview')).toBe(false)
    expect(JSON.stringify(archive.manifest)).not.toContain('recommendations')
    for (const file of archive.files.keys()) expect(file).not.toContain('recommendations')
    const source = [...archive.files.values()].map(bytes => Buffer.from(bytes).toString('utf8')).join('\n')
    expect(source).not.toContain('index.html')
    expect(source).not.toContain("views.handle('recommendations'")
  })
})
