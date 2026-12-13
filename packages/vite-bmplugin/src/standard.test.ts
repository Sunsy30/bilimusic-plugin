import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {LIMITS} from '@bilimusic/plugin-tools/core'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'
import type {PluginManifest, ViewContribution} from './contract.js'
import {assertPackageLayout} from './package-archive.js'
import {buildStandardPages, type StandardBuildOptions} from './standard.js'
import {planViewBuild} from './views.js'

const standard = {
  id: 'songs',
  title: 'Songs',
  renderer: 'standard',
  presentation: 'page',
  registration: 'songs',
  uiEntry: 'code/pages/songs.js'
} as const satisfies ViewContribution
const manifest: PluginManifest = {
  format: 'bmplugin/1',
  id: 'author.songs',
  version: '1.0.0',
  hostApiVersion: 2,
  minAppVersion: '0.6.0',
  platforms: ['windows'],
  entry: 'code/main.js',
  permissions: [{name: 'views.open', scope: {renderers: ['standard']}}],
  contributes: {views: [standard]}
}

describe('standard page build', () => {
  let root: string
  let source: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'bmplugin-standard-'))
    const dir = join(root, 'src/views/songs')
    await mkdir(dir, {recursive: true})
    source = join(dir, 'ui.tsx')
  })
  afterEach(async () => {
    await rm(root, {recursive: true, force: true})
  })

  function pages(runtime: string) {
    return [{id: standard.id, uiEntry: standard.uiEntry, source, runtime}]
  }

  async function buildPage(runtime: string, options: StandardBuildOptions = {}) {
    await writeFile(source, 'placeholder replaced by the extractor runtime')
    return buildStandardPages(root, 'out', manifest, {...options, pages: pages(runtime)})
  }

  it('leaves standard pages out of the HTML plan and packages the compiled uiEntry', async () => {
    const html = {id: 'help', title: 'Help', presentation: 'panel', entry: 'views/help/index.html'} as const
    await mkdir(join(root, 'src/views/help'), {recursive: true})
    await writeFile(join(root, 'src', html.entry), '<title>Help</title>')
    const plan = planViewBuild(root, join(root, 'src/views'), [standard, html])
    expect(plan.entries.map(view => view.entry)).toEqual([html.entry])
    const files = new Map([['code/main.js', new Uint8Array()]])
    expect(() => assertPackageLayout(files, manifest)).toThrow('Missing view entry: code/pages/songs.js')
    await buildPage("import {h} from 'preact'; export default () => h('Text', {})")
    const code = await readFile(join(root, 'out', standard.uiEntry))
    expect(code.toString()).toMatch(/from\s*["']preact["']/u)
    files.set(standard.uiEntry, new Uint8Array(code))
    expect(() => assertPackageLayout(files, manifest)).not.toThrow()
  })

  it('compiles the extracted runtime module for a discovered page', async () => {
    await writeFile(source, 'this source is replaced by the extractor and must not be parsed')
    await buildStandardPages(root, 'out', manifest, {pages: pages('export default 1'), production: false})
    const code = await readFile(join(root, 'out', standard.uiEntry), 'utf8')
    expect(code).toContain('as default')
  })

  it('reports malformed uiEntry before looking for its source file', async () => {
    const bad = {...manifest, contributes: {views: [{...standard, uiEntry: 'code/../other.js'}]}}
    await expect(buildStandardPages(root, 'out', bad)).rejects.toThrow('views[0].uiEntry')
  })

  it('rejects a standard view without a discovered page', async () => {
    await expect(buildStandardPages(root, 'out', manifest)).rejects.toThrow(
      'No discovered standard view page for view "songs" (code/pages/songs.js); place the source at src/views/<id>/ui.* or src/views/<id>.tsx'
    )
  })

  it('names every view that shares a uiEntry', async () => {
    const shared = {...manifest, contributes: {views: [standard, {...standard, id: 'help', registration: 'help'}]}}
    await expect(buildStandardPages(root, 'out', shared)).rejects.toThrow(
      'No discovered standard view page for views "songs", "help" (code/pages/songs.js)'
    )
  })

  it('minifies production pages so module paths stay out of the archive', async () => {
    await buildPage("// readable-only-in-development\nexport default 'page'")
    const code = (await readFile(join(root, 'out', standard.uiEntry))).toString()
    expect(code).not.toContain('readable-only-in-development')
    expect(code).not.toContain('src/views/songs')
  })

  it('rejects named exports without a default export', async () => {
    await expect(buildPage('export const songs = 1')).rejects.toThrow('default export')
  })

  it('rejects additional output files', async () => {
    await expect(
      buildPage('export default 1', {
        plugins: () => [
          {
            name: 'extra-output',
            generateBundle() {
              this.emitFile({type: 'asset', fileName: 'extra.txt', source: 'extra'})
            }
          }
        ]
      })
    ).rejects.toThrow('one ES module')
  })

  it('rejects other external modules even when a UI plugin marks them external', async () => {
    await expect(
      buildPage("export {default} from 'other-library'", {
        plugins: () => [
          {
            name: 'external-library',
            resolveId(id: string) {
              return id === 'other-library' ? {id, external: true} : null
            }
          }
        ]
      })
    ).rejects.toThrow('one ES module')
  })

  it('bounds emitted source by bytes, including multibyte text', async () => {
    await expect(buildPage('export default "' + '歌'.repeat(Math.ceil(LIMITS.entrySource / 3)) + '"')).rejects.toThrow(
      'runtime source limit'
    )
  })
})
