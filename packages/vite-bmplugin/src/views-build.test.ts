import {cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname, join, posix} from 'node:path'
import {readPluginArchive} from '@bilimusic/plugin-tools/core'
import {createBuilder} from 'vite'
import {afterAll, afterEach, describe, expect, it} from 'vitest'
import {bilimusic} from './index.js'

const roots: string[] = []
let sharedRoot: string | undefined
const sdkPath = createRequire(import.meta.url).resolve('@bilimusic/plugin-sdk')
const sdkRoot = dirname(sdkPath)
const SDK_MARKER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

async function write(root: string, relativePath: string, content: string): Promise<void> {
  const file = join(root, relativePath)
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content, 'utf8')
}

async function sharedBase(): Promise<string> {
  if (sharedRoot === undefined) {
    const directory = await mkdtemp(join(tmpdir(), 'vite-bmplugin-views-build-'))
    const sdkPackage = join(directory, 'node_modules/@bilimusic/plugin-sdk')
    await mkdir(dirname(sdkPackage), {recursive: true})
    await cp(sdkRoot, sdkPackage, {recursive: true})
    sharedRoot = directory
  }
  return sharedRoot
}

async function fixture(files: Record<string, string>): Promise<string> {
  // Fixtures live under one temp directory with a single SDK copy so each test
  // does not pay for a recursive copy; node resolution climbs to the shared
  // node_modules from the project root.
  const root = await mkdtemp(join(await sharedBase(), 'project-'))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) await write(root, path, content)
  return root
}

async function runBuild(root: string, options: Parameters<typeof bilimusic>[0] = {}): Promise<void> {
  const builder = await createBuilder({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [bilimusic(options)]
  })
  await builder.buildApp()
}

async function archiveFor(root: string) {
  const bytes = new Uint8Array(await readFile(join(root, 'dist/plugin/production/author.views-1.0.0.bmplugin')))
  return readPluginArchive(bytes)
}

function text(files: Map<string, Uint8Array>, path: string): string {
  const file = files.get(path)
  if (file === undefined) throw new Error(`expected ${path} in the archive`)
  return new TextDecoder().decode(file)
}

const base = {
  'package.json': '{"name": "author.views", "version": "1.0.0", "type": "module"}\n',
  'bmplugin.config.ts': "export default {manifest: {id: 'author.views', platforms: ['windows']}}\n",
  'src/main.ts':
    "import {PluginError} from '@bilimusic/plugin-sdk'\nexport const activate = (): string => PluginError.name\n",
  'src/views/home/view.config.ts': "export default {kind: 'view', title: 'Home'}\n",
  'src/views/home/index.html':
    '<!doctype html>\n<html><head><title>Home</title></head><body><div id="app"></div><script type="module" src="./main.ts"></script></body></html>\n',
  'src/views/home/main.ts':
    "import {encodeSdkValue} from '@bilimusic/plugin-sdk'\ndocument.body.dataset.sdk = String(encodeSdkValue(new Uint8Array([1, 2, 3])))\n"
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})))
})

afterAll(async () => {
  if (sharedRoot !== undefined) await rm(sharedRoot, {recursive: true, force: true})
})

