import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'
import {discoverContributions} from './discover.js'

let projectDir: string

function firstStandardComponents(result: Awaited<ReturnType<typeof discoverContributions>>): unknown {
  const view = result.views[0]
  return view !== undefined && 'components' in view ? view.components : undefined
}

async function write(relativePath: string, content: string): Promise<void> {
  const file = join(projectDir, relativePath)
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content, 'utf8')
}

beforeEach(async () => {
  projectDir = await mkdtemp(join(tmpdir(), 'vite-bmplugin-discover-'))
  await write('package.json', '{"type": "module"}\n')
})

afterEach(async () => {
  await rm(projectDir, {recursive: true, force: true})
})

describe('discoverContributions', () => {
  it('discovers views, themes, icon themes, commands, activation and configuration', async () => {
    await write('src/views/player/index.html', '<!doctype html><title>  Player\n &amp; Queue </title>')
    await write('src/views/player/view.config.ts', "export default {kind: 'view'}\n")
    await write('src/views/library/index.html', '<title>Library</title>')
    await write(
      'src/views/library/view.config.ts',
      "export default {kind: 'view', id: 'lib', title: 'My Library', presentation: 'panel'}\n"
    )
    await write('src/views/_ignored/view.config.ts', "export default {kind: 'view'}\n")
    await write(
      'src/themes/ocean.ts',
      "export default {kind: 'theme', title: 'Ocean', light: {background: '#ffffff'}}\n"
    )
    await write('src/themes/_draft.ts', "export default {kind: 'theme', title: 'Draft'}\n")
    await write('src/themes/ocean.test.ts', "export default {kind: 'theme', title: 'Test'}\n")
    await write(
      'src/icons/minimal.ts',
      "export default {kind: 'icon-theme', title: 'Minimal', icons: {play: ['M0 0h1v1z']}}\n"
    )
    await write(
      'src/commands/play.ts',
      "export default {kind: 'command', manifest: {title: 'Play', placements: ['player.toolbar']}, handler() {}}\n"
    )
    await write('src/activation.ts', "export default ['player.trackChanged', 'library.changed']\n")
    await write(
      'src/configuration.ts',
      "export default {settingsVersion: 1, fields: [{key: 'enabled', label: 'Enabled', scope: 'device', type: 'boolean', default: true}]}\n"
    )

    const result = await discoverContributions({projectDir})

    expect(result.views).toEqual([
      {id: 'lib', title: 'My Library', entry: 'views/library/index.html', presentation: 'panel'},
      {id: 'player', title: 'Player & Queue', entry: 'views/player/index.html', presentation: 'page'}
    ])
    expect(result.themes).toEqual([{id: 'ocean', title: 'Ocean', document: {light: {background: '#ffffff'}}}])
    expect(result.iconThemes).toEqual([
      {
        id: 'minimal',
        title: 'Minimal',
        document: {format: 'vector-v1', icons: {play: ['M0 0h1v1z']}}
      }
    ])
    expect(result.commands).toEqual([
      {
        id: 'play',
        file: join(projectDir, 'src/commands/play.ts'),
        manifest: {title: 'Play', placements: ['player.toolbar'], id: 'play'}
      }
    ])
    expect(result.activationEvents).toEqual(['player.trackChanged', 'library.changed'])
    expect(result.configuration).toEqual({
      settingsVersion: 1,
      fields: [{key: 'enabled', label: 'Enabled', scope: 'device', type: 'boolean', default: true}]
    })
  })

  it('uses custom roots when options are given', async () => {
    await write('components/views/player/index.html', '<title>Player</title>')
    await write('components/views/player/view.config.ts', "export default {kind: 'view'}\n")
    await write('design/themes/ocean.ts', "export default {kind: 'theme', title: 'Ocean'}\n")

    const result = await discoverContributions({
      projectDir,
      views: 'components/views',
      themes: 'design/themes',
      icons: 'design/icons',
      commands: 'design/commands',
      activation: 'design/activation.ts',
      configuration: 'design/configuration.ts'
    })

    expect(result.views[0]).toMatchObject({entry: 'views/player/index.html'})
    expect(result.themes[0]?.id).toBe('ocean')
    expect(result.activationEvents).toBeUndefined()
    expect(result.configuration).toBeUndefined()
  })

  it('rejects duplicate view ids', async () => {
    await write('src/views/one/index.html', '<title>One</title>')
    await write('src/views/one/view.config.ts', "export default {kind: 'view', id: 'same'}\n")
    await write('src/views/two/index.html', '<title>Two</title>')
    await write('src/views/two/view.config.ts', "export default {kind: 'view', id: 'same'}\n")

    await expect(discoverContributions({projectDir})).rejects.toThrow(/duplicate value: same/)
  })

  it('rejects a view without index.html', async () => {
    await write('src/views/player/view.config.ts', "export default {kind: 'view'}\n")

    await expect(discoverContributions({projectDir})).rejects.toThrow(/Missing view entry/)
  })

  it('rejects unknown view kinds and presentations', async () => {
    await write('src/views/player/index.html', '<title>Player</title>')
    await write('src/views/player/view.config.ts', "export default {kind: 'page'}\n")
    await expect(discoverContributions({projectDir})).rejects.toThrow(/kind must be one of: view/)

    await write('src/views/player/view.config.ts', "export default {kind: 'view', presentation: 'tab'}\n")
    await expect(discoverContributions({projectDir})).rejects.toThrow(/presentation must be one of/)
  })

  it('requires convention modules to have a default export', async () => {
    await write('src/themes/ocean.ts', "export const theme = {kind: 'theme', title: 'Ocean'}\n")

    await expect(discoverContributions({projectDir})).rejects.toThrow(/must have a default export/)
  })
})

