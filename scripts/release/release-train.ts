#!/usr/bin/env node
// Releases every package whose package.json version is not on npm yet, one
// package at a time, in dependency order. The aggregate `release-v*` workflow
// calls this script: it creates the per-package tag, dispatches that package's
// own workflow with publish_npm=true, and waits for it to finish before moving on.
import {existsSync, readFileSync, readdirSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import process from 'node:process'
import {parseArgs} from 'node:util'

const REGISTRY = 'https://registry.npmjs.org/'
const RUN_POLL_INTERVAL = 3000
const RUN_POLL_TIMEOUT = 120_000

export interface ReleaseUnit {
  name: string
  workflow: string
}

/** Dependency order: a package may only be published after the packages it imports. */
export const RELEASE_UNITS: readonly ReleaseUnit[] = [
  {name: '@sunsy30-repo/bmfts', workflow: 'release-bmfts.yml'},
  {name: '@sunsy30-repo/bmfts-minisearch', workflow: 'release-bmfts-minisearch.yml'},
  {name: '@bilimusic/vite-bmplugin', workflow: 'release-vite-bmplugin.yml'},
  {name: 'create-bmplugin', workflow: 'release-create-bmplugin.yml'},
  {name: '@bilimusic/plugin-testbed-client', workflow: 'release-plugin-testbed-client.yml'}
]

export interface PackageVersion {
  name: string
  version: string
}

export interface ReleaseCandidate extends PackageVersion {
  tag: string
  workflow: string
  onNpm: boolean
}

export function unscopedName(packageName: string): string {
  const slash = packageName.indexOf('/')
  return packageName.startsWith('@') && slash > 0 ? packageName.slice(slash + 1) : packageName
}

/** The package tag the individual release workflow expects, e.g. `vite-bmplugin-v0.1.0`. */
export function releaseTagName(packageName: string, version: string): string {
  return `${unscopedName(packageName)}-v${version}`
}

/**
 * Keeps the declared order and selects only packages whose exact version is
 * still missing from npm. An unchanged version is never re-released.
 */
export function pendingReleases(candidates: readonly ReleaseCandidate[]): ReleaseCandidate[] {
  return candidates.filter(candidate => !candidate.onNpm)
}

function readManifest(file: string): {name?: string; version?: string} {
  return JSON.parse(readFileSync(file, 'utf8')) as {name?: string; version?: string}
}

function workspaceVersions(root: string): PackageVersion[] {
  const packagesDirectory = join(root, 'packages')
  return readdirSync(packagesDirectory, {withFileTypes: true})
    .filter(entry => entry.isDirectory())
    .map(entry => {
      const manifest = join(packagesDirectory, entry.name, 'package.json')
      if (!existsSync(manifest)) return undefined
      const parsed = readManifest(manifest)
      if (parsed.name === undefined || parsed.version === undefined) return undefined
      return {name: parsed.name, version: parsed.version}
    })
    .filter((entry): entry is PackageVersion => entry !== undefined)
}

function spawn(
  command: string,
  args: readonly string[],
  inherit: boolean
): {status: number; stdout: string; stderr: string} {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    shell: process.platform === 'win32',
    stdio: inherit ? 'inherit' : 'pipe'
  })
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? result.error?.message ?? ''
  }
}

function gh(args: readonly string[], inherit = false): string {
  const result = spawn('gh', args, inherit)
  if (result.status !== 0) {
    const detail = inherit ? '' : (result.stderr || result.stdout).trim()
    throw new Error(`gh ${args.join(' ')} failed${detail.length > 0 ? ': ' + detail : ''}`)
  }
  return result.stdout
}

function isPublished(name: string, version: string): boolean {
  const result = spawn('npm', ['view', `${name}@${version}`, 'version', '--json', `--registry=${REGISTRY}`], false)
  if (result.status === 0) return true
  const detail = `${result.stderr}${result.stdout}`
  if (detail.includes('E404') || detail.includes('No matching version')) return false
  throw new Error(`cannot query npm for ${name}@${version}: ${detail.trim()}`)
}

