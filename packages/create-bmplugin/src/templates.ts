import {FRAMEWORK_PINS, TOOLCHAIN_PINS, type PackageManager} from './pins.js'
import {SVELTE_AI_FILES} from './svelte-ai.js'

import {standardFiles, standardTemplates, isStandard, type StandardName} from './standard.js'

export type TemplateName = StandardName | 'vanilla-ts' | 'react' | 'vue' | 'svelte' | 'view-only' | 'monorepo'

export interface TemplateChoice {
  name: TemplateName
  description: string
}

export const TEMPLATES: readonly TemplateChoice[] = [
  ...standardTemplates,
  {name: 'svelte', description: 'Svelte 5 (recommended for custom pages)'},
  {name: 'vanilla-ts', description: 'TypeScript backend and a plain TypeScript view'},
  {name: 'react', description: 'TypeScript backend and a React view'},
  {name: 'vue', description: 'TypeScript backend and a Vue view'},
  {name: 'view-only', description: 'A view with the smallest backend entry'},
  {name: 'monorepo', description: 'A pnpm workspace with one Svelte example plugin and a shared package'}
]

export function isTemplateName(value: string): value is TemplateName {
  return TEMPLATES.some(template => template.name === value)
}

export const templateNames: readonly string[] = TEMPLATES.map(template => template.name)

export type FileContent = string | Uint8Array
export type TemplateFiles = ReadonlyMap<string, FileContent>

export interface TemplateContext {
  name: string
  id: string
  platforms: readonly string[]
  packageManager: PackageManager
  packageManagerField: string | undefined
  minimal: boolean
  svelteAi: boolean
}

interface FrameworkParts {
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
  viteImports: string
  vitePlugins: readonly string[]
  viewEntry: string
  viewFiles: Record<string, string>
  typecheck: string
  extraFiles: Record<string, string>
}

function frameworkFor(template: TemplateName): FrameworkParts {
  if (template === 'react') {
    return {
      dependencies: {react: FRAMEWORK_PINS.react, 'react-dom': FRAMEWORK_PINS.reactDom},
      devDependencies: {
        '@types/react': FRAMEWORK_PINS.reactTypes,
        '@types/react-dom': FRAMEWORK_PINS.reactDomTypes,
        '@vitejs/plugin-react': FRAMEWORK_PINS.reactPlugin
      },
      viteImports: "import react from '@vitejs/plugin-react'",
      vitePlugins: ['react()'],
      viewEntry: 'main.tsx',
      viewFiles: {
        'main.tsx': `import {StrictMode} from 'react'
import {createRoot} from 'react-dom/client'
import {App} from './App'

const container = document.querySelector('#app')
if (container !== null) {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}
`,
        'App.tsx': `export function App() {
  return (
    <main>
      <h1>Example view</h1>
      <p>This view runs in the WebView. Ask the backend for data through view.request().</p>
    </main>
  )
}
`
      },
      typecheck: 'tsc -b',
      extraFiles: {}
    }
  }
  if (template === 'vue') {
    return {
      dependencies: {vue: FRAMEWORK_PINS.vue},
      devDependencies: {
        '@vitejs/plugin-vue': FRAMEWORK_PINS.vuePlugin,
        'vue-tsc': FRAMEWORK_PINS.vueTsc
      },
      viteImports: "import vue from '@vitejs/plugin-vue'",
      vitePlugins: ['vue()'],
      viewEntry: 'main.ts',
      viewFiles: {
        'main.ts': `import {createApp} from 'vue'
import App from './App.vue'

const container = document.querySelector('#app')
if (container !== null) createApp(App).mount(container)
`,
        'App.vue': `<script setup lang="ts">
const title = 'Example view'
</script>

<template>
  <main>
    <h1>{{ title }}</h1>
    <p>This view runs in the WebView. Ask the backend for data through view.request().</p>
  </main>
</template>
`
      },
      typecheck: 'vue-tsc --noEmit -p tsconfig.views.json && tsc -b tsconfig.backend.json tsconfig.node.json',
      extraFiles: {}
    }
  }
  if (template === 'svelte') {
    return {
      dependencies: {svelte: FRAMEWORK_PINS.svelte},
      devDependencies: {
        '@sveltejs/vite-plugin-svelte': FRAMEWORK_PINS.sveltePlugin,
        'svelte-check': FRAMEWORK_PINS.svelteCheck
      },
      viteImports: "import {svelte} from '@sveltejs/vite-plugin-svelte'",
      vitePlugins: ['svelte()'],
      viewEntry: 'main.svelte',
      viewFiles: {
        'main.svelte': `<script lang="ts">
  const title = 'Example view'
</script>

<main>
  <h1>{title}</h1>
  <p>This view runs in the WebView. Ask the backend for data through view.request().</p>
</main>
`
      },
      typecheck: 'svelte-check --tsconfig ./tsconfig.views.json && tsc -b tsconfig.backend.json tsconfig.node.json',
      extraFiles: {
        'svelte.config.js': `import {vitePreprocess} from '@sveltejs/vite-plugin-svelte'

export default {
  preprocess: vitePreprocess()
}
`
      }
    }
  }
  return {
    dependencies: {},
    devDependencies: {},
    viteImports: '',
    vitePlugins: [],
    viewEntry: 'main.ts',
    viewFiles: {
      'main.ts': `const container = document.querySelector('#app')
if (container !== null) {
  container.textContent = 'Hello from the example view'
}
`
    },
    typecheck: 'tsc -b',
    extraFiles: {}
  }
}

