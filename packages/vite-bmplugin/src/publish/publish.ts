import {execFile} from 'node:child_process'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import type {PluginManifest} from '@bilimusic/plugin-sdk'
import type {CommandRunner, PublishDependencies, PublishOptions, PublishResult} from '@bilimusic/plugin-tools/core'
import {publishArtifact, validateMarketplaceAssets} from '@bilimusic/plugin-tools/core'
import type {BmpluginConfig, PublishConfig} from '../config.js'
import {loadBmpluginConfig} from '../config-file.js'
import {fail} from '../errors.js'
import {readPackageJson} from '../package-json.js'
import {expectRecord, expectString, expectVersion, isRecord} from '../validation.js'
import type {ResolvedArchive} from './archive.js'
import {readArchive} from './archive.js'
import type {ResolvedMarketplaceMetadata} from './metadata.js'
import {resolveMarketplaceMetadata} from './metadata.js'

const repoPattern = /^[\w.-]+\/[\w.-]+$/u
const originPattern = /^(?:https:\/\/github\.com\/|git@github\.com:)([^\s]+?)(?:\.git)?$/u

export interface PublishProjectOptions {
  projectDir: string
  archive?: string
  dryRun?: boolean
  registryDir?: string
  releaseUrl?: string
  repo?: string
  releaseRepo?: string
  tag?: string
  dependencies?: PublishDependencies
}

export interface PublishedProject {
  result: PublishResult
  metadata: ResolvedMarketplaceMetadata
  archive: ResolvedArchive
}

function run(file: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, {cwd, maxBuffer: 1024 * 1024}, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message))
      else resolve(stdout)
    })
  })
}

function createGhRunner(ghPath = 'gh'): CommandRunner {
  return (args, options = {}) =>
    new Promise((resolve, reject) => {
      // eslint-disable-next-line sonarjs/no-os-command-from-path -- gh is resolved from PATH unless publish.ghPath is configured.
      const child = execFile(ghPath, args, {maxBuffer: 4 * 1024 * 1024}, (error, stdout, stderr) => {
        if (error) {
          const failure = Object.assign(new Error(`GitHub CLI failed: ${stderr.trim() || error.code}`), {
            missing: /HTTP 404\b/u.test(stderr)
          })
          reject(failure)
        } else {
          resolve(stdout.trim())
        }
      })
      child.stdin?.on('error', () => {})
      child.stdin?.end(options.stdin)
    })
}

async function gitOutput(projectDir: string, args: string[]): Promise<string | undefined> {
  try {
    return (await run('git', args, projectDir)).trim()
  } catch {
    return undefined
  }
}

async function originRepo(projectDir: string): Promise<string | undefined> {
  const origin = await gitOutput(projectDir, ['remote', 'get-url', 'origin'])
  const match = origin === undefined ? null : originPattern.exec(origin)
  const repo = match?.[1]
  return repo !== undefined && repoPattern.test(repo) ? repo : undefined
}

function packageAuthor(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const name = /^\s*([^<(]+)/u.exec(value)?.[1]?.trim()
    return name === undefined || name.length === 0 ? undefined : name
  }
  if (isRecord(value) && typeof value.name === 'string') {
    const name = value.name.trim()
    return name.length === 0 ? undefined : name
  }
  return undefined
}

async function resolveAuthorName(projectDir: string, packageJson: Record<string, unknown>, authorId: string) {
  const configured = packageAuthor(packageJson.author)
  const fromGit = configured === undefined ? await gitOutput(projectDir, ['config', 'user.name']) : undefined
  return expectString(configured ?? fromGit ?? authorId, 'marketplace author name', 120)
}

function assertRepo(value: string, label: string): string {
  if (!repoPattern.test(value)) fail(`${label} must use owner/name form`)
  return value
}

function releaseUrlFor(releaseRepo: string, tag: string, manifest: PluginManifest): string {
  return `https://github.com/${releaseRepo}/releases/download/${encodeURIComponent(tag)}/${manifest.id}-${manifest.version}.bmplugin`
}

interface ResolvedPublishSettings {
  repo?: string
  releaseUrl?: string
  dryRun: boolean
  registryDir?: string
  ghPath?: string
}

