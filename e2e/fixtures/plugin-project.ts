import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

/** Plugin id used by the real-host E2E probe plugin. */
export const PROBE_PLUGIN_ID = 'e2e.probe'

/** Manifest platforms compatible with the currently targetable testbed hosts. */
export const PROBE_PLUGIN_PLATFORMS = ['windows', 'macos', 'linux', 'android'] as const

/** Manifest fields for the probe plugin at a given version. */
export function probePluginManifest(version: string): Record<string, unknown> {
  return {
    format: 'bmplugin/1',
    id: PROBE_PLUGIN_ID,
    version,
    hostApiVersion: 2,
    minAppVersion: '0.4.7',
    platforms: [...PROBE_PLUGIN_PLATFORMS],
    entry: 'code/main.js',
    permissions: [],
    contributes: {}
  }
}

/**
 * JavaScript entry for the probe plugin.
 *
 * `activate` counts activations in module scope so a rebuilt backend context
 * starts with `activationCount: 1`; `businessProbe` is pure and safe to poll
 * through `session.eval('plugin.businessProbe()')`.
 */
export function probePluginCode(version: string): string {
  const label = JSON.stringify(`probe:${version}`)
  return [
    'let activationCount = 0',
    '',
    'export function activate() {',
    '  activationCount += 1',
    '}',
    '',
    'export function businessProbe() {',
    '  return {',
    `    plugin: ${JSON.stringify(PROBE_PLUGIN_ID)},`,
    `    version: ${JSON.stringify(version)},`,
    `    label: ${label},`,
    '    activationCount',
    '  }',
    '}',
    ''
  ].join('\n')
}

/** Expected business probe result for a fresh plugin context at `version`. */
export function expectedBusinessProbe(version: string): Record<string, unknown> {
  return {
    plugin: PROBE_PLUGIN_ID,
    version,
    label: `probe:${version}`,
    activationCount: 1
  }
}

/** Options for creating an isolated probe plugin project. */
export interface ProbeProjectOptions {
  id?: string
  initialVersion?: string
}

/**
 * Isolated temporary plugin workspace.
 *
 * Layout mirrors an author project: a root `bmplugin.config.mjs` with an empty
 * dependency map, and a target project directory whose dev build lives under
 * `dist/plugin/dev/build` (the client prefers dev over production builds).
 */
export class ProbePluginProject {
  readonly root: string
  readonly directory: string
  readonly id: string
  private version: string

  private constructor(root: string, id: string, initialVersion: string) {
    this.root = root
    this.directory = join(root, 'plugin')
    this.id = id
    this.version = initialVersion
  }

  /** Creates the temporary project and writes the initial dev build. */
  static async create(options: ProbeProjectOptions = {}): Promise<ProbePluginProject> {
    const root = await mkdtemp(join(tmpdir(), 'bilimusic-e2e-plugin-'))
    const project = new ProbePluginProject(root, options.id ?? PROBE_PLUGIN_ID, options.initialVersion ?? '1.0.0')
    await writeConfigModule(root)
    await project.writeBuild(project.version)
    return project
  }

  /** Version currently written to the dev build. */
  get currentVersion(): string {
    return this.version
  }

  /** Writes a complete dev build for `version`, overwriting the previous build. */
  async writeBuild(version: string): Promise<void> {
    const buildDir = join(this.directory, 'dist/plugin/dev/build')
    await mkdir(join(buildDir, 'code'), {recursive: true})
    const manifest = {...probePluginManifest(version), ...(this.id === PROBE_PLUGIN_ID ? {} : {id: this.id})}
    await writeFile(join(buildDir, 'manifest.json'), JSON.stringify(manifest), 'utf8')
    await writeFile(join(buildDir, 'code/main.js'), probePluginCode(version), 'utf8')
    this.version = version
  }

  /** Removes the temporary workspace. */
  async dispose(): Promise<void> {
    await rm(this.root, {recursive: true, force: true})
  }
}

async function writeConfigModule(root: string): Promise<void> {
  const config = {dependencies: {}, fallbackPaths: []}
  await writeFile(join(root, 'bmplugin.config.mjs'), `export default ${JSON.stringify(config)}\n`, 'utf8')
}