export function hasExamples(template: TemplateName, minimal: boolean): boolean {
  if (template === 'monorepo') return true
  return !minimal && template !== 'view-only'
}

function jsonFile(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function packageJson(template: TemplateName, context: TemplateContext): string {
  const framework = frameworkFor(template)
  const scripts = {
    dev: 'vite',
    build: 'vite build --mode production',
    'plugin:build': 'vite build --mode production',
    test: 'vitest run',
    'plugin:test': 'vitest run',
    typecheck: framework.typecheck,
    'plugin:publish': 'vite-bmplugin publish'
  }
  const dependencies: Record<string, string> = {
    '@bilimusic/plugin-sdk': TOOLCHAIN_PINS.sdk,
    ...framework.dependencies
  }
  const devDependencies: Record<string, string> = {
    '@bilimusic/plugin-tools': TOOLCHAIN_PINS.tools,
    '@types/node': TOOLCHAIN_PINS.nodeTypes,
    '@bilimusic/vite-bmplugin': TOOLCHAIN_PINS.viteBmplugin,
    ...framework.devDependencies,
    typescript: TOOLCHAIN_PINS.typescript,
    vite: TOOLCHAIN_PINS.vite,
    vitest: TOOLCHAIN_PINS.vitest
  }
  const manifest: Record<string, unknown> = {
    name: context.name,
    version: '0.1.0',
    private: true,
    type: 'module'
  }
  if (context.packageManagerField !== undefined) manifest.packageManager = context.packageManagerField
  manifest.engines = {node: TOOLCHAIN_PINS.node}
  manifest.scripts = scripts
  manifest.dependencies = dependencies
  manifest.devDependencies = devDependencies
  return jsonFile(manifest)
}

/** Splits the generated project by runtime: QuickJS backend, WebView views and Node tooling. */
function tsconfigFiles(template: TemplateName): Record<string, string> {
  const base = {
    target: 'ES2023',
    module: 'ESNext',
    moduleResolution: 'Bundler',
    strict: true,
    skipLibCheck: true,
    verbatimModuleSyntax: true,
    allowImportingTsExtensions: true,
    noEmit: true,
    composite: true
  }
  const backend = {
    lib: ['ES2023'],
    types: ['vite/client'],
    tsBuildInfoFile: './node_modules/.tmp/tsconfig.backend.tsbuildinfo'
  }
  const views: Record<string, unknown> = {
    lib: ['ES2023', 'DOM', 'DOM.Iterable'],
    types: template === 'svelte' ? ['vite/client', 'svelte'] : ['vite/client'],
    tsBuildInfoFile: './node_modules/.tmp/tsconfig.views.tsbuildinfo'
  }
  if (template === 'react') views.jsx = 'react-jsx'
  return {
    'tsconfig.json': jsonFile({
      files: [],
      references: [{path: './tsconfig.backend.json'}, {path: './tsconfig.views.json'}, {path: './tsconfig.node.json'}]
    }),
    'tsconfig.base.json': jsonFile({compilerOptions: base}),
    'tsconfig.backend.json': jsonFile({
      extends: './tsconfig.base.json',
      compilerOptions: backend,
      include: ['src/**/*.ts', 'src/**/*.mts'],
      exclude: ['src/views/**', 'src/ui/**']
    }),
    'tsconfig.views.json': jsonFile({
      extends: './tsconfig.base.json',
      compilerOptions: views,
      include: ['src/views/**/*.ts', 'src/views/**/*.tsx', 'src/views/**/*.svelte', 'src/views/**/*.vue']
    }),
    'tsconfig.node.json': jsonFile({
      extends: './tsconfig.base.json',
      compilerOptions: {
        lib: ['ES2023'],
        types: ['node', 'vite/client'],
        tsBuildInfoFile: './node_modules/.tmp/tsconfig.node.tsbuildinfo'
      },
      include: [
        'src/**/*.ts',
        'src/**/*.mts',
        'tests/**/*.ts',
        'vite.config.ts',
        'vitest.config.ts',
        'e2e.config.ts',
        'bmplugin.config.ts'
      ],
      exclude: ['src/views/**', 'src/ui/**']
    })
  }
}

function viteConfig(template: TemplateName): string {
  const framework = frameworkFor(template)
  const imports = framework.viteImports.length > 0 ? `${framework.viteImports}\n` : ''
  const plugins = framework.vitePlugins.length > 0 ? `${framework.vitePlugins.join(', ')}, ` : ''
  return `import {defineConfig} from 'vite'
${imports}import {bilimusic} from '@bilimusic/vite-bmplugin'

export default defineConfig({
  plugins: [
    ${plugins}bilimusic({
      // Defaults: entry ./src/main.ts -> code/main.js, views under ./src/views.
      entry: './src/main.ts',
      views: './src/views'
    })
  ]
})
`
}

function bmpluginConfig(template: TemplateName, context: TemplateContext): string {
  const examples = hasExamples(template, context.minimal)
  const permissions = examples ? "    permissions: ['workspace.notify'],\n" : ''
  return `import {defineBmpluginConfig} from '@bilimusic/vite-bmplugin/config'

export default defineBmpluginConfig({
  manifest: {
    id: ${JSON.stringify(context.id)},
    platforms: ${JSON.stringify(context.platforms)},
${permissions}  },
  marketplace: {
    name: ${JSON.stringify(context.name)},
    description: 'A BiliMusic plugin scaffolded by create-bmplugin.',
    category: 'tool'
  }
  // publish: {
  //   registryRepo: 'owner/registry',
  //   releaseRepo: 'owner/plugin-releases'
  // }
})
`
}

function mainEntry(template: TemplateName, context: TemplateContext): string {
  if (!hasExamples(template, context.minimal)) {
    return `export function activate(): void {}
`
  }
  return `import type {Sdk} from '@bilimusic/plugin-sdk'
import {registerCommands} from 'virtual:bmplugin/commands'
import config from './configuration'

export async function activate(sdk: Sdk): Promise<void> {
  // Binds every auto-discovered src/commands/<id>.ts handler.
  registerCommands(sdk)
  // Typed settings defined in src/configuration.ts; defaults are applied by the host.
  config.connect(sdk)
}
`
}

function manifestTest(): string {
  return `import {readFile, readdir} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readPluginArchive} from '@bilimusic/plugin-tools/core'
import {beforeAll, describe, expect, it} from 'vitest'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const archiveDirectory = fileURLToPath(new URL('../dist/plugin/production', import.meta.url))

beforeAll(async () => {
  // Vitest sets NODE_ENV=test. Build in a separate process so JSX debug
  // metadata and component filenames cannot replace the production output.
  const vite = fileURLToPath(new URL('./bin/vite.js', import.meta.resolve('vite/package.json')))
  await promisify(execFile)(process.execPath, [vite, 'build', '--mode', 'production'], {
    cwd: projectRoot,
    env: {...process.env, NODE_ENV: 'production'}
  })
}, 120_000)

describe('plugin package', () => {
  it('builds one archive that passes the shared validator', async () => {
    const archives = (await readdir(archiveDirectory)).filter(file => file.endsWith('.bmplugin'))
    expect(archives).toHaveLength(1)
    const name = archives.at(0) ?? ''
    const bytes = new Uint8Array(await readFile(join(archiveDirectory, name)))
    const archive = readPluginArchive(bytes)
    expect(archive.manifest.format).toBe('bmplugin/1')
    expect(archive.files.has('manifest.json')).toBe(true)
  })
})
`
}

function exampleTest(): string {
  return `import {describe, expect, it} from 'vitest'
import {greeting} from '../src/commands/lib/greeting'

describe('greeting helper', () => {
  it('greets the given name', () => {
    expect(greeting('world')).toBe('Hello, world!')
  })
})
`
}

function readme(context: TemplateContext, template: TemplateName): string {
  const examples = hasExamples(template, context.minimal)
  const pm = context.packageManager
  const exampleSection = examples
    ? `
## Replace the examples

- src/commands/example.ts declares the "Example command" and only uses the workspace.notify permission; the file name is the command id.
- src/commands/lib/greeting.ts is a helper; only top-level src/commands/*.ts files are discovered as commands.
- src/activation.ts contributes the player.trackChanged activation event; an explicit activationEvents list replaces it.
- src/configuration.ts contributes the settings field shown in the settings page; fields merge by key.
- src/themes/example.ts and src/icons/example.ts contribute the "Example theme" and "Example icon theme".
- assets/ receives static files copied into the package assets/ directory.

Delete an example to remove its contribution from the manifest. Keep the files in sync with
manifest.permissions in bmplugin.config.ts.
`
    : `
## Next steps

- Add views under src/views/<id>/ with view.config.ts and index.html.
- Add a command in src/commands/<id>.ts and import registerCommands from virtual:bmplugin/commands in src/main.ts.
`
  const preview = template.startsWith('standard-')
    ? `
## Preview the demo

Standard pages are rendered by BiliMusic, so the Vite dev server cannot show this page on
its own.

    ${pm} run build
    # install dist/plugin/production/${context.id}-0.1.0.bmplugin in BiliMusic
    # then open the plugin settings page or the "Example view" entry
`
    : `
## Preview the demo

    ${pm} run dev
    # open the URL Vite prints, then /src/views/home/
    # for example http://localhost:5173/src/views/home/
`
  return `# ${context.name}

BiliMusic plugin scaffolded by create-bmplugin. Plugin identity lives in bmplugin.config.ts;
package.json only carries the npm identity and version.

## Commands

- ${pm} run dev - start the Vite dev server
- ${pm} run build / plugin:build - build dist/plugin/production/<id>-<version>.bmplugin
- ${pm} test / plugin:test - run the Vitest suite
- ${pm} run typecheck - type-check sources and tests
- ${pm} run plugin:publish - publish with vite-bmplugin
${preview}

## Type checking

The QuickJS backend, the WebView views and the Node tooling are separate TypeScript projects.
tsconfig.json is a solution file that references:

- tsconfig.backend.json - src/** except src/views; ECMAScript libs only, so DOM and Node globals fail
- tsconfig.views.json - src/views/**; DOM plus the framework view types
- tsconfig.node.json - Vite/Vitest configs, tests and the backend sources they import; Node globals

${pm} run typecheck runs tsc -b, or svelte-check / vue-tsc for the view project followed by
tsc -b for the backend and node projects. Platform globals such as URL do not have ambient
types yet; wait for @bilimusic/plugin-runtime/globals instead of importing DOM or Node types.

Run tests with ${pm} test. Do not run bilimusic-plugin test here: it hands tests/ to node --test
and cannot run Vitest files.
${
  template === 'svelte' && context.svelteAi
    ? `

## Svelte AI tooling

The template ships the official Svelte AI setup: .mcp.json starts @sveltejs/mcp,
AGENTS.md and .claude/CLAUDE.md describe the MCP tools, and .claude/agents/ plus
.claude/skills/ provide the svelte-file-editor agent and Svelte best-practice
skills. See https://svelte.dev/docs/ai for the upstream instructions.

### Open the project in your AI harness

- Claude Code: open the project and approve the project "svelte" MCP server when
  prompted. Choosing "Use this and all future MCP servers" keeps it enabled for
  later sessions. To add it manually:
  \`claude mcp add -t stdio -s project svelte -- npx -y @sveltejs/mcp\`.
- Cursor: open the Command Palette, run "View: Open MCP Settings", and add a custom
  stdio server named "svelte" that runs \`npx -y @sveltejs/mcp\`.
- VS Code (GitHub Copilot): open the Command Palette, run "MCP: Add Server...",
  choose "Command (stdio)", enter \`npx -y @sveltejs/mcp\`, name it "svelte", and add
  it to this workspace.
- Codex CLI: add \`[mcp_servers.svelte]\` with \`command = "npx"\` and
  \`args = ["-y", "@sveltejs/mcp"]\` to \`~/.codex/config.toml\`.
- GitHub Copilot CLI: add the same stdio server to \`~/.copilot/mcp-config.json\`.
- Other clients: use \`npx -y @sveltejs/mcp\` as a stdio MCP command.

.mcp.json intentionally keeps upstream's unpinned \`npx -y @sveltejs/mcp\`: it
fetches the current server. Pin \`@sveltejs/mcp@<version>\` there if you need
reproducible tooling.
`
    : ''
}

## Marketplace

Replace marketplace/icon.png and add screenshots under marketplace/screenshots/ before
publishing. Remove the example theme and icon theme (id "example") or replace them; they are
placeholders, not a finished theme.

Author, license, repository and homepage are intentionally not generated: confirm them yourself
before publishing. A missing repository, bugs or homepage makes the first plugin:publish fail
before any PR is opened; fill them in package.json or the marketplace config first.
${exampleSection}`
}

const marketplaceIconBase64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function exampleFiles(template: TemplateName, context: TemplateContext): Record<string, string> {
  if (!hasExamples(template, context.minimal)) return {}
  return {
    'src/activation.ts': `import {defineActivationEvents} from '@bilimusic/vite-bmplugin/event'

export default defineActivationEvents(['player.trackChanged'])
`,
    'src/configuration.ts': `import {defineConfiguration, type SettingsOf} from '@bilimusic/vite-bmplugin/configuration'

const config = defineConfiguration({
  settingsVersion: 1,
  fields: [
    {key: 'greeting', label: 'Example greeting', scope: 'device', type: 'string', maxLength: 40, default: 'Hello'}
  ]
})

export default config
export type Settings = SettingsOf<(typeof config)['fields']>
`,
    'src/commands/example.ts': `import {defineCommand} from '@bilimusic/vite-bmplugin/command'
import {greeting} from './lib/greeting.ts'

/**
 * Auto-discovery: every top-level src/commands/<id>.ts module whose default
 * export is defineCommand() becomes command <id>. The file name is the id and
 * the title falls back to the id when omitted. An explicit entry with the same
 * id under manifest.contributes.commands in bmplugin.config.ts wins.
 */
export default defineCommand({
  title: 'Example command',
  description: 'Shows a greeting notification.',
  handler: async sdk => {
    await sdk.workspace.notify({severity: 'info', message: greeting('world')})
  }
})
`,
    'src/commands/lib/greeting.ts': `export function greeting(name: string): string {
  return \`Hello, \${name}!\`
}
`,
    'src/themes/example.ts': `import {defineTheme} from '@bilimusic/vite-bmplugin/theme'

/**
 * Auto-discovery: every top-level src/themes/<id>.ts module whose default
 * export is defineTheme() contributes theme <id>. The file name is the id and
 * the title is required. An explicit entry with the same id in
 * manifest.contributes.themes wins.
 */
export default defineTheme({
  title: 'Example theme',
  light: {background: '#ffffff', surface: '#f5f5f5', textPrimary: '#1a1a1a'},
  dark: {background: '#111111', surface: '#1c1c1c', textPrimary: '#f2f2f2'}
})
`,
    'src/icons/example.ts': `import {defineIconTheme} from '@bilimusic/vite-bmplugin/icon-theme'

/**
 * Auto-discovery: every top-level src/icons/<id>.ts module whose default export
 * is defineIconTheme() contributes icon theme <id>. The file name is the id.
 * An explicit entry with the same id in manifest.contributes.iconThemes wins.
 */
export default defineIconTheme({
  title: 'Example icon theme',
  defaults: {viewBox: '0 0 24 24', mode: 'fill'},
  icons: {
    play: ['M8 5v14l11-7Z'],
    pause: ['M9 5v14M15 5v14']
  }
})
`,
    'tests/example.test.ts': exampleTest()
  }
}

