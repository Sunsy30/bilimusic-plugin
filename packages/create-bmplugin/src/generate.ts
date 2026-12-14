/* eslint-disable security/detect-non-literal-fs-filename -- the scaffold writes into a user-chosen project directory */
import {mkdir, readdir, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {validateManifestObject} from '@bilimusic/plugin-tools/core'
import {fail} from './errors.js'
import {INITIAL_VERSION} from './pins.js'
import type {ResolvedOptions} from './options.js'
import type {ScaffoldPrompt} from './prompts.js'
import {standardManifest} from './standard.js'
import {hasExamples, projectFiles} from './templates.js'

/** Defaults mirror @bilimusic/vite-bmplugin's conservative manifest defaults. */
const DEFAULT_MIN_APP_VERSION = '0.5.2'
export {INITIAL_VERSION}
const ENTRY_FILE = 'code/main.js'
const STANDARD_PREVIEW_VIEW = {
  id: 'home',
  title: 'Example view',
  presentation: 'page',
  renderer: 'standard',
  registration: 'home',
  uiEntry: 'code/home/ui.js',
  components: ['Button']
} as const

/**
 * The scaffold validates the identity it generates before writing any file.
 * The full manifest is synthesized and validated by vite-bmplugin; this preview
 * only covers the values the scaffold chooses (id, platforms, permissions).
 * Standard views are discovered from src/views at build time, so the preview
 * carries a placeholder view to validate the renderer permission scope.
 */
export function manifestPreview(options: ResolvedOptions): unknown {
  const standard = options.template.startsWith('standard-')
  const base = {
    format: 'bmplugin/1',
    id: options.id,
    version: INITIAL_VERSION,
    hostApiVersion: 2,
    minAppVersion: DEFAULT_MIN_APP_VERSION,
    platforms: options.platforms,
    entry: ENTRY_FILE,
    permissions: hasExamples(options.template, options.minimal) ? [{name: 'workspace.notify'}] : []
  }
  if (!standard) return base
  return {
    ...base,
    ...standardManifest,
    contributes: {views: [STANDARD_PREVIEW_VIEW]}
  }
}

async function targetIsEmpty(path: string): Promise<boolean> {
  try {
    return (await readdir(path)).length === 0
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw error
  }
}

export async function assertTargetWritable(options: ResolvedOptions, prompt: ScaffoldPrompt): Promise<void> {
  if (options.force || (await targetIsEmpty(options.targetDir))) return
  const approved = prompt.interactive
    ? await prompt.confirm(`${options.targetDir} is not empty. Write generated files into it?`, false)
    : false
  if (!approved) fail(`Directory is not empty: ${options.targetDir}; pass --force to write into it`)
}

export async function generateProject(options: ResolvedOptions): Promise<readonly string[]> {
  const files = projectFiles(options.template, {
    name: options.name,
    id: options.id,
    platforms: options.platforms,
    packageManager: options.packageManager,
    packageManagerField: options.packageManagerField,
    minimal: options.minimal,
    svelteAi: options.svelteAi
  })
  validateManifestObject(manifestPreview(options))
  await mkdir(options.targetDir, {recursive: true})
  for (const [relative, content] of files) {
    const destination = join(options.targetDir, relative)
    await mkdir(dirname(destination), {recursive: true})
    await writeFile(destination, content)
  }
  return [...files.keys()].sort((left, right) => left.localeCompare(right))
}
