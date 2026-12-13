import {TOOLCHAIN_PINS} from './pins.js'
import type {FileContent, TemplateContext} from './templates.js'

export const standardTemplates = [
  {name: 'standard-preact', description: 'Preact with host components (recommended)'}
] as const

export type StandardName = (typeof standardTemplates)[number]['name']
export function isStandard(name: string): name is StandardName {
  return standardTemplates.some(choice => choice.name === name)
}

export const standardManifest = {
  hostApiVersion: 2,
  minAppVersion: '0.6.0',
  permissions: [{name: 'views.open', scope: {renderers: ['standard']}}],
  contributes: {
    commands: [{id: 'open', title: 'Open', placements: ['plugin.tools']}]
  }
}

const preact = `import {Button} from '@bilimusic/plugin-ui/preact'
import {defineStandardView} from '@bilimusic/vite-bmplugin/view'

type HomeState = {title?: string}

export default defineStandardView<HomeState>({
  title: 'Home',
  components: [Button],
  ui: ({state}) => <Button label={state?.title ?? 'Refresh'} onPress={() => 'refresh'} />
})
`

const backend = `import type {Sdk} from '@bilimusic/plugin-sdk'

export function activate(sdk: Sdk) {
  sdk.commands.bind('open', async () => {
    await sdk.views.open('home', {title: 'Refresh'})
  })
  sdk.views.handle('home', {refresh: () => ({title: 'Refreshed'})})
}
`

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
        version: '0.1.0',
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
  files.set('src/main.ts', backend)
  files.set(
    'vite.config.ts',
    `import {defineConfig} from 'vite'
import {bilimusic} from '@bilimusic/vite-bmplugin'

export default defineConfig({
  plugins: [bilimusic({entry: './src/main.ts'})]
})
`
  )
  files.set(
    'bmplugin.config.ts',
    `import {defineBmpluginConfig} from '@bilimusic/vite-bmplugin/config'

export default defineBmpluginConfig({
  manifest: {
    id: ${JSON.stringify(context.id)},
    platforms: ${JSON.stringify(context.platforms)},
    ...${JSON.stringify(standardManifest, null, 2)}
  },
  marketplace: {name: ${JSON.stringify(context.name)}, description: 'A standard BiliMusic view.', category: 'tool'}
})
`
  )
  files.set(
    'README.md',
    `# ${context.name}

Run \`${context.packageManager} run build\` to create the plugin archive in dist/plugin/production.
Run \`${context.packageManager} test\` to verify the archive.
Open the plugin's Open command and press Refresh. The backend returns Refreshed.

The module under src/views/<id>/ui.tsx holds both the view metadata and its Preact UI.
The adapter reads defineStandardView() statically and compiles the UI for the host's
QuickJS renderer. List every host component the page renders in components; imports from
@bilimusic/plugin-ui/preact are the source of truth. Standard pages cannot use DOM globals,
Node built-ins or @bilimusic/plugin-sdk; call the SDK from src/main.ts. No browser window
is required.
`
  )
  return files
}