/** Builds the complete file map for one template; nothing is written here. */
export function projectFiles(template: TemplateName, context: TemplateContext): TemplateFiles {
  if (template === 'monorepo') return monorepoFiles(context)
  const framework = frameworkFor(template)
  const files = new Map<string, FileContent>()
  files.set('package.json', packageJson(template, context))
  for (const [name, content] of Object.entries(tsconfigFiles(template))) files.set(name, content)
  files.set(
    'vitest.config.ts',
    `import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts']
  }
})
`
  )
  files.set('.gitignore', 'node_modules\ndist\n*.local\n.DS_Store\n')
  if (isStandard(template)) {
    files.set('tests/manifest.test.ts', manifestTest())
    files.set('marketplace/icon.png', new Uint8Array(Buffer.from(marketplaceIconBase64, 'base64')))
    files.set('marketplace/screenshots/.gitkeep', '')
    return standardFiles(files, template, context)
  }
  files.set('README.md', readme(context, template))
  files.set('vite.config.ts', viteConfig(template))
  files.set(
    'e2e.config.ts',
    `// Shared E2E environment placeholder. The createTestbed()/e2eEnvironment API is not
// available yet (H3); keep CDP and cache settings here once it is.
export default {
  // cdp: {host: '127.0.0.1', port: 9222},
  // offline: false,
  // cacheDir: '<testbed cache directory>'
}
`
  )
  files.set('bmplugin.config.ts', bmpluginConfig(template, context))
  files.set(
    'src/env.d.ts',
    `/// <reference types="vite/client" />
import '@bilimusic/vite-bmplugin/client'
`
  )
  files.set('src/main.ts', mainEntry(template, context))
  files.set(
    'src/views/home/view.config.ts',
    `import {defineWebView} from '@bilimusic/vite-bmplugin/view'

export default defineWebView({
  title: 'Example view'
})
`
  )
  files.set(
    'src/views/home/index.html',
    `<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Example view</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="./${framework.viewEntry}"></script>
  </body>
</html>
`
  )
  for (const [name, content] of Object.entries(framework.viewFiles)) {
    files.set(`src/views/home/${name}`, content)
  }
  for (const [name, content] of Object.entries(framework.extraFiles)) files.set(name, content)
  if (template === 'svelte' && context.svelteAi) {
    for (const [name, content] of Object.entries(SVELTE_AI_FILES)) files.set(name, content)
  }
  for (const [name, content] of Object.entries(exampleFiles(template, context))) files.set(name, content)
  files.set('tests/manifest.test.ts', manifestTest())
  files.set('assets/.gitkeep', '')
  files.set('marketplace/icon.png', new Uint8Array(Buffer.from(marketplaceIconBase64, 'base64')))
  files.set('marketplace/screenshots/.gitkeep', '')
  if (context.minimal && template !== 'view-only') {
    for (const directory of ['src/commands', 'src/themes', 'src/icons']) files.set(`${directory}/.gitkeep`, '')
  }
  return files
}

