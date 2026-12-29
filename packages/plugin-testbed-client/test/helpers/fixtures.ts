import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {buildPluginArchive} from '@bilimusic/plugin-tools/core'

export interface PluginFixtureOptions {
  id?: string
  version?: string
  platforms?: readonly string[]
  permissions?: readonly Record<string, unknown>[]
  manifest?: Record<string, unknown>
  code?: string
}

export function pluginManifest(options: PluginFixtureOptions = {}): Record<string, unknown> {
  return {
    format: 'bmplugin/1',
    id: options.id ?? 'demo.target',
    version: options.version ?? '1.0.0',
    hostApiVersion: 2,
    minAppVersion: '0.4.7',
    platforms: options.platforms ?? ['windows', 'macos', 'linux'],
    entry: 'code/main.js',
    permissions: options.permissions ?? [],
    contributes: {},
    ...(options.manifest ?? {})
  }
}

export function pluginBytes(options: PluginFixtureOptions = {}): Uint8Array {
  const encoder = new TextEncoder()
  const manifest = pluginManifest(options)
  return buildPluginArchive(
    new Map<string, Uint8Array>([
      ['manifest.json', encoder.encode(JSON.stringify(manifest))],
      ['code/main.js', encoder.encode(options.code ?? 'export function activate() {}')]
    ])
  )
}

export async function writePluginDir(directory: string, options: PluginFixtureOptions = {}): Promise<string> {
  await mkdir(join(directory, 'code'), {recursive: true})
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(pluginManifest(options)), 'utf8')
  await writeFile(join(directory, 'code/main.js'), options.code ?? 'export function activate() {}', 'utf8')
  return directory
}

export async function writePluginBuild(
  projectDir: string,
  options: PluginFixtureOptions = {},
  channel: 'dev' | 'production' = 'dev'
): Promise<string> {
  const buildDir = join(projectDir, channel === 'dev' ? 'dist/plugin/dev/build' : 'dist/plugin/production/build')
  return writePluginDir(buildDir, options)
}

export async function makeTempDir(prefix = 'plugin-testbed-client-'): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix))
}

export async function removeDir(path: string): Promise<void> {
  await rm(path, {recursive: true, force: true})
}

export async function writeConfigModule(directory: string, name: string, config: unknown): Promise<string> {
  const file = join(directory, name)
  await writeFile(file, `export default ${JSON.stringify(config)}\n`, 'utf8')
  return file
}
