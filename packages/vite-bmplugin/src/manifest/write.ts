import {mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {PluginManifest} from '../contract.js'

export const MANIFEST_FILE = 'manifest.json'

export function serializeManifest(manifest: PluginManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`
}

export async function writeManifest(directory: string, manifest: PluginManifest): Promise<void> {
  await mkdir(directory, {recursive: true})
  await writeFile(join(directory, MANIFEST_FILE), serializeManifest(manifest), 'utf8')
}
