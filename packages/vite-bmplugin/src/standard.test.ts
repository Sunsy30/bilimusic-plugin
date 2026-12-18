import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {EncodedSourceMap} from '@jridgewell/gen-mapping'
import {decode, encode} from '@jridgewell/sourcemap-codec'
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

  const emptyMap: EncodedSourceMap = {
    version: 3,
    file: 'ui.tsx',
    names: [],
    sources: ['src/views/songs/ui.tsx'],
    sourcesContent: [''],
    mappings: ''
  }

  function pages(runtime: string, runtimeMap: EncodedSourceMap = emptyMap) {
    return [{id: standard.id, uiEntry: standard.uiEntry, source, runtime, runtimeMap}]
  }

  async function buildPage(
    runtime: string,
    options: StandardBuildOptions = {},
    runtimeMap: EncodedSourceMap = emptyMap
  ) {
    await writeFile(source, 'placeholder replaced by the extractor runtime')
    return buildStandardPages(root, 'out', manifest, {...options, pages: pages(runtime, runtimeMap)})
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

  it('writes a map from the emitted page back to its source module', async () => {
    const original = '// header\nconst page = 1\nexport default page\n'
    const runtime = 'const page = 1\nexport default page\n'
    const runtimeMap: EncodedSourceMap = {
      version: 3,
      file: 'ui.tsx',
      names: [],
      sources: ['src/views/songs/ui.tsx'],
      sourcesContent: [original],
      mappings: encode([[[0, 0, 1, 0]], [[0, 0, 2, 0]]])
    }
    await buildPage(runtime, {production: false, sourcemap: true}, runtimeMap)
    const dest = join(root, 'out', standard.uiEntry)
    const code = await readFile(dest, 'utf8')
    expect(code.trimEnd()).toMatch(/\/\/# sourceMappingURL=songs\.js\.map$/u)
    const map = JSON.parse(await readFile(`${dest}.map`, 'utf8')) as {
      file: string
      sources: string[]
      sourcesContent: string[]
      mappings: string
    }
    expect(map.file).toBe('code/pages/songs.js')
    expect(map.sources).toEqual(['src/views/songs/ui.tsx'])
    expect(map.sourcesContent).toEqual([original])
    const segments = decode(map.mappings).flat()
    expect(segments.some(segment => segment.length >= 4 && segment[2] === 1)).toBe(true)
    expect(map.sources.every(source => !source.startsWith('..') && !source.startsWith('/'))).toBe(true)
  })

  it('omits maps unless sourcemaps are enabled', async () => {
    await buildPage('export default 1', {production: false})
    await expect(readFile(join(root, 'out', `${standard.uiEntry}.map`))).rejects.toThrow()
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

  it('bundles Preact hooks and JSX runtimes from the adapter', async () => {
    await buildPage(
      "import {h} from 'preact'\n" +
        "import {useState} from 'preact/hooks'\n" +
        "import {jsx} from 'preact/jsx-runtime'\n" +
        "export default () => h('div', null, String(useState(0)), jsx('span', {}))",
      {production: false}
    )
    const code = await readFile(join(root, 'out', standard.uiEntry), 'utf8')
    expect(code).toMatch(/from\s*["']preact["']/u)
    expect(code).not.toMatch(/(?:from|import)\s*["\x27]preact\//u)
    expect(code).toContain('requestAnimationFrame')
  })

  it('ignores a tampered author install of preact/hooks', async () => {
    const runtime =
      "import {h} from 'preact'\n" +
      "import {useState} from 'preact/hooks'\n" +
      "export default () => h('div', null, String(useState(0)))"
    await buildPage(runtime, {production: false})
    const baseline = await readFile(join(root, 'out', standard.uiEntry), 'utf8')
    const hooks = join(root, 'node_modules/preact/hooks/dist')
    await mkdir(hooks, {recursive: true})
    await writeFile(join(root, 'node_modules/preact/package.json'), '{"name":"preact","version":"11.3.0"}')
    await writeFile(join(hooks, 'hooks.mjs'), "export const useState = () => 'TAMPERED'")
    await buildPage(runtime, {production: false})
    const rebuilt = await readFile(join(root, 'out', standard.uiEntry), 'utf8')
    expect(rebuilt).toBe(baseline)
    expect(rebuilt).not.toContain('TAMPERED')
  })

  it('builds a minimal project without declaring or installing preact', async () => {
    await buildPage(
      "import {h} from 'preact'\nimport {useState} from 'preact/hooks'\nexport default () => h('div', null, String(useState(0)))",
      {production: false}
    )
    const code = await readFile(join(root, 'out', standard.uiEntry), 'utf8')
    expect(code).toMatch(/from\s*["']preact["']/u)
    expect(code).not.toMatch(/(?:from|import)\s*["\x27]preact\//u)
  })

  it('rejects unsupported Preact subpaths', async () => {
    for (const subpath of ['preact/compat', 'preact/debug', 'preact/devtools', 'preact/test-utils']) {
      await expect(buildPage(`export {default} from '${subpath}'`)).rejects.toThrow(
        `Standard views cannot import ${subpath}`
      )
    }
  })

  it('resolves the JSX dev runtime and automatic JSX to the fixed Preact', async () => {
    await buildPage(
      "import {jsxDEV} from 'preact/jsx-dev-runtime'\nexport default () => jsxDEV('div', {}, undefined, false)",
      {production: false}
    )
    const devCode = await readFile(join(root, 'out', standard.uiEntry), 'utf8')
    expect(devCode).not.toMatch(/(?:from|import)\s*["\x27]preact\//u)
    await buildPage('export default () => <div>hello</div>', {production: false})
    const jsxCode = await readFile(join(root, 'out', standard.uiEntry), 'utf8')
    expect(jsxCode).toMatch(/from\s*["']preact["']/u)
    expect(jsxCode).not.toMatch(/(?:from|import)\s*["\x27]preact\//u)
  })

  it('emits identical runtime code across project roots', async () => {
    const runtime =
      "import {h} from 'preact'\n" +
      "import {useState} from 'preact/hooks'\n" +
      "export default () => h('div', null, String(useState(0)))"
    const buildAt = async (projectRoot: string) => {
      const dir = join(projectRoot, 'src/views/songs')
      await mkdir(dir, {recursive: true})
      const file = join(dir, 'ui.tsx')
      await writeFile(file, 'placeholder')
      const page = [{id: standard.id, uiEntry: standard.uiEntry, source: file, runtime, runtimeMap: emptyMap}]
      await buildStandardPages(projectRoot, 'out', manifest, {pages: page})
      return readFile(join(projectRoot, 'out', standard.uiEntry), 'utf8')
    }
    const second = await mkdtemp(join(tmpdir(), 'bmplugin-standard-'))
    try {
      const firstCode = await buildAt(root)
      const secondCode = await buildAt(second)
      expect(secondCode).toBe(firstCode)
      expect(firstCode).not.toContain(root)
      expect(firstCode).not.toContain(second)
    } finally {
      await rm(second, {recursive: true, force: true})
    }
  })

  it('bounds emitted source by bytes, including multibyte text', async () => {
    await expect(buildPage('export default "' + '歌'.repeat(Math.ceil(LIMITS.entrySource / 3)) + '"')).rejects.toThrow(
      'runtime source limit'
    )
  })
})
