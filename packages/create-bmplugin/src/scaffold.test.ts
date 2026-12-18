import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename, join} from 'node:path'
import {afterEach, describe, expect, it, vi} from 'vitest'
import type {CliArguments} from './args.js'
import {assertTargetWritable, generateProject, manifestPreview} from './generate.js'
import {resolveOptions} from './options.js'
import type {ScaffoldPrompt} from './prompts.js'
import {TOOLCHAIN_PINS} from './pins.js'
import type {TemplateName} from './templates.js'

const roots: string[] = []

function fakePrompt(overrides: Partial<ScaffoldPrompt> = {}): ScaffoldPrompt {
  return {
    interactive: false,
    text: (_message, fallback) => Promise.resolve(fallback),
    select: (_message, _choices, fallback) => Promise.resolve(fallback),
    confirm: (_message, fallback) => Promise.resolve(fallback),
    close: () => {},
    ...overrides
  }
}

function argumentsFor(target: string, overrides: Partial<CliArguments> = {}): CliArguments {
  return {
    target,
    template: undefined,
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

async function scaffold(
  template: TemplateName,
  overrides: Partial<CliArguments> = {},
  tag = 'create-bmplugin-'
): Promise<{directory: string; files: readonly string[]; options: Awaited<ReturnType<typeof resolveOptions>>}> {
  const directory = await mkdtemp(join(tmpdir(), tag))
  roots.push(directory)
  const options = await resolveOptions(argumentsFor(directory, {template, ...overrides}), fakePrompt())
  const files = await generateProject(options)
  return {directory, files, options}
}

async function readJson(directory: string, file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(directory, file), 'utf8')) as Record<string, unknown>
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})))
})

