import {execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises'
import {basename, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readPluginArchive} from '@bilimusic/plugin-tools/core'
import {createBuilder} from 'vite'
import {afterEach, beforeAll, describe, expect, it} from 'vitest'
import type {CliArguments} from './args.js'
import {generateProject} from './generate.js'
import {sanitizePackageName} from './names.js'
import {resolveOptions} from './options.js'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const adapterDirectory = join(repoRoot, 'packages/vite-bmplugin')
const adapterTsc = join(adapterDirectory, 'node_modules/typescript/bin/tsc')
const rootTsc = join(repoRoot, 'node_modules/typescript/bin/tsc')
const vitestBin = join(packageRoot, 'node_modules/vitest/vitest.mjs')
const typescriptBin = join(packageRoot, 'node_modules/typescript/bin/tsc')

const roots: string[] = []

function argumentsFor(target: string, template: 'vanilla-ts' | 'react' = 'vanilla-ts'): CliArguments {
  return {
    target,
    template,
    name: undefined,
    id: undefined,
    platforms: undefined,
    packageManager: undefined,
    minimal: false,
    install: false,
    git: false,
    force: false,
    yes: true,
    help: false,
    version: false
  }
}

function generate(directory: string, template?: 'vanilla-ts' | 'react'): Promise<readonly string[]> {
  return resolveOptions(argumentsFor(directory, template), fakePrompt()).then(generateProject)
}

function typecheck(directory: string): string {
  return execFileSync(process.execPath, [typescriptBin, '--noEmit', '-p', 'tsconfig.json'], {
    cwd: directory,
    stdio: 'pipe',
    encoding: 'utf8'
  })
}

function fakePrompt() {
  return {
    interactive: false,
    text: (_message: string, fallback: string) => Promise.resolve(fallback),
    select: (_message: string, _choices: readonly {value: string; label: string}[], fallback: string) =>
      Promise.resolve(fallback),
    confirm: () => Promise.resolve(false),
    close: () => {}
  }
}

async function archive(directory: string) {
  const archiveDirectory = join(directory, 'dist/plugin/production')
  const archives = (await readdir(archiveDirectory)).filter(file => file.endsWith('.bmplugin'))
  expect(archives).toHaveLength(1)
  const bytes = new Uint8Array(await readFile(join(archiveDirectory, archives[0] ?? '')))
  return readPluginArchive(bytes)
}

beforeAll(() => {
  // Generated projects import the adapter by package name, so its dist must be current.
  const tsc = existsSync(adapterTsc) ? adapterTsc : rootTsc
  execFileSync(process.execPath, [tsc, '-p', join(adapterDirectory, 'tsconfig.build.json')], {stdio: 'pipe'})
}, 120_000)

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})))
})

describe('generated project', () => {
  it('builds the default template into a validated archive', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-build-'))
    roots.push(directory)
    await generate(directory)

    const builder = await createBuilder({
      root: directory,
      configFile: join(directory, 'vite.config.ts'),
      logLevel: 'silent'
    })
    await builder.buildApp()

    const built = await archive(directory)
    expect(built.manifest.id).toBe('author.' + sanitizePackageName(basename(directory)))
    expect(built.manifest.entry).toBe('code/main.js')
    expect(built.manifest.contributes?.views?.map(view => view.id)).toEqual(['home'])
    expect(built.manifest.contributes?.commands?.map(command => command.id)).toEqual(['hello'])
    expect(built.manifest.contributes?.themes?.map(theme => theme.id)).toEqual(['example'])
    expect(built.manifest.contributes?.iconThemes?.map(theme => theme.id)).toEqual(['example'])
    expect(built.manifest.contributes?.activationEvents).toEqual(['player.trackChanged'])
    expect(built.manifest.contributes?.configuration?.fields).toHaveLength(1)
  }, 120_000)

  // vue-tsc and svelte-check are not installed in this workspace, so only the
  // templates whose dependencies resolve here can be type-checked for real.
  it('type-checks the generated vanilla-ts project', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-typecheck-'))
    roots.push(directory)
    await generate(directory)

    expect(typecheck(directory).trim()).toBe('')
  }, 120_000)

  it('type-checks the generated React project', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-typecheck-react-'))
    roots.push(directory)
    await generate(directory, 'react')

    expect(typecheck(directory).trim()).toBe('')
  }, 120_000)

  it('runs the generated Vitest suite', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-test-'))
    roots.push(directory)
    await generate(directory)

    execFileSync(process.execPath, [vitestBin, 'run'], {cwd: directory, stdio: 'pipe'})

    const archives = (await readdir(join(directory, 'dist/plugin/production'))).filter(file =>
      file.endsWith('.bmplugin')
    )
    expect(archives).toHaveLength(1)
  }, 180_000)
})
