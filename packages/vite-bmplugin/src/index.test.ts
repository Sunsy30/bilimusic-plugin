import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import type {ConfigEnv, Plugin, ResolvedConfig} from 'vite'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {PACKAGE_FORMAT} from './contract.js'
import {bilimusic} from './index.js'

const productionEnv: ConfigEnv = {command: 'build', mode: 'production'}
const developmentEnv: ConfigEnv = {command: 'build', mode: 'development'}

interface HookUserConfig {
  base?: string
  build?: Record<string, unknown>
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

function resolvedConfig(root: string, outDir: string, base = './'): ResolvedConfig {
  return {root, base, command: 'build', build: {outDir}} as ResolvedConfig
}

async function write(root: string, relativePath: string, content: string): Promise<void> {
  const file = join(root, relativePath)
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content, 'utf8')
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
      }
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

  it('accepts an already-normalized output path', () => {
    expect(() =>
      configHook(bilimusic())({build: {outDir: 'dist/plugin/production/build/'}}, productionEnv)
    ).not.toThrow()
  })

  it('rejects a custom base or output directory', () => {
    expect(() => configHook(bilimusic())({base: '/app/'}, productionEnv)).toThrow(/fixes base to '\.\/'/)
    expect(() => configHook(bilimusic())({build: {outDir: 'dist'}}, productionEnv)).toThrow(/fixes build.outDir/)
  })
})

describe('bilimusic build hooks', () => {
  it('writes the synthesized manifest into the fixed output directory', async () => {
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

    const manifest = JSON.parse(
      await readFile(join(projectDir, 'dist/plugin/production/build/manifest.json'), 'utf8')
    ) as Record<string, unknown>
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

  it('warns that archive generation is still pending', () => {
    const plugin = bilimusic()
    configHook(plugin)({}, productionEnv)
    const warn = vi.fn()
    Reflect.apply(hook<[], void>(plugin.closeBundle), {warn}, [])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('archive generation is not wired yet'))
  })
})
