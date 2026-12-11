#!/usr/bin/env node
// Verifies that every public workspace package packs a clean npm tarball.
// Run from the repository root; it builds each package before packing it.
import {existsSync, readFileSync, readdirSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import process from 'node:process'

interface PackageJson {
  name?: string
  private?: boolean
  license?: string
  engines?: {node?: string}
  repository?: {url?: string; directory?: string}
  bin?: Record<string, string>
  scripts?: Record<string, string>
}

interface RootPackageJson {
  engines?: {node?: string}
  repository?: {url?: string}
}

interface PackedFile {
  path: string
}

interface NpmPackEntry {
  files: PackedFile[]
}

interface PublicPackage {
  directory: string
  packageDirectory: string
  packageJson: PackageJson
}

interface PackageResult {
  name: string
  files: number
  problems: string[]
}

const EXPECTED_LICENSE = 'MIT'
const TEST_DIRECTORY = /(^|\/)(tests?|__tests__)\//u
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/u
const NON_PUBLISHED_DIRECTORY = /^(fixtures|bench|scripts)\//u
/** A real version in a Release download URL means a rendered README was committed. */
const RELEASE_DOWNLOAD = '/releases/download/'
const RELEASE_VERSION = /-v\d+\.\d+\.\d+/u

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T
}

function toPosix(path: string): string {
  return path.replaceAll('\\', '/')
}

/**
 * Returns the problems that make a packed file list unfit for publishing.
 * The list comes from `npm pack --dry-run --json`, so it already reflects the
 * `files` whitelist and npm's automatic README/LICENSE inclusion.
 */
export function validateFiles(files: readonly string[]): string[] {
  const problems: string[] = []
  const paths = files.map(toPosix)
  const lowered = paths.map(path => path.toLowerCase())
  for (const required of ['license', 'readme.md']) {
    if (!lowered.includes(required)) problems.push(`tarball is missing ${required}`)
  }
  for (const path of paths) {
    if (path.toLowerCase().endsWith('.map')) problems.push(`tarball contains a sourcemap: ${path}`)
    if (TEST_DIRECTORY.test(path) || TEST_FILE.test(path)) problems.push(`tarball contains a test file: ${path}`)
    if (NON_PUBLISHED_DIRECTORY.test(path)) problems.push(`tarball contains a non-published directory: ${path}`)
  }
  return problems
}

/**
 * Flags Release URLs that were rendered into the repository README instead of
 * left as placeholders. A published tag is `<prefix>-v<semver>`; hand-written
 * examples use placeholders such as `<版本>` or `{{release-url}}` in the tag.
 */
export function validateReadme(readme: string): string[] {
  const problems: string[] = []
  const lines = readme.split('\n')
  lines.forEach((line, index) => {
    let from = 0
    for (;;) {
      const marker = line.indexOf(RELEASE_DOWNLOAD, from)
      if (marker < 0) break
      const tagStart = marker + RELEASE_DOWNLOAD.length
      const tagEnd = line.indexOf('/', tagStart)
      const tag = tagEnd < 0 ? line.slice(tagStart) : line.slice(tagStart, tagEnd)
      if (RELEASE_VERSION.test(tag)) {
        problems.push(
          `README.md line ${String(index + 1)} contains a rendered Release URL: ${line.slice(marker, tagEnd + 1)}`
        )
      }
      from = tagEnd < 0 ? line.length : tagEnd
    }
  })
  return problems
}

/** Checks the fields npm publishes and the files the package metadata points at. */
export function validateMetadata(
  packageJson: PackageJson,
  rootPackage: RootPackageJson,
  packageDirectory: string,
  relativeDirectory: string
): string[] {
  const problems: string[] = []
  if (packageJson.license !== EXPECTED_LICENSE) {
    problems.push(`license is ${String(packageJson.license ?? 'missing')}; expected ${EXPECTED_LICENSE}`)
  }
  const expectedNode = rootPackage.engines?.node
  if (packageJson.engines?.node !== expectedNode) {
    problems.push(`engines.node is ${String(packageJson.engines?.node)}; expected ${String(expectedNode)}`)
  }
  if (packageJson.repository?.url !== rootPackage.repository?.url) {
    problems.push('repository.url does not point at this monorepo')
  }
  if (packageJson.repository?.directory !== relativeDirectory) {
    problems.push(`repository.directory is ${String(packageJson.repository?.directory)}; expected ${relativeDirectory}`)
  }
  for (const [name, target] of Object.entries(packageJson.bin ?? {})) {
    const file = resolve(packageDirectory, target)
    if (!existsSync(file)) {
      problems.push(`bin ${name} points at a missing file: ${target}`)
      continue
    }
    const firstLine = readFileSync(file, 'utf8').split('\n', 1)[0] ?? ''
    if (!firstLine.startsWith('#!')) problems.push(`bin ${name} target ${target} has no shebang`)
  }
  return problems
}

