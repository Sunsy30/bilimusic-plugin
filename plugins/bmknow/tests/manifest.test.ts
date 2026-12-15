import {readFile, readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readPluginArchive} from '@bilimusic/plugin-tools/core'
import {beforeAll, describe, expect, it} from 'vitest'
import {createBuilder} from 'vite'

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const archiveDirectory = fileURLToPath(new URL('../dist/plugin/production', import.meta.url))

beforeAll(async () => {
  const builder = await createBuilder({
    root: projectRoot,
    configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    logLevel: 'silent'
  })
  await builder.buildApp()
}, 120_000)

describe('plugin package', () => {
  it('builds one archive that passes the shared validator', async () => {
    const archives = (await readdir(archiveDirectory)).filter(file => file.endsWith('.bmplugin'))
    expect(archives).toHaveLength(1)
    const name = archives.at(0) ?? ''
    const bytes = new Uint8Array(await readFile(join(archiveDirectory, name)))
    const archive = readPluginArchive(bytes)
    expect(archive.manifest.format).toBe('bmplugin/1')
    expect(archive.manifest.id).toBe('sunsy30.bmknow')
    expect(archive.manifest.minAppVersion).toBe('0.6.2')
    expect(archive.manifest.permissions).toEqual([
      {name: 'views.open', scope: {renderers: ['standard']}},
      {name: 'storage.blob'},
      {name: 'files.read'},
      {name: 'mcp.serve', required: false}
    ])
    expect(archive.manifest.contributes?.views).toMatchObject([
      {
        id: 'settings',
        title: '知识库设置',
        presentation: 'page',
        renderer: 'standard',
        registration: 'settings',
        uiEntry: 'code/settings/ui.js',
        components: expect.arrayContaining(['Stack', 'Grid', 'Text', 'Input', 'Tabs', 'Button'])
      }
    ])
    expect(archive.files.has('manifest.json')).toBe(true)
    expect(archive.files.has('code/main.js')).toBe(true)
    expect(archive.files.has('code/settings/ui.js')).toBe(true)
  })
})