function monorepoPackageNames(context: TemplateContext): {example: string; shared: string} {
  const slash = context.name.indexOf('/')
  if (context.name.startsWith('@') && slash > 0) {
    const scope = context.name.slice(0, slash)
    return {example: `${scope}/example`, shared: `${scope}/utils`}
  }
  return {example: `${context.name}-example`, shared: `${context.name}-utils`}
}

function monorepoRootPackageJson(context: TemplateContext): string {
  return jsonFile({
    name: context.name,
    version: '0.1.0',
    private: true,
    type: 'module',
    packageManager: context.packageManagerField,
    engines: {node: TOOLCHAIN_PINS.node},
    scripts: {
      dev: 'node scripts/plugins.mjs dev --parallel',
      build: 'node scripts/plugins.mjs build',
      typecheck: 'node scripts/plugins.mjs typecheck',
      test: 'vitest run'
    },
    devDependencies: {
      '@bilimusic/plugin-tools': 'catalog:',
      '@bilimusic/vite-bmplugin': 'catalog:',
      '@sveltejs/vite-plugin-svelte': 'catalog:',
      '@types/node': 'catalog:',
      svelte: 'catalog:',
      'svelte-check': 'catalog:',
      typescript: 'catalog:',
      vite: 'catalog:',
      vitest: 'catalog:'
    }
  })
}