async function resolvePublishSettings(
  publish: PublishConfig | undefined,
  projectDir: string,
  manifest: PluginManifest,
  options: PublishProjectOptions
): Promise<ResolvedPublishSettings> {
  const repoValue = options.repo ?? publish?.registryRepo
  const repo = repoValue === undefined ? undefined : assertRepo(repoValue, 'publish.registryRepo')
  const dryRun = options.dryRun ?? publish?.dryRun ?? false
  const registryDir = options.registryDir
  if (registryDir !== undefined && !dryRun) fail('--registry-dir is only used with --dry-run')
  const releaseUrl = options.releaseUrl
  if (releaseUrl !== undefined)
    return {repo, releaseUrl, dryRun, ...(registryDir === undefined ? {} : {registryDir}), ghPath: publish?.ghPath}
  const releaseRepoValue = options.releaseRepo ?? publish?.releaseRepo ?? (await originRepo(projectDir))
  if (releaseRepoValue === undefined)
    fail('Cannot determine publish.releaseRepo: pass --release-repo or configure a GitHub origin')
  const releaseRepo = assertRepo(releaseRepoValue, 'publish.releaseRepo')
  const tag = options.tag ?? publish?.tag ?? `plugin-${manifest.id}-v${manifest.version}`
  return {
    repo,
    releaseUrl: releaseUrlFor(releaseRepo, tag, manifest),
    dryRun,
    ...(registryDir === undefined ? {} : {registryDir}),
    ghPath: publish?.ghPath
  }
}

function assertArchiveIdentity(archive: ResolvedArchive, config: BmpluginConfig, packageJson: unknown): void {
  const version = expectVersion(expectRecord(packageJson, 'package.json').version, 'package.json.version')
  if (archive.manifest.version !== version)
    fail(
      `Archive version ${archive.manifest.version} does not match package.json version ${version}; run vite build again`
    )
  if (config.manifest.id !== undefined && archive.manifest.id !== config.manifest.id)
    fail(`Archive id ${archive.manifest.id} does not match manifest.id ${config.manifest.id}; run vite build again`)
}

function submissionDraft(
  manifest: PluginManifest,
  metadata: ResolvedMarketplaceMetadata,
  changelog: readonly string[] | undefined
): Record<string, unknown> {
  return {
    id: manifest.id,
    author: manifest.id.split('.')[0],
    name: metadata.name,
    description: metadata.description,
    category: metadata.category,
    keywords: metadata.keywords,
    ...(changelog === undefined ? {} : {releases: [{version: manifest.version, changelog: [...changelog]}]})
  }
}

async function withSubmissionDirectory<T>(draft: Record<string, unknown>, action: (directory: string) => Promise<T>) {
  const directory = await mkdtemp(join(tmpdir(), 'vite-bmplugin-publish-'))
  try {
    await writeFile(join(directory, 'plugin.json'), `${JSON.stringify(draft, null, 2)}\n`, 'utf8')
    return await action(directory)
  } finally {
    await rm(directory, {recursive: true, force: true})
  }
}

/**
 * Publish an existing, already-built `.bmplugin`.
 *
 * The shared core owns archive validation, Release asset verification, registry
 * merging and the PR. This function only resolves author-facing configuration
 * and marketplace metadata, then hands the verified bytes to `publishArtifact`.
 */
export async function publishProject(options: PublishProjectOptions): Promise<PublishedProject> {
  const projectDir = resolve(options.projectDir)
  const config = await loadBmpluginConfig(projectDir)
  const packageJson = await readPackageJson(projectDir)
  const metadata = resolveMarketplaceMetadata(config.marketplace, packageJson)
  if (config.publish?.beforePublish !== undefined) await config.publish.beforePublish()
  const archive = await readArchive(projectDir, options.archive)
  assertArchiveIdentity(archive, config, packageJson)
  const marketplace = await validateMarketplaceAssets(projectDir, archive.manifest.id)
  const settings = await resolvePublishSettings(config.publish, projectDir, archive.manifest, options)
  const authorName = await resolveAuthorName(
    projectDir,
    expectRecord(packageJson, 'package.json'),
    archive.manifest.id.split('.')[0] as string
  )
  const draft = submissionDraft(archive.manifest, metadata, config.publish?.changelog)
  const dependencies = options.dependencies ?? {cli: createGhRunner(settings.ghPath)}
  const publishOptions: PublishOptions = {
    ...(settings.repo === undefined ? {} : {repo: settings.repo}),
    dryRun: settings.dryRun,
    ...(settings.registryDir === undefined ? {} : {registryDir: settings.registryDir}),
    ...(settings.releaseUrl === undefined ? {} : {releaseUrl: settings.releaseUrl}),
    repository: metadata.repository,
    supportUrl: metadata.supportUrl,
    authorName,
    marketplace
  }
  const result = await withSubmissionDirectory(draft, directory =>
    publishArtifact({
      directory,
      manifest: archive.manifest,
      bytes: archive.bytes,
      sha256: archive.sha256,
      options: publishOptions,
      dependencies
    })
  )
  return {result, metadata, archive}
}
