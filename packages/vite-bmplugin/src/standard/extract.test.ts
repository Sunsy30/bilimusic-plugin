import {decode} from '@jridgewell/sourcemap-codec'
import {describe, expect, it} from 'vitest'
import {extractStandardView} from './extract.js'

const header = `import {Button, Grid, Stack, Text, components} from '@bilimusic/plugin-ui/preact'\nimport {defineStandardView} from '@bilimusic/vite-bmplugin/view'\n`

describe('extractStandardView', () => {
  it('splits merged metadata from the runtime module', () => {
    const source = `${header}
const initial = {title: '知识库设置'}

function App({state}: {state: {title: string}}) {
  return (
    <Stack>
      <Text>{state.title}</Text>
      <Button>Save</Button>
    </Stack>
  )
}

export default defineStandardView({
  title: initial.title,
  registration: 'settings',
  components: [Button, Text, components.Stack],
  ui: App
})
`
    const extracted = extractStandardView('src/views/settings/ui.tsx', source)
    expect(extracted.metadata).toEqual({
      title: '知识库设置',
      registration: 'settings',
      components: ['Button', 'Text', 'Stack']
    })
    expect(extracted.runtime).toContain('function App')
    expect(extracted.runtime).toContain("from '@bilimusic/plugin-ui/preact'")
    expect(extracted.runtime).toContain('export default __bmplugin_preactView(App)')
    expect(extracted.runtime).not.toContain('defineStandardView')
    expect(extracted.runtime).not.toContain('initial')
  })

  it('maps every kept runtime line back to the merged module', () => {
    const source = `${header}
const initial = {title: 'Settings'}

function App() {
  return <Text>{initial.title}</Text>
}

export default defineStandardView({title: initial.title, components: [Text], ui: App})
`
    const extracted = extractStandardView('src/views/settings/ui.tsx', source)
    expect(extracted.runtimeMap.sources).toEqual(['src/views/settings/ui.tsx'])
    expect(extracted.runtimeMap.sourcesContent).toEqual([source])
    expect(extracted.runtimeMap.mappings).not.toBe('')
    const decoded = decode(extracted.runtimeMap.mappings)
    const lines = extracted.runtime.split('\n')
    const sourceLines = source.split('\n')
    const originalLine = sourceLines.findIndex(line => line.includes('function App'))
    const runtimeLine = lines.findIndex(line => line.includes('function App'))
    expect(originalLine).toBeGreaterThanOrEqual(0)
    const segment = decoded[runtimeLine]?.[0]
    expect(segment?.[2]).toBe(originalLine)
    expect(segment?.[3]).toBe(0)
  })

  it('resolves component objects, aliases and destructuring', () => {
    const source = `${header}
const {Button, Grid} = components
const Menu = components.Menu

export default defineStandardView({
  components: [Button, Grid, Menu, 'Status'],
  ui: () => null
})
`
    const extracted = extractStandardView('src/views/home/ui.tsx', source)
    expect(extracted.metadata.components).toEqual(['Button', 'Grid', 'Menu', 'Status'])
  })

  it('keeps an existing preactView call instead of wrapping it', () => {
    const source = `import {Button, preactView} from '@bilimusic/plugin-ui/preact'
import {defineStandardView} from '@bilimusic/vite-bmplugin/view'

function App() {
  return <Button>Save</Button>
}

export default defineStandardView({components: [Button], ui: preactView(App)})
`
    const extracted = extractStandardView('src/views/home/ui.tsx', source)
    expect(extracted.runtime).toContain('export default preactView(App)')
    expect(extracted.runtime).not.toContain('__bmplugin_preactView')
  })

  it('parses components auto-discovery switches', () => {
    const base = `${header}\nexport default defineStandardView({`
    expect(extractStandardView('ui.tsx', `${base}ui: () => null})`).metadata).toEqual({autoComponents: true})
    expect(extractStandardView('ui.tsx', `${base}components: true, ui: () => null})`).metadata).toEqual({
      autoComponents: true
    })
    expect(extractStandardView('ui.tsx', `${base}components: false, ui: () => null})`).metadata).toEqual({})
    expect(() => extractStandardView('ui.tsx', `${base}components: 1, ui: () => null})`)).toThrow(
      /components must be an array literal, true or false/
    )
  })

  it('rejects unknown components and non-static metadata', () => {
    const base = `${header}\nexport default defineStandardView({`
    expect(() => extractStandardView('ui.tsx', `${base}components: ['Nope'], ui: () => null})`)).toThrow(
      /Unknown host component/
    )
    expect(() =>
      extractStandardView('ui.tsx', `${base}components: [Button], title: process.env.TITLE, ui: () => null})`)
    ).toThrow(/must be a literal or a top-level const/)
    expect(() => extractStandardView('ui.tsx', `${base}components: [Button], ui: () => null, metadata: {}})`)).toThrow(
      /unknown field/
    )
  })

  it('emits const components before the default export', () => {
    const source = `${header}
const App = () => <Text>hi</Text>

export default defineStandardView({components: [Text], ui: App})
`
    const runtime = extractStandardView('src/views/home/ui.tsx', source).runtime
    expect(runtime.indexOf('const App')).toBeLessThan(runtime.indexOf('export default __bmplugin_preactView(App)'))
    expect(runtime).not.toMatch(/^App$/mu)
  })

  it('keeps reachable declarations in source order', () => {
    const source = `${header}
const palette = {fg: '#fff'}
const theme = {text: palette.fg}

function App() {
  return <Text>{theme.text}</Text>
}

export default defineStandardView({components: [Text], ui: App})
`
    const runtime = extractStandardView('src/views/home/ui.tsx', source).runtime
    const palette = runtime.indexOf('const palette')
    const theme = runtime.indexOf('const theme')
    const app = runtime.indexOf('function App')
    expect(palette).toBeGreaterThanOrEqual(0)
    expect(palette).toBeLessThan(theme)
    expect(theme).toBeLessThan(app)
  })

  it('follows rest, default and nested destructuring bindings', () => {
    const source = `${header}
const list = ['a', 'b']
const [first, ...others] = list
const settings = {title: 'ready'}
const {title = 'fallback'} = settings
const {nested: {label}} = {nested: {label: 'ok'}}

function App() {
  return <Text>{first + others.length + title + label}</Text>
}

export default defineStandardView({components: [Text], ui: App})
`
    const runtime = extractStandardView('src/views/home/ui.tsx', source).runtime
    expect(runtime).toContain('const [first, ...others] = list')
    expect(runtime).toContain('const {title = ')
    expect(runtime).toContain('const {nested: {label}}')
  })

  it('wraps an inline class component', () => {
    const source = `${header}
export default defineStandardView({
  components: [Text],
  ui: class App {
    render() {
      return <Text>hi</Text>
    }
  }
})
`
    const runtime = extractStandardView('src/views/home/ui.tsx', source).runtime
    expect(runtime).toContain('export default __bmplugin_preactView(class App')
  })

  it('does not leak loop bindings into the enclosing scope', () => {
    const source = `${header}
const item = {label: 'x'}

function App() {
  for (const item of []) {
  }
  return <Text>{item.label}</Text>
}

export default defineStandardView({components: [Text], ui: App})
`
    const runtime = extractStandardView('src/views/home/ui.tsx', source).runtime
    expect(runtime).toContain('const item = {label:')
  })

  it('rejects reachable TypeScript enums and namespaces', () => {
    const source = `${header}
enum Mode {
  A
}

function App() {
  return <Text>{Mode.A}</Text>
}

export default defineStandardView({components: [Text], ui: App})
`
    expect(() => extractStandardView('src/views/home/ui.tsx', source)).toThrow(/cannot use TSEnumDeclaration/)
  })

  it('does not pull declarations from comments, strings or property names', () => {
    const source = `import {Button, Text} from '@bilimusic/plugin-ui/preact'
import {Grid} from '@bilimusic/plugin-ui/preact'
import {defineStandardView} from '@bilimusic/vite-bmplugin/view'

// Grid is mentioned in a comment but never used.
const unused = 'Grid is a string'
const title = 'unused top-level title'

function App({state}: {state: {title: string}}) {
  return <Text>{state.title}</Text>
}

export default defineStandardView({components: [Button, Text], ui: App})
`
    const runtime = extractStandardView('src/views/home/ui.tsx', source).runtime
    expect(runtime).not.toContain('const unused')
    expect(runtime).not.toContain('const title')
    expect(runtime).not.toContain('import {Grid}')
  })

  it('requires ui to be a component expression', () => {
    const base = `${header}\nexport default defineStandardView({components: [Button], ui: `
    expect(() => extractStandardView('ui.tsx', `${base}<App />})`)).toThrow(/must be a Preact component/)
    expect(() => extractStandardView('ui.tsx', `${base}'App'})`)).toThrow(/must be a Preact component/)
    expect(() => extractStandardView('ui.tsx', `${base}null})`)).toThrow(/must be a Preact component/)
  })

  it('validates host icon slots and plugin icon ids', () => {
    const source = (icon: string): string => `${header}
export default defineStandardView({
  components: [Button],
  icon: ${icon},
  ui: () => null
})
`
    expect(() => extractStandardView('ui.tsx', source("{kind: 'host', id: 'Media/Play'}"))).toThrow(
      /icon\.id must be a host icon slot/
    )
    expect(() => extractStandardView('ui.tsx', source("{kind: 'host', id: 'media-play'}"))).toThrow(
      /icon\.id must be a host icon slot/
    )
    expect(() => extractStandardView('ui.tsx', source("{kind: 'plugin', id: 'Media/Play'}"))).toThrow(
      /icon\.id must match/
    )
    expect(extractStandardView('ui.tsx', source("{kind: 'host', id: 'calendar-days'}")).metadata.icon).toEqual({
      kind: 'host',
      id: 'calendar-days'
    })
  })

  it('accepts as const arguments and rejects objective spread', () => {
    const source = `${header}
export default defineStandardView({components: [Button], ui: () => null} as const)
`
    expect(extractStandardView('ui.tsx', source).metadata.components).toEqual(['Button'])
    expect(() =>
      extractStandardView(
        'ui.tsx',
        `${header}const base = {components: [Button]}\nexport default defineStandardView({...base, ui: () => null})`
      )
    ).toThrow(/cannot use spread/)
  })

  it('rejects renderer in merged files', () => {
    const source = `${header}\nexport default defineStandardView({renderer: 'standard', components: [Button], ui: () => null})`
    expect(() => extractStandardView('ui.tsx', source)).toThrow(/unknown field/)
  })

  it('requires defineStandardView as the default export', () => {
    expect(() => extractStandardView('ui.tsx', 'export default 1')).toThrow(/must default-export defineStandardView/)
    expect(() =>
      extractStandardView(
        'ui.tsx',
        `const defineStandardView = (value: unknown): unknown => value\nexport default defineStandardView({components: ['Button'], ui: () => null})`
      )
    ).toThrow(/must import defineStandardView/)
    expect(() =>
      extractStandardView(
        'ui.tsx',
        `import {defineStandardView} from 'other'\nexport default defineStandardView({components: ['Button'], ui: () => null})`
      )
    ).toThrow(/must import defineStandardView/)
  })

  it('rejects side-effect imports and parse errors', () => {
    expect(() =>
      extractStandardView(
        'ui.tsx',
        `${header}import './styles.css'\nexport default defineStandardView({components: [Button], ui: () => null})`
      )
    ).toThrow(/side-effect imports/)
    expect(() => extractStandardView('ui.tsx', 'export default defineStandardView({')).toThrow(/Failed to parse/)
  })
})
