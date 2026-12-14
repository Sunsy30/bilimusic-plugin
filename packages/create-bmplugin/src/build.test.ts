import {execFileSync} from 'node:child_process'
import {appendFile, mkdtemp, readFile, readdir, rm} from 'node:fs/promises'
import {basename, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readPluginArchive} from '@bilimusic/plugin-tools/core'
import {createBuilder} from 'vite'
import {afterEach, describe, expect, it} from 'vitest'
import type {CliArguments} from './args.js'
import {generateProject} from './generate.js'
import {sanitizePackageName} from './names.js'
import {resolveOptions} from './options.js'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const vitestBin = join(packageRoot, 'node_modules/vitest/vitest.mjs')
const typescriptBin = join(packageRoot, 'node_modules/typescript/bin/tsc')
const svelteCheckBin = join(packageRoot, 'node_modules/svelte-check/bin/svelte-check')
const vueTscBin = join(packageRoot, 'node_modules/vue-tsc/bin/vue-tsc.js')

const roots: string[] = []

function argumentsFor(
  target: string,
  template: 'vanilla-ts' | 'react' | 'svelte' | 'vue' | 'standard-preact' = 'vanilla-ts'
): CliArguments {
  return {
    target,
    template,
    name: undefined,
    id: undefined,
    platforms: undefined,
    packageManager: undefined,
    minimal: false,
    svelteAi: undefined,
    install: false,
    git: false,
    force: false,
    yes: true,
    help: false,
    version: false
  }
}

function generate(
  directory: string,
  template?: 'vanilla-ts' | 'react' | 'svelte' | 'vue' | 'standard-preact'
): Promise<readonly string[]> {
  return resolveOptions(argumentsFor(directory, template), fakePrompt()).then(generateProject)
}

function typecheck(directory: string): string {
  return execFileSync(process.execPath, [typescriptBin, '-b'], {
    cwd: directory,
    stdio: 'pipe',
    encoding: 'utf8'
  })
}

function typecheckFramework(directory: string, template: 'svelte' | 'vue'): string {
  if (template === 'svelte') {
    execFileSync(process.execPath, [svelteCheckBin, '--tsconfig', './tsconfig.views.json'], {
      cwd: directory,
      stdio: 'pipe',
      encoding: 'utf8'
    })
  } else {
    execFileSync(process.execPath, [vueTscBin, '--noEmit', '-p', 'tsconfig.views.json'], {
      cwd: directory,
      stdio: 'pipe',
      encoding: 'utf8'
    })
  }
  return execFileSync(process.execPath, [typescriptBin, '-b', 'tsconfig.backend.json', 'tsconfig.node.json'], {
    cwd: directory,
    stdio: 'pipe',
    encoding: 'utf8'
  })
}

function typecheckFailure(directory: string): string {
  try {
    typecheck(directory)
  } catch (error) {
    const output = error as {stdout?: string; stderr?: string}
    return `${output.stdout ?? ''}${output.stderr ?? ''}`
  }
  throw new Error('expected typecheck to fail')
}

function fakePrompt() {
  return {
    interactive: false,
    text: (_message: string, fallback: string) => Promise.resolve(fallback),
    select: (_message: string, _choices: readonly {value: string; label: string}[], fallback: string) =>
      Promise.resolve(fallback),
    confirm: (_message: string, fallback: boolean) => Promise.resolve(fallback),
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
    expect(built.manifest.contributes?.commands?.map(command => command.id)).toEqual(['example'])
    expect(built.manifest.contributes?.themes?.map(theme => theme.id)).toEqual(['example'])
    expect(built.manifest.contributes?.iconThemes?.map(theme => theme.id)).toEqual(['example'])
    expect(built.manifest.contributes?.activationEvents).toEqual(['player.trackChanged'])
    expect(built.manifest.contributes?.configuration?.fields).toHaveLength(1)
  }, 120_000)

  it('builds the default standard-preact template into a validated archive', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-build-standard-'))
    roots.push(directory)
    await generate(directory, 'standard-preact')

    const builder = await createBuilder({
      root: directory,
      configFile: join(directory, 'vite.config.ts'),
      logLevel: 'silent'
    })
    await builder.buildApp()

    const built = await archive(directory)
    expect(built.manifest.contributes?.views?.[0]).toMatchObject({
      id: 'home',
      renderer: 'standard',
      uiEntry: 'code/home/ui.js',
      title: 'Example view'
    })
    expect(built.manifest.contributes?.commands?.map(command => command.id)).toEqual(['example'])
    expect(built.manifest.contributes?.themes?.map(theme => theme.id)).toEqual(['example'])
    expect(built.manifest.contributes?.iconThemes?.map(theme => theme.id)).toEqual(['example'])
    expect(built.manifest.contributes?.activationEvents).toEqual(['player.trackChanged'])
    expect(built.manifest.contributes?.configuration?.fields).toHaveLength(1)
    expect(built.files.has('code/main.js')).toBe(true)
    expect(built.files.has('code/home/ui.js')).toBe(true)
    expect(built.files.has('code/ui.js')).toBe(false)
  }, 120_000)

  // vue-tsc and svelte-check are not installed in this workspace, so only the
  // templates whose dependencies resolve here can be type-checked for real.
  it('type-checks the generated vanilla-ts project', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-typecheck-'))
    roots.push(directory)
    await generate(directory)

    expect(typecheck(directory).trim()).toBe('')
  }, 120_000)

  it('type-checks the generated standard-preact project', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-typecheck-standard-'))
    roots.push(directory)
    await generate(directory, 'standard-preact')

    expect(typecheck(directory).trim()).toBe('')
  }, 120_000)

  it('type-checks the generated React project', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-typecheck-react-'))
    roots.push(directory)
    await generate(directory, 'react')

    expect(typecheck(directory).trim()).toBe('')
  }, 120_000)

  it('type-checks the generated Svelte project', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-typecheck-svelte-'))
    roots.push(directory)
    await generate(directory, 'svelte')

    expect(() => typecheckFramework(directory, 'svelte')).not.toThrow()
  }, 180_000)

  it('type-checks the generated Vue project', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-typecheck-vue-'))
    roots.push(directory)
    await generate(directory, 'vue')

    expect(() => typecheckFramework(directory, 'vue')).not.toThrow()
  }, 180_000)

  it('rejects DOM globals in every template backend', async () => {
    for (const template of ['vanilla-ts', 'react', 'svelte', 'vue'] as const) {
      const directory = await mkdtemp(join(packageRoot, `.tmp-typecheck-dom-${template}-`))
      roots.push(directory)
      await generate(directory, template)
      await appendFile(join(directory, 'src/activation.ts'), "\ndocument.title = 'not allowed'\n")

      expect(typecheckFailure(directory)).toContain('TS2584')
    }
  }, 180_000)

  it('rejects Node globals in the generated backend', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-typecheck-node-'))
    roots.push(directory)
    await generate(directory)
    await appendFile(join(directory, 'src/main.ts'), '\nprocess.exit(0)\n')

    expect(typecheckFailure(directory)).toContain('TS2591')
  }, 120_000)

  it('keeps platform globals out of the backend until runtime types land', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-typecheck-url-'))
    roots.push(directory)
    await generate(directory)
    await appendFile(join(directory, 'src/main.ts'), "\nnew URL('https://example.com')\n")

    expect(typecheckFailure(directory)).toContain('TS2304')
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
