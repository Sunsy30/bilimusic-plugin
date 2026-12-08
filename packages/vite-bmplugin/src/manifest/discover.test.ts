import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'
import {discoverContributions} from './discover.js'

let projectDir: string

async function write(relativePath: string, content: string): Promise<void> {
  const file = join(projectDir, relativePath)
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content, 'utf8')
}

beforeEach(async () => {
  projectDir = await mkdtemp(join(tmpdir(), 'vite-bmplugin-discover-'))
  await write('package.json', '{"type": "module"}\n')
})

afterEach(async () => {
  await rm(projectDir, {recursive: true, force: true})
})

describe('discoverContributions', () => {
  it('discovers views, themes, icon themes, commands, activation and configuration', async () => {
    await write('src/views/player/index.html', '<!doctype html><title>  Player\n &amp; Queue </title>')
    await write('src/views/player/view.config.ts', "export default {kind: 'view'}\n")
    await write('src/views/library/index.html', '<title>Library</title>')
    await write(
      'src/views/library/view.config.ts',
      "export default {kind: 'view', id: 'lib', title: 'My Library', presentation: 'panel'}\n"
    )
    await write('src/views/_ignored/view.config.ts', "export default {kind: 'view'}\n")
    await write(
      'src/themes/ocean.ts',
      "export default {kind: 'theme', title: 'Ocean', light: {background: '#ffffff'}}\n"
    )
    await write('src/themes/_draft.ts', "export default {kind: 'theme', title: 'Draft'}\n")
    await write('src/themes/ocean.test.ts', "export default {kind: 'theme', title: 'Test'}\n")
    await write(
      'src/icons/minimal.ts',
      "export default {kind: 'icon-theme', title: 'Minimal', icons: {play: ['M0 0h1v1z']}}\n"
    )
    await write(
      'src/commands/play.ts',
      "export default {kind: 'command', manifest: {title: 'Play', placements: ['player.toolbar']}, handler() {}}\n"
    )
    await write('src/activation.ts', "export default ['player.trackChanged', 'library.changed']\n")
    await write(
      'src/configuration.ts',
      "export default {settingsVersion: 1, fields: [{key: 'enabled', label: 'Enabled', scope: 'device', type: 'boolean', default: true}]}\n"
    )

    const result = await discoverContributions({projectDir})

    expect(result.views).toEqual([
      {id: 'lib', title: 'My Library', entry: 'views/library/index.html', presentation: 'panel'},
      {id: 'player', title: 'Player & Queue', entry: 'views/player/index.html', presentation: 'page'}
    ])
    expect(result.themes).toEqual([{id: 'ocean', title: 'Ocean', document: {light: {background: '#ffffff'}}}])
    expect(result.iconThemes).toEqual([
      {
        id: 'minimal',
        title: 'Minimal',
        document: {format: 'vector-v1', icons: {play: ['M0 0h1v1z']}}
      }
    ])
    expect(result.commands).toEqual([
      {
        id: 'play',
        file: join(projectDir, 'src/commands/play.ts'),
        manifest: {title: 'Play', placements: ['player.toolbar'], id: 'play'}
      }
    ])
    expect(result.activationEvents).toEqual(['player.trackChanged', 'library.changed'])
    expect(result.configuration).toEqual({
      settingsVersion: 1,
      fields: [{key: 'enabled', label: 'Enabled', scope: 'device', type: 'boolean', default: true}]
    })
  })

  it('uses custom roots when options are given', async () => {
    await write('components/views/player/index.html', '<title>Player</title>')
    await write('components/views/player/view.config.ts', "export default {kind: 'view'}\n")
    await write('design/themes/ocean.ts', "export default {kind: 'theme', title: 'Ocean'}\n")

    const result = await discoverContributions({
      projectDir,
      views: 'components/views',
      themes: 'design/themes',
      icons: 'design/icons',
      commands: 'design/commands',
      activation: 'design/activation.ts',
      configuration: 'design/configuration.ts'
    })

    expect(result.views[0]?.entry).toBe('views/player/index.html')
    expect(result.themes[0]?.id).toBe('ocean')
    expect(result.activationEvents).toBeUndefined()
    expect(result.configuration).toBeUndefined()
  })

  it('rejects duplicate view ids', async () => {
    await write('src/views/one/index.html', '<title>One</title>')
    await write('src/views/one/view.config.ts', "export default {kind: 'view', id: 'same'}\n")
    await write('src/views/two/index.html', '<title>Two</title>')
    await write('src/views/two/view.config.ts', "export default {kind: 'view', id: 'same'}\n")

    await expect(discoverContributions({projectDir})).rejects.toThrow(/duplicate value: same/)
  })

  it('rejects a view without index.html', async () => {
    await write('src/views/player/view.config.ts', "export default {kind: 'view'}\n")

    await expect(discoverContributions({projectDir})).rejects.toThrow(/Missing view entry/)
  })

  it('rejects unknown view kinds and presentations', async () => {
    await write('src/views/player/index.html', '<title>Player</title>')
    await write('src/views/player/view.config.ts', "export default {kind: 'page'}\n")
    await expect(discoverContributions({projectDir})).rejects.toThrow(/kind must be one of: view/)

    await write('src/views/player/view.config.ts', "export default {kind: 'view', presentation: 'tab'}\n")
    await expect(discoverContributions({projectDir})).rejects.toThrow(/presentation must be one of/)
  })

  it('requires convention modules to have a default export', async () => {
    await write('src/themes/ocean.ts', "export const theme = {kind: 'theme', title: 'Ocean'}\n")

    await expect(discoverContributions({projectDir})).rejects.toThrow(/must have a default export/)
  })
})