function monorepoWorkspaceYaml(): string {
  return `packages:
  - packages/*
  - packages/shared/*
  - tooling/*

catalog:
  '@bilimusic/plugin-sdk': ${TOOLCHAIN_PINS.sdk}
  '@bilimusic/plugin-tools': ${TOOLCHAIN_PINS.tools}
  '@bilimusic/vite-bmplugin': ${TOOLCHAIN_PINS.viteBmplugin}
  '@sveltejs/vite-plugin-svelte': ${FRAMEWORK_PINS.sveltePlugin}
  '@types/node': ${TOOLCHAIN_PINS.nodeTypes}
  svelte: ${FRAMEWORK_PINS.svelte}
  svelte-check: ${FRAMEWORK_PINS.svelteCheck}
  typescript: ${TOOLCHAIN_PINS.typescript}
  vite: ${TOOLCHAIN_PINS.vite}
  vitest: ${TOOLCHAIN_PINS.vitest}
`
}

function monorepoTsconfigBase(): string {
  return jsonFile({
    compilerOptions: {
      target: 'ES2023',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      verbatimModuleSyntax: true,
      allowImportingTsExtensions: true,
      composite: true
    }
  })
}

/** Per-package solution and projects; the example package owns a QuickJS backend and a WebView view. */
function monorepoExampleTsconfigs(): Record<string, string> {
  const extendsBase = '../../tsconfig.base.json'
  return {
    'tsconfig.json': jsonFile({
      files: [],
      references: [{path: './tsconfig.backend.json'}, {path: './tsconfig.views.json'}, {path: './tsconfig.node.json'}]
    }),
    'tsconfig.backend.json': jsonFile({
      extends: extendsBase,
      compilerOptions: {
        lib: ['ES2023'],
        types: ['vite/client'],
        tsBuildInfoFile: './node_modules/.tmp/tsconfig.backend.tsbuildinfo'
      },
      include: ['src/**/*.ts', 'src/**/*.mts'],
      exclude: ['src/views/**', 'src/ui/**']
    }),
    'tsconfig.views.json': jsonFile({
      extends: extendsBase,
      compilerOptions: {
        lib: ['ES2023', 'DOM', 'DOM.Iterable'],
        types: ['vite/client', 'svelte'],
        tsBuildInfoFile: './node_modules/.tmp/tsconfig.views.tsbuildinfo'
      },
      include: ['src/views/**/*.ts', 'src/views/**/*.svelte']
    }),
    'tsconfig.node.json': jsonFile({
      extends: extendsBase,
      compilerOptions: {
        lib: ['ES2023'],
        types: ['node', 'vite/client'],
        tsBuildInfoFile: './node_modules/.tmp/tsconfig.node.tsbuildinfo'
      },
      include: [
        'src/**/*.ts',
        'src/**/*.mts',
        'tests/**/*.ts',
        'vite.config.ts',
        'vitest.config.ts',
        'e2e.config.ts',
        'bmplugin.config.ts'
      ],
      exclude: ['src/views/**', 'src/ui/**']
    })
  }
}

