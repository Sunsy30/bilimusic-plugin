import {realpathSync} from 'node:fs'
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {buildPluginArchive, readPluginArchive} from '@bilimusic/plugin-tools/core'
import type {ConfigEnv, Plugin, ResolvedConfig} from 'vite'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'
import {PACKAGE_FORMAT} from './contract.js'
import {bilimusic} from './index.js'
import {collectPackageFiles} from './package-archive.js'

const productionEnv: ConfigEnv = {command: 'build', mode: 'production'}
const developmentEnv: ConfigEnv = {command: 'build', mode: 'development'}

interface HookUserConfig {
  base?: string
  build?: Record<string, unknown>
  environments?: Record<string, {build?: Record<string, unknown>; consumer?: string}>
  builder?: Record<string, unknown>
}

function hook<Args extends unknown[], Result>(value: unknown): (...args: Args) => Result {
  if (typeof value === 'function') return value as (...args: Args) => Result
  const handler = (value as {handler?: unknown} | undefined)?.handler
  if (typeof handler === 'function') return handler as (...args: Args) => Result
  throw new Error('expected a callable hook')
}

function configHook(plugin: Plugin): (userConfig: Record<string, unknown>, env: ConfigEnv) => HookUserConfig {
  return hook<[Record<string, unknown>, ConfigEnv], HookUserConfig>(plugin.config)
}

async function viewConfigHook(plugin: Plugin, userConfig: Record<string, unknown>): Promise<HookUserConfig> {
  const handler = hook<[Record<string, unknown>, ConfigEnv], HookUserConfig | Promise<HookUserConfig>>(plugin.config)
  return handler(userConfig, productionEnv)
}

function resolvedConfig(root: string, outDir: string, base = './'): ResolvedConfig {
  return {root, base, command: 'build', build: {outDir}} as ResolvedConfig
}

async function write(root: string, relativePath: string, content: string): Promise<void> {
  const file = join(root, relativePath)
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content, 'utf8')
}

function emitManifest(plugin: Plugin): {fileName?: string; source?: string} {
  const emitted: {fileName?: string; source?: string}[] = []
  const context = {
    emitFile: (file: {fileName?: string; source?: string}) => emitted.push(file),
    environment: {name: 'client'}
  }
  const generateBundle = hook<[unknown, Record<string, unknown>], void>(plugin.generateBundle)
  Reflect.apply(generateBundle, context, [{}, {}])
  const asset = emitted[0]
  if (asset === undefined) throw new Error('expected manifest.json to be emitted')
  return asset
}

