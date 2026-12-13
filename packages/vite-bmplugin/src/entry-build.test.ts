import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {readPluginArchive} from '@bilimusic/plugin-tools/core'
import {build, createBuilder, type UserConfig} from 'vite'
import {afterEach, describe, expect, it} from 'vitest'
import {bilimusic} from './index.js'

const roots: string[] = []
const saxesPath = createRequire(import.meta.url).resolve('saxes')

async function write(root: string, relativePath: string, content: string): Promise<void> {
  const file = join(root, relativePath)
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content, 'utf8')
}

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'vite-bmplugin-entry-'))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) await write(root, path, content)
  return root
}

async function runBuild(
  root: string,
  mode = 'production',
  buildOptions?: UserConfig['build'],
  resolveOptions?: UserConfig['resolve'],
  options: Parameters<typeof bilimusic>[0] = {}
): Promise<void> {
  await build({
    root,
    configFile: false,
    logLevel: 'silent',
    mode,
    build: buildOptions,
    resolve: resolveOptions,
    plugins: [bilimusic(options)]
  })
}

const base = {
  'package.json': '{"name": "author.entry", "version": "1.0.0", "type": "module"}\n',
  'bmplugin.config.ts': "export default {manifest: {id: 'author.entry'}}\n"
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})))
})

