#!/usr/bin/env node
// Keeps the per-package CHANGELOG.md files in the Keep a Changelog shape and
// turns the released section into GitHub Release notes. Release workflows run
// `check` (or `has` + `notes`) for the package they publish; CI runs
// `check-changed` on pull requests so a package change must come with an
// Unreleased entry or a version bump, and `check-all` on demand.
import {existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import process from 'node:process'
import {parseArgs} from 'node:util'

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')

/** File name every public package keeps its notes in. */
export const CHANGELOG_FILE = 'CHANGELOG.md'

/** Keep a Changelog categories; a `###` heading outside this set is an error. */
export const CATEGORIES = ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security'] as const
const CATEGORY_SET = new Set<string>(CATEGORIES)

const BULLET = /^\s*[-*] \S/u

interface Heading {
  version: string
  date?: string
}

function isDate(value: string): boolean {
  if (value.length !== 10 || value[4] !== '-' || value[7] !== '-') return false
  for (const index of [0, 1, 2, 3, 5, 6, 8, 9]) {
    const char = value[index] ?? ''
    if (char < '0' || char > '9') return false
  }
  return true
}

/** Reads `## [version]` or `## [version] - YYYY-MM-DD` without a backtracking regex. */
function parseHeading(line: string): Heading | undefined {
  if (!line.startsWith('## [')) return undefined
  const close = line.indexOf(']', 4)
  if (close < 0) return undefined
  const version = line.slice(4, close)
  const rest = line.slice(close + 1).trimEnd()
  if (version.length === 0) return undefined
  if (rest.length === 0) return {version}
  if (!rest.startsWith(' - ')) return undefined
  const date = rest.slice(3)
  return isDate(date) ? {version, date} : undefined
}

function categoryOf(line: string): string | undefined {
  if (!line.startsWith('### ')) return undefined
  return line.slice(4).trim() || undefined
}
const UNRELEASED = 'Unreleased'

/** Release tooling packages are installed as devDependencies in the examples. */
const DEV_PACKAGES = new Set(['@bilimusic/vite-bmplugin', 'create-bmplugin', '@bilimusic/plugin-testbed-client'])

export interface ChangelogSection {
  version: string
  date?: string
  body: string
  line: number
}

export interface WorkspacePackage {
  name: string
  version: string
  directory: string
  relativeDirectory: string
  private: boolean
}

interface Manifest {
  name?: string
  version?: string
  private?: boolean
  repository?: {url?: string}
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T
}

function listPackages(root: string): WorkspacePackage[] {
  const packagesDirectory = join(root, 'packages')
  const result: WorkspacePackage[] = []
  for (const entry of readdirSync(packagesDirectory, {withFileTypes: true})) {
    if (!entry.isDirectory()) continue
    const directory = join(packagesDirectory, entry.name)
    const manifestPath = join(directory, 'package.json')
    if (!existsSync(manifestPath)) continue
    const manifest = readJson<Manifest>(manifestPath)
    if (manifest.name === undefined || manifest.version === undefined) continue
    result.push({
      name: manifest.name,
      version: manifest.version,
      directory,
      relativeDirectory: `packages/${entry.name}`,
      private: manifest.private === true
    })
  }
  return result.sort((left, right) => left.name.localeCompare(right.name))
}

export function publicPackages(root: string): WorkspacePackage[] {
  return listPackages(root).filter(pkg => !pkg.private)
}

function findPackage(root: string, name: string): WorkspacePackage {
  const match = publicPackages(root).find(pkg => pkg.name === name)
  if (match === undefined) throw new Error(`no public package named ${name}`)
  return match
}

/** Parses `## [version] - date` sections; content outside them is ignored. */
export function parseChangelog(text: string): ChangelogSection[] {
  const sections: ChangelogSection[] = []
  let current: ChangelogSection | undefined
  const lines = text.split(/\r?\n/u)
  const flush = (): void => {
    if (current === undefined) return
    current.body = current.body.trim()
  }
  lines.forEach((line, index) => {
    const heading = parseHeading(line)
    if (heading !== undefined) {
      flush()
      current = {...heading, body: '', line: index + 1}
      sections.push(current)
      return
    }
    if (current !== undefined) current.body += `${line}\n`
  })
  flush()
  return sections
}

function validateSection(section: ChangelogSection): string[] {
  const problems: string[] = []
  const label = `${CHANGELOG_FILE}:${String(section.line)} [${section.version}]`
  if (section.version === UNRELEASED) {
    if (section.date !== undefined) problems.push(`${label} must not have a release date`)
  } else if (section.date === undefined) {
    problems.push(`${label} needs a YYYY-MM-DD release date`)
  }
  for (const line of section.body.split('\n')) {
    const category = categoryOf(line)
    if (category !== undefined && !CATEGORY_SET.has(category)) {
      problems.push(`${label} has unknown category "${category}"; use ${CATEGORIES.join(', ')}`)
    }
  }
  if (section.version !== UNRELEASED && !section.body.split('\n').some(line => BULLET.test(line))) {
    problems.push(`${label} has no change entries`)
  }
  return problems
}

/** Validates the shared structure: duplicate versions and malformed sections. */
export function validateChangelog(text: string): string[] {
  const sections = parseChangelog(text)
  if (sections.length === 0) return [`${CHANGELOG_FILE} needs at least one "## [Unreleased]" or version section`]
  const problems = sections.flatMap(section => validateSection(section))
  const seen = new Set<string>()
  for (const section of sections) {
    if (seen.has(section.version)) problems.push(`${CHANGELOG_FILE} has more than one [${section.version}] section`)
    seen.add(section.version)
  }
  return problems
}

export function findSection(text: string, version: string): ChangelogSection | undefined {
  return parseChangelog(text).find(section => section.version === version)
}

export function verifyRelease(text: string, version: string): string[] {
  const problems = validateChangelog(text)
  const section = findSection(text, version)
  if (section === undefined) {
    problems.push(`${CHANGELOG_FILE} has no [${version}] section; move the Unreleased entries under a version heading`)
  } else if (!section.body.split('\n').some(line => BULLET.test(line))) {
    problems.push(`${CHANGELOG_FILE} [${version}] has no change entries`)
  }
  return problems
}

function repositorySlug(manifest: Manifest): string | undefined {
  const url = manifest.repository?.url
  if (url === undefined) return undefined
  const prefix = url.startsWith('git+') ? 'git+https://github.com/' : 'https://github.com/'
  if (!url.startsWith(prefix) || !url.endsWith('.git')) return undefined
  const slug = url.slice(prefix.length, -'.git'.length)
  return slug.includes('/') ? slug : undefined
}

function unscopedName(packageName: string): string {
  const slash = packageName.indexOf('/')
  return packageName.startsWith('@') && slash > 0 ? packageName.slice(slash + 1) : packageName
}

function releaseTagName(packageName: string, version: string): string {
  return `${unscopedName(packageName)}-v${version}`
}

function tarballName(packageName: string, version: string): string {
  return `${packageName.replace(/^@/u, '').replaceAll('/', '-')}-${version}.tgz`
}

export interface NotesInput {
  packageName: string
  version: string
  body: string
  repository?: string
  relativeDirectory: string
}

/** Release notes: the changelog section plus install instructions and links. */
export function renderNotes(input: NotesInput): string {
  const tag = releaseTagName(input.packageName, input.version)
  const lines = ['## Changes', '', input.body.trim(), '']
  const dev = DEV_PACKAGES.has(input.packageName) ? '--save-dev ' : ''
  lines.push('## Install', '', '```sh', `npm install ${dev}${input.packageName}@${input.version}`, '```', '')
  if (input.repository !== undefined) {
    const base = `https://github.com/${input.repository}`
    lines.push(`Tarball: ${base}/releases/download/${tag}/${tarballName(input.packageName, input.version)}`, '')
    lines.push(`**Full changelog:** ${base}/blob/main/${input.relativeDirectory}/${CHANGELOG_FILE}`, '')
  }
  return `${lines.join('\n').trimEnd()}\n`
}

function report(problems: readonly string[], context?: string): never {
  for (const problem of problems) console.error(`✗ ${problem}`)
  if (context !== undefined) console.error(`✗ ${context}`)
  process.exit(1)
}

function verifyPackage(root: string, name: string, version: string, allowMissing: boolean): void {
  const pkg = findPackage(root, name)
  const file = join(pkg.directory, CHANGELOG_FILE)
  if (!existsSync(file)) {
    if (allowMissing) {
      console.log(`- ${name}: no ${CHANGELOG_FILE}; falling back to generated notes`)
      return
    }
    report([`${pkg.relativeDirectory}/${CHANGELOG_FILE} is missing`])
  }
  const text = readFileSync(file, 'utf8')
  const problems = verifyRelease(text, version)
  if (problems.length > 0) report(problems)
  console.log(`✓ ${name}@${version} has a changelog entry`)
}

function checkAll(root: string): void {
  const problems: string[] = []
  for (const pkg of publicPackages(root)) {
    const file = join(pkg.directory, CHANGELOG_FILE)
    if (!existsSync(file)) {
      problems.push(`${pkg.relativeDirectory}/${CHANGELOG_FILE} is missing`)
      continue
    }
    problems.push(...verifyRelease(readFileSync(file, 'utf8'), pkg.version))
  }
  if (problems.length > 0) report(problems)
  console.log('✓ every public package has a changelog entry for its current version')
}

function git(args: readonly string[]): string {
  const result = spawnSync('git', args, {cwd: ROOT, encoding: 'utf8'})
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || result.stdout).trim()}`)
  return result.stdout
}

function baseVersion(base: string, relativeDirectory: string): string | undefined {
  const result = spawnSync('git', ['show', `${base}:${relativeDirectory}/package.json`], {cwd: ROOT, encoding: 'utf8'})
  if (result.status !== 0) return undefined
  return (JSON.parse(result.stdout) as Manifest).version
}

/** Files inside a package that need a changelog entry; docs, tests and the changelog itself do not. */
export function needsEntry(path: string): boolean {
  if (/^(tests?|docs?|fixtures)\//u.test(path)) return false
  if (/^(CHANGELOG|README)\.md$/u.test(path)) return false
  return true
}

export function changedDirectories(output: string): Map<string, string[]> {
  const changed = new Map<string, string[]>()
  for (const path of output.split('\n').filter(Boolean)) {
    const parts = path.split('/')
    if (parts.length < 3 || parts[0] !== 'packages' || !needsEntry(parts.slice(2).join('/'))) continue
    const directory = `packages/${parts[1]}`
    changed.set(directory, [...(changed.get(directory) ?? []), path])
  }
  return changed
}

function checkChangedPackage(
  root: string,
  base: string,
  relativeDirectory: string,
  files: readonly string[]
): {name?: string; problems: string[]} {
  const manifestPath = join(root, relativeDirectory, 'package.json')
  if (!existsSync(manifestPath)) return {problems: []}
  const manifest = readJson<Manifest>(manifestPath)
  if (manifest.name === undefined || manifest.version === undefined || manifest.private === true) return {problems: []}
  const file = join(root, relativeDirectory, CHANGELOG_FILE)
  if (!existsSync(file)) {
    return {problems: [`${relativeDirectory} changed (${files.join(', ')}) but has no ${CHANGELOG_FILE}`]}
  }
  const text = readFileSync(file, 'utf8')
  const previous = baseVersion(base, relativeDirectory)
  if (previous !== undefined && previous !== manifest.version) {
    return {name: manifest.name, problems: verifyRelease(text, manifest.version)}
  }
  const unreleased = findSection(text, UNRELEASED)
  if (unreleased !== undefined && unreleased.body.split('\n').some(line => BULLET.test(line))) {
    return {name: manifest.name, problems: []}
  }
  return {
    name: manifest.name,
    problems: [`${relativeDirectory} changed but [${UNRELEASED}] has no entries; add a bullet or bump the version`]
  }
}

function checkChanged(root: string, base: string): void {
  const output = git(['diff', '--name-only', '--diff-filter=ACMR', `${base}...HEAD`, '--', 'packages'])
  const results = [...changedDirectories(output)].map(([directory, files]) =>
    checkChangedPackage(root, base, directory, files)
  )
  const problems = results.flatMap(result => result.problems)
  if (problems.length > 0) report(problems)
  const checked = results.flatMap(result => (result.name === undefined ? [] : [result.name]))
  console.log(
    checked.length === 0
      ? '✓ no public package source changed'
      : `✓ changelog entries present for ${checked.join(', ')}`
  )
}

function notesFor(root: string, name: string, version: string): string {
  const pkg = findPackage(root, name)
  const file = join(pkg.directory, CHANGELOG_FILE)
  if (!existsSync(file)) throw new Error(`${pkg.relativeDirectory}/${CHANGELOG_FILE} is missing`)
  const text = readFileSync(file, 'utf8')
  const problems = verifyRelease(text, version)
  if (problems.length > 0) report(problems)
  const section = findSection(text, version)
  if (section === undefined) report([`${CHANGELOG_FILE} has no [${version}] section`])
  const manifest = readJson<Manifest>(join(pkg.directory, 'package.json'))
  return renderNotes({
    packageName: name,
    version,
    body: section.body,
    repository: repositorySlug(manifest),
    relativeDirectory: pkg.relativeDirectory
  })
}

function usage(): never {
  throw new Error(
    'usage: changelog.ts check --package <name> --version <version> [--allow-missing]\n' +
      '       changelog.ts has --package <name>\n' +
      '       changelog.ts check-all\n' +
      '       changelog.ts check-changed --base <git-ref>\n' +
      '       changelog.ts notes --package <name> --version <version> [--out <file>]'
  )
}

function main(): void {
  const {values, positionals} = parseArgs({
    allowPositionals: true,
    options: {
      package: {type: 'string'},
      version: {type: 'string'},
      base: {type: 'string'},
      out: {type: 'string'},
      'allow-missing': {type: 'boolean', default: false}
    }
  })
  const command = positionals[0]
  switch (command) {
    case 'check': {
      if (values.package === undefined || values.version === undefined) usage()
      verifyPackage(ROOT, values.package, values.version, values['allow-missing'] === true)
      return
    }
    case 'has': {
      if (values.package === undefined) usage()
      const pkg = findPackage(ROOT, values.package)
      if (!existsSync(join(pkg.directory, CHANGELOG_FILE))) process.exitCode = 1
      return
    }
    case 'check-all': {
      checkAll(ROOT)
      return
    }
    case 'check-changed': {
      if (values.base === undefined) usage()
      checkChanged(ROOT, values.base)
      return
    }
    case 'notes': {
      if (values.package === undefined || values.version === undefined) usage()
      const notes = notesFor(ROOT, values.package, values.version)
      if (values.out === undefined) process.stdout.write(notes)
      else {
        mkdirSync(dirname(resolve(values.out)), {recursive: true})
        writeFileSync(resolve(values.out), notes)
      }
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