function sleep(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

function currentSha(): string {
  const fromEnvironment = process.env.GITHUB_SHA
  if (fromEnvironment !== undefined && fromEnvironment.length > 0) return fromEnvironment
  const result = spawn('git', ['rev-parse', 'HEAD'], false)
  if (result.status !== 0) throw new Error('cannot resolve the current commit')
  return result.stdout.trim()
}

function tagTargetSha(repository: string, tag: string): string | undefined {
  const ref = spawn(
    'gh',
    ['api', `repos/${repository}/git/ref/tags/${tag}`, '--jq', '.object.type + " " + .object.sha'],
    false
  )
  if (ref.status !== 0) return undefined
  const [type, sha] = ref.stdout.trim().split(' ')
  if (type === 'commit' && sha !== undefined) return sha
  if (type === 'tag' && sha !== undefined) {
    // Annotated tag: resolve the tag object to its commit.
    const object = gh(['api', `repos/${repository}/git/tags/${sha}`, '--jq', '.object.sha']).trim()
    return object.length > 0 ? object : undefined
  }
  return undefined
}

function ensureTag(repository: string, tag: string, sha: string): void {
  const existing = tagTargetSha(repository, tag)
  if (existing !== undefined) {
    if (existing !== sha) throw new Error(`tag ${tag} already points at ${existing}, not ${sha}`)
    console.log(`  tag ${tag} already exists at ${sha}`)
    return
  }
  gh(['api', '--method', 'POST', `repos/${repository}/git/refs`, '-f', `ref=refs/tags/${tag}`, '-f', `sha=${sha}`])
  console.log(`  created tag ${tag}`)
}

interface RunInfo {
  databaseId: number
  headSha: string
  createdAt: string
}

function waitForRun(repository: string, workflow: string, sha: string, startedAt: number): number {
  const deadline = Date.now() + RUN_POLL_TIMEOUT
  while (Date.now() <= deadline) {
    const output = gh([
      'run',
      'list',
      '--repo',
      repository,
      '--workflow',
      workflow,
      '--event',
      'workflow_dispatch',
      '--limit',
      '30',
      '--json',
      'databaseId,headSha,createdAt'
    ])
    const runs = JSON.parse(output) as RunInfo[]
    const match = runs
      .filter(run => run.headSha === sha && Date.parse(run.createdAt) >= startedAt - 5000)
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))[0]
    if (match !== undefined) return match.databaseId
    sleep(RUN_POLL_INTERVAL)
  }
  throw new Error(`no ${workflow} run appeared for ${sha}; check the Actions tab`)
}

function verifyPublished(name: string, version: string): void {
  // npm can acknowledge the publish before the version document is visible. Use
  // the same multi-minute window as the package publish step: a short wait here
  // would fail the train after the package workflow already succeeded.
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (isPublished(name, version)) {
      console.log(`✓ ${name}@${version} is on npm`)
      return
    }
    sleep(RUN_POLL_INTERVAL)
  }
  throw new Error(`${name}@${version} is still missing from npm after the release run`)
}

function release(repository: string, sha: string, pending: readonly ReleaseCandidate[]): void {
  if (pending.length === 0) {
    console.log('nothing to release: every package version is already on npm')
    return
  }
  for (const candidate of pending) {
    console.log(`▸ ${candidate.name}@${candidate.version} (${candidate.workflow}, tag ${candidate.tag})`)
    ensureTag(repository, candidate.tag, sha)
    const startedAt = Date.now()
    gh(['workflow', 'run', candidate.workflow, '--repo', repository, '--ref', candidate.tag, '-f', 'publish_npm=true'])
    const runId = waitForRun(repository, candidate.workflow, sha, startedAt)
    console.log(`  waiting for run ${runId}`)
    gh(['run', 'watch', String(runId), '--repo', repository, '--exit-status'], true)
    verifyPublished(candidate.name, candidate.version)
  }
}

function buildCandidates(versions: readonly PackageVersion[]): ReleaseCandidate[] {
  return RELEASE_UNITS.map(unit => {
    const entry = versions.find(candidate => candidate.name === unit.name)
    if (entry === undefined) throw new Error(`no package.json version found for ${unit.name}`)
    const tag = releaseTagName(entry.name, entry.version)
    return {
      name: entry.name,
      version: entry.version,
      tag,
      workflow: unit.workflow,
      onNpm: isPublished(entry.name, entry.version)
    }
  })
}

function usage(): never {
  throw new Error(
    'usage: release-train.ts run [--dry-run] [--repository <owner/repo>]\n' +
      '       release-train.ts plan [--repository <owner/repo>]'
  )
}

function describeCandidate(candidate: ReleaseCandidate): string {
  return candidate.onNpm ? 'unchanged (already on npm)' : 'new version'
}

function main(): void {
  const parsed = parseArgs({
    allowPositionals: true,
    options: {
      'dry-run': {type: 'boolean', default: false},
      repository: {type: 'string'}
    }
  })
  const command = parsed.positionals[0]
  if (command === undefined) usage()
  const repository = parsed.values.repository ?? process.env.GITHUB_REPOSITORY
  if (repository === undefined) usage()
  const candidates = buildCandidates(workspaceVersions(process.cwd()))
  for (const candidate of candidates) {
    const state = describeCandidate(candidate)
    console.log(`${candidate.onNpm ? '✓' : '▸'} ${candidate.name}@${candidate.version} (${state})`)
  }
  const pending = pendingReleases(candidates)
  if (command === 'plan' || parsed.values['dry-run']) return
  if (command !== 'run') usage()
  release(repository, currentSha(), pending)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    main()
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
