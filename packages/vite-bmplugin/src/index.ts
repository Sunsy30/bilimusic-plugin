import {buildStandardPages} from './standard.js'
import {existsSync, realpathSync} from 'node:fs'
import {builtinModules} from 'node:module'
import {extname, normalize, resolve, sep} from 'node:path'
import type {ConfigEnv, Plugin, ResolvedConfig, UserConfig, ViteBuilder} from 'vite'
import type {PluginManifest} from './contract.js'
import {loadBmpluginConfig} from './config-file.js'
import {fail} from './errors.js'
import type {DiscoveredCommand, DiscoveredContributions} from './manifest/discover.js'
import {discoverContributions} from './manifest/discover.js'
import {synthesizeManifest} from './manifest/synthesize.js'
import {MANIFEST_FILE, serializeManifest} from './manifest/write.js'
import {readPackageJson} from './package-json.js'
import {writePluginArchive} from './package-archive.js'
import {materializePackage, resourceRoots} from './resources.js'
import {normalizeSourceMap} from './sourcemap.js'
import type {PluginRolldownOptions} from './rolldown-options.js'
import {assertNoAuthorRolldownOptions, pluginRolldownOptions} from './rolldown-options.js'
import type {Bundle, BundleEntry, ViewBuildPlan} from './views.js'
import {
  DEFAULT_VIEWS_ROOT,
  VIEWS_ENVIRONMENT,
  assertViewBundle,
  hasViewEntries,
  loadViewHtml,
  planViewBuild,
  resolveViewImport,
  viewBuildTargets,
  viewRolldownOptions
} from './views.js'

/**
 * Options for the {@link bilimusic} Vite plugin. Every option is optional and
 * defaults to the conventional plugin layout; paths are resolved against the
 * Vite root.
 */
export interface BmpluginOptions {
  /**
   * Backend entry module. Defaults to `src/main.ts`; `.ts`, `.tsx`, `.jsx`,
   * `.js`, and `.mjs` are accepted. Set to `false` to build a manifest-only
   * plugin. The bundle is always emitted as `code/main.js`.
   * @default 'src/main.ts'
   */
  entry?: string | false
  /**
   * Additional Vite plugins applied to each standard page build. Return them
   * from a function so each page build gets a fresh plugin instance.
   */
  uiPlugins?: () => import('vite').PluginOption[]
  /**
   * Emit source maps. Development builds default to on; set `true` to also ship
   * maps in production packages (they count toward the package size), or `false`
   * to disable them everywhere. When unset, Vite's `build.sourcemap` is honored.
   */
  sourcemap?: boolean
  /**
   * Root scanned for views. Defaults to `src/views`. Directories below it are
   * scanned recursively: `ui.*` contributes a standard view, `index.html` a
   * webview, and an optional sibling `view.config.ts` overrides their
   * metadata. Flat `*.tsx`/`*.jsx` modules at the root are standard views too.
   * @default 'src/views'
   */
  views?: string
  /**
   * Root of color theme modules. Defaults to `src/themes`; top-level `*.ts`
   * files must default-export a {@link defineTheme} result.
   * @default 'src/themes'
   */
  themes?: string
  /**
   * Root of icon theme modules. Defaults to `src/icons`; top-level `*.ts`
   * files must default-export a {@link defineIconTheme} result.
   * @default 'src/icons'
   */
  icons?: string
  /**
   * Root of command modules. Defaults to `src/commands`; top-level `*.ts`
   * files must default-export a {@link defineCommand} result.
   * @default 'src/commands'
   */
  commands?: string
  /**
   * Activation event module. Defaults to `src/activation.ts`; it must
   * default-export a {@link defineActivationEvents} result.
   * @default 'src/activation.ts'
   */
  activation?: string
  /**
   * Settings module. Defaults to `src/configuration.ts`; it must
   * default-export a `defineConfiguration` result.
   * @default 'src/configuration.ts'
   */
  configuration?: string
}

