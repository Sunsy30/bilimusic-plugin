import {existsSync, readdirSync, statSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import type {Platform, ViewContribution} from './contract.js'
import {PLUGIN_VIEW_TARGETS} from './contract.js'
import {fail} from './errors.js'
import type {PluginRolldownOptions} from './rolldown-options.js'
import {isFlatStandardModule, isStandardModule} from './standard/paths.js'

export const DEFAULT_VIEWS_ROOT = 'src/views'
export const VIEWS_ENVIRONMENT = 'views'

const viewEntryFiles = new Set(['view.config.ts', 'index.html'])

/**
 * Mirrors discovery's recursion so the config hook can decide whether a
 * manifest-only build is needed without loading the bmplugin config. Flat
 * standard views are only discovered at the views root, like discovery does.
 */
export function hasViewEntries(viewsRoot: string, root = true): boolean {
  if (!existsSync(viewsRoot)) return false
  const entries = readdirSync(viewsRoot, {withFileTypes: true})
  if (
    entries.some(
      entry =>
        entry.isFile() &&
        (viewEntryFiles.has(entry.name) || isStandardModule(entry.name) || (root && isFlatStandardModule(entry.name)))
    )
  )
    return true
  return entries.some(
    entry =>
      entry.isDirectory() &&
      !entry.name.startsWith('.') &&
      !entry.name.startsWith('_') &&
      entry.name !== 'node_modules' &&
      hasViewEntries(join(viewsRoot, entry.name), false)
  )
}

const MODULE_EXTENSIONS = ['.ts', '.tsx', '.jsx', '.js', '.mjs'] as const

/** The subset of a Rollup/Rolldown output bundle the adapter validates. */
export interface BundleEntry {
  readonly type: 'chunk' | 'asset'
}

export type Bundle = Readonly<Record<string, BundleEntry>>

export interface ViewBuildEntry {
  /** Package path fixed by the manifest, e.g. `views/home/index.html`. */
  entry: string
  /**
   * Module id Vite sees as the HTML input. It lives under `<root>/views`, so
   * the HTML plugin writes the file to the exact package path instead of
   * mirroring the `src/views` source tree.
   */
  id: string
  /** Real HTML source under the views root. */
  source: string
}

export interface ViewBuildPlan {
  entries: ViewBuildEntry[]
  byId: Map<string, ViewBuildEntry>
}

function isViewEntry(entry: string): boolean {
  const prefix = 'views/'
  const suffix = '/index.html'
  if (!entry.startsWith(prefix) || !entry.endsWith(suffix)) return false
  const directory = entry.slice(prefix.length, entry.length - suffix.length)
  if (directory.length === 0) return false
  return directory.split('/').every(segment => segment.length > 0 && segment !== '.' && segment !== '..')
}

function pathKey(path: string): string {
  return path.replaceAll('\\', '/')
}

function stripQuery(id: string): string {
  const index = id.indexOf('?')
  return index === -1 ? id : id.slice(0, index)
}

function existingModule(path: string): string | undefined {
  if (existsSync(path) && !statSync(path).isDirectory()) return path
  for (const extension of MODULE_EXTENSIONS) {
    if (existsSync(path + extension)) return path + extension
  }
  for (const extension of MODULE_EXTENSIONS) {
    const index = join(path, `index${extension}`)
    if (existsSync(index)) return index
  }
  return undefined
}

/**
 * Maps manifest view entries to real HTML sources and to the virtual ids that
 * make Vite emit `views/<directory>/index.html` instead of `src/views/...`.
 */
export function planViewBuild(root: string, viewsRoot: string, views: readonly ViewContribution[]): ViewBuildPlan {
  const sourceRoot = resolve(viewsRoot)
  const entries = new Map<string, ViewBuildEntry>()
  for (const view of views) {
    if (view.renderer === 'standard') continue
    if (!isViewEntry(view.entry)) {
      fail(`View entry must be views/<directory>/index.html: ${view.id} -> ${view.entry}`)
    }
    if (entries.has(view.entry)) continue
    const source = resolve(sourceRoot, view.entry.slice('views/'.length))
    if (!existsSync(source)) fail(`Missing view entry: ${source} (declared by view ${view.id})`)
    entries.set(view.entry, {entry: view.entry, id: resolve(root, view.entry), source})
  }
  const built = [...entries.values()]
  return {entries: built, byId: new Map(built.map(entry => [pathKey(entry.id), entry]))}
}

/**
 * Remaps a relative import of a virtual view HTML to the real source tree.
 * The specifier is resolved against the real HTML directory, so imports that
 * leave the views root keep the same meaning they have in the source tree.
 */
export function resolveViewImport(plan: ViewBuildPlan, importer: string, source: string): string | undefined {
  if (!source.startsWith('.')) return undefined
  const entry = plan.byId.get(pathKey(stripQuery(importer)))
  if (entry === undefined) return undefined
  const queryIndex = source.indexOf('?')
  const specifier = queryIndex === -1 ? source : source.slice(0, queryIndex)
  const query = queryIndex === -1 ? '' : source.slice(queryIndex)
  const file = existingModule(resolve(dirname(entry.source), specifier))
  if (file === undefined) fail(`Cannot resolve view module ${source} from ${entry.entry}`)
  return file + query
}

/** Reads the real HTML behind a virtual view id; proxy ids keep their own loader. */
export async function loadViewHtml(plan: ViewBuildPlan, id: string): Promise<string | undefined> {
  if (id.includes('?')) return undefined
  const entry = plan.byId.get(pathKey(id))
  if (entry === undefined) return undefined
  return readFile(entry.source, 'utf8')
}

/** Keep the oldest required version of each browser for Rolldown. */
export function viewBuildTargets(platforms: readonly Platform[]): string[] {
  const targets = platforms.map(platform => PLUGIN_VIEW_TARGETS[platform])
  targets.sort((left, right) => left.localeCompare(right, 'en', {numeric: true}))
  const browsers = new Map<string, string>()
  for (const target of targets) {
    const [browser = target] = target.split(/\d/u, 1)
    if (!browsers.has(browser)) browsers.set(browser, target)
  }
  return [...browsers.values()]
}

/**
 * Views are bundled for the WebView: the SDK is inlined (the host has no
 * resolver), code splitting stays enabled, and hashed assets stay under
 * `assets/` so every file lands in an allowed package directory.
 */
export function viewRolldownOptions(plan: ViewBuildPlan): PluginRolldownOptions {
  return {
    input: plan.entries.map(entry => entry.id),
    output: {
      format: 'es',
      entryFileNames: 'assets/[name]-[hash].js',
      chunkFileNames: 'assets/[name]-[hash].js',
      assetFileNames: 'assets/[name]-[hash][extname]'
    }
  }
}

/** Rejects view output outside the fixed package layout. */
export function assertViewBundle(bundle: Bundle, plan: ViewBuildPlan, production: boolean): void {
  const declared = new Set(plan.entries.map(entry => entry.entry))
  const emitted = new Set<string>()
  for (const [file, output] of Object.entries(bundle)) {
    if (output.type === 'chunk') {
      if (!file.startsWith('assets/')) fail(`Unexpected view chunk: ${file}`)
      continue
    }
    if (declared.has(file)) {
      emitted.add(file)
      continue
    }
    if (!file.startsWith('assets/') && (production || !file.endsWith('.map'))) {
      fail(`Unexpected view asset: ${file}`)
    }
  }
  for (const entry of declared) {
    if (!emitted.has(entry)) fail(`Missing view HTML in the bundle: ${entry}`)
  }
}
