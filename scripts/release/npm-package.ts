#!/usr/bin/env node
// Packs and publishes one public workspace package for a release workflow.
//
// npm trusted publishing binds a package to a single workflow filename, so each
// package has its own `.github/workflows/release-<name>.yml`. Every workflow runs
// the same commands here, which keeps the tag/version checks, the tarball that is
// attached to the GitHub Release and the bytes npm publishes identical.
import {createHash} from 'node:crypto'
import {appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import process from 'node:process'
import {parseArgs} from 'node:util'

const REGISTRY = 'https://registry.npmjs.org/'

interface Manifest {
  name?: string
  version?: string
  private?: boolean
  publishConfig?: {access?: string; registry?: string}
  repository?: {url?: string}
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

interface WorkspacePackage {
  name: string
  version: string
  directory: string
  manifest: Manifest
}

export interface ParsedReleaseTag {
  prefix: string
  version: string
}

function isNumericIdentifier(value: string): boolean {
  if (value.length === 0) return false
  for (const char of value) {
    if (char < '0' || char > '9') return false
  }
  return value.length === 1 || value[0] !== '0'
}

function isIdentifier(value: string, allowDot: boolean): boolean {
  if (value.length === 0) return false
  for (const char of value) {
    const alphanumeric = (char >= '0' && char <= '9') || (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z')
    if (!alphanumeric && char !== '-' && !(allowDot && char === '.')) return false
  }
  return true
}

/** Semver validation without a regular expression; only the tag check needs it. */
export function isSemver(version: string): boolean {
  const build = version.indexOf('+')
  const withoutBuild = build < 0 ? version : version.slice(0, build)
  if (build >= 0 && !isIdentifier(version.slice(build + 1), true)) return false
  const prerelease = withoutBuild.indexOf('-')
  const core = prerelease < 0 ? withoutBuild : withoutBuild.slice(0, prerelease)
  if (prerelease >= 0) {
    const identifiers = withoutBuild.slice(prerelease + 1).split('.')
    if (!identifiers.every(identifier => isIdentifier(identifier, false))) return false
  }
  const parts = core.split('.')
  return parts.length === 3 && parts.every(isNumericIdentifier)
}

/** Strips the npm scope: `@bilimusic/vite-bmplugin` becomes `vite-bmplugin`. */
export function unscopedName(packageName: string): string {
  const slash = packageName.indexOf('/')
  return packageName.startsWith('@') && slash > 0 ? packageName.slice(slash + 1) : packageName
}

/** The release tag for a package version, e.g. `vite-bmplugin-v0.1.0`. */
export function releaseTagName(packageName: string, version: string): string {
  return `${unscopedName(packageName)}-v${version}`
}

/** Splits a release tag into its package-name prefix and semver version. */
export function parseReleaseTag(tag: string): ParsedReleaseTag | undefined {
  const match = /^(.+)-v(.+)$/u.exec(tag)
  const prefix = match?.[1]
  const version = match?.[2]
  if (prefix === undefined || version === undefined || !isSemver(version)) return undefined
  return {prefix, version}
}

/** Fails unless the tag names this exact package version. */
export function verifyReleaseTag(packageName: string, version: string, tag: string): void {
  const expected = releaseTagName(packageName, version)
  if (tag !== expected) {
    throw new Error(`tag ${tag} does not match ${packageName}@${version}; expected tag ${expected}`)
  }
}

/** npm trusted publishing requires `repository.url` to match the GitHub repository. */
export function verifyRepositoryUrl(manifest: Manifest, repository: string): void {
  const expected = `git+https://github.com/${repository}.git`
  if (manifest.repository?.url !== expected) {
    throw new Error(`repository.url is ${String(manifest.repository?.url)}; expected ${expected}`)
  }
}

/** sha512 integrity in the format npm records as `dist.integrity`. */
export function integrityOf(bytes: Uint8Array): string {
  return `sha512-${createHash('sha512').update(bytes).digest('base64')}`
}

/** The outcome of waiting for npm to expose a just-published tarball's integrity. */
export type RegistryIntegrityState = {status: 'match'} | {status: 'mismatch'; published: string} | {status: 'pending'}

/**
 * Polls `dist.integrity` after `npm publish`. npm can acknowledge the upload before
 * the registry serves the version metadata, so `undefined` means "not visible yet",
 * not "published with different bytes". A different, defined integrity is a real
 * mismatch and stops immediately; exhausting the attempts leaves the state pending
 * so the caller can keep the successful publish instead of failing the release.
 */
export function pollRegistryIntegrity(
  expected: string,
  read: () => string | undefined,
  wait: () => void,
  attempts = 60
): RegistryIntegrityState {
  let published = read()
  for (let attempt = 0; attempt < attempts && published === undefined; attempt += 1) {
    wait()
    published = read()
  }
  if (published === undefined) return {status: 'pending'}
  return published === expected ? {status: 'match'} : {status: 'mismatch', published}
}

/** Workspace ranges that `pnpm pack` must rewrite before the tarball is publishable. */
export function workspaceDependencies(manifest: Manifest): string[] {
  const names = new Set<string>()
  for (const group of [manifest.dependencies, manifest.devDependencies, manifest.optionalDependencies]) {
    for (const [name, range] of Object.entries(group ?? {})) {
      if (range.startsWith('workspace:')) names.add(name)
    }
  }
  return [...names].sort((left, right) => left.localeCompare(right))
}

/** The tarball file name npm and `pnpm pack` use for a package version. */
export function tarballName(packageName: string, version: string): string {
  return `${packageName.replace(/^@/u, '').replaceAll('/', '-')}-${version}.tgz`
}

/** Extracts `owner/repo` from the `repository.url` the packages declare. */
export function repositorySlug(manifest: Manifest): string | undefined {
  const url = manifest.repository?.url
  if (url === undefined) return undefined
  const prefix = url.startsWith('git+') ? 'git+https://github.com/' : 'https://github.com/'
  if (!url.startsWith(prefix) || !url.endsWith('.git')) return undefined
  const slug = url.slice(prefix.length, -'.git'.length)
  return slug.includes('/') ? slug : undefined
}

export interface ReadmeValues {
  name: string
  version: string
  tag: string
  tarball: string
  repository: string
  /** Other public packages, so a README can point at their releases too. */
  packages?: readonly {name: string; version: string}[]
}

/**
 * Replaces the install placeholders in a package README with this release's
 * version and GitHub Release URL. Unknown placeholders are left untouched so a
 * typo is visible instead of silently producing a broken command.
 */
export function renderReadme(readme: string, values: ReadmeValues): string {
  const replacements: Array<readonly [string, string]> = [
    ['package', values.name],
    ['version', values.version],
    ['tag', values.tag],
    ['tarball', values.tarball],
    ['repository', values.repository],
    ['release-url', `https://github.com/${values.repository}/releases/download/${values.tag}/${values.tarball}`]
  ]
  for (const dependency of values.packages ?? []) {
    const prefix = unscopedName(dependency.name)
    const tag = releaseTagName(dependency.name, dependency.version)
    const tarball = tarballName(dependency.name, dependency.version)
    replacements.push([`${prefix}.version`, dependency.version])
    replacements.push([
      `${prefix}.release-url`,
      `https://github.com/${values.repository}/releases/download/${tag}/${tarball}`
    ])
  }
  let rendered = readme
  for (const [token, value] of replacements) {
    rendered = rendered.split(`{{${token}}}`).join(value)
  }
  return rendered
}

function readManifest(file: string): Manifest {
  return JSON.parse(readFileSync(file, 'utf8')) as Manifest
}

function workspacePackages(root: string): WorkspacePackage[] {
  const packagesDirectory = join(root, 'packages')
  if (!existsSync(packagesDirectory)) return []
  return readdirSync(packagesDirectory, {withFileTypes: true})
    .filter(entry => entry.isDirectory())
    .map(entry => {
      const directory = join(packagesDirectory, entry.name)
      const manifest = join(directory, 'package.json')
      if (!existsSync(manifest)) return undefined
      const parsed = readManifest(manifest)
      if (parsed.name === undefined) return undefined
      return {
        name: parsed.name,
        version: parsed.version ?? '0.0.0',
        directory,
        manifest: parsed
      }
    })
    .filter((entry): entry is WorkspacePackage => entry !== undefined)
}

function publicPackage(root: string, name: string): WorkspacePackage {
  const entry = workspacePackages(root).find(candidate => candidate.name === name)
  if (entry === undefined || entry.manifest.private === true) {
    throw new Error(`${name} is not a public package under packages/`)
  }
  if (entry.manifest.version === undefined || !isSemver(entry.manifest.version)) {
    throw new Error(`${name} has an invalid version: ${String(entry.manifest.version)}`)
  }
  if (entry.manifest.publishConfig?.access !== 'public') {
    throw new Error(`${name} must set publishConfig.access to public`)
  }
  return entry
}

function verifyWorkspaceDependencies(entry: WorkspacePackage, root: string): void {
  const publicNames = new Set(
    workspacePackages(root)
      .filter(candidate => candidate.manifest.private !== true)
      .map(candidate => candidate.name)
  )
  const missing = workspaceDependencies(entry.manifest).filter(name => !publicNames.has(name))
  if (missing.length > 0) {
    throw new Error(`${entry.name} depends on workspace packages that cannot be published: ${missing.join(', ')}`)
  }
}

function run(command: string, args: readonly string[], cwd: string): string {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32'
  })
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || result.error?.message || '').trim()
    throw new Error(`${command} ${args.join(' ')} failed${detail.length > 0 ? ': ' + detail : ''}`)
  }
  return result.stdout
}

