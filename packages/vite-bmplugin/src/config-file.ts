import {access, stat} from 'node:fs/promises'
import {join, relative, resolve, sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import type {BmpluginConfig} from './config.js'
import {normalizeBmpluginConfig} from './config.js'
import {fail} from './errors.js'
import {isRecord, wrapError} from './validation.js'

export const CONFIG_CANDIDATES = [
  'bmplugin.config.ts',
  'bmplugin.config.mts',
  'bmplugin.config.mjs',
  'bmplugin.config.js'
] as const

async function readable(file: string): Promise<boolean> {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

/**
 * Finds the plugin config next to `package.json`. Candidates are tried in the
 * order of {@link CONFIG_CANDIDATES}: `bmplugin.config.ts`, then `.mts`, `.mjs`
 * and `.js`. The first existing file wins and the others are not read; loading
 * fails when none exists. The selected module must have a default export.
 */
export async function findBmpluginConfig(projectDir: string): Promise<string> {
  const root = resolve(projectDir)
  for (const candidate of CONFIG_CANDIDATES) {
    const file = join(root, candidate)
    if (await readable(file)) return file
  }
  fail(`Missing ${CONFIG_CANDIDATES[0]} in ${root}`)
}

export async function loadBmpluginConfig(projectDir: string): Promise<BmpluginConfig> {
  const root = resolve(projectDir)
  const file = await findBmpluginConfig(root)
  const label = relative(root, file).split(sep).join('/')
  const url = pathToFileURL(file)
  let module: unknown
  try {
    url.searchParams.set('v', String((await stat(file)).mtimeMs))
    module = await import(url.href)
  } catch (error) {
    throw wrapError(error, `Failed to load ${label}`)
  }
  if (!isRecord(module) || !Object.hasOwn(module, 'default')) fail(`${label} must have a default export`)
  return normalizeBmpluginConfig((module as {default: unknown}).default, label)
}