const standardHeader =
  "import {Button, Text} from '@bilimusic/plugin-ui/preact'\n" +
  "import {defineStandardView} from '@bilimusic/vite-bmplugin/view'\n"

function standardSource(fields: string): string {
  return `${standardHeader}\nexport default defineStandardView({${fields}, ui: () => null})\n`
}

describe('standard view discovery', () => {
  it('discovers a merged ui.* module and extracts its runtime module', async () => {
    await write(
      'src/views/settings/ui.tsx',
      standardSource("title: '知识库设置', registration: 'settings', components: [Button, Text]")
    )

    const result = await discoverContributions({projectDir})

    expect(result.views).toEqual([
      {
        id: 'settings',
        title: '知识库设置',
        presentation: 'page',
        renderer: 'standard',
        registration: 'settings',
        uiEntry: 'code/settings/ui.js',
        components: ['Button', 'Text']
      }
    ])
    expect(result.standardPages).toHaveLength(1)
    expect(result.standardPages[0]).toMatchObject({
      id: 'settings',
      uiEntry: 'code/settings/ui.js',
      source: join(projectDir, 'src/views/settings/ui.tsx')
    })
    expect(result.standardPages[0]?.runtime).toContain('export default __bmplugin_preactView')
  })

  it('lets view.config.ts override metadata and unions components', async () => {
    await write('src/views/settings/ui.tsx', standardSource('components: [Text]'))
    await write(
      'src/views/settings/view.config.ts',
      "const Button = Object.assign(() => null, {displayName: 'Button'})\n" +
        "export default {kind: 'view', id: 'prefs', title: 'Preferences', components: [Button]}\n"
    )

    const result = await discoverContributions({projectDir})

    expect(result.views[0]).toMatchObject({
      id: 'prefs',
      title: 'Preferences',
      renderer: 'standard',
      registration: 'prefs',
      uiEntry: 'code/settings/ui.js',
      components: ['Button', 'Text']
    })
  })

  it('discovers a flat standard view module', async () => {
    await write('src/views/home.tsx', standardSource("title: 'Home', components: [Button]"))

    const result = await discoverContributions({projectDir})

    expect(result.views).toEqual([
      {
        id: 'home',
        title: 'Home',
        presentation: 'page',
        renderer: 'standard',
        registration: 'home',
        uiEntry: 'code/home/ui.js',
        components: ['Button']
      }
    ])
    expect(result.standardPages[0]?.source).toBe(join(projectDir, 'src/views/home.tsx'))
  })

  it('rejects a directory with both renderers or multiple ui modules', async () => {
    await write('src/views/home/index.html', '<title>Home</title>')
    await write('src/views/home/ui.tsx', standardSource('components: [Button]'))
    await expect(discoverContributions({projectDir})).rejects.toThrow(/both index.html and ui.tsx/)

    await rm(join(projectDir, 'src/views/home/index.html'))
    await write('src/views/home/ui.ts', standardSource('components: [Button]'))
    await expect(discoverContributions({projectDir})).rejects.toThrow(/multiple standard UI modules/)
  })

  it('rejects renderer mismatches and missing standard modules', async () => {
    await write('src/views/home/ui.tsx', standardSource('components: [Button]'))
    await write('src/views/home/view.config.ts', "export default {kind: 'view', renderer: 'webview'}\n")
    await expect(discoverContributions({projectDir})).rejects.toThrow(/declares renderer 'webview'/)

    await rm(join(projectDir, 'src/views/home/ui.tsx'))
    await write('src/views/home/view.config.ts', "export default {kind: 'view', renderer: 'standard'}\n")
    await expect(discoverContributions({projectDir})).rejects.toThrow(/has no ui\.\* module/)

    await rm(join(projectDir, 'src/views/home/view.config.ts'))
    await write('src/views/home/index.html', '<title>Home</title>')
    await write('src/views/home/view.config.ts', "export default {kind: 'view', renderer: 'standard'}\n")
    await expect(discoverContributions({projectDir})).rejects.toThrow(
      /declares renderer 'standard' but contains index\.html/
    )
  })

  it('rejects unknown components in view.config.ts', async () => {
    await write('src/views/home/ui.tsx', standardSource('components: [Button]'))
    await write('src/views/home/view.config.ts', "export default {kind: 'view', components: ['Nope']}\n")
    await expect(discoverContributions({projectDir})).rejects.toThrow(/not a host component: Nope/)
  })

  it('ignores colocated flat tests and underscore-prefixed files', async () => {
    await write('src/views/home.tsx', standardSource("title: 'Home', components: [Button]"))
    await write('src/views/home.test.tsx', 'not a view\n')
    await write('src/views/home.spec.tsx', 'not a view\n')
    await write('src/views/_draft.tsx', 'not a view\n')

    const result = await discoverContributions({projectDir})

    expect(result.views.map(view => view.id)).toEqual(['home'])
  })

  it('collects host components used by local component modules', async () => {
    await write(
      'src/views/home/ui.tsx',
      [
        "import {Stack} from '@bilimusic/plugin-ui/preact'",
        "import {defineStandardView} from '@bilimusic/vite-bmplugin/view'",
        "import type {IconReference} from '@bilimusic/plugin-ui/preact'",
        "import {Unused} from './Unused.tsx'",
        "import {Header} from './Header'",
        "import {Footer} from './parts'",
        'function App() { return <Stack><Header /><Footer /></Stack> }',
        'export default defineStandardView({ui: App})',
        ''
      ].join('\n')
    )
    await write(
      'src/views/home/Header.tsx',
      [
        "import {Button, Grid, Text} from '@bilimusic/plugin-ui/preact'",
        'export function Header() { return <Button label="Refresh"><Text value="Title" /></Button> }',
        ''
      ].join('\n')
    )
    await write(
      'src/views/home/parts/index.tsx',
      [
        "import {components} from '@bilimusic/plugin-ui/preact'",
        'export function Footer() { return <components.Text value="Footer" /> }',
        ''
      ].join('\n')
    )
    await write(
      'src/views/home/Unused.tsx',
      "import {Grid} from '@bilimusic/plugin-ui/preact'\nexport function Unused() { return <Grid columns={2} /> }\n"
    )

    const result = await discoverContributions({projectDir})

    expect(firstStandardComponents(result)).toEqual(['Stack', 'Button', 'Text'])
  })

  it('auto-discovers components imported and used in TSX templates only', async () => {
    const source = [
      "import {Button, Text, components, Grid} from '@bilimusic/plugin-ui/preact'",
      "import {defineStandardView} from '@bilimusic/vite-bmplugin/view'",
      "import {Unused} from './Unused.tsx'",
      'const {Menu, Tabs} = components',
      'function App() { return <Button label="Play"><Text value="Title" /><Menu items={[]} /></Button> }',
      'export default defineStandardView({COMPONENTS ui: App})',
      ''
    ].join('\n')
    await write(
      'src/views/home/Unused.tsx',
      "import {Grid} from '@bilimusic/plugin-ui/preact'\nexport function Unused() { return <Grid columns={2} /> }\n"
    )
    await write('src/views/home/ui.tsx', source.replace('COMPONENTS ', ''))
    expect(firstStandardComponents(await discoverContributions({projectDir}))).toEqual(['Button', 'Text', 'Menu'])

    await write('src/views/home/ui.tsx', source.replace('COMPONENTS', 'components: true,'))
    expect(firstStandardComponents(await discoverContributions({projectDir}))).toEqual(['Button', 'Text', 'Menu'])
  })

  it('disables auto-discovery for explicit arrays and false', async () => {
    const source = [
      "import {Button, Stack} from '@bilimusic/plugin-ui/preact'",
      "import {defineStandardView} from '@bilimusic/vite-bmplugin/view'",
      "import {Header} from './Header.tsx'",
      'function App() { return <Stack><Header /><Button label="x" /></Stack> }',
      'export default defineStandardView({COMPONENTS ui: App})',
      ''
    ].join('\n')
    await write(
      'src/views/home/Header.tsx',
      'import {Text} from \'@bilimusic/plugin-ui/preact\'\nexport function Header() { return <Text value="h" /> }\n'
    )
    await write('src/views/home/ui.tsx', source.replace('COMPONENTS', 'components: [Button],'))
    expect(firstStandardComponents(await discoverContributions({projectDir}))).toEqual(['Button'])

    await write('src/views/home/ui.tsx', source.replace('COMPONENTS', 'components: false,'))
    expect((await discoverContributions({projectDir})).views[0]).not.toHaveProperty('components')

    await write(
      'src/views/home/ui.tsx',
      [
        "import {Stack} from '@bilimusic/plugin-ui/preact'",
        "import {defineStandardView} from '@bilimusic/vite-bmplugin/view'",
        "import {Missing} from './Missing.tsx'",
        'function App() { return <Stack><Missing /></Stack> }',
        'export default defineStandardView({components: false, ui: App})',
        ''
      ].join('\n')
    )
    expect((await discoverContributions({projectDir})).views[0]).not.toHaveProperty('components')
  })

  it('merges view.config.ts component modes with the ui module', async () => {
    await write('src/views/home/ui.tsx', standardSource("title: 'Home'"))
    await write('src/views/home/view.config.ts', "export default {kind: 'view', components: ['Button']}\n")
    expect(firstStandardComponents(await discoverContributions({projectDir}))).toEqual(['Button'])

    await write('src/views/home/view.config.ts', "export default {kind: 'view', components: false}\n")
    expect((await discoverContributions({projectDir})).views[0]).not.toHaveProperty('components')

    await write('src/views/home/view.config.ts', "export default {kind: 'view', components: true}\n")
    await expect(discoverContributions({projectDir})).rejects.toThrow(/no host components were discovered/)
  })

  it('rejects unknown host components in local component modules', async () => {
    await write(
      'src/views/home/ui.tsx',
      [
        "import {Stack} from '@bilimusic/plugin-ui/preact'",
        "import {defineStandardView} from '@bilimusic/vite-bmplugin/view'",
        "import {Header} from './Header.tsx'",
        'function App() { return <Stack><Header /></Stack> }',
        'export default defineStandardView({components: true, ui: App})',
        ''
      ].join('\n')
    )
    await write(
      'src/views/home/Header.tsx',
      "import {Nope} from '@bilimusic/plugin-ui/preact'\nexport function Header() { return <Nope /> }\n"
    )

    await expect(discoverContributions({projectDir})).rejects.toThrow(
      /src\/views\/home\/Header\.tsx: unknown host component Nope/
    )
  })

  it('reports unresolved relative imports from standard UI modules', async () => {
    await write(
      'src/views/home/ui.tsx',
      [
        "import {Stack} from '@bilimusic/plugin-ui/preact'",
        "import {defineStandardView} from '@bilimusic/vite-bmplugin/view'",
        "import {Header} from './Missing.tsx'",
        'function App() { return <Stack><Header /></Stack> }',
        'export default defineStandardView({components: true, ui: App})',
        ''
      ].join('\n')
    )

    await expect(discoverContributions({projectDir})).rejects.toThrow(/cannot resolve local import '\.\/Missing\.tsx'/)
  })

  it('rejects ui.* at the views root', async () => {
    await write('src/views/ui.tsx', standardSource('components: [Button]'))
    await expect(discoverContributions({projectDir})).rejects.toThrow(/cannot contain ui\.tsx at the root/)
  })
})