function monorepoVitestConfig(): string {
  return `import {defineConfig} from 'vitest/config'
import {listPlugins} from './scripts/plugins.mjs'

export default defineConfig({
  test: {
    include: listPlugins().flatMap(plugin => [\`\${plugin.dir}/tests/**/*.test.ts\`])
  }
})
`
}

function monorepoPluginsScript(): string {
  return `#!/usr/bin/env node
// Discovers plugins under packages/* and forwards a package script to each one.
import {existsSync, readdirSync, readFileSync} from 'node:fs'
import {join, relative, sep} from 'node:path'
import {spawn} from 'node:child_process'
import {pathToFileURL} from 'node:url'

const CONFIG_FILE = 'bmplugin.config.ts'

function pluginName(directory) {
  const file = join(directory, 'package.json')
  if (!existsSync(file)) throw new Error('Plugin at ' + directory + ' has ' + CONFIG_FILE + ' but no package.json')
  let manifest
  try {
    manifest = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error('Cannot parse ' + file + ': ' + error.message)
  }
  if (typeof manifest.name !== 'string' || manifest.name.length === 0) {
    throw new Error('Package at ' + directory + ' is missing a name')
  }
  return manifest.name
}

export function listPlugins(root = process.cwd()) {
  const packagesDirectory = join(root, 'packages')
  if (!existsSync(packagesDirectory)) return []
  const plugins = []
  const seen = new Map()
  for (const entry of readdirSync(packagesDirectory, {withFileTypes: true})) {
    if (!entry.isDirectory()) continue
    const directory = join(packagesDirectory, entry.name)
    if (!existsSync(join(directory, CONFIG_FILE))) continue
    const name = pluginName(directory)
    const previous = seen.get(name)
    if (previous !== undefined) {
      throw new Error('Duplicate plugin package name ' + name + ' in ' + previous + ' and ' + directory)
    }
    seen.set(name, directory)
    plugins.push({name, dir: relative(root, directory).split(sep).join('/')})
  }
  return plugins.sort((left, right) => left.dir.localeCompare(right.dir))
}

function invoke(script, plugin) {
  return new Promise(resolve => {
    const child = spawn('pnpm', ['--filter', plugin.name, 'run', script], {
      stdio: 'inherit',
      shell: process.platform === 'win32'
    })
    child.on('error', () => resolve(1))
    child.on('exit', code => resolve(code ?? 1))
  })
}

async function runScript(script, plugins, parallel) {
  if (parallel) {
    const codes = await Promise.all(plugins.map(plugin => invoke(script, plugin)))
    const failed = codes.find(code => code !== 0)
    if (failed !== undefined) process.exitCode = failed
    return
  }
  for (const plugin of plugins) {
    const code = await invoke(script, plugin)
    if (code !== 0) {
      process.exitCode = code
      return
    }
  }
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const [script, ...flags] = process.argv.slice(2)
  if (script === undefined || script === '--help' || script === '-h') {
    console.error('Usage: node scripts/plugins.mjs <list|script> [--parallel]')
    process.exitCode = script === undefined ? 1 : 0
  } else if (script === 'list') {
    console.log(JSON.stringify(listPlugins(), null, 2))
  } else {
    const plugins = listPlugins()
    if (plugins.length === 0) {
      console.error('No plugins found under packages/*')
      process.exitCode = 1
    } else {
      await runScript(script, plugins, script === 'dev' || flags.includes('--parallel'))
    }
  }
}
`
}

