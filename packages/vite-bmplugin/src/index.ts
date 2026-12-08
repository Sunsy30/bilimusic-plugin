import {existsSync} from 'node:fs'
import {builtinModules} from 'node:module'
import {extname, normalize, resolve, sep} from 'node:path'
import type {ConfigEnv, Plugin, ResolvedConfig, UserConfig} from 'vite'
import type {PluginManifest} from './contract.js'
import {loadBmpluginConfig} from './config-file.js'
import {fail} from './errors.js'
import {discoverContributions} from './manifest/discover.js'
import {synthesizeManifest} from './manifest/synthesize.js'
import {serializeManifest} from './manifest/write.js'
import {readPackageJson} from './package-json.js'
import {writePluginArchive} from './package-archive.js'
import {pluginRolldownOptions} from './rolldown-options.js'

export interface BmpluginOptions {
  entry?: string | false
  views?: string
  themes?: string
  icons?: string
  commands?: string
  activation?: string
  configuration?: string
}

const DEFAULT_ENTRY = 'src/main.ts'
const ENTRY_EXTENSIONS = ['.ts', '.tsx', '.jsx', '.js', '.mjs'] as const
const SDK_PACKAGE = '@bilimusic/plugin-sdk'

function outputDirectory(mode: string): string {
  return mode === 'development' ? 'dist/plugin/dev/build' : 'dist/plugin/production/build'
}

function normalizedPath(path: string): string {
  const normalized = normalize(path).split(sep).join('/')
  return normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
}

function resolveEntry(root: string, requested: string | false | undefined): string | undefined {
  if (requested === false) return undefined
  const path = requested ?? DEFAULT_ENTRY
  const exact = resolve(root, path)
  if (existsSync(exact)) return exact
  if (requested !== undefined) fail(`Entry source does not exist: ${path}`)
  if (extname(path) === '') {
    for (const extension of ENTRY_EXTENSIONS) {
      if (existsSync(exact + extension)) return exact + extension
    }
  }
  return undefined
}

function isSdkImport(id: string): boolean {
  return id === SDK_PACKAGE || id.startsWith(`${SDK_PACKAGE}/`)
}

function isNodeBuiltin(id: string): boolean {
  return id.startsWith('node:') || builtinModules.includes(id)
}

/**
 * Guards only apply to the plugin author's own modules. Dependencies are CJS
 * and may use `require()` and node built-ins internally; Vite's commonjs and
 * browser-external plugins handle them after this adapter runs.
 */
function isAuthorSource(id: string): boolean {
  if (id.startsWith('\0') || id.startsWith('virtual:')) return false
  const path = (id.split('?')[0] ?? id).replaceAll('\\', '/')
  return !path.split('/').includes('node_modules')
}

async function buildManifest(
  root: string,
  options: BmpluginOptions,
  entrySourceExists: boolean
): Promise<PluginManifest> {
  const config = await loadBmpluginConfig(root)
  const contributions = await discoverContributions({
    projectDir: root,
    views: options.views,
    themes: options.themes,
    icons: options.icons,
    commands: options.commands,
    activation: options.activation,
    configuration: options.configuration
  })
  return synthesizeManifest({packageJson: await readPackageJson(root), config, contributions, entrySourceExists})
}

export function bilimusic(options: BmpluginOptions = {}): Plugin {
  let root = process.cwd()
  let outDir = outputDirectory('production')
  let production = true
  let manifest: PluginManifest | undefined
  let entrySource: string | undefined
  let failed = false

  return {
    name: 'bilimusic',
    enforce: 'pre',
    config(userConfig: UserConfig, environment: ConfigEnv): UserConfig {
      root = resolve(userConfig.root ?? process.cwd())
      production = environment.mode !== 'development'
      outDir = outputDirectory(environment.mode)
      entrySource = resolveEntry(root, options.entry)
      if (userConfig.base !== undefined && userConfig.base !== './') {
        fail(`bilimusic fixes base to './'; remove base: ${JSON.stringify(userConfig.base)} from vite.config.ts`)
      }
      const requestedOutDir = userConfig.build?.outDir
      if (requestedOutDir !== undefined && normalizedPath(requestedOutDir) !== outDir) {
        fail(
          `bilimusic fixes build.outDir to ${outDir}; remove outDir: ${JSON.stringify(requestedOutDir)} from vite.config.ts`
        )
      }
      const build: NonNullable<UserConfig['build']> = {
        outDir,
        emptyOutDir: true,
        assetsDir: 'assets',
        target: 'es2022',
        sourcemap: !production,
        minify: production
      }
      if (entrySource !== undefined)
        build.rolldownOptions = pluginRolldownOptions(userConfig.build, entrySource, isSdkImport)
      return {base: './', build, builder: {}}
    },
    configResolved(config: ResolvedConfig): void {
      root = config.root
      if (config.command === 'build') {
        const resolvedOutDir = resolve(config.root, config.build.outDir)
        if (resolvedOutDir !== resolve(config.root, outDir))
          fail(`bilimusic expected build.outDir ${outDir}, received ${config.build.outDir}`)
        if (config.base !== './') fail(`bilimusic expected base './', received ${config.base}`)
      }
    },
    resolveId(source: string, importer: string | undefined): null {
      if (isNodeBuiltin(source) && (importer === undefined || isAuthorSource(importer))) {
        fail(`Node built-in modules are not allowed in a BiliMusic plugin: ${source}`)
      }
      return null
    },
    transform(code: string, id: string): null {
      if (isAuthorSource(id) && /\brequire\s*\(/u.test(code)) {
        fail(`require() is not allowed in a BiliMusic plugin: ${id}`)
      }
      return null
    },
    moduleParsed(info): void {
      if (isAuthorSource(info.id) && info.dynamicallyImportedIds.length > 0) {
        fail(`Dynamic import() is not allowed in a BiliMusic plugin: ${info.id}`)
      }
    },
    generateBundle(_options, bundle): void {
      if (manifest === undefined) fail('Cannot emit manifest.json before buildStart')
      let entryChunks = 0
      for (const [file, output] of Object.entries(bundle)) {
        if (output.type === 'chunk') {
          if (file !== 'code/main.js') fail(`Unexpected plugin chunk: ${file}`)
          entryChunks += 1
        } else if (!file.startsWith('assets/') && (production || !file.endsWith('.map'))) {
          fail(`Unexpected plugin asset: ${file}`)
        }
      }
      if (entryChunks > 1) fail('Plugin code must stay in a single code/main.js chunk')
      this.emitFile({type: 'asset', fileName: 'manifest.json', source: serializeManifest(manifest)})
    },
    async buildStart(): Promise<void> {
      failed = false
      manifest = undefined
      manifest = await buildManifest(root, options, entrySource !== undefined)
    },
    buildEnd(error?: Error): void {
      if (error !== undefined) failed = true
    },
    async closeBundle(): Promise<void> {
      if (!production || manifest === undefined || failed) return
      await writePluginArchive(resolve(root, outDir), manifest)
    }
  }
}