function sleep(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

function registryValue(name: string, version: string, field: string): string | undefined {
  const result = spawnSync('npm', ['view', `${name}@${version}`, field, '--json', `--registry=${REGISTRY}`], {
    encoding: 'utf8',
    shell: process.platform === 'win32'
  })
  if (result.status !== 0) return undefined
  const value = JSON.parse(result.stdout.trim()) as unknown
  return typeof value === 'string' ? value : undefined
}

function verifyRegistryDependencies(entry: WorkspacePackage): void {
  const result = spawnSync(
    'npm',
    ['view', `${entry.name}@${entry.version}`, 'dependencies', '--json', `--registry=${REGISTRY}`],
    {encoding: 'utf8', shell: process.platform === 'win32'}
  )
  if (result.status !== 0 || result.stdout.trim().length === 0) return
  const dependencies = JSON.parse(result.stdout.trim()) as Record<string, string>
  const broken = Object.entries(dependencies)
    .filter(([, range]) => range.startsWith('workspace:'))
    .map(([name]) => name)
  if (broken.length > 0) {
    throw new Error(`published dependencies still use the workspace: protocol: ${broken.join(', ')}`)
  }
}

function packTarball(
  entry: WorkspacePackage,
  outDir: string,
  repository: string,
  packages: readonly {name: string; version: string}[]
): string {
  mkdirSync(outDir, {recursive: true})
  const fileName = tarballName(entry.name, entry.version)
  const readmePath = join(entry.directory, 'README.md')
  const originalReadme = existsSync(readmePath) ? readFileSync(readmePath, 'utf8') : undefined
  let restoreReadme: (() => void) | undefined
  let restored = false
  const restore = (): void => {
    if (restored) return
    restored = true
    restoreReadme?.()
  }
  // A cancelled run must not leave the rendered README behind in the checkout.
  const onSignal = (): void => {
    restore()
    process.exit(130)
  }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  try {
    if (originalReadme !== undefined) {
      const rendered = renderReadme(originalReadme, {
        name: entry.name,
        version: entry.version,
        tag: releaseTagName(entry.name, entry.version),
        tarball: fileName,
        repository,
        packages
      })
      if (rendered !== originalReadme) {
        writeFileSync(readmePath, rendered, 'utf8')
        restoreReadme = () => writeFileSync(readmePath, originalReadme, 'utf8')
      }
    }
    run('pnpm', ['--filter', entry.name, 'pack', '--pack-destination', outDir], process.cwd())
  } finally {
    restore()
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
  }
  const file = join(outDir, fileName)
  if (!existsSync(file)) throw new Error(`pnpm pack did not create ${file}`)
  return file
}

function publishTarball(entry: WorkspacePackage, tarball: string, skipExisting: boolean): void {
  const integrity = integrityOf(readFileSync(tarball))
  const published = registryValue(entry.name, entry.version, 'dist.integrity')
  if (published !== undefined) {
    if (published !== integrity) {
      throw new Error(
        `${entry.name}@${entry.version} is already published with different bytes (${published}, local ${integrity})`
      )
    }
    if (!skipExisting) throw new Error(`${entry.name}@${entry.version} is already published; bump the version`)
    console.log(`✓ ${entry.name}@${entry.version} is already published with identical bytes; skipping npm publish`)
    verifyRegistryDependencies(entry)
    return
  }
  try {
    run('npm', ['publish', tarball, '--provenance', '--access', 'public', `--registry=${REGISTRY}`], process.cwd())
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!skipExisting || !/E409|cannot publish over/i.test(message)) throw error
    // A rerun can race the same propagation window: the version exists, but the
    // pre-check could not see it and npm rejected the upload. Accept it only if
    // the registry later exposes the exact bytes we packed.
    const existing = pollRegistryIntegrity(
      integrity,
      () => registryValue(entry.name, entry.version, 'dist.integrity'),
      () => sleep(3000)
    )
    if (existing.status !== 'match') throw error
    console.log(`✓ ${entry.name}@${entry.version} is already published with identical bytes; skipping npm publish`)
    verifyRegistryDependencies(entry)
    return
  }
  const registry = pollRegistryIntegrity(
    integrity,
    () => registryValue(entry.name, entry.version, 'dist.integrity'),
    () => sleep(3000)
  )
  if (registry.status === 'mismatch') {
    throw new Error(`registry integrity ${registry.published} does not match the packed tarball (${integrity})`)
  }
  if (registry.status === 'pending') {
    console.warn(
      `npm accepted ${entry.name}@${entry.version}, but dist.integrity is not visible yet; ` +
        'continuing so the release can finish'
    )
  } else {
    console.log(`✓ published ${entry.name}@${entry.version}`)
  }
  verifyRegistryDependencies(entry)
}

