import {INITIAL_VERSION, TOOLCHAIN_PINS} from './pins.js'
import type {FileContent, TemplateContext} from './templates.js'

export const standardTemplates = [
  {name: 'standard-preact', description: 'Preact with host components (recommended)'}
] as const

export type StandardName = (typeof standardTemplates)[number]['name']
export function isStandard(name: string): name is StandardName {
  return standardTemplates.some(choice => choice.name === name)
}

/** Manifest fields shared by standard templates; discoveries add the rest. */
export const standardManifest = {
  hostApiVersion: 2,
  minAppVersion: '0.6.0',
  permissions: [{name: 'views.open', scope: {renderers: ['standard']}}]
}

const preact = `import {Button} from '@bilimusic/plugin-ui/preact'
import {defineStandardView} from '@bilimusic/vite-bmplugin/view'

/**
 * A standard view discovered from src/views/<id>/ui.tsx.
 *
 * - The directory name is the view id; rename the directory to rename the view.
 * - The optional sibling view.config.ts overrides title/presentation.
 * - components defaults to true and auto-discovers host components used by this
 *   file and the local modules it imports; pass an array or false to opt out.
 * - The host renders this Preact tree in QuickJS: no DOM globals, Node built-ins
 *   or @bilimusic/plugin-sdk imports. Call the SDK from src/main.ts instead.
 */
type ExampleViewState = {title?: string}

export default defineStandardView<ExampleViewState>({
  title: 'Example view',
  ui: ({state}) => <Button label={state?.title ?? 'Example action'} onPress={() => 'refresh'} />
})
`

const backend = `import type {Sdk} from '@bilimusic/plugin-sdk'
import {registerCommands} from 'virtual:bmplugin/commands'
import config from './configuration'

/**
 * Backend entry, emitted as code/main.js for the QuickJS runtime.
 *
 * - registerCommands binds every auto-discovered src/commands/<id>.ts export.
 * - config.connect exposes the typed settings from src/configuration.ts.
 * - views.handle answers requests from the Example view declared in
 *   src/views/home/ui.tsx.
 */
export function activate(sdk: Sdk): void {
  registerCommands(sdk)
  config.connect(sdk)
  sdk.views.handle('home', {refresh: () => ({title: 'Example view updated'})})
}
`

const command = `import {defineCommand} from '@bilimusic/vite-bmplugin/command'

/**
 * Auto-discovery: every top-level src/commands/<id>.ts module whose default
 * export is defineCommand() becomes command <id>. The file name is the id and
 * the title falls back to the id when omitted. bmplugin.config.ts may override
 * or add entries under manifest.contributes.commands; an explicit entry with
 * the same id wins. Only src/main.ts importing 'virtual:bmplugin/commands'
 * binds the handlers.
 */
export default defineCommand({
  title: 'Example command',
  description: 'Opens the example standard view.',
  placements: ['plugin.tools'],
  handler: async sdk => {
    await sdk.views.open('home', {title: 'Example view'})
  }
})
`

const activation = `import {defineActivationEvents} from '@bilimusic/vite-bmplugin/event'

/**
 * Auto-discovery: src/activation.ts is read for one default export.
 * An explicit manifest.contributes.activationEvents list replaces this
 * wholesale; otherwise the adapter emits these events.
 */
export default defineActivationEvents(['player.trackChanged'])
`

const configuration = `import {defineConfiguration, type SettingsOf} from '@bilimusic/vite-bmplugin/configuration'

/**
 * Auto-discovery: src/configuration.ts is read for one default export.
 * Fields merge by key with manifest.contributes.configuration.fields in
 * bmplugin.config.ts; an explicit field with the same key wins.
 */
const config = defineConfiguration({
  settingsVersion: 1,
  fields: [
    {key: 'greeting', label: 'Example greeting', scope: 'device', type: 'string', maxLength: 40, default: 'Hello'}
  ]
})

export default config
export type Settings = SettingsOf<(typeof config)['fields']>
`

const theme = `import {defineTheme} from '@bilimusic/vite-bmplugin/theme'

/**
 * Auto-discovery: every top-level src/themes/<id>.ts module whose default
 * export is defineTheme() contributes theme <id>. The file name is the id and
 * the title is required. The adapter emits themes/<id>.json and adds
 * {id, title, entry} to manifest.contributes.themes. An explicit entry with the
 * same id in bmplugin.config.ts wins.
 */
export default defineTheme({
  title: 'Example theme',
  light: {background: '#ffffff', surface: '#f5f5f5', textPrimary: '#1a1a1a'},
  dark: {background: '#111111', surface: '#1c1c1c', textPrimary: '#f2f2f2'}
})
`