function monorepoReadme(context: TemplateContext, names: {example: string; shared: string}): string {
  return `# ${context.name}

BiliMusic plugin workspace scaffolded by create-bmplugin. It uses pnpm
workspaces: every plugin lives under packages/ and every shared package lives
under packages/shared/.

## Layout

- packages/example - a complete Svelte plugin (${names.example}); discovered by scripts/plugins.mjs.
- packages/shared/utils - a plain workspace package (${names.shared}); it has no
  bmplugin.config.ts, so the workspace scripts ignore it.
- scripts/plugins.mjs - enumerates packages/* entries that contain bmplugin.config.ts and runs a
  package script in each.
- vitest.config.mts - includes the tests of every discovered plugin.
- .mcp.json, AGENTS.md and .claude/ - the official Svelte AI tooling (unless --no-svelte-ai was used);
  it covers the whole workspace.

## Commands

- pnpm install - install the workspace
- pnpm run dev - start every plugin's Vite dev server in parallel
- pnpm run build - build every plugin's production package in order
- pnpm run typecheck - type-check every plugin in order
- pnpm test - run every plugin's Vitest suite
- pnpm --filter ${names.example} run plugin:publish - publish one plugin

## Preview the demo

pnpm run dev starts every plugin's Vite dev server. Open the URL Vite prints for
packages/example, then /src/views/home/ (for example
http://localhost:5173/src/views/home/). Edits hot-reload in the browser.

## Type checking

Every plugin package has a solution tsconfig plus backend, views and node projects, the same
layout as the single-plugin templates. The root tsconfig.base.json only holds shared compiler
options; packages/shared/* keeps ES2023 only and cannot use DOM or Node globals.

pnpm run typecheck forwards to every plugin package. The example runs
svelte-check --tsconfig ./tsconfig.views.json first, then tsc -b for its backend and node
projects.

## Add a plugin

Create packages/<name>/ with bmplugin.config.ts and package scripts such as build, typecheck and
plugin:publish. scripts/plugins.mjs discovers it automatically; no root registration is needed.
Shared packages under packages/shared/ stay out of the plugin scripts unless they contain
bmplugin.config.ts.

Subpackages do not repeat packageManager, engines or toolchain devDependencies: those live in the
root package.json and pnpm-workspace.yaml catalog. If you run the scaffold with --no-install, run
pnpm install to create pnpm-lock.yaml before building.
`
}