/** Public packages are the non-private package.json entries directly under packages/. */
export function publicPackages(root = process.cwd()): PublicPackage[] {
  const packagesDirectory = join(root, 'packages')
  if (!existsSync(packagesDirectory)) return []
  return readdirSync(packagesDirectory, {withFileTypes: true})
    .filter(entry => entry.isDirectory())
    .map(entry => {
      const packageDirectory = join(packagesDirectory, entry.name)
      const manifest = join(packageDirectory, 'package.json')
      if (!existsSync(manifest)) return undefined
      return {
        directory: entry.name,
        packageDirectory,
        packageJson: readJson<PackageJson>(manifest)
      }
    })
    .filter((entry): entry is PublicPackage => entry !== undefined && entry.packageJson.private !== true)
    .sort((left, right) =>
      (left.packageJson.name ?? left.directory).localeCompare(right.packageJson.name ?? right.directory)
    )
}

function run(command: string, args: readonly string[], cwd: string): string {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32'
  })
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || result.error?.message || '').trim()
    const suffix = detail.length > 0 ? ': ' + detail : ''
    throw new Error(`${command} ${args.join(' ')} failed${suffix}`)
  }
  return result.stdout
}

function pack(packageDirectory: string): string[] {
  // npm 11 prints lifecycle banners on stdout; --silent keeps the JSON parseable
  // if a package ever gains a prepack or prepare script.
  const output = run('npm', ['pack', '--dry-run', '--json', '--silent'], packageDirectory)
  const packed = JSON.parse(output) as NpmPackEntry[]
  const entry = packed[0]
  if (entry === undefined) throw new Error(`npm pack returned no entry for ${packageDirectory}`)
  return entry.files.map(file => file.path)
}

function checkPackage(entry: PublicPackage, rootPackage: RootPackageJson): PackageResult {
  const name = entry.packageJson.name
  if (typeof name !== 'string' || name.length === 0) {
    return {
      name: `packages/${entry.directory}`,
      files: 0,
      problems: ['package.json is missing a name']
    }
  }
  try {
    if (typeof entry.packageJson.scripts?.build === 'string') {
      run('pnpm', ['--filter', name, 'run', 'build'], process.cwd())
    }
    const files = pack(entry.packageDirectory)
    const readmePath = join(entry.packageDirectory, 'README.md')
    return {
      name,
      files: files.length,
      problems: [
        ...validateMetadata(entry.packageJson, rootPackage, entry.packageDirectory, `packages/${entry.directory}`),
        ...(existsSync(readmePath) ? validateReadme(readFileSync(readmePath, 'utf8')) : []),
        ...validateFiles(files)
      ]
    }
  } catch (error) {
    return {name, files: 0, problems: [error instanceof Error ? error.message : String(error)]}
  }
}

function main(): void {
  const root = process.cwd()
  const rootPackage = readJson<RootPackageJson>(join(root, 'package.json'))
  const packages = publicPackages(root)
  if (packages.length === 0) {
    console.error('No public packages found under packages/')
    process.exitCode = 1
    return
  }
  let failed = false
  for (const entry of packages) {
    const result = checkPackage(entry, rootPackage)
    if (result.problems.length > 0) {
      failed = true
      console.error(`✗ ${result.name}`)
      for (const problem of result.problems) console.error(`  - ${problem}`)
    } else {
      console.log(`✓ ${result.name} (${String(result.files)} files)`)
    }
  }
  if (failed) process.exitCode = 1
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main()
}
