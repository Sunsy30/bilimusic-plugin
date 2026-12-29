import {stat} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {TestbedError} from './errors.js'
import type {DependencyMap} from './types.js'
import {isRecord, normalizeDependencyMap, normalizeFallbackPaths} from './validate.js'

export const CONFIG_CANDIDATES = [
  'bmplugin.config.ts',
  'bmplugin.config.mts',
  'bmplugin.config.mjs',
  'bmplugin.config.js'
] as const

/** Normalized subset of `bmplugin.config.ts` used by the testbed client. */
export interface LocalPluginConfig {
  /** Absolute directory containing the config file; relative paths resolve here. */
  readonly directory: string
  /** Absolute config file path, or undefined when using call-provided dependencies. */
  readonly file?: string
  readonly dependencies: DependencyMap
  readonly fallbackPaths: readonly string[]
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** Finds the nearest bmplugin config walking from `startDir` toward the filesystem root. */
export async function findBmpluginConfig(startDir: string): Promise<string | undefined> {
  let current = resolve(startDir)
  for (;;) {
    for (const candidate of CONFIG_CANDIDATES) {
      const file = join(current, candidate)
      if (await isFile(file)) return file
    }
    const parent = dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

interface RawConfig {
  dependencies?: unknown
  fallbackPaths?: unknown
}

function parseConfigModule(value: unknown, label: string): LocalPluginConfig {
  if (!isRecord(value)) {
    throw new TestbedError('invalid_argument', `${label} must export a config object as default`)
  }
  const raw: RawConfig = {}
  if (value.dependencies !== undefined) raw.dependencies = value.dependencies
  if (value.fallbackPaths !== undefined) raw.fallbackPaths = value.fallbackPaths
  const dependencies = raw.dependencies === undefined ? {} : normalizeDependencyMap(raw.dependencies)
  const fallbackPaths = raw.fallbackPaths === undefined ? [] : normalizeFallbackPaths(raw.fallbackPaths)
  return {
    directory: '',
    dependencies,
    fallbackPaths
  }
}

/** Loads a bmplugin config file and returns only the dependency fields the client uses. */
export async function loadBmpluginConfigFile(file: string): Promise<LocalPluginConfig> {
  const absolute = resolve(file)
  const url = pathToFileURL(absolute)
  try {
    url.searchParams.set('v', String((await stat(absolute)).mtimeMs))
  } catch (error) {
    throw new TestbedError('plugin_path_not_found', 'bmplugin config file is not readable', {
      details: {checkedPaths: [absolute]},
      cause: error
    })
  }
  let moduleValue: unknown
  try {
    moduleValue = await import(url.href)
  } catch (error) {
    throw new TestbedError('invalid_argument', 'failed to load bmplugin config', {cause: error})
  }
  if (!isRecord(moduleValue) || !Object.hasOwn(moduleValue, 'default')) {
    throw new TestbedError('invalid_argument', 'bmplugin config must have a default export')
  }
  const parsed = parseConfigModule(moduleValue.default, 'bmplugin config')
  return {
    directory: dirname(absolute),
    file: absolute,
    dependencies: parsed.dependencies,
    fallbackPaths: parsed.fallbackPaths
  }
}

/** Options used when resolving the project config for a target directory. */
export interface ResolveConfigOptions {
  /** Explicit dependency map overriding the config file. */
  dependencies?: DependencyMap
  /** Explicit fallback paths overriding the config file. */
  fallbackPaths?: readonly string[]
  /** Starting directory for the upward config search. */
  startDir: string
  /** Throw when no config file is found and no explicit dependencies were passed. */
  required: boolean
}

/** Resolves config defaults for a target, requiring a config only when dependencies are implicit. */
export async function resolveLocalConfig(options: ResolveConfigOptions): Promise<LocalPluginConfig> {
  const startDir = (await isDirectory(options.startDir)) ? options.startDir : dirname(options.startDir)
  const file = await findBmpluginConfig(startDir)
  const loaded = file === undefined ? undefined : await loadBmpluginConfigFile(file)
  if (options.dependencies === undefined && loaded === undefined && options.required) {
    throw new TestbedError(
      'invalid_argument',
      'no bmplugin.config.ts found from the target directory; pass dependencies explicitly'
    )
  }
  const fallbackPaths =
    options.fallbackPaths !== undefined ? normalizeFallbackPaths(options.fallbackPaths) : (loaded?.fallbackPaths ?? [])
  const dependencies =
    options.dependencies !== undefined ? normalizeDependencyMap(options.dependencies) : (loaded?.dependencies ?? {})
  return {
    directory: loaded?.directory ?? startDir,
    ...(loaded?.file === undefined ? {} : {file: loaded.file}),
    dependencies,
    fallbackPaths
  }
}