const iconTheme = `import {defineIconTheme} from '@bilimusic/vite-bmplugin/icon-theme'

/**
 * Auto-discovery: every top-level src/icons/<id>.ts module whose default export
 * is defineIconTheme() contributes icon theme <id>. The file name is the id;
 * "icons" here means the icon-theme slot, while manifest.contributes.icons
 * declares individual package icons. The adapter emits icons/<id>.json and adds
 * {id, title, entry} to manifest.contributes.iconThemes. An explicit entry
 * with the same id in bmplugin.config.ts wins.
 */
export default defineIconTheme({
  title: 'Example icon theme',
  defaults: {viewBox: '0 0 24 24', mode: 'fill'},
  icons: {
    play: ['M8 5v14l11-7Z'],
    pause: ['M9 5v14M15 5v14']
  }
})
`

function standardReadme(context: TemplateContext): string {
  const pm = context.packageManager
  return `# ${context.name}

A BiliMusic plugin scaffolded by create-bmplugin. Build it and install
dist/plugin/production/*.bmplugin in a host with standard-page support (0.6.0+).

## Commands

- \`${pm} run dev\` - build in watch mode
- \`${pm} run build\` / \`${pm} run plugin:build\` - create the production archive
- \`${pm} run test\` / \`${pm} run plugin:test\` - run the Vitest suite
- \`${pm} run typecheck\` - type-check the backend, view and Node projects
- \`${pm} run plugin:publish\` - publish with vite-bmplugin

## What is generated

- \`src/main.ts\` - backend entry (\`code/main.js\`). It calls registerCommands()
  for the command below and answers the view's refresh request.
- \`src/views/home/ui.tsx\` - a standard view. Metadata and the Preact tree live in
  one file; the host renders it in QuickJS.
- \`src/commands/example.ts\` - an example command titled "Example command" that
  opens the view.
- \`src/themes/example.ts\` and \`src/icons/example.ts\` - neutral color and icon
  themes titled "Example theme" and "Example icon theme".
- \`src/activation.ts\` and \`src/configuration.ts\` - one activation event and one
  settings field, both discovered automatically.
- \`bmplugin.config.ts\` - plugin identity, platforms and permissions. It does not
  need to list the files above.

## How discovery works

The adapter reads these conventions during \`vite build\` and merges the results
into manifest.json; there is no registration table to maintain.

| Content | Default location | Id and title |
| --- | --- | --- |
| Standard view | \`src/views/<id>/ui.tsx\\|ts\\|jsx\\|js\` (or a flat \`src/views/<id>.tsx\`) | id = directory/file name; title = \`view.config.ts\`, then defineStandardView().title, then the id |
| Webview | \`src/views/<id>/index.html\` | id = directory name; title = \`view.config.ts\`, then the HTML \`<title>\`, then the id |
| Command | \`src/commands/<id>.ts\` (top level only) | id = file name; title = defineCommand().title, then the id |
| Color theme | \`src/themes/<id>.ts\` | id = file name; title is required |
| Icon theme | \`src/icons/<id>.ts\` | id = file name; title is required |
| Activation events | \`src/activation.ts\` | one default export; an explicit manifest list replaces it wholesale |
| Settings | \`src/configuration.ts\` | fields merge by key; an explicit field with the same key wins |

The roots can be moved with the \`bilimusic({views, commands, themes, icons,
activation, configuration})\` options in vite.config.ts.

**Merge priority.** Discovered contributions are merged by id with
\`manifest.contributes\` in bmplugin.config.ts. An explicit entry with the same id
replaces the discovered one; explicit entries with new ids are appended. For
standard views, \`view.config.ts\` overrides metadata discovered from \`ui.*\`.
\`components\` defaults to \`true\` and auto-discovers host components used by the
UI modules; write an explicit array to declare them manually, or \`false\` to
disable auto-discovery. Explicit arrays from both sources are unioned.
\`package.json\` only supplies name and
version; manifest.id defaults to the package name only when it already looks
like \`author.tool\`, so keep setting it explicitly.

## Preact version

Standard views run on the Preact core provided by BiliMusic. Keep \`preact\` pinned
to exactly \`"11.3.0"\` in \`package.json\` (no \`^\`, \`~\`, \`latest\` or other ranges):
\`preact/hooks\` and the JSX runtime are bundled by \`@bilimusic/vite-bmplugin\` from
its own 11.3.0 install, and builds reject other \`preact/*\` subpaths such as
\`preact/compat\`.

## Preview the demo

\`${pm} run build\` creates dist/plugin/production/${context.id}-${INITIAL_VERSION}.bmplugin.
Standard pages are rendered by BiliMusic, so the Vite dev server cannot show this view
on its own. Install the archive in a 0.6.0+ host, then open the plugin settings page or
the "Example view" entry.

## Try it

1. \`${pm} run build\` and install the archive.
2. Run "Example command" from the plugin tools placement; it opens the view
   titled "Example view".
3. Press "Example action"; the backend returns "Example view updated".

## Start editing

Replace the \`example\` files, then delete whatever you do not need: removing a
convention file removes its manifest contribution. Keep \`manifest.permissions\`
in bmplugin.config.ts in sync with the SDK calls you add. Standard page code
cannot use DOM globals, Node built-ins or @bilimusic/plugin-sdk; keep those in
src/main.ts.
`
}

