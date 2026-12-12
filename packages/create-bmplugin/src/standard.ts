import {FRAMEWORK_PINS, TOOLCHAIN_PINS} from './pins.js'
import type {FileContent, TemplateContext} from './templates.js'

export const standardTemplates = [
  {name: 'standard-preact', description: 'Preact with host components (recommended)'},
  {name: 'standard-js', description: 'Plain JavaScript with host components'},
  {name: 'standard-vue', description: 'Vue single-file component with host components'},
  {name: 'standard-svelte', description: 'Svelte 5 store with host components'}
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
    commands: [{id: 'open', title: 'Open', placements: ['plugin.tools']}],
    views: [
      {
        id: 'home',
        title: 'Home',
        presentation: 'page',
        renderer: 'standard',
        registration: 'home',
        uiEntry: 'code/ui.js',
        components: ['Button']
      }
    ]
  }
}

const preact = `import {components, preactView} from '@bilimusic/plugin-ui/preact'

const {Button} = components
export default preactView<{title: string}>(({state}) =>
  <Button label={state?.title ?? 'Refresh'} onPress={() => 'refresh'} />
)
`

const plain = `import {defineView, element} from '@bilimusic/plugin-ui'

export default defineView((root, state) => {
  const update = value => root.replaceChildren(element('Button', {
    label: value?.title ?? 'Refresh', onPress: () => 'refresh'
  }))
  update(state)
  return {update}
})
`

const vue = `<script lang="ts">
import {effect, shallowRef, stop} from '@vue/reactivity'
import {defineView, element} from '@bilimusic/plugin-ui'

export default defineView<{title: string}>((root, state) => {
  const current = shallowRef(state)
  const render = effect(() => root.replaceChildren(element('Button', {
    label: current.value?.title ?? 'Refresh', onPress: () => 'refresh'
  })))
  return {update(value) { current.value = value }, close: () => stop(render)}
})
</script>
`

const svelte = `import {writable} from 'svelte/store'
import {defineView, element} from '@bilimusic/plugin-ui'

export default defineView<{title: string}>((root, state) => {
  const model = writable(state)
  const close = model.subscribe(value => root.replaceChildren(element('Button', {
    label: value?.title ?? 'Refresh', onPress: () => 'refresh'
  })))
  return {update: model.set, close}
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

function frameworkFiles(
  files: Map<string, FileContent>,
  name: StandardName,
  dependencies: Record<string, string>,
  dev: Record<string, string>
) {
  switch (name) {
    case 'standard-preact':
      dependencies.preact = '11.3.0'
      files.set('src/ui/ui.tsx', preact)
      break
    case 'standard-vue':
      dependencies.vue = FRAMEWORK_PINS.vue
      dependencies['@vue/reactivity'] = FRAMEWORK_PINS.vue
      dev['@vitejs/plugin-vue'] = FRAMEWORK_PINS.vuePlugin
      dev['vue-tsc'] = FRAMEWORK_PINS.vueTsc
      files.set('src/ui/Home.vue', vue)
      files.set('src/ui/ui.ts', "export {default} from './Home.vue'\n")
      break
    case 'standard-svelte':
      dependencies.svelte = FRAMEWORK_PINS.svelte
      files.set('src/ui/ui.ts', svelte)
      break
    case 'standard-js':
      files.set('src/ui/ui.js', plain)
      break
  }
}

export function standardFiles(files: Map<string, FileContent>, name: StandardName, context: TemplateContext) {
  const dependencies: Record<string, string> = {
    '@bilimusic/plugin-ui': TOOLCHAIN_PINS.ui,
    '@bilimusic/plugin-sdk': TOOLCHAIN_PINS.sdk
  }
  const devDependencies: Record<string, string> = {
    '@bilimusic/plugin-tools': TOOLCHAIN_PINS.tools,
    '@bilimusic/vite-bmplugin': TOOLCHAIN_PINS.viteBmplugin,
    '@types/node': TOOLCHAIN_PINS.nodeTypes,
    vite: TOOLCHAIN_PINS.vite,
    vitest: TOOLCHAIN_PINS.vitest,
    typescript: TOOLCHAIN_PINS.typescript
  }
  frameworkFiles(files, name, dependencies, devDependencies)
  const usesVue = name === 'standard-vue'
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
          typecheck: usesVue ? 'vue-tsc -b' : 'tsc -b'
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
        include: ['src/ui/**/*']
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
${usesVue ? "import vue from '@vitejs/plugin-vue'\n" : ''}
export default defineConfig({
  plugins: [bilimusic({entry: './src/main.ts'${usesVue ? ', uiPlugins: () => [vue()]' : ''}})]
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

The module under src/ui produces a host component tree in its own QuickJS context.
\`uiEntry: 'code/ui.js'\` maps to src/ui/ui.tsx (or .ts/.js/.jsx/.mjs); give each view
its own entry path, and list every host component the page renders in components.
Standard pages cannot use DOM globals, Node built-ins or @bilimusic/plugin-sdk; call the
SDK from src/main.ts. No browser window is required.
`
  )
  return files
}