const DEFAULT_ENTRY = 'src/main.ts'
const ENTRY_EXTENSIONS = ['.ts', '.tsx', '.jsx', '.js', '.mjs'] as const
const SDK_PACKAGE = '@bilimusic/plugin-sdk'
const CLIENT_ENVIRONMENT = 'client'
/** Created automatically when a plugin sets `ssr` config, which is what
 * `@sveltejs/vite-plugin-svelte` does to tune `ssr.noExternal`. */
const SSR_ENVIRONMENT = 'ssr'
const ENTRY_FILE = 'code/main.js'
const MANIFEST_ONLY_ENTRY = 'virtual:bmplugin/manifest-only'
const MANIFEST_ONLY_MODULE = '\0virtual:bmplugin/manifest-only'
const MANIFEST_ONLY_INPUT = 'manifest-only'
const COMMANDS_ENTRY = 'virtual:bmplugin/commands'
const COMMANDS_MODULE = '\0virtual:bmplugin/commands'

function outputDirectory(mode: string): string {
  return mode === 'development' ? 'dist/plugin/dev/build' : 'dist/plugin/production/build'
}

/**
 * Vite realpaths and normalizes the project root before resolving modules, so
 * virtual ids must use the same form. Otherwise a Windows 8.3 temp path or a
 * symlinked root makes the HTML output path escape the out directory.
 */
function resolvedProjectRoot(path: string, preserveSymlinks: boolean | undefined): string {
  const resolved = resolve(path)
  if (preserveSymlinks) return resolved.replaceAll('\\', '/')
  try {
    return realpathSync.native(resolved).replaceAll('\\', '/')
  } catch {
    return resolved.replaceAll('\\', '/')
  }
}

function normalizedPath(path: string): string {
  const normalized = normalize(path).split(sep).join('/')
  return normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
}

/**
 * `virtual:bmplugin/commands` binds command handlers for the QuickJS host. View
 * code runs in the WebView and must never pull command modules into its bundle.
 */
function assertCommandsEnvironment(name: string): void {
  if (name !== CLIENT_ENVIRONMENT) {
    fail(
      `'${COMMANDS_ENTRY}' is only available in the ${CLIENT_ENVIRONMENT} environment; commands run in QuickJS and views cannot import them`
    )
  }
}

