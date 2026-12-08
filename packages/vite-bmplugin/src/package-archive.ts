import {mkdir, readdir, readFile, writeFile} from 'node:fs/promises'
import {dirname, join, relative, resolve, sep} from 'node:path'
import {buildPluginArchive} from '@bilimusic/plugin-tools/core'
import type {PluginManifest} from './contract.js'
import {fail} from './errors.js'
import {MANIFEST_FILE} from './manifest/write.js'

/** Read the fixed package directory into archive entries keyed by forward-slash paths. */
export async function collectPackageFiles(directory: string): Promise<Map<string, Uint8Array>> {
  const root = resolve(directory)
  const files = new Map<string, Uint8Array>()
  async function walk(current: string): Promise<void> {
    const entries = await readdir(current, {withFileTypes: true})
    for (const entry of entries) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(path)
      } else if (entry.isFile()) {
        const name = relative(root, path).split(sep).join('/')
        files.set(name, new Uint8Array(await readFile(path)))
      } else {
        fail(`Unsupported package entry: ${path}`)
      }
    }
  }
  await walk(root)
  return files
}

/** Every entry the manifest promises must exist in the package directory. */
export function assertPackageLayout(files: ReadonlyMap<string, Uint8Array>, manifest: PluginManifest): void {
  if (manifest.entry !== null && !files.has(manifest.entry)) fail(`Missing plugin entry: ${manifest.entry}`)
  for (const view of manifest.contributes?.views ?? []) {
    if (!files.has(view.entry)) fail(`Missing view entry: ${view.entry}`)
  }
}

/**
 * Build the deterministic `.bmplugin` next to the package directory.
 *
 * The archive lives at `dist/plugin/production/<id>-<version>.bmplugin`, which
 * is what `vite-bmplugin publish` discovers by default.
 */
export async function writePluginArchive(packageDir: string, manifest: PluginManifest): Promise<string> {
  const directory = resolve(packageDir)
  const files = await collectPackageFiles(directory)
  if (!files.has(MANIFEST_FILE)) fail(`Missing ${MANIFEST_FILE} in ${directory}`)
  assertPackageLayout(files, manifest)
  const bytes = buildPluginArchive(files)
  const output = dirname(directory)
  const archive = join(output, `${manifest.id}-${manifest.version}.bmplugin`)
  await mkdir(output, {recursive: true})
  await writeFile(archive, bytes)
  return archive
}