export function standardFiles(files: Map<string, FileContent>, _name: StandardName, context: TemplateContext) {
  const dependencies: Record<string, string> = {
    '@bilimusic/plugin-ui': TOOLCHAIN_PINS.ui,
    '@bilimusic/plugin-sdk': TOOLCHAIN_PINS.sdk,
    preact: TOOLCHAIN_PINS.preact
  }
  const devDependencies: Record<string, string> = {
    '@bilimusic/plugin-tools': TOOLCHAIN_PINS.tools,
    '@bilimusic/vite-bmplugin': TOOLCHAIN_PINS.viteBmplugin,
    '@types/node': TOOLCHAIN_PINS.nodeTypes,
    vite: TOOLCHAIN_PINS.vite,
    vitest: TOOLCHAIN_PINS.vitest,
    typescript: TOOLCHAIN_PINS.typescript
  }
  files.set('src/views/home/ui.tsx', preact)
  const build = 'vite build --mode production'
  files.set(
    'package.json',
    JSON.stringify(
      {
        name: context.name,
        version: INITIAL_VERSION,
        private: true,
        type: 'module',
        packageManager: context.packageManagerField,
        engines: {node: TOOLCHAIN_PINS.node},
        dependencies,
        devDependencies,
        scripts: {
          dev: build + ' --watch',
          build,
          'plugin:build': build,
          test: 'vitest run',
          'plugin:test': 'vitest run',
          'plugin:publish': 'vite-bmplugin publish',
          typecheck: 'tsc -b'
        }
      },
      null,
      2
    ) + '\n'
  )
  files.set(
    'tsconfig.views.json',
    JSON.stringify(
      {
        extends: './tsconfig.base.json',
        compilerOptions: {
          lib: ['ES2023'],
          types: [],
          jsx: 'react-jsx',
          jsxImportSource: 'preact',
          allowJs: true,
          tsBuildInfoFile: './node_modules/.tmp/tsconfig.views.tsbuildinfo'
        },
        include: ['src/views/**/*']
      },
      null,
      2
    ) + '\n'
  )
  files.set(
    'src/env.d.ts',
    `/// <reference types="vite/client" />
import '@bilimusic/vite-bmplugin/client'
`
  )
  files.set('src/main.ts', backend)
  files.set('src/commands/example.ts', command)
  files.set('src/activation.ts', activation)
  files.set('src/configuration.ts', configuration)
  files.set('src/themes/example.ts', theme)
  files.set('src/icons/example.ts', iconTheme)
  files.set(
    'vite.config.ts',
    `import {defineConfig} from 'vite'
import {bilimusic} from '@bilimusic/vite-bmplugin'

export default defineConfig({
  // These are the defaults; move a root here when the project layout changes.
  plugins: [bilimusic({entry: './src/main.ts', views: './src/views'})]
})
`
  )
  files.set(
    'bmplugin.config.ts',
    `import {defineBmpluginConfig} from '@bilimusic/vite-bmplugin/config'

export default defineBmpluginConfig({
  // Contributed commands, views, themes and icons are discovered from src/ and
  // merged here by id; an explicit entry with the same id wins.
  manifest: {
    id: ${JSON.stringify(context.id)},
    platforms: ${JSON.stringify(context.platforms)},
    ...${JSON.stringify(standardManifest, null, 2)}
  },
  marketplace: {name: ${JSON.stringify(context.name)}, description: 'A standard BiliMusic view.', category: 'tool'}
})
`
  )
  files.set('README.md', standardReadme(context))
  return files
}
