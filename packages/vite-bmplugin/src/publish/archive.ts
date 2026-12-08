import {createHash} from 'node:crypto'
import {readdir, readFile, stat} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import type {PluginManifest} from '@bilimusic/plugin-sdk'
import {readPluginArchive} from '@bilimusic/plugin-tools/core'
import {fail} from '../errors.js'

export interface ResolvedArchive {
  path: string
  bytes: Uint8Array
  manifest: PluginManifest
  sha256: string
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export async function findArchivePath(projectDir: string, explicit?: string): Promise<string> {
  if (explicit !== undefined) {
    const path = resolve(projectDir, explicit)
    if (!(await isFile(path))) fail(`Archive does not exist: ${path}`)
    return path
  }
  const directory = join(projectDir, 'dist', 'plugin', 'production')
  const entries = await readdir(directory, {withFileTypes: true}).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const archives = entries
    .filter(entry => entry.isFile() && entry.name.endsWith('.bmplugin'))
    .map(entry => join(directory, entry.name))
    .sort((left, right) => left.localeCompare(right))
  if (archives.length === 0) fail(`No .bmplugin archive in ${directory}; run vite build first or pass --archive`)
  if (archives.length > 1) fail(`Multiple .bmplugin archives found; pass --archive: ${archives.join(', ')}`)
  return archives[0] as string
}

export async function readArchive(projectDir: string, explicit?: string): Promise<ResolvedArchive> {
  const path = await findArchivePath(projectDir, explicit)
  const bytes = await readFile(path)
  let manifest: PluginManifest
  try {
    manifest = readPluginArchive(bytes).manifest
  } catch (error) {
    fail(`Invalid .bmplugin archive ${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  return {path, bytes, manifest, sha256}
}
