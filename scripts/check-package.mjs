#!/usr/bin/env node
/* eslint-disable security/detect-non-literal-fs-filename -- the checker reads paths derived from the workspace package list and bin targets */
// Verifies that every public workspace package packs a clean npm tarball.
// Run from the repository root; it builds each package before packing it.
import {existsSync, readFileSync, readdirSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'

const EXPECTED_LICENSE = 'MIT'
const TEST_DIRECTORY = /(^|\/)(tests?|__tests__)\//u
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/u

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function toPosix(path) {
  return path.replaceAll('\\', '/')
}

/**
 * Returns the problems that make a packed file list unfit for publishing.
 * The list comes from `npm pack --dry-run --json`, so it already reflects the
 * `files` whitelist and npm's automatic README/LICENSE inclusion.
 */
export function validateFiles(files) {
  const problems = []
  const paths = files.map(toPosix)
  const lowered = paths.map(path => path.toLowerCase())
  for (const required of ['license', 'readme.md']) {
    if (!lowered.includes(required)) problems.push(`tarball is missing ${required}`)
  }
  for (const path of paths) {
    if (path.toLowerCase().endsWith('.map')) problems.push(`tarball contains a sourcemap: ${path}`)
    if (TEST_DIRECTORY.test(path) || TEST_FILE.test(path)) problems.push(`tarball contains a test file: ${path}`)
  }
  return problems
}

/** Checks the fields npm publishes and the files the package metadata points at. */
export function validateMetadata(packageJson, rootPackage, packageDirectory, relativeDirectory) {
  const problems = []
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
export function publicPackages(root = process.cwd()) {
  const packagesDirectory = join(root, 'packages')
  if (!existsSync(packagesDirectory)) return []
  return readdirSync(packagesDirectory, {withFileTypes: true})
    .filter(entry => entry.isDirectory())
    .map(entry => {
      const packageDirectory = join(packagesDirectory, entry.name)
      const manifest = join(packageDirectory, 'package.json')
      if (!existsSync(manifest)) return undefined
      return {directory: entry.name, packageDirectory, packageJson: readJson(manifest)}
    })
    .filter(entry => entry !== undefined && entry.packageJson.private !== true)
    .sort((left, right) => left.packageJson.name.localeCompare(right.packageJson.name))
}

function run(command, args, cwd) {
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

function pack(packageDirectory) {
  const output = run('npm', ['pack', '--dry-run', '--json'], packageDirectory)
  const packed = JSON.parse(output)
  const entry = packed[0]
  if (entry === undefined) throw new Error(`npm pack returned no entry for ${packageDirectory}`)
  return entry.files.map(file => file.path)
}

function checkPackage(entry, rootPackage) {
  const name = entry.packageJson.name
  try {
    if (typeof entry.packageJson.scripts?.build === 'string') {
      run('pnpm', ['--filter', name, 'run', 'build'], process.cwd())
    }
    const files = pack(entry.packageDirectory)
    return {
      name,
      files: files.length,
      problems: [
        ...validateMetadata(entry.packageJson, rootPackage, entry.packageDirectory, `packages/${entry.directory}`),
        ...validateFiles(files)
      ]
    }
  } catch (error) {
    return {name, files: 0, problems: [error instanceof Error ? error.message : String(error)]}
  }
}

function main() {
  const root = process.cwd()
  const rootPackage = readJson(join(root, 'package.json'))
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
