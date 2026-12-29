#!/usr/bin/env node
// Keeps the install commands in the root README in sync with the versions in
// the workspace. `sync` rewrites the generated blocks, `--check` fails when the
// file is stale. CI runs the check so a version bump cannot leave the README
// behind, and the release pipeline syncs it on main after each release.
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

// Same helpers npm-package.ts exports; release CLIs run directly through node's
// type stripping and cannot import each other's .ts files, so they stay local.
function releaseTagName(packageName: string, version: string): string {
  return `${packageName.replace(/^@/u, '').split('/').at(-1) ?? packageName}-v${version}`
}
function tarballName(packageName: string, version: string): string {
  return `${packageName.replace(/^@/u, '').replaceAll('/', '-')}-${version}.tgz`
}
function repositorySlug(manifest: {repository?: {url?: string}}): string | undefined {
  const url = manifest.repository?.url
  if (url === undefined) return undefined
  const prefix = url.startsWith('git+') ? 'git+https://github.com/' : 'https://github.com/'
  if (!url.startsWith(prefix) || !url.endsWith('.git')) return undefined
  const slug = url.slice(prefix.length, -'.git'.length)
  return slug.includes('/') ? slug : undefined
}

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..')
export const README_PATH = join(ROOT, 'README.md')

/** Generated regions; everything outside the markers is written by hand. */
export const NPM_BLOCK = {start: '<!-- install:npm:start -->', end: '<!-- install:npm:end -->'}
export const TARBALL_BLOCK = {start: '<!-- install:tarball:start -->', end: '<!-- install:tarball:end -->'}

/** Packages shown in the install examples, in display order. */
export const INSTALL_PACKAGES = [
  {name: '@sunsy30-repo/bmfts', dev: false},
  {name: '@sunsy30-repo/bmfts-minisearch', dev: false},
  {name: '@bilimusic/vite-bmplugin', dev: true},
  {name: 'create-bmplugin', dev: true},
  {name: '@bilimusic/plugin-testbed-client', dev: true}
] as const

export interface InstallExample {
  name: string
  version: string
  dev: boolean
}

function workspaceVersions(root: string): Map<string, string> {
  const versions = new Map<string, string>()
  const directory = join(root, 'packages')
  if (!existsSync(directory)) return versions
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    if (!entry.isDirectory()) continue
    const manifestPath = join(directory, entry.name, 'package.json')
    if (!existsSync(manifestPath)) continue
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {name?: string; version?: string}
    if (manifest.name !== undefined && manifest.version !== undefined) versions.set(manifest.name, manifest.version)
  }
  return versions
}

/** Reads the display versions for the packages named in the README. */
export function workspaceInstallExamples(root: string): InstallExample[] {
  const versions = workspaceVersions(root)
  return INSTALL_PACKAGES.map(({name, dev}) => {
    const version = versions.get(name)
    if (version === undefined) {
      throw new Error(`README install examples name ${name}, which is not a versioned package under packages/`)
    }
    return {name, version, dev}
  })
}

function fence(lines: readonly string[]): string {
  return '```sh\n' + lines.join('\n') + '\n```'
}

function registryLines(examples: readonly InstallExample[], manager: 'pnpm' | 'npm'): string[] {
  const scoped = (dev: boolean): string[] =>
    examples.filter(example => example.dev === dev).map(example => `${example.name}@^${example.version}`)
  const add = manager === 'pnpm' ? 'pnpm add' : 'npm install'
  const addDev = manager === 'pnpm' ? 'pnpm add -D' : 'npm install --save-dev'
  return [`${add} ${scoped(false).join(' ')}`, `${addDev} ${scoped(true).join(' ')}`]
}

function tarballLines(examples: readonly InstallExample[], manager: 'pnpm' | 'npm', repository: string): string[] {
  const add = manager === 'pnpm' ? 'pnpm add' : 'npm install'
  const addDev = manager === 'pnpm' ? 'pnpm add -D' : 'npm install --save-dev'
  return examples.map(example => {
    const tag = releaseTagName(example.name, example.version)
    const url = `https://github.com/${repository}/releases/download/${tag}/${tarballName(example.name, example.version)}`
    return `${example.dev ? addDev : add} ${url}`
  })
}

/** Renders both generated blocks from the versions and the repository slug. */
export function renderInstallExamples(
  examples: readonly InstallExample[],
  repository: string
): {npm: string; tarball: string} {
  return {
    npm: fence(['# pnpm', ...registryLines(examples, 'pnpm'), '', '# npm', ...registryLines(examples, 'npm')]),
    tarball: fence([
      '# pnpm',
      ...tarballLines(examples, 'pnpm', repository),
      '',
      '# npm',
      ...tarballLines(examples, 'npm', repository)
    ])
  }
}

function replaceBlock(text: string, block: {start: string; end: string}, body: string): string {
  const startIndex = text.indexOf(block.start)
  if (startIndex < 0) throw new Error(`README is missing the ${block.start} marker`)
  const bodyStart = startIndex + block.start.length
  const endIndex = text.indexOf(block.end, bodyStart)
  if (endIndex < 0) throw new Error(`README is missing the ${block.end} marker`)
  return text.slice(0, bodyStart) + '\n\n' + body + '\n\n' + text.slice(endIndex)
}

/** Writes the rendered commands between their markers, leaving other text alone. */
export function applyInstallExamples(readme: string, examples: {npm: string; tarball: string}): string {
  return replaceBlock(replaceBlock(readme, NPM_BLOCK, examples.npm), TARBALL_BLOCK, examples.tarball)
}

function usage(): never {
  console.error('Usage: node scripts/release/readme.ts [sync|check]')
  process.exit(2)
}

function main(): void {
  const [mode = 'sync', ...rest] = process.argv.slice(2)
  if (rest.length > 0 || (mode !== 'sync' && mode !== 'check' && mode !== '--check')) usage()
  const check = mode !== 'sync'
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {repository?: {url?: string}}
  const repository = repositorySlug(manifest)
  if (repository === undefined) throw new Error('package.json must set a GitHub repository.url')
  const readme = readFileSync(README_PATH, 'utf8')
  const rendered = applyInstallExamples(readme, renderInstallExamples(workspaceInstallExamples(ROOT), repository))
  if (rendered === readme) {
    console.log('✓ README install commands are up to date')
    return
  }
  if (check) {
    console.error('✗ README install commands are stale; run `pnpm release:readme`')
    process.exitCode = 1
    return
  }
  writeFileSync(README_PATH, rendered, 'utf8')
  console.log('✓ updated the README install commands')
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    main()
  } catch (error) {
    console.error(`✗ ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