// Every test runs several nested Vite builds; slow CI runners have exceeded the 20s default.
describe('bilimusic views build', {timeout: 120_000}, () => {
  it('builds view HTML into the package layout and archives once', async () => {
    const root = await fixture(base)
    await runBuild(root)

    const archive = await archiveFor(root)
    const files = [...archive.files.keys()].sort((left, right) => left.localeCompare(right))
    expect(files).toContain('code/main.js')
    expect(files).toContain('manifest.json')
    expect(files).toContain('views/home/index.html')
    expect(files.filter(file => file.startsWith('assets/')).length).toBeGreaterThan(0)
    expect(files.filter(file => file.endsWith('.html'))).toEqual(['views/home/index.html'])
    expect(archive.manifest.entry).toBe('code/main.js')
    expect(archive.manifest.contributes?.views).toEqual([
      {id: 'home', title: 'Home', entry: 'views/home/index.html', presentation: 'page'}
    ])

    const html = text(archive.files, 'views/home/index.html')
    expect(html).toMatch(/<script[^>]+src="\.\.\/\.\.\/assets\/[^"]+\.js"/u)
    const script = /src="\.\.\/\.\.\/(assets\/[^"]+\.js)"/u.exec(html)?.[1]
    if (script === undefined) throw new Error('expected the view HTML to reference a relative asset')
    expect(text(archive.files, posix.normalize(script))).toContain(SDK_MARKER)

    const code = text(archive.files, 'code/main.js')
    expect(code).toContain('@bilimusic/plugin-sdk')
    expect(code).not.toContain(SDK_MARKER)

    const production = await readdir(join(root, 'dist/plugin/production'))
    expect(production.filter(name => name.endsWith('.bmplugin'))).toHaveLength(1)
  })

  it('writes view HTML under a symlinked project root', async context => {
    const root = await fixture(base)
    const linkParent = await mkdtemp(join(tmpdir(), 'vite-bmplugin-link-'))
    roots.push(linkParent)
    const linkRoot = join(linkParent, 'project')
    try {
      await symlink(root, linkRoot, 'junction')
    } catch {
      context.skip()
      return
    }
    await runBuild(linkRoot)

    const archive = await archiveFor(root)
    expect([...archive.files.keys()]).toContain('views/home/index.html')
  })

  it('copies static view resources but not view sources or legal files', async () => {
    const root = await fixture({
      ...base,
      'src/views/home/data.json': '{"value": 1}\n',
      'src/views/home/note.txt': 'note\n',
      'src/views/home/LICENSE.txt': 'view license\n'
    })
    await runBuild(root)

    const files = (await archiveFor(root)).files
    expect([...files.keys()]).toContain('views/home/data.json')
    expect([...files.keys()]).toContain('views/home/note.txt')
    expect([...files.keys()]).not.toContain('views/home/main.ts')
    expect([...files.keys()]).not.toContain('views/home/view.config.ts')
    expect([...files.keys()]).not.toContain('views/home/LICENSE.txt')
  })

  it('builds nested views and dedupes platform targets', async () => {
    const root = await fixture({
      ...base,
      'bmplugin.config.ts':
        "export default {manifest: {id: 'author.views', platforms: ['windows', 'macos', 'linux', 'android']}}\n",
      'src/views/settings/advanced/view.config.ts': "export default {kind: 'view', title: 'Advanced'}\n",
      'src/views/settings/advanced/index.html':
        '<!doctype html>\n<html><head><title>Advanced</title></head><body><script type="module" src="./main.ts"></script></body></html>\n',
      'src/views/settings/advanced/main.ts':
        "import {encodeSdkValue} from '@bilimusic/plugin-sdk'\nexport const value = encodeSdkValue(1)\n"
    })
    await runBuild(root)

    const archive = await archiveFor(root)
    expect([...archive.files.keys()]).toContain('views/settings/advanced/index.html')
    const nested = text(archive.files, 'views/settings/advanced/index.html')
    expect(nested).toMatch(/src="\.\.\/\.\.\/\.\.\/assets\/[^"]+\.js"/u)
    const assets = [...archive.files.keys()].filter(file => file.startsWith('assets/') && file.endsWith('.js'))
    expect(assets.some(file => text(archive.files, file).includes(SDK_MARKER))).toBe(true)
  })

  it('writes package-relative maps for custom views when sourcemaps are enabled', async () => {
    const root = await fixture(base)
    await runBuild(root, {sourcemap: true})

    const archive = await archiveFor(root)
    const maps = [...archive.files.keys()].filter(file => file.endsWith('.map'))
    expect(maps).toContain('code/main.js.map')
    const viewMaps = maps.filter(file => file.startsWith('assets/'))
    expect(viewMaps).toHaveLength(1)
    const mapFile = viewMaps[0] as string
    expect(mapFile).toMatch(/^assets\/[^/]+\.js\.map$/u)
    const map = JSON.parse(text(archive.files, mapFile)) as {
      file: string
      sources: string[]
      sourcesContent?: string[]
    }
    expect(map.file).toBe(mapFile.replace(/\.map$/u, ''))
    expect(map.sources).toContain('src/views/home/main.ts')
    for (const source of map.sources) {
      expect(source.startsWith('..')).toBe(false)
      expect(source.startsWith('/')).toBe(false)
      expect(source.includes(':')).toBe(false)
    }
    expect(map.sourcesContent?.length).toBe(map.sources.length)
  })

  it('rejects dynamic imports inside a view', async () => {
    const root = await fixture({
      ...base,
      'src/views/home/lazy.ts': 'export const value = 1\n',
      'src/views/home/main.ts': "export const load = async (): Promise<unknown> => import('./lazy.js')\n"
    })
    await expect(runBuild(root)).rejects.toThrow(/Dynamic import/)
  })

  it('resolves relative imports from inline view scripts', async () => {
    const root = await fixture({
      ...base,
      'src/views/home/index.html': `<!doctype html>
<html><head><title>Home</title></head><body><script type="module">import './main.ts'</script></body></html>
`
    })
    await runBuild(root)
    const archive = await archiveFor(root)
    const assets = [...archive.files.keys()].filter(file => file.startsWith('assets/') && file.endsWith('.js'))
    expect(assets.some(file => text(archive.files, file).includes(SDK_MARKER))).toBe(true)
  })

  it('fails before building when a view has no index.html', async () => {
    const files: Record<string, string> = {...base}
    delete files['src/views/home/index.html']
    const root = await fixture(files)
    await expect(runBuild(root)).rejects.toThrow(/Missing view entry/)
  })
})
