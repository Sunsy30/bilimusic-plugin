import {execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {readPluginArchive} from '@bilimusic/plugin-tools/core'
import {createBuilder} from 'vite'
import {afterEach, describe, expect, it} from 'vitest'
import type {CliArguments} from './args.js'
import {generateProject} from './generate.js'
import {resolveOptions} from './options.js'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const typescriptBin = join(packageRoot, 'node_modules/typescript/bin/tsc')
const svelteCheckBin = join(packageRoot, 'node_modules/svelte-check/bin/svelte-check')
const vitestBin = join(packageRoot, 'node_modules/vitest/vitest.mjs')

interface PluginEntry {
  name: string
  dir: string
}

const roots: string[] = []

function argumentsFor(target: string, overrides: Partial<CliArguments> = {}): CliArguments {
  return {
    target,
    template: 'monorepo',
    name: undefined,
    id: undefined,
    platforms: undefined,
    packageManager: 'pnpm',
    minimal: false,
    svelteAi: undefined,
    install: false,
    git: false,
    force: false,
    yes: true,
    help: false,
    version: false,
    ...overrides
  }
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

async function generate(directory: string, overrides: Partial<CliArguments> = {}): Promise<readonly string[]> {
  const options = await resolveOptions(argumentsFor(directory, overrides), fakePrompt())
  return generateProject(options)
}

async function listPluginsFrom(directory: string): Promise<PluginEntry[]> {
  const module = (await import(pathToFileURL(join(directory, 'scripts/plugins.mjs')).href)) as {
    listPlugins(root?: string): PluginEntry[]
  }
  return module.listPlugins(directory)
}

async function makeRunnerWorkspace(): Promise<{directory: string; witness: string}> {
  const directory = await mkdtemp(join(packageRoot, '.tmp-mono-runner-'))
  roots.push(directory)
  await generate(directory)
  await rm(join(directory, 'packages/example'), {recursive: true, force: true})
  await rm(join(directory, 'packages/shared'), {recursive: true, force: true})
  const witness = join(directory, 'witness')
  await mkdir(witness, {recursive: true})
  for (const role of ['one', 'two']) {
    const plugin = join(directory, 'packages', role)
    await mkdir(plugin, {recursive: true})
    await writeFile(join(plugin, 'bmplugin.config.ts'), 'export default {}\n', 'utf8')
    await writeFile(
      join(plugin, 'package.json'),
      JSON.stringify({
        name: `probe-${role}`,
        version: '0.1.0',
        private: true,
        type: 'module',
        scripts: {probe: `node probe.mjs ${role}`, serial: `node serial.mjs ${role}`}
      }),
      'utf8'
    )
    await writeFile(
      join(plugin, 'probe.mjs'),
      `import {existsSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

const role = process.argv[2] ?? ''
const other = role === 'one' ? 'two' : 'one'
const directory = process.env.PROBE_DIR ?? process.cwd()
writeFileSync(join(directory, role + '.started'), '')
// Yield the CPU while the other plugin starts; a busy loop starves the
// Vite builds running in parallel test files.
const deadline = Date.now() + 4000
const sleeper = new Int32Array(new SharedArrayBuffer(4))
while (!existsSync(join(directory, other + '.started'))) {
  if (Date.now() > deadline) {
    console.error(role + ' timed out waiting for ' + other)
    process.exit(1)
  }
  Atomics.wait(sleeper, 0, 0, 30)
}
writeFileSync(join(directory, 'done'), 'ok')
`,
      'utf8'
    )
    await writeFile(
      join(plugin, 'serial.mjs'),
      `import {writeFileSync} from 'node:fs'
import {join} from 'node:path'

writeFileSync(join(process.env.PROBE_DIR ?? process.cwd(), (process.argv[2] ?? '') + '.ran'), '')
`,
      'utf8'
    )
  }
  return {directory, witness}
}

async function makeWorkspace(files: Record<string, string>): Promise<string> {
  const directory = await mkdtemp(join(packageRoot, '.tmp-mono-errors-'))
  roots.push(directory)
  for (const [name, contents] of Object.entries(files)) {
    await mkdir(join(directory, name, '..'), {recursive: true})
    await writeFile(join(directory, name), contents, 'utf8')
  }
  return directory
}

function typecheckFailure(directory: string): string {
  try {
    execFileSync(process.execPath, [typescriptBin, '-b'], {cwd: directory, stdio: 'pipe'})
  } catch (error) {
    const output = error as {stdout?: Buffer | string; stderr?: Buffer | string}
    return `${String(output.stdout ?? '')}${String(output.stderr ?? '')}`
  }
  throw new Error('expected typecheck to fail')
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})))
})