function monorepoExamplePackageJson(name: string): string {
  return jsonFile({
    name,
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: {
      dev: 'vite',
      build: 'vite build --mode production',
      'plugin:build': 'vite build --mode production',
      typecheck: 'svelte-check --tsconfig ./tsconfig.views.json && tsc -b tsconfig.backend.json tsconfig.node.json',
      'plugin:publish': 'vite-bmplugin publish'
    },
    dependencies: {
      '@bilimusic/plugin-sdk': 'catalog:',
      svelte: 'catalog:'
    }
  })
}

function monorepoFiles(context: TemplateContext): TemplateFiles {
  const names = monorepoPackageNames(context)
  const files = new Map<string, FileContent>()
  const example = 'packages/example'
  const framework = frameworkFor('svelte')
  files.set('package.json', monorepoRootPackageJson(context))
  files.set('pnpm-workspace.yaml', monorepoWorkspaceYaml())
  files.set('tsconfig.base.json', monorepoTsconfigBase())
  files.set('vitest.config.mts', monorepoVitestConfig())
  files.set('scripts/plugins.mjs', monorepoPluginsScript())
  files.set('.gitignore', 'node_modules\ndist\n*.local\n.DS_Store\n')
  files.set('README.md', monorepoReadme(context, names))

  files.set(`${example}/package.json`, monorepoExamplePackageJson(names.example))
  for (const [name, content] of Object.entries(monorepoExampleTsconfigs())) {
    files.set(`${example}/${name}`, content)
  }
  files.set(`${example}/vite.config.ts`, viteConfig('svelte'))
  files.set(`${example}/bmplugin.config.ts`, bmpluginConfig('svelte', context))
  files.set(
    `${example}/e2e.config.ts`,
    `// Shared E2E environment placeholder. The createTestbed()/e2eEnvironment API is not
// available yet (H3); keep CDP and cache settings here once it is.
export default {
  // cdp: {host: '127.0.0.1', port: 9222},
  // offline: false,
  // cacheDir: '<testbed cache directory>'
}
`
  )
  files.set(
    `${example}/src/env.d.ts`,
    `/// <reference types="vite/client" />
import '@bilimusic/vite-bmplugin/client'
`
  )
  files.set(`${example}/src/main.ts`, mainEntry('svelte', context))
  files.set(
    `${example}/src/views/home/view.config.ts`,
    `import {defineWebView} from '@bilimusic/vite-bmplugin/view'

export default defineWebView({
  title: 'Example view'
})
`
  )
  files.set(
    `${example}/src/views/home/index.html`,
    `<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Example view</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="./${framework.viewEntry}"></script>
  </body>
</html>
`
  )
  for (const [name, content] of Object.entries(framework.viewFiles)) {
    files.set(`${example}/src/views/home/${name}`, content)
  }
  for (const [name, content] of Object.entries(framework.extraFiles)) {
    files.set(`${example}/${name}`, content)
  }
  for (const [name, content] of Object.entries(exampleFiles('svelte', context))) {
    files.set(`${example}/${name}`, content)
  }
  if (context.svelteAi) {
    for (const [name, content] of Object.entries(SVELTE_AI_FILES)) files.set(name, content)
  }
  files.set(`${example}/tests/manifest.test.ts`, manifestTest())
  files.set(`${example}/assets/.gitkeep`, '')
  files.set(`${example}/marketplace/icon.png`, new Uint8Array(Buffer.from(marketplaceIconBase64, 'base64')))
  files.set(`${example}/marketplace/screenshots/.gitkeep`, '')

  files.set(
    'packages/shared/utils/package.json',
    jsonFile({
      name: names.shared,
      version: '0.1.0',
      private: true,
      type: 'module',
      exports: {'.': './src/index.ts'}
    })
  )
  files.set(
    'packages/shared/utils/tsconfig.json',
    jsonFile({
      extends: '../../tsconfig.base.json',
      compilerOptions: {
        lib: ['ES2023'],
        types: [],
        tsBuildInfoFile: './node_modules/.tmp/tsconfig.shared.tsbuildinfo'
      },
      include: ['src']
    })
  )
  files.set(
    'packages/shared/utils/src/index.ts',
    `export function label(name: string): string {
  return name.trim()
}
`
  )
  return files
}