function commandsModule(commands: readonly DiscoveredCommand[]): string {
  const imports = commands.map(
    (command, index) => `import command${index} from ${JSON.stringify(normalizedPath(command.file))}`
  )
  const binds = commands.map(
    (command, index) =>
      `  sdk.commands.bind(${JSON.stringify(command.id)}, (args, context) => command${index}.handler(sdk, args, context))`
  )
  return [...imports, '', 'export function registerCommands(sdk) {', ...binds, '}', ''].join('\n')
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

/**
 * The author's rolldown options describe the code entry. They are moved into
 * the `client` environment so the views environment never inherits an input
 * list or an external table meant for `code/main.js`.
 */
function stripAuthorRolldownOptions(build: NonNullable<UserConfig['build']> | undefined): void {
  if (build === undefined) return
  const record = build as Record<string, unknown>
  delete record.rolldownOptions
  delete record.rollupOptions
}

function assertCodeBundleEntry(file: string, output: BundleEntry, sourcemap: boolean): number {
  if (output.type === 'chunk') {
    if (file !== ENTRY_FILE) fail(`Unexpected plugin chunk: ${file}`)
    return 1
  }
  if (file === MANIFEST_FILE) return 0
  if (!file.startsWith('assets/') && !(sourcemap && file.endsWith('.map'))) {
    fail(`Unexpected plugin asset: ${file}`)
  }
  return 0
}

/** Client bundles must match manifest.entry and the allowed package layout. */
function assertCodeBundle(bundle: Bundle, hasEntry: boolean, sourcemap: boolean): void {
  let entryChunks = 0
  for (const [file, output] of Object.entries(bundle)) {
    entryChunks += assertCodeBundleEntry(file, output, sourcemap)
  }
  if (entryChunks > 1) fail(`Plugin code must stay in a single ${ENTRY_FILE} chunk`)
  if (hasEntry && entryChunks === 0) fail(`Plugin entry did not produce ${ENTRY_FILE}`)
  if (!hasEntry && entryChunks > 0) fail(`Plugin entry is disabled but ${ENTRY_FILE} was generated`)
}

interface MapBundleAsset {
  type: string
  source?: string | Uint8Array
}

/** Makes Vite-written maps loadable from the package root. */
function normalizeBundleMaps(bundle: Record<string, MapBundleAsset>, root: string, outDir: string): void {
  for (const [file, output] of Object.entries(bundle)) {
    if (output.type !== 'asset' || !file.endsWith('.map')) continue
    const source = output.source
    if (source === undefined) continue
    const text = typeof source === 'string' ? source : Buffer.from(source).toString()
    const map = JSON.parse(text) as Parameters<typeof normalizeSourceMap>[0]
    output.source = JSON.stringify(normalizeSourceMap(map, {root, outDir, mapFile: file}))
  }
}

function environmentRank(name: string): number {
  return name === CLIENT_ENVIRONMENT ? 0 : 1
}

/** The adapter owns exactly client and views; other environments would build
 * the plugin with rules meant for a different package layout. The `ssr`
 * environment is the exception: Vite creates it whenever a plugin configures
 * SSR options, and it is skipped instead of rejected. */
function assertPluginEnvironment(name: string): void {
  if (name !== CLIENT_ENVIRONMENT && name !== VIEWS_ENVIRONMENT && name !== SSR_ENVIRONMENT) {
    fail(`Unexpected Vite environment for a BiliMusic plugin: ${name}; remove it from vite.config.ts`)
  }
}

function isPluginEnvironment(name: string): boolean {
  return name === CLIENT_ENVIRONMENT || name === VIEWS_ENVIRONMENT
}

interface BuiltPlugin {
  manifest: PluginManifest
  contributions: DiscoveredContributions
}

async function buildManifest(root: string, options: BmpluginOptions, entrySourceExists: boolean): Promise<BuiltPlugin> {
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
  const manifest = synthesizeManifest({
    packageJson: await readPackageJson(root),
    config,
    contributions,
    entrySourceExists
  })
  return {manifest, contributions}
}

function fixedConfig(
  build: NonNullable<UserConfig['build']>,
  environments: NonNullable<UserConfig['environments']>
): UserConfig {
  return {base: './', build, environments, builder: {}}
}

/**
 * Creates the BiliMusic Vite adapter. During `vite build` it fixes the package
 * layout (`dist/plugin/dev/build` or `dist/plugin/production/build`), builds
 * the backend and view environments, discovers convention modules, writes
 * `manifest.json`, and validates the emitted bundle.
 *
 * Add it to `vite.config.ts` alongside your framework plugins. Author build options that
 * would change the package layout (`base`, `build.outDir`,
 * `rolldownOptions`) make the build fail with an actionable error.
 *
 * @param options - Adapter paths; all are optional.
 * @returns A Vite plugin instance.
 *
 * @example
 * ```ts
 * import {defineConfig} from 'vite'
 * import {bilimusic} from '@bilimusic/vite-bmplugin'
 *
 * export default defineConfig({plugins: [bilimusic()]})
 * ```
 */
export function bilimusic(options: BmpluginOptions = {}): Plugin {
  let root = process.cwd()
  let outDir = outputDirectory('production')
  let production = true
  let manifest: PluginManifest | undefined
  let contributions: DiscoveredContributions | undefined
  let manifestPromise: Promise<BuiltPlugin> | undefined
  let manifestRoot: string | undefined
  let entrySource: string | undefined
  let codeOptions: PluginRolldownOptions | undefined
  let viewPlan: ViewBuildPlan | undefined
  let manifestOnly = false
  let sourcemap = false
  let commandsImported = false
  let orchestrating = false
  let failed = false

  function manifestFor(): Promise<BuiltPlugin> {
    if (manifestPromise === undefined || manifestRoot !== root) {
      manifestRoot = root
      manifestPromise = buildManifest(root, options, entrySource !== undefined)
    }
    return manifestPromise
  }

  async function loadedManifest(): Promise<BuiltPlugin> {
    const built = await manifestFor()
    manifest = built.manifest
    contributions = built.contributions
    return built
  }

  async function finalizePackage(): Promise<void> {
    if (manifest === undefined || contributions === undefined) {
      fail('Cannot write package resources before buildStart')
    }
    await materializePackage({
      packageDir: resolve(root, outDir),
      manifest,
      contributions,
      roots: resourceRoots(root, options),
      manifestOnly
    })
    await buildStandardPages(root, outDir, manifest, {
      pages: contributions.standardPages,
      plugins: options.uiPlugins,
      production,
      sourcemap
    })
  }

  function codeRolldownOptions(
    build: NonNullable<UserConfig['build']> | undefined,
    entry: string
  ): PluginRolldownOptions {
    // QuickJS exposes only the SDK root as a built-in module.
    codeOptions ??= pluginRolldownOptions(build, entry, id => id === SDK_PACKAGE)
    return codeOptions
  }

  async function configureEnvironment(
    viewsRoot: string,
    build: NonNullable<UserConfig['build']>,
    environments: NonNullable<UserConfig['environments']>
  ): Promise<UserConfig> {
    const built = await loadedManifest()
    const views = built.manifest.contributes?.views?.filter(view => view.renderer !== 'standard') ?? []
    if (views.length > 0) {
      const plan = planViewBuild(root, viewsRoot, views)
      viewPlan = plan
      environments[VIEWS_ENVIRONMENT] = {
        consumer: 'client',
        build: {
          outDir,
          emptyOutDir: false,
          sourcemap,
          target: viewBuildTargets(built.manifest.platforms),
          rolldownOptions: viewRolldownOptions(plan)
        }
      }
    }
    return fixedConfig(build, environments)
  }

  return {
    name: 'bilimusic',
    enforce: 'pre',
    // The builder reloads the config file for each environment, which would
    // create a separate plugin instance and split buildStart from buildApp.
    // Vite's opt-in keeps one instance across the whole `vite build --app`.
    sharedDuringBuild: true,
    config(userConfig: UserConfig, environment: ConfigEnv): UserConfig | Promise<UserConfig> {
      root = resolvedProjectRoot(userConfig.root ?? process.cwd(), userConfig.resolve?.preserveSymlinks)
      if (environment.command !== 'build') return {}
      manifestOnly = false
      production = environment.mode !== 'development'
      const requestedSourcemap = options.sourcemap ?? userConfig.build?.sourcemap
      sourcemap = requestedSourcemap === undefined ? !production : requestedSourcemap !== false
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
        sourcemap,
        minify: production
      }
      const environments: NonNullable<UserConfig['environments']> = {}
      if (entrySource !== undefined) {
        environments[CLIENT_ENVIRONMENT] = {
          build: {rolldownOptions: codeRolldownOptions(userConfig.build, entrySource)}
        }
        stripAuthorRolldownOptions(userConfig.build)
      }
      const viewsRoot = resolve(root, options.views ?? DEFAULT_VIEWS_ROOT)
      if (!hasViewEntries(viewsRoot)) {
        if (entrySource === undefined) {
          // Manifest-only plugin: Vite still runs a client environment, so give
          // it an in-memory virtual entry. `write: false` keeps code/main.js out
          // of the package; materializePackage writes manifest and resources.
          assertNoAuthorRolldownOptions(userConfig.build)
          manifestOnly = true
          environments[CLIENT_ENVIRONMENT] = {
            build: {write: false, rolldownOptions: {input: {[MANIFEST_ONLY_INPUT]: MANIFEST_ONLY_ENTRY}}}
          }
        }
        return fixedConfig(build, environments)
      }
      return configureEnvironment(viewsRoot, build, environments)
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
    resolveId(source: string, importer: string | undefined): string | null {
      if (source === MANIFEST_ONLY_ENTRY) return MANIFEST_ONLY_MODULE
      if (source === COMMANDS_ENTRY || source === COMMANDS_MODULE) {
        assertCommandsEnvironment(this.environment.name)
        commandsImported = true
        return COMMANDS_MODULE
      }
      if (viewPlan !== undefined) {
        const direct = viewPlan.byId.get(source.replaceAll('\\', '/'))
        if (direct !== undefined) return direct.id
        if (importer !== undefined) {
          const mapped = resolveViewImport(viewPlan, importer, source)
          if (mapped !== undefined) return mapped
        }
      }
      if (isNodeBuiltin(source) && (importer === undefined || isAuthorSource(importer))) {
        fail(`Node built-in modules are not allowed in a BiliMusic plugin: ${source}`)
      }
      return null
    },
    load(id: string): Promise<string | undefined> {
      if (id === MANIFEST_ONLY_MODULE) return Promise.resolve('export {}\n')
      if (id === COMMANDS_MODULE) {
        assertCommandsEnvironment(this.environment.name)
        if (contributions === undefined) fail('Cannot emit virtual:bmplugin/commands before buildStart')
        return Promise.resolve(commandsModule(contributions.commands))
      }
      return viewPlan === undefined ? Promise.resolve(undefined) : loadViewHtml(viewPlan, id)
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
      if (sourcemap) normalizeBundleMaps(bundle, root, outDir)
      if (this.environment.name !== CLIENT_ENVIRONMENT) return
      if (manifest === undefined) fail('Cannot emit manifest.json before buildStart')
      this.emitFile({type: 'asset', fileName: MANIFEST_FILE, source: serializeManifest(manifest)})
    },
    writeBundle(_options, bundle): void {
      if (manifest === undefined) fail('Cannot validate the plugin bundle before buildStart')
      if (manifestOnly) return
      if (this.environment.name === VIEWS_ENVIRONMENT) {
        if (viewPlan === undefined) fail('Cannot validate views without a view build plan')
        assertViewBundle(bundle, viewPlan, sourcemap)
        return
      }
      if (this.environment.name === CLIENT_ENVIRONMENT) assertCodeBundle(bundle, entrySource !== undefined, sourcemap)
    },
    watchChange(): void {
      // `vite build --watch` keeps the plugin instance; drop the cached
      // manifest so the next rebuild re-discovers views and their runtimes.
      manifestPromise = undefined
    },
    async buildStart(): Promise<void> {
      failed = false
      commandsImported = false
      await loadedManifest()
    },
    buildEnd(error?: Error): void {
      if (error !== undefined) failed = true
      if (
        error === undefined &&
        this.environment.name === CLIENT_ENVIRONMENT &&
        (contributions?.commands.length ?? 0) > 0 &&
        !commandsImported
      ) {
        this.warn(
          "Commands were discovered but the entry does not import 'virtual:bmplugin/commands'; they will never bind"
        )
      }
    },
    async buildApp(builder: ViteBuilder): Promise<void> {
      orchestrating = true
      const declared = Object.values(builder.environments)
      for (const environment of declared) assertPluginEnvironment(environment.name)
      // `ssr` only exists because a plugin (Svelte) configured SSR; the plugin
      // package itself has no server bundle, so build only client and views.
      const environments = declared.filter(environment => isPluginEnvironment(environment.name))
      environments.sort((left, right) => environmentRank(left.name) - environmentRank(right.name))
      for (const environment of environments) await builder.build(environment)
      for (const environment of environments) {
        if (!environment.isBuilt) fail(`The ${environment.name} environment did not build`)
      }
      await finalizePackage()
      if (!production || manifest === undefined) return
      await writePluginArchive(resolve(root, outDir), manifest)
    },
    async closeBundle(): Promise<void> {
      if (orchestrating || manifest === undefined || failed) return
      await finalizePackage()
      if (!production) return
      await writePluginArchive(resolve(root, outDir), manifest)
    }
  }
}