describe('monorepo template', () => {
  it('writes the workspace root, the example plugin and a shared package', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-mono-'))
    roots.push(directory)
    const files = await generate(directory)

    expect(files).toEqual(
      expect.arrayContaining([
        'package.json',
        'pnpm-workspace.yaml',
        'tsconfig.base.json',
        'vitest.config.mts',
        'scripts/plugins.mjs',
        'README.md',
        'packages/example/package.json',
        'packages/example/tsconfig.json',
        'packages/example/tsconfig.backend.json',
        'packages/example/tsconfig.views.json',
        'packages/example/tsconfig.node.json',
        'packages/example/bmplugin.config.ts',
        'packages/example/src/views/home/main.ts',
        'packages/example/src/views/home/main.svelte',
        'packages/example/svelte.config.js',
        'packages/example/tests/manifest.test.ts',
        'packages/shared/utils/package.json',
        'packages/shared/utils/src/index.ts',
        'packages/shared/utils/tsconfig.json'
      ])
    )
    expect(files).not.toContain('packages/shared/utils/bmplugin.config.ts')

    const root = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')) as {
      private?: boolean
      packageManager?: string
      engines?: {node?: string}
      scripts?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    expect(root.private).toBe(true)
    expect(root.packageManager).toBe('pnpm@12.26.0')
    expect(root.engines).toEqual({node: '>=22.18'})
    expect(root.scripts).toMatchObject({
      dev: 'node scripts/plugins.mjs dev --parallel',
      build: 'node scripts/plugins.mjs build',
      typecheck: 'node scripts/plugins.mjs typecheck',
      test: 'vitest run'
    })
    expect(root.devDependencies).toMatchObject({
      '@bilimusic/plugin-tools': 'catalog:',
      '@bilimusic/vite-bmplugin': 'catalog:',
      '@sveltejs/vite-plugin-svelte': 'catalog:',
      '@types/node': 'catalog:',
      svelte: 'catalog:',
      'svelte-check': 'catalog:',
      typescript: 'catalog:',
      vite: 'catalog:',
      vitest: 'catalog:'
    })

    for (const file of ['packages/example/package.json', 'packages/shared/utils/package.json']) {
      const manifest = JSON.parse(await readFile(join(directory, file), 'utf8')) as Record<string, unknown>
      expect(manifest.packageManager).toBeUndefined()
      expect(manifest.engines).toBeUndefined()
      expect(manifest.devDependencies).toBeUndefined()
    }
    const example = JSON.parse(await readFile(join(directory, 'packages/example/package.json'), 'utf8')) as {
      scripts?: Record<string, string>
      dependencies?: Record<string, string>
    }
    expect(example.scripts).toMatchObject({
      build: 'vite build --mode production',
      typecheck: 'svelte-check --tsconfig ./tsconfig.views.json && tsc -b tsconfig.backend.json tsconfig.node.json'
    })
    expect(example.scripts?.test).toBeUndefined()
    expect(example.scripts?.['plugin:test']).toBeUndefined()
    expect(example.dependencies).toMatchObject({
      '@bilimusic/plugin-sdk': 'catalog:',
      svelte: 'catalog:'
    })
    const solution = JSON.parse(await readFile(join(directory, 'packages/example/tsconfig.json'), 'utf8')) as {
      files?: string[]
      references?: {path: string}[]
    }
    expect(solution.files).toEqual([])
    expect(solution.references?.map(reference => reference.path)).toEqual([
      './tsconfig.backend.json',
      './tsconfig.views.json',
      './tsconfig.node.json'
    ])
    const sharedConfig = JSON.parse(await readFile(join(directory, 'packages/shared/utils/tsconfig.json'), 'utf8')) as {
      compilerOptions?: {lib?: string[]; types?: string[]}
    }
    expect(sharedConfig.compilerOptions).toMatchObject({lib: ['ES2023'], types: []})
    expect(await readFile(join(directory, 'vitest.config.mts'), 'utf8')).toContain('listPlugins()')
  })

  it('writes the Svelte AI files at the workspace root and honors --no-svelte-ai', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-mono-ai-'))
    roots.push(directory)
    const files = await generate(directory)
    expect(files).toEqual(
      expect.arrayContaining(['.mcp.json', 'AGENTS.md', '.claude/CLAUDE.md', '.claude/agents/svelte-file-editor.md'])
    )

    const withoutAi = await mkdtemp(join(packageRoot, '.tmp-mono-no-ai-'))
    roots.push(withoutAi)
    const plain = await generate(withoutAi, {svelteAi: false})
    expect(plain).not.toContain('.mcp.json')
    expect(plain).not.toContain('AGENTS.md')
  })

  it('discovers only packages that contain bmplugin.config.ts', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-mono-'))
    roots.push(directory)
    await generate(directory)

    const plugins = await listPluginsFrom(directory)
    expect(plugins).toHaveLength(1)
    expect(plugins[0]?.dir).toBe('packages/example')
    expect(plugins[0]?.name.endsWith('-example')).toBe(true)
    expect(plugins.some(plugin => plugin.dir.includes('shared'))).toBe(false)
  })

  it('lists plugins through the CLI', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-mono-'))
    roots.push(directory)
    await generate(directory)

    const output = execFileSync(process.execPath, [join(directory, 'scripts/plugins.mjs'), 'list'], {
      cwd: directory,
      encoding: 'utf8'
    })
    const plugins = JSON.parse(output) as PluginEntry[]
    expect(plugins).toHaveLength(1)
    expect(plugins[0]?.dir).toBe('packages/example')
    expect(plugins[0]?.name.endsWith('-example')).toBe(true)
  })

  it('rejects plugin directories with broken package metadata', async () => {
    const base = {
      'packages/good/bmplugin.config.ts': 'export default {}\n',
      'packages/good/package.json': '{"name": "acme.good"}'
    }
    const list = await loadListPlugins(await makeGeneratedScriptHome())

    const missing = await makeWorkspace({...base, 'packages/broken/bmplugin.config.ts': 'export default {}\n'})
    expect(() => list(missing)).toThrow(/no package.json/u)

    const malformed = await makeWorkspace({
      ...base,
      'packages/broken/bmplugin.config.ts': 'export default {}\n',
      'packages/broken/package.json': '{'
    })
    expect(() => list(malformed)).toThrow(/Cannot parse/u)

    const unnamed = await makeWorkspace({
      ...base,
      'packages/broken/bmplugin.config.ts': 'export default {}\n',
      'packages/broken/package.json': '{}'
    })
    expect(() => list(unnamed)).toThrow(/missing a name/u)

    const duplicate = await makeWorkspace({
      ...base,
      'packages/copy/bmplugin.config.ts': 'export default {}\n',
      'packages/copy/package.json': '{"name": "acme.good"}'
    })
    expect(() => list(duplicate)).toThrow(/Duplicate plugin package name/u)
  })

  it('runs plugin scripts in parallel when asked', async () => {
    const {directory, witness} = await makeRunnerWorkspace()

    execFileSync(process.execPath, [join(directory, 'scripts/plugins.mjs'), 'probe', '--parallel'], {
      cwd: directory,
      env: {...process.env, PROBE_DIR: witness},
      stdio: 'pipe',
      timeout: 60_000
    })

    expect(existsSync(join(witness, 'one.started'))).toBe(true)
    expect(existsSync(join(witness, 'two.started'))).toBe(true)
    expect(existsSync(join(witness, 'done'))).toBe(true)
  }, 90_000)

  it('runs every plugin serially by default', async () => {
    const {directory, witness} = await makeRunnerWorkspace()

    execFileSync(process.execPath, [join(directory, 'scripts/plugins.mjs'), 'serial'], {
      cwd: directory,
      env: {...process.env, PROBE_DIR: witness},
      stdio: 'pipe',
      timeout: 60_000
    })

    expect(existsSync(join(witness, 'one.ran'))).toBe(true)
    expect(existsSync(join(witness, 'two.ran'))).toBe(true)
  }, 90_000)

  it('type-checks and builds the example plugin', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-mono-'))
    roots.push(directory)
    await generate(directory)

    const example = join(directory, 'packages/example')
    execFileSync(process.execPath, [svelteCheckBin, '--tsconfig', './tsconfig.views.json'], {
      cwd: example,
      stdio: 'pipe'
    })
    execFileSync(process.execPath, [typescriptBin, '-b'], {cwd: example, stdio: 'pipe'})

    const builder = await createBuilder({
      root: example,
      configFile: join(example, 'vite.config.ts'),
      logLevel: 'silent'
    })
    await builder.buildApp()
    const archiveDirectory = join(example, 'dist/plugin/production')
    const archives = (await readdir(archiveDirectory)).filter(file => file.endsWith('.bmplugin'))
    expect(archives).toHaveLength(1)
    const bytes = new Uint8Array(await readFile(join(archiveDirectory, archives[0] ?? '')))
    const archive = readPluginArchive(bytes)
    expect(archive.manifest.format).toBe('bmplugin/1')
    expect(archive.files.has('views/home/index.html')).toBe(true)
  }, 180_000)

  it('keeps DOM out of the example backend and the shared package', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-mono-dom-'))
    roots.push(directory)
    await generate(directory)

    const example = join(directory, 'packages/example')
    await appendFile(join(example, 'src/activation.ts'), "\ndocument.title = 'not allowed'\n")
    expect(typecheckFailure(example)).toContain('TS2584')

    const shared = join(directory, 'packages/shared/utils')
    await writeFile(join(shared, 'src/dom.ts'), "document.title = 'not allowed'\n", 'utf8')
    expect(typecheckFailure(shared)).toContain('TS2584')
  }, 180_000)

  it('runs the plugin tests from the workspace vitest config', async () => {
    const directory = await mkdtemp(join(packageRoot, '.tmp-mono-'))
    roots.push(directory)
    await generate(directory)

    execFileSync(process.execPath, [vitestBin, 'run'], {cwd: directory, stdio: 'pipe'})
    expect(existsSync(join(directory, 'packages/example/dist/plugin/production'))).toBe(true)
  }, 180_000)
})

async function makeGeneratedScriptHome(): Promise<string> {
  const directory = await mkdtemp(join(packageRoot, '.tmp-mono-'))
  roots.push(directory)
  await generate(directory)
  return directory
}

async function loadListPlugins(home: string): Promise<(root?: string) => PluginEntry[]> {
  const module = (await import(pathToFileURL(join(home, 'scripts/plugins.mjs')).href)) as {
    listPlugins(root?: string): PluginEntry[]
  }
  return root => module.listPlugins(root)
}

describe('monorepo options', () => {
  it('requires pnpm', async () => {
    await expect(
      resolveOptions(argumentsFor('ignored-project', {packageManager: 'npm'}), fakePrompt())
    ).rejects.toThrow(/pnpm workspaces/u)
  })

  it('rejects --minimal', async () => {
    await expect(resolveOptions(argumentsFor('ignored-project', {minimal: true}), fakePrompt())).rejects.toThrow(
      /--minimal is not supported/u
    )
  })
})
