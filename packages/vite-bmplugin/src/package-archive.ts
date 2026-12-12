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

const PACKAGE_DIRECTORIES = new Set(['assets', 'code', 'icons', 'themes', 'views'])
const PACKAGE_ENTRY = 'code/main.js'

function packageRoot(path: string): string {
  const separator = path.indexOf('/')
  return separator === -1 ? '' : path.slice(0, separator)
}

/** The archive allows only manifest.json and the five resource directories. */
function assertPackagePaths(files: ReadonlyMap<string, Uint8Array>): void {
  for (const path of files.keys()) {
    if (path === MANIFEST_FILE) continue
    if (!PACKAGE_DIRECTORIES.has(packageRoot(path))) fail(`Unexpected package path: ${path}`)
  }
}

function assertManifestEntry(files: ReadonlyMap<string, Uint8Array>, manifest: PluginManifest): void {
  if (manifest.entry === null) {
    if (files.has(PACKAGE_ENTRY)) fail(`${PACKAGE_ENTRY} was written but manifest.entry is null`)
    return
  }
  if (manifest.entry !== PACKAGE_ENTRY) fail(`manifest.entry must be ${PACKAGE_ENTRY}: ${manifest.entry}`)
  if (!files.has(PACKAGE_ENTRY)) fail(`Missing plugin entry: ${PACKAGE_ENTRY}`)
}

/** Every entry the manifest promises must exist in the package directory. */
export function assertPackageLayout(files: ReadonlyMap<string, Uint8Array>, manifest: PluginManifest): void {
  assertPackagePaths(files)
  assertManifestEntry(files, manifest)
  for (const view of manifest.contributes?.views ?? []) {
    const entry = view.renderer === 'standard' ? view.uiEntry : view.entry
    if (!files.has(entry)) fail('Missing view entry: ' + entry)
  }
  for (const theme of manifest.contributes?.themes ?? []) {
    if (!files.has(theme.entry)) fail(`Missing theme entry: ${theme.entry}`)
  }
  for (const theme of manifest.contributes?.iconThemes ?? []) {
    if (!files.has(theme.entry)) fail(`Missing icon theme entry: ${theme.entry}`)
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
