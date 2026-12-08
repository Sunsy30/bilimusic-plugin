import type {PluginManifest} from '../contract.js'

export const MANIFEST_FILE = 'manifest.json'

export function serializeManifest(manifest: PluginManifest): string {
  return `${JSON.stringify(manifest, null, 2)}\n`
}
