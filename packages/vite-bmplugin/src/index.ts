import {existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join, normalize, resolve, sep} from 'node:path'
import type {ConfigEnv, Plugin, ResolvedConfig, UserConfig} from 'vite'
import type {PluginManifest} from './contract.js'
import {loadBmpluginConfig} from './config-file.js'
import {BmpluginError, fail} from './errors.js'
import {discoverContributions} from './manifest/discover.js'
import {synthesizeManifest} from './manifest/synthesize.js'
import {writeManifest} from './manifest/write.js'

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

function outputDirectory(mode: string): string {
  return mode === 'development' ? 'dist/plugin/dev/build' : 'dist/plugin/production/build'
}

function normalizedPath(path: string): string {
  const normalized = normalize(path).split(sep).join('/')
  return normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
}

async function readPackageJson(root: string): Promise<unknown> {
  const file = join(root, 'package.json')
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    throw new BmpluginError(`Missing package.json in ${root}`, {cause: error})
  }
  try {
    return JSON.parse(text) as unknown
  } catch (error) {
    throw new BmpluginError(`Invalid JSON in ${file}`, {cause: error})
  }
}

async function buildManifest(root: string, options: BmpluginOptions): Promise<PluginManifest> {
  const config = await loadBmpluginConfig(root)
  const entrySourceExists = options.entry === false ? false : existsSync(resolve(root, options.entry ?? DEFAULT_ENTRY))
  if (options.entry !== undefined && options.entry !== false && !entrySourceExists) {
    fail(`Entry source does not exist: ${options.entry}`)
  }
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

  return {
    name: 'bilimusic',
    enforce: 'pre',
    config(userConfig: UserConfig, environment: ConfigEnv): UserConfig {
      production = environment.mode !== 'development'
      outDir = outputDirectory(environment.mode)
      if (userConfig.base !== undefined && userConfig.base !== './') {
        fail(`bilimusic fixes base to './'; remove base: ${JSON.stringify(userConfig.base)} from vite.config.ts`)
      }
      const requestedOutDir = userConfig.build?.outDir
      if (requestedOutDir !== undefined && normalizedPath(requestedOutDir) !== outDir) {
        fail(
          `bilimusic fixes build.outDir to ${outDir}; remove outDir: ${JSON.stringify(requestedOutDir)} from vite.config.ts`
        )
      }
      return {
        base: './',
        build: {
          outDir,
          emptyOutDir: true,
          assetsDir: 'assets',
          target: 'es2022',
          sourcemap: !production,
          minify: production
        }
      }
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
    async buildStart(): Promise<void> {
      const manifest = await buildManifest(root, options)
      await writeManifest(resolve(root, outDir), manifest)
    },
    closeBundle(): void {
      if (production) {
        this.warn(
          'BiliMusic archive generation is not wired yet; the package directory was written without a .bmplugin archive'
        )
      }
    }
  }
}