function canonical(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

let projectDir: string

beforeEach(async () => {
  projectDir = await mkdtemp(join(tmpdir(), 'vite-bmplugin-build-'))
})

afterEach(async () => {
  await rm(projectDir, {recursive: true, force: true})
})

describe('bilimusic config hook', () => {
  it('fixes production build output', () => {
    const result = configHook(bilimusic())({}, productionEnv)
    expect(result).toEqual({
      base: './',
      build: {
        outDir: 'dist/plugin/production/build',
        emptyOutDir: true,
        assetsDir: 'assets',
        target: 'es2022',
        sourcemap: false,
        minify: true
      },
      environments: {
        client: {
          build: {
            write: false,
            rolldownOptions: {input: {'manifest-only': 'virtual:bmplugin/manifest-only'}}
          }
        }
      },
      builder: {}
    })
  })

  it('uses the dev output directory and keeps sourcemaps', () => {
    const result = configHook(bilimusic())({}, developmentEnv)
    expect(result.build).toMatchObject({
      outDir: 'dist/plugin/dev/build',
      sourcemap: true,
      minify: false
    })
  })

  it('honors explicit sourcemap options and the author build.sourcemap', () => {
    expect(configHook(bilimusic({sourcemap: true}))({}, productionEnv).build).toMatchObject({sourcemap: true})
    expect(configHook(bilimusic({sourcemap: false}))({}, developmentEnv).build).toMatchObject({sourcemap: false})
    expect(configHook(bilimusic())({build: {sourcemap: true}}, developmentEnv).build).toMatchObject({sourcemap: true})
    expect(configHook(bilimusic())({build: {sourcemap: false}}, productionEnv).build).toMatchObject({sourcemap: false})
  })

  it('accepts an already-normalized output path', () => {
    expect(() =>
      configHook(bilimusic())({build: {outDir: 'dist/plugin/production/build/'}}, productionEnv)
    ).not.toThrow()
  })

  it('rejects author rolldown options for a manifest-only plugin', () => {
    for (const key of ['rolldownOptions', 'rollupOptions']) {
      expect(() => configHook(bilimusic())({build: {[key]: {input: 'src/other.ts'}}}, productionEnv)).toThrow(
        /no effect when the plugin has no entry/
      )
    }
  })

  it('rejects a custom base or output directory', () => {
    expect(() => configHook(bilimusic())({base: '/app/'}, productionEnv)).toThrow(/fixes base to '\.\/'/)
    expect(() => configHook(bilimusic())({build: {outDir: 'dist'}}, productionEnv)).toThrow(/fixes build.outDir/)
  })

  it('reads author options from either rolldownOptions or the deprecated rollupOptions alias', async () => {
    await write(projectDir, 'src/main.ts', 'export function activate() {}\n')
    for (const key of ['rolldownOptions', 'rollupOptions']) {
      const result = configHook(bilimusic())(
        {root: projectDir, build: {[key]: {output: {banner: '/* author */'}}}},
        productionEnv
      )
      expect(result.environments?.client?.build?.rolldownOptions).toMatchObject({
        input: {'code/main': join(canonical(projectDir), 'src/main.ts')},
        preserveEntrySignatures: 'strict'
      })
      expect(result.build?.rolldownOptions).toBeUndefined()
    }
  })

  it('rejects author options when both rolldownOptions and rollupOptions are set', async () => {
    await write(projectDir, 'src/main.ts', 'export function activate() {}\n')
    const build = {rolldownOptions: {output: {banner: 'a'}}, rollupOptions: {output: {banner: 'b'}}}
    expect(() => configHook(bilimusic())({root: projectDir, build}, productionEnv)).toThrow(/not both/)
  })

  it('rejects author values for the fields the adapter fixes', async () => {
    await write(projectDir, 'src/main.ts', 'export function activate() {}\n')
    const authored = [
      {input: 'src/other.ts'},
      {external: ['lodash']},
      {preserveEntrySignatures: false},
      {output: {format: 'cjs'}},
      {output: {codeSplitting: true}},
      {output: {entryFileNames: '[name].js'}},
      {output: {assetFileNames: 'static/[name][extname]'}}
    ]
    for (const rolldownOptions of authored) {
      expect(() => configHook(bilimusic())({root: projectDir, build: {rolldownOptions}}, productionEnv)).toThrow(
        /is fixed by bilimusic/
      )
    }
  })

  it('accepts author values that already match the fixed fields', async () => {
    await write(projectDir, 'src/main.ts', 'export function activate() {}\n')
    const rolldownOptions = {preserveEntrySignatures: 'strict', output: {format: 'es', codeSplitting: false}}
    expect(() => configHook(bilimusic())({root: projectDir, build: {rolldownOptions}}, productionEnv)).not.toThrow()
  })

  it('rejects an author output array because a plugin ships one bundle', async () => {
    await write(projectDir, 'src/main.ts', 'export function activate() {}\n')
    const rolldownOptions = {output: [{format: 'es'}]}
    expect(() => configHook(bilimusic())({root: projectDir, build: {rolldownOptions}}, productionEnv)).toThrow(
      /single object/
    )
  })
  it('moves author rolldown options into the client environment', async () => {
    await write(projectDir, 'src/main.ts', 'export function activate() {}\n')
    const userConfig = {root: projectDir, build: {rolldownOptions: {output: {banner: 'console.log("x")'}}}}
    const result = configHook(bilimusic())(userConfig, productionEnv)
    expect(result.environments?.client?.build?.rolldownOptions).toMatchObject({
      input: {'code/main': join(canonical(projectDir), 'src/main.ts')},
      preserveEntrySignatures: 'strict'
    })
    expect(result.build?.rolldownOptions).toBeUndefined()
    expect(userConfig.build.rolldownOptions).toBeUndefined()
  })

  it('configures the views environment from the manifest platforms', async () => {
    await write(projectDir, 'package.json', '{"name": "author.views", "version": "1.0.0", "type": "module"}\n')
    await write(
      projectDir,
      'bmplugin.config.ts',
      "export default {manifest: {id: 'author.views', platforms: ['windows', 'macos']}}\n"
    )
    await write(projectDir, 'src/main.ts', 'export const activate = (): string => "ok"\n')
    await write(projectDir, 'src/views/home/view.config.ts', "export default {kind: 'view', title: 'Home'}\n")
    await write(projectDir, 'src/views/home/index.html', '<!doctype html><title>Home</title>\n')

    const result = await viewConfigHook(bilimusic(), {root: projectDir})
    expect(result.environments?.views?.consumer).toBe('client')
    expect(result.environments?.views?.build).toMatchObject({
      emptyOutDir: false,
      target: ['chrome105', 'safari15']
    })
    const viewOptions = result.environments?.views?.build?.rolldownOptions as Record<string, unknown> | undefined
    expect(viewOptions?.input).toEqual([join(canonical(projectDir), 'views/home/index.html')])
    expect(viewOptions?.external).toBeUndefined()
  })
})

describe('bilimusic build hooks', () => {
  it('emits the synthesized manifest with the bundle', async () => {
    await write(projectDir, 'package.json', '{"name": "not-a-plugin", "version": "1.0.0", "type": "module"}\n')
    await write(projectDir, 'bmplugin.config.ts', "export default {manifest: {id: 'author.integration'}}\n")
    await write(
      projectDir,
      'src/themes/ocean.ts',
      "export default {kind: 'theme', title: 'Ocean', light: {background: '#ffffff'}}\n"
    )

    const plugin = bilimusic()
    configHook(plugin)({}, productionEnv)
    hook<[ResolvedConfig], void>(plugin.configResolved)(resolvedConfig(projectDir, 'dist/plugin/production/build'))
    await hook<[], Promise<void>>(plugin.buildStart)()

    const asset = emitManifest(plugin)
    expect(asset.fileName).toBe('manifest.json')
    const manifest = JSON.parse(asset.source ?? '') as Record<string, unknown>
    expect(manifest).toMatchObject({
      format: PACKAGE_FORMAT,
      id: 'author.integration',
      version: '1.0.0',
      hostApiVersion: 2,
      minAppVersion: '0.5.2',
      entry: null,
      permissions: []
    })
    expect(manifest.contributes).toEqual({
      themes: [{id: 'ocean', title: 'Ocean', entry: 'themes/ocean.json'}]
    })
  })

  it('writes a deterministic archive next to the package directory', async () => {
    await write(projectDir, 'package.json', '{"name": "not-a-plugin", "version": "1.0.0", "type": "module"}\n')
    await write(projectDir, 'bmplugin.config.ts', "export default {manifest: {id: 'author.integration'}}\n")
    await write(projectDir, 'src/main.ts', 'export function activate() {}\n')

    const plugin = bilimusic()
    configHook(plugin)({root: projectDir}, productionEnv)
    hook<[ResolvedConfig], void>(plugin.configResolved)(resolvedConfig(projectDir, 'dist/plugin/production/build'))
    await hook<[], Promise<void>>(plugin.buildStart)()
    const packageDir = join(projectDir, 'dist/plugin/production/build')
    await write(projectDir, 'dist/plugin/production/build/code/main.js', 'export function activate() {}\n')
    await write(projectDir, 'dist/plugin/production/build/manifest.json', emitManifest(plugin).source ?? '')

    await hook<[], Promise<void>>(plugin.closeBundle)()

    const archivePath = join(projectDir, 'dist/plugin/production/author.integration-1.0.0.bmplugin')
    const bytes = new Uint8Array(await readFile(archivePath))
    const expected = buildPluginArchive(await collectPackageFiles(packageDir))
    expect(Buffer.from(bytes).equals(Buffer.from(expected))).toBe(true)
    const archive = readPluginArchive(bytes)
    const manifest = JSON.parse(await readFile(join(packageDir, 'manifest.json'), 'utf8')) as Record<string, unknown>
    expect(archive.manifest).toEqual(manifest)
    expect([...archive.files.keys()].sort((left, right) => left.localeCompare(right))).toEqual([
      'code/main.js',
      'manifest.json'
    ])
  })

  it('does not write an archive in development', async () => {
    await write(projectDir, 'package.json', '{"name": "author.integration", "version": "1.0.0", "type": "module"}\n')
    await write(projectDir, 'bmplugin.config.ts', "export default {manifest: {id: 'author.integration'}}\n")

    const plugin = bilimusic()
    configHook(plugin)({}, developmentEnv)
    hook<[ResolvedConfig], void>(plugin.configResolved)(resolvedConfig(projectDir, 'dist/plugin/dev/build'))
    await mkdir(join(projectDir, 'dist/plugin/dev/build'), {recursive: true})
    await hook<[], Promise<void>>(plugin.buildStart)()
    await hook<[], Promise<void>>(plugin.closeBundle)()

    await expect(readdir(join(projectDir, 'dist/plugin/dev'))).resolves.toEqual(['build'])
  })
})