function setOutputs(values: Record<string, string>): void {
  const file = process.env.GITHUB_OUTPUT
  if (file === undefined) return
  const lines = Object.entries(values).map(([key, value]) => `${key}=${value}`)
  appendFileSync(file, `${lines.join('\n')}\n`)
}

function usage(): never {
  throw new Error(
    'usage: npm-package.ts verify|pack|publish --package <name> [--tag <tag>] [--repository <owner/repo>] ' +
      '[--out-dir <dir>] [--tarball <file>] [--skip-existing]'
  )
}

function main(): void {
  const parsed = parseArgs({
    allowPositionals: true,
    options: {
      package: {type: 'string'},
      tag: {type: 'string'},
      repository: {type: 'string'},
      'out-dir': {type: 'string'},
      tarball: {type: 'string'},
      'skip-existing': {type: 'boolean', default: false}
    }
  })
  const command = parsed.positionals[0]
  const packageName = parsed.values.package
  if (command === undefined || packageName === undefined) usage()
  const root = process.cwd()
  const entry = publicPackage(root, packageName)
  switch (command) {
    case 'verify': {
      if (parsed.values.repository !== undefined) verifyRepositoryUrl(entry.manifest, parsed.values.repository)
      if (parsed.values.tag !== undefined) verifyReleaseTag(entry.name, entry.version, parsed.values.tag)
      verifyWorkspaceDependencies(entry, root)
      console.log(`✓ ${entry.name}@${entry.version} (tag ${releaseTagName(entry.name, entry.version)})`)
      return
    }
    case 'pack': {
      const repository = parsed.values.repository ?? repositorySlug(entry.manifest)
      if (repository === undefined) throw new Error(`${entry.name} does not declare a GitHub repository.url`)
      const packages = workspacePackages(root)
        .filter(candidate => candidate.manifest.private !== true)
        .map(candidate => ({name: candidate.name, version: candidate.version}))
      const tarball = packTarball(entry, parsed.values['out-dir'] ?? '.release', repository, packages)
      setOutputs({tarball, version: entry.version})
      console.log(tarball)
      return
    }
    case 'publish': {
      const tarball = parsed.values.tarball
      if (tarball === undefined) usage()
      publishTarball(entry, resolve(tarball), parsed.values['skip-existing'])
      return
    }
    default:
      usage()
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    main()
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
