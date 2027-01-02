import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

/** Plugin id used by the real-host E2E probe plugin. */
export const PROBE_PLUGIN_ID = 'e2e.probe'

/** Manifest platforms compatible with the currently targetable testbed hosts. */
export const PROBE_PLUGIN_PLATFORMS = ['windows', 'macos', 'linux', 'android'] as const

function dependenciesField(dependencies: readonly ProbeDependency[]): Record<string, unknown> {
  return dependencies.length === 0
    ? {}
    : {
        dependencies: dependencies.map(dependency => ({id: dependency.id, range: dependency.range}))
      }
}

/** Manifest fields for the probe plugin at a given version. */
export function probePluginManifest(
  version: string,
  options: {dependencies?: readonly ProbeDependency[]} = {}
): Record<string, unknown> {
  return {
    format: 'bmplugin/1',
    id: PROBE_PLUGIN_ID,
    version,
    hostApiVersion: 2,
    minAppVersion: '0.6.0',
    platforms: [...PROBE_PLUGIN_PLATFORMS],
    entry: 'code/main.js',
    permissions: [{name: 'views.open', scope: {renderers: ['webview']}}],
    contributes: {
      views: [
        {
          id: 'home',
          title: PROBE_PLUGIN_ID,
          presentation: 'page',
          renderer: 'webview',
          entry: 'views/home.html'
        }
      ]
    },
    ...dependenciesField(options.dependencies ?? [])
  }
}

/** Manifest dependency edge declared by the probe plugin. */
export interface ProbeDependency {
  id: string
  range: string
}

/** Minimal manifest for a local dependency package served through resolvePackage. */
export function dependencyPluginManifest(id: string, version: string): Record<string, unknown> {
  return {
    format: 'bmplugin/1',
    id,
    version,
    hostApiVersion: 2,
    minAppVersion: '0.6.0',
    platforms: [...PROBE_PLUGIN_PLATFORMS],
    permissions: [],
    entry: 'code/main.js'
  }
}

/** Minimal backend entry for a local dependency package. */
export function dependencyPluginCode(): string {
  return ['export function activate() {}', ''].join('\n')
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, character => {
    switch (character) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return '&#39;'
    }
  })
}

/** HTML page for the probe plugin's declared WebView view. */
export function probePluginViewHtml(version: string): string {
  const escapedVersion = escapeHtml(version)
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <title>${PROBE_PLUGIN_ID}</title>`,
    '  <style>body{margin:0;padding:24px;font-family:system-ui,sans-serif;background:#10141c;color:#f5f7fa}main{display:grid;gap:8px}</style>',
    '</head>',
    `<body><main data-plugin-id="${PROBE_PLUGIN_ID}" data-version="${escapedVersion}">`,
    `  <h1>${PROBE_PLUGIN_ID}</h1>`,
    `  <p data-testid="probe-version">probe:${escapedVersion}</p>`,
    '</main></body>',
    '</html>',
    ''
  ].join('\n')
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

/** Local dependency package added to the probe project's config module. */
export interface ProbeLocalDependency {
  id: string
  version: string
  /** Semver range written to bmplugin.config.mjs; defaults to `^<version>`. */
  range?: string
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
  private readonly localDependencies = new Map<string, {range: string}>()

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
  async writeBuild(version: string, options: {dependencies?: readonly ProbeDependency[]} = {}): Promise<void> {
    const buildDir = join(this.directory, 'dist/plugin/dev/build')
    await mkdir(join(buildDir, 'code'), {recursive: true})
    await mkdir(join(buildDir, 'views'), {recursive: true})
    const manifest = {
      ...probePluginManifest(version, options),
      ...(this.id === PROBE_PLUGIN_ID ? {} : {id: this.id})
    }
    await writeFile(join(buildDir, 'manifest.json'), JSON.stringify(manifest), 'utf8')
    await writeFile(join(buildDir, 'code/main.js'), probePluginCode(version), 'utf8')
    await writeFile(join(buildDir, 'views/home.html'), probePluginViewHtml(version), 'utf8')
    this.version = version
  }

  /** Config-relative path of a local dependency package directory. */
  localDependencyPath(id: string): string {
    return `./deps/${id}`
  }

  /** Writes a local dependency package and adds its path-pinned entry to bmplugin.config.mjs. */
  async addLocalDependency(dependency: ProbeLocalDependency): Promise<void> {
    await this.writeDependencyPackage(dependency.id, dependency.version)
    this.localDependencies.set(dependency.id, {range: dependency.range ?? `^${dependency.version}`})
    await writeConfigModule(this.root, {
      dependencies: Object.fromEntries(
        [...this.localDependencies].map(([id, entry]) => [id, {range: entry.range, path: this.localDependencyPath(id)}])
      ),
      fallbackPaths: []
    })
  }

  /** Rewrites a local dependency package at another version without editing config. */
  async writeDependencyBuild(id: string, version: string): Promise<void> {
    await this.writeDependencyPackage(id, version)
  }

  private async writeDependencyPackage(id: string, version: string): Promise<void> {
    const buildDir = join(this.root, 'deps', id)
    await mkdir(join(buildDir, 'code'), {recursive: true})
    await writeFile(join(buildDir, 'manifest.json'), JSON.stringify(dependencyPluginManifest(id, version)), 'utf8')
    await writeFile(join(buildDir, 'code/main.js'), dependencyPluginCode(), 'utf8')
  }

  /** Removes the temporary workspace. */
  async dispose(): Promise<void> {
    await rm(this.root, {recursive: true, force: true})
  }
}

interface ProbeConfigModule {
  dependencies: Record<string, unknown>
  fallbackPaths: string[]
}

async function writeConfigModule(
  root: string,
  config: ProbeConfigModule = {dependencies: {}, fallbackPaths: []}
): Promise<void> {
  await writeFile(join(root, 'bmplugin.config.mjs'), `export default ${JSON.stringify(config)}\n`, 'utf8')
}