describe('bilimusic entry build', () => {
  it('bundles one entry chunk with the SDK external and archives it', async () => {
    const root = await fixture({
      ...base,
      'src/greet.ts': 'export const greet = (name: string): string => `hello ${name}`\n',
      'src/main.ts':
        "import {PluginError} from '@bilimusic/plugin-sdk'\nimport {greet} from './greet.js'\nexport const activate = (): string => `${greet('plugin')} ${PluginError.name}`\n"
    })
    await runBuild(root)

    const archive = readPluginArchive(
      new Uint8Array(await readFile(join(root, 'dist/plugin/production/author.entry-1.0.0.bmplugin')))
    )
    expect([...archive.files.keys()].sort((left, right) => left.localeCompare(right))).toEqual([
      'code/main.js',
      'manifest.json'
    ])
    const code = new TextDecoder().decode(archive.files.get('code/main.js'))
    expect(code).toContain('@bilimusic/plugin-sdk')
    expect(code).toContain('activate')
    expect(code).toContain('hello')
    expect(code).not.toContain('class PluginError')
  })

  it('archives once through the builder when the plugin has no views', async () => {
    const root = await fixture({
      ...base,
      'src/main.ts': 'export const activate = (): string => "ok"\n'
    })
    const builder = await createBuilder({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [bilimusic()]
    })
    await builder.buildApp()

    const archive = readPluginArchive(
      new Uint8Array(await readFile(join(root, 'dist/plugin/production/author.entry-1.0.0.bmplugin')))
    )
    expect([...archive.files.keys()].sort((left, right) => left.localeCompare(right))).toEqual([
      'code/main.js',
      'manifest.json'
    ])
  })

  it('bundles SDK subpaths that QuickJS does not expose', async () => {
    const sdkRoot = dirname(createRequire(import.meta.url).resolve('@bilimusic/plugin-sdk'))
    const root = await fixture({
      ...base,
      'src/main.ts':
        "import {PACKAGE_FORMAT} from '@bilimusic/plugin-sdk/contract'\nexport const activate = () => PACKAGE_FORMAT\n"
    })
    const sdkPackage = join(root, 'node_modules/@bilimusic/plugin-sdk')
    await mkdir(dirname(sdkPackage), {recursive: true})
    await cp(sdkRoot, sdkPackage, {recursive: true})
    await runBuild(root)

    const code = await readFile(join(root, 'dist/plugin/production/build/code/main.js'), 'utf8')
    expect(code).not.toContain('@bilimusic/plugin-sdk/contract')
    expect(code).toContain('bmplugin/1')
  })

  it('rejects an unresolved third-party import', async () => {
    const root = await fixture({
      ...base,
      'src/main.ts': "import missing from 'missing-bmplugin-dependency'\nexport const activate = () => missing\n"
    })
    await expect(runBuild(root)).rejects.toThrow(/failed to resolve import "missing-bmplugin-dependency"/)
  })

  it('rejects Vite environments the adapter does not own', async () => {
    const root = await fixture({
      ...base,
      'src/main.ts': 'export const activate = (): string => "ok"\n'
    })
    const builder = await createBuilder({
      root,
      configFile: false,
      logLevel: 'silent',
      environments: {extra: {consumer: 'client'}},
      plugins: [bilimusic()]
    })
    await expect(builder.buildApp()).rejects.toThrow(/Unexpected Vite environment/)
  })

  it('skips the ssr environment created when a plugin configures SSR', async () => {
    const root = await fixture({
      ...base,
      'src/main.ts': 'export const activate = (): string => "ok"\n'
    })
    const builder = await createBuilder({
      root,
      configFile: false,
      logLevel: 'silent',
      ssr: {noExternal: ['svelte']},
      plugins: [bilimusic()]
    })
    await builder.buildApp()

    expect(builder.environments.ssr?.isBuilt).toBe(false)
    const archive = readPluginArchive(
      new Uint8Array(await readFile(join(root, 'dist/plugin/production/author.entry-1.0.0.bmplugin')))
    )
    expect([...archive.files.keys()].sort((left, right) => left.localeCompare(right))).toEqual([
      'code/main.js',
      'manifest.json'
    ])
  })

  it('keeps sourcemaps in development and does not archive', async () => {
    const root = await fixture({
      ...base,
      'src/main.ts': 'export const activate = (): string => "ok"\n'
    })
    await runBuild(root, 'development')

    const code = await readFile(join(root, 'dist/plugin/dev/build/code/main.js'), 'utf8')
    expect(code).toContain('sourceMappingURL')
    const map = JSON.parse(await readFile(join(root, 'dist/plugin/dev/build/code/main.js.map'), 'utf8')) as {
      file: string
      sources: string[]
    }
    expect(map.file).toBe('code/main.js')
    expect(map.sources).toEqual(['src/main.ts'])
    await expect(readFile(join(root, 'dist/plugin/dev/author.entry-1.0.0.bmplugin'))).rejects.toThrow()
  })

  it('archives package-relative maps when production sourcemaps are enabled', async () => {
    const root = await fixture({
      ...base,
      'src/main.ts': 'export const activate = (): string => "ok"\n'
    })
    await runBuild(root, 'production', undefined, undefined, {sourcemap: true})

    const archive = readPluginArchive(
      new Uint8Array(await readFile(join(root, 'dist/plugin/production/author.entry-1.0.0.bmplugin')))
    )
    expect([...archive.files.keys()].sort((left, right) => left.localeCompare(right))).toEqual([
      'code/main.js',
      'code/main.js.map',
      'manifest.json'
    ])
    const map = JSON.parse(new TextDecoder().decode(archive.files.get('code/main.js.map'))) as {
      file: string
      sources: string[]
      sourcesContent: string[]
    }
    expect(map.file).toBe('code/main.js')
    expect(map.sources).toEqual(['src/main.ts'])
    expect(map.sourcesContent[0]).toContain('activate')
  })

  it('produces byte-identical archives across two sourcemap-enabled builds', async () => {
    const files = {
      ...base,
      'src/main.ts':
        "import {PluginError} from '@bilimusic/plugin-sdk'\nexport const activate = (): string => PluginError.name\n"
    }
    const first = await fixture(files)
    const second = await fixture(files)
    await runBuild(first, 'production', undefined, undefined, {sourcemap: true})
    await runBuild(second, 'production', undefined, undefined, {sourcemap: true})

    const readArchive = async (root: string): Promise<Buffer> =>
      readFile(join(root, 'dist/plugin/production/author.entry-1.0.0.bmplugin'))
    const firstBytes = await readArchive(first)
    const secondBytes = await readArchive(second)
    expect(firstBytes.equals(secondBytes)).toBe(true)
  })

  it('keeps author rolldown options that do not change the plugin contract', async () => {
    const root = await fixture({
      ...base,
      'src/main.ts': 'export const activate = (): string => "ok"\n'
    })
    await runBuild(root, 'production', {rolldownOptions: {output: {banner: 'console.log("author banner")'}}})
    const code = await readFile(join(root, 'dist/plugin/production/build/code/main.js'), 'utf8')
    expect(code).toContain('author banner')
    expect(code).toContain('activate')
  })

  it('accepts the deprecated rollupOptions alias from the author config', async () => {
    const root = await fixture({
      ...base,
      'src/main.ts': 'export const activate = (): string => "ok"\n'
    })
    await runBuild(root, 'production', {rollupOptions: {output: {banner: 'console.log("legacy banner")'}}})
    const code = await readFile(join(root, 'dist/plugin/production/build/code/main.js'), 'utf8')
    expect(code).toContain('legacy banner')
    expect(code).toContain('activate')
  })

  it('rejects author options that change the plugin entry contract', async () => {
    const root = await fixture({
      ...base,
      'src/main.ts': 'export const activate = (): string => "ok"\n'
    })
    await expect(
      runBuild(root, 'production', {rolldownOptions: {output: {entryFileNames: '[name]-[hash].js'}}})
    ).rejects.toThrow(/is fixed by bilimusic/)
  })

  it('bundles a CommonJS dependency from node_modules', async () => {
    const root = await fixture({
      ...base,
      'src/main.ts': "import {SaxesParser} from 'saxes'\nexport const activate = (): unknown => SaxesParser\n"
    })
    await runBuild(root, 'production', undefined, {alias: {saxes: saxesPath}})

    const archive = readPluginArchive(
      new Uint8Array(await readFile(join(root, 'dist/plugin/production/author.entry-1.0.0.bmplugin')))
    )
    expect([...archive.files.keys()].sort((left, right) => left.localeCompare(right))).toEqual([
      'code/main.js',
      'manifest.json'
    ])
    const code = new TextDecoder().decode(archive.files.get('code/main.js'))
    expect(code).toContain('text data outside of root node.')
    expect(code).not.toContain('"saxes"')
  })

  it('builds a manifest-only plugin when the plugin has no executable entry', async () => {
    const root = await fixture({...base})
    await runBuild(root)

    const archive = readPluginArchive(
      new Uint8Array(await readFile(join(root, 'dist/plugin/production/author.entry-1.0.0.bmplugin')))
    )
    expect([...archive.files.keys()]).toEqual(['manifest.json'])
    expect(archive.manifest.entry).toBeNull()
  })

  it('rejects Node built-ins', async () => {
    const root = await fixture({
      ...base,
      'src/main.ts': "import {readFile} from 'node:fs/promises'\nexport const activate = (): unknown => readFile\n"
    })
    await expect(runBuild(root)).rejects.toThrow(/Node built-in modules/)
  })

  it('rejects require()', async () => {
    const root = await fixture({
      ...base,
      'src/main.ts': 'export const activate = (): unknown => require("node:fs")\n'
    })
    await expect(runBuild(root)).rejects.toThrow(/require\(\)/)
  })

  it('rejects dynamic import()', async () => {
    const root = await fixture({
      ...base,
      'src/lazy.ts': 'export const value = 1\n',
      'src/main.ts': "export const activate = async (): Promise<unknown> => import('./lazy.js')\n"
    })
    await expect(runBuild(root)).rejects.toThrow(/Dynamic import\(\)/)
  })
})