describe('scaffold options', () => {
  it('derives defaults from the directory and template', async () => {
    const directory = 'Demo Plugin'
    const options = await resolveOptions(argumentsFor(directory, {template: 'react'}), fakePrompt())
    expect(options.name).toBe('demo-plugin')
    expect(options.id).toBe('author.demo-plugin')
    expect(options.platforms).toEqual(['windows', 'macos', 'linux'])
    expect(options.packageManager).toBe('pnpm')
    expect(options.packageManagerField).toBe(TOOLCHAIN_PINS.packageManager)
  })

  it('detects the package manager from the npm user agent', async () => {
    vi.stubEnv('npm_config_user_agent', 'pnpm/12.26.0 npm/? node/v24.0.0 win32 x64')
    try {
      const options = await resolveOptions(
        argumentsFor('detected-project', {template: 'react', packageManager: undefined}),
        fakePrompt()
      )
      expect(options.packageManager).toBe('pnpm')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('honors explicit identity, platforms and package manager', async () => {
    const options = await resolveOptions(
      argumentsFor('ignored-project', {
        template: 'vue',
        name: '@acme/tool',
        id: 'acme.tool',
        platforms: ['windows', 'android'],
        packageManager: 'pnpm'
      }),
      fakePrompt()
    )
    expect(options.name).toBe('@acme/tool')
    expect(options.id).toBe('acme.tool')
    expect(options.platforms).toEqual(['windows', 'android'])
  })

  it('rejects unknown templates, platforms and package managers', async () => {
    await expect(resolveOptions(argumentsFor('ignored-project', {template: 'ember'}), fakePrompt())).rejects.toThrow(
      /Unknown template/u
    )
    await expect(
      resolveOptions(
        argumentsFor('ignored-project', {template: 'react', platforms: ['windows', 'toaster']}),
        fakePrompt()
      )
    ).rejects.toThrow(/Unknown platform/u)
    await expect(
      resolveOptions(argumentsFor('ignored-project', {template: 'react', packageManager: 'cnpm'}), fakePrompt())
    ).rejects.toThrow(/Unknown package manager/u)
  })

  it('asks for the directory and template only when they are missing', async () => {
    const requested: string[] = []
    const prompt = fakePrompt({
      interactive: true,
      text: message => {
        requested.push(message)
        return Promise.resolve('from-prompt-dir')
      },
      select: (message, _choices, fallback) => {
        requested.push(message)
        return Promise.resolve(fallback)
      }
    })
    const options = await resolveOptions(
      argumentsFor('ignored-project', {target: undefined, template: undefined}),
      prompt
    )
    expect(requested).toEqual(['Project directory', 'Select a page type', 'Select a template'])
    expect(options.template).toBe('standard-preact')
    expect(basename(options.targetDir)).toBe('from-prompt-dir')
  })
})

describe('scaffold generation', () => {
  it('writes the full vanilla example set', async () => {
    const {directory, files} = await scaffold('vanilla-ts')
    expect(files).toEqual(
      expect.arrayContaining([
        'package.json',
        'tsconfig.json',
        'tsconfig.base.json',
        'tsconfig.backend.json',
        'tsconfig.views.json',
        'tsconfig.node.json',
        'vitest.config.ts',
        '.gitignore',
        'README.md',
        'vite.config.ts',
        'e2e.config.ts',
        'bmplugin.config.ts',
        'src/env.d.ts',
        'src/main.ts',
        'src/activation.ts',
        'src/configuration.ts',
        'src/commands/example.ts',
        'src/commands/lib/greeting.ts',
        'src/themes/example.ts',
        'src/icons/example.ts',
        'src/views/home/view.config.ts',
        'src/views/home/index.html',
        'src/views/home/main.ts',
        'tests/manifest.test.ts',
        'tests/example.test.ts',
        'assets/.gitkeep',
        'marketplace/icon.png',
        'marketplace/screenshots/.gitkeep'
      ])
    )
    expect(files).not.toContain('manifest.json')
    expect(files).not.toContain('plugin.json')
    expect(files.some(file => file.startsWith('dist/'))).toBe(false)

    const config = await readFile(join(directory, 'bmplugin.config.ts'), 'utf8')
    expect(config).toContain('id: "author.')
    expect(config).toContain("permissions: ['workspace.notify']")
    expect(config).toContain('marketplace')
    const main = await readFile(join(directory, 'src/main.ts'), 'utf8')
    expect(main).toContain("from 'virtual:bmplugin/commands'")
    const env = await readFile(join(directory, 'src/env.d.ts'), 'utf8')
    expect(env).toContain("import '@bilimusic/vite-bmplugin/client'")
  })

  it('writes a merged standard view module and no explicit view manifest entry', async () => {
    const standard = await scaffold('standard-preact')
    expect(standard.files).toEqual(
      expect.arrayContaining([
        'src/main.ts',
        'src/views/home/ui.tsx',
        'src/commands/example.ts',
        'src/themes/example.ts',
        'src/icons/example.ts',
        'src/activation.ts',
        'src/configuration.ts',
        'src/env.d.ts',
        'bmplugin.config.ts',
        'README.md'
      ])
    )
    const config = await readFile(join(standard.directory, 'bmplugin.config.ts'), 'utf8')
    expect(config).not.toContain('uiEntry')
    expect(config).not.toContain('"views"')
    const ui = await readFile(join(standard.directory, 'src/views/home/ui.tsx'), 'utf8')
    expect(ui).toContain('defineStandardView<ExampleViewState>')
    expect(ui).toContain("title: 'Example view'")
    expect(ui).not.toContain('components:')
    expect(ui).toContain('auto-discovers')
    expect(ui).toContain('QuickJS')
    const command = await readFile(join(standard.directory, 'src/commands/example.ts'), 'utf8')
    expect(command).toContain('Auto-discovery')
    expect(command).toContain("title: 'Example command'")
    expect(await readFile(join(standard.directory, 'src/themes/example.ts'), 'utf8')).toContain(
      "title: 'Example theme'"
    )
    expect(await readFile(join(standard.directory, 'src/icons/example.ts'), 'utf8')).toContain(
      "title: 'Example icon theme'"
    )
    const readme = await readFile(join(standard.directory, 'README.md'), 'utf8')
    expect(readme).toContain('src/views/<id>/ui.tsx')
    expect(readme).toContain('How discovery works')
    expect(readme).toContain('Merge priority')
    expect(readme).toContain('## Preview the demo')
    expect(readme).toContain('Standard pages are rendered by BiliMusic')
    expect(readme).toContain('## Preact version')
    expect(readme).toContain('exactly `"11.3.0"`')
    const pkg = await readJson(standard.directory, 'package.json')
    const dependencies = pkg.dependencies as Record<string, string>
    expect(dependencies.preact).toBe(TOOLCHAIN_PINS.preact)
    expect(readme).toContain(`dist/plugin/production/${standard.options.id}-${String(pkg.version)}.bmplugin`)
    expect(config).toContain(`id: "${standard.options.id}"`)
  })

  it('writes the README commands with the selected package manager', async () => {
    const {directory} = await scaffold('vanilla-ts', {packageManager: 'npm'})
    const readme = await readFile(join(directory, 'README.md'), 'utf8')
    expect(readme).toContain('npm run dev')
    expect(readme).toContain('npm run test')
    expect(readme).toContain('plugin:publish')
    expect(readme).toContain('repository')
    expect(readme).toContain('## Preview the demo')
    expect(readme).toContain('/src/views/home/')
    expect(readme).not.toContain('pnpm')
  })

  it('writes the framework view entry points', async () => {
    const react = await scaffold('react')
    expect(react.files).toContain('src/views/home/main.tsx')
    expect(react.files).toContain('src/views/home/App.tsx')
    expect(await readFile(join(react.directory, 'tsconfig.views.json'), 'utf8')).toContain('"jsx": "react-jsx"')

    const vue = await scaffold('vue')
    expect(vue.files).toContain('src/views/home/App.vue')
    expect(await readFile(join(vue.directory, 'package.json'), 'utf8')).toContain('vue-tsc')

    const svelte = await scaffold('svelte')
    expect(svelte.files).toContain('src/views/home/main.ts')
    expect(svelte.files).toContain('src/views/home/main.svelte')
    expect(svelte.files).toContain('svelte.config.js')
    const svelteEntry = await readFile(join(svelte.directory, 'src/views/home/main.ts'), 'utf8')
    expect(svelteEntry).toContain("import {mount} from 'svelte'")
    expect(svelteEntry).toContain("import Main from './main.svelte'")
    expect(svelteEntry).toContain('mount(Main, {target: container})')
    const svelteHtml = await readFile(join(svelte.directory, 'src/views/home/index.html'), 'utf8')
    expect(svelteHtml).toContain('src="./main.ts"')
    expect(svelte.files).toEqual(
      expect.arrayContaining([
        '.mcp.json',
        'AGENTS.md',
        '.claude/CLAUDE.md',
        '.claude/agents/svelte-file-editor.md',
        '.claude/skills/svelte-code-writer/SKILL.md',
        '.claude/skills/svelte-core-bestpractices/SKILL.md',
        '.claude/skills/svelte-core-bestpractices/references/each.md'
      ])
    )
    expect(await readFile(join(svelte.directory, 'package.json'), 'utf8')).toContain('svelte-check')
    expect(await readFile(join(svelte.directory, '.mcp.json'), 'utf8')).toContain('@sveltejs/mcp')
    expect(svelte.options.svelteAi).toBe(true)
    const readme = await readFile(join(svelte.directory, 'README.md'), 'utf8')
    expect(readme).toContain('Open the project in your AI harness')
    expect(readme).toContain('@sveltejs/mcp')
  })

  it('omits the Svelte AI tooling when it is disabled', async () => {
    const svelte = await scaffold('svelte', {svelteAi: false})
    expect(svelte.files).toContain('svelte.config.js')
    expect(svelte.files).not.toContain('.mcp.json')
    expect(svelte.files).not.toContain('AGENTS.md')
    expect(svelte.files.some(file => file.startsWith('.claude/'))).toBe(false)
    const readme = await readFile(join(svelte.directory, 'README.md'), 'utf8')
    expect(readme).not.toContain('Svelte AI tooling')
    expect(readme).not.toContain('@sveltejs/mcp')
  })

  it('defaults the Svelte AI prompt to yes and ignores the flag for other templates', async () => {
    const defaults: boolean[] = []
    const prompt = fakePrompt({
      interactive: true,
      confirm: (_message, fallback) => {
        defaults.push(fallback)
        return Promise.resolve(fallback)
      }
    })
    const svelte = await resolveOptions(argumentsFor('ai-project', {template: 'svelte'}), prompt)
    expect(svelte.svelteAi).toBe(true)
    expect(defaults).toEqual([true])

    const react = await resolveOptions(argumentsFor('react-project', {template: 'react', svelteAi: true}), fakePrompt())
    expect(react.svelteAi).toBe(false)
  })

  it('keeps the view-only template to a view and a minimal entry', async () => {
    const {directory, files} = await scaffold('view-only')
    expect(files).toContain('src/views/home/main.ts')
    expect(files).not.toContain('src/activation.ts')
    expect(files).not.toContain('src/configuration.ts')
    expect(files).not.toContain('src/commands/example.ts')
    expect(files).not.toContain('src/themes/example.ts')
    expect(files).not.toContain('src/icons/example.ts')
    expect(files).not.toContain('tests/example.test.ts')
    expect(await readFile(join(directory, 'src/main.ts'), 'utf8')).toBe('export function activate(): void {}\n')
    expect(await readFile(join(directory, 'bmplugin.config.ts'), 'utf8')).not.toContain('permissions:')
  })

  it('writes empty directories instead of examples with --minimal', async () => {
    const {directory, files} = await scaffold('react', {minimal: true})
    expect(files).toContain('src/views/home/App.tsx')
    expect(files).toContain('src/commands/.gitkeep')
    expect(files).toContain('src/themes/.gitkeep')
    expect(files).toContain('src/icons/.gitkeep')
    expect(files).not.toContain('src/commands/example.ts')
    expect(files).not.toContain('src/activation.ts')
    expect(files).not.toContain('tests/example.test.ts')
    expect(await readFile(join(directory, 'bmplugin.config.ts'), 'utf8')).not.toContain('permissions:')
  })

  it('pins the generated package metadata', async () => {
    const {directory} = await scaffold('vanilla-ts')
    const packageJson = await readJson(directory, 'package.json')
    expect(packageJson).toMatchObject({
      name: basename(directory).toLowerCase(),
      version: '0.1.0',
      private: true,
      type: 'module',
      packageManager: TOOLCHAIN_PINS.packageManager,
      engines: {node: TOOLCHAIN_PINS.node}
    })
    expect(packageJson.scripts).toMatchObject({
      dev: 'vite',
      build: 'vite build --mode production',
      'plugin:build': 'vite build --mode production',
      test: 'vitest run',
      'plugin:test': 'vitest run',
      typecheck: 'tsc -b',
      'plugin:publish': 'vite-bmplugin publish'
    })
    expect(packageJson.dependencies).toMatchObject({'@bilimusic/plugin-sdk': TOOLCHAIN_PINS.sdk})
    expect(packageJson.devDependencies).toMatchObject({
      '@bilimusic/plugin-tools': TOOLCHAIN_PINS.tools,
      '@types/node': TOOLCHAIN_PINS.nodeTypes,
      '@bilimusic/vite-bmplugin': TOOLCHAIN_PINS.viteBmplugin,
      typescript: TOOLCHAIN_PINS.typescript,
      vite: TOOLCHAIN_PINS.vite,
      vitest: TOOLCHAIN_PINS.vitest
    })
  })

  it('writes the PNG marketplace placeholder', async () => {
    const {directory} = await scaffold('vanilla-ts')
    const icon = await readFile(join(directory, 'marketplace/icon.png'))
    expect([...icon.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
  })

  it('rejects a non-empty directory unless forced', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'create-bmplugin-occupied-'))
    roots.push(directory)
    await writeFile(join(directory, 'existing.txt'), 'keep me', 'utf8')
    const options = await resolveOptions(argumentsFor(directory, {template: 'vanilla-ts'}), fakePrompt())
    await expect(assertTargetWritable(options, fakePrompt())).rejects.toThrow(/not empty/u)
    await expect(assertTargetWritable({...options, force: true}, fakePrompt())).resolves.toBeUndefined()
    await generateProject({...options, force: true})
    expect(await readFile(join(directory, 'existing.txt'), 'utf8')).toBe('keep me')
  })

  it('validates the manifest preview it generates', async () => {
    const {options} = await scaffold('react')
    expect(manifestPreview(options)).toMatchObject({
      format: 'bmplugin/1',
      id: options.id,
      entry: 'code/main.js',
      platforms: options.platforms,
      permissions: [{name: 'workspace.notify'}]
    })
  })

  it('creates the target directory when it does not exist', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'create-bmplugin-parent-'))
    roots.push(parent)
    const target = join(parent, 'nested/plugin')
    const options = await resolveOptions(argumentsFor(target, {template: 'vanilla-ts'}), fakePrompt())
    await generateProject(options)
    await mkdir(target, {recursive: true})
    expect(await readFile(join(target, 'package.json'), 'utf8')).toContain('name')
  })
})
