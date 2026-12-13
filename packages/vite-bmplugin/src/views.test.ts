import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'
import type {ViewContribution} from './contract.js'
import {hasViewEntries, loadViewHtml, planViewBuild, resolveViewImport, viewBuildTargets} from './views.js'

let projectDir: string

async function write(relativePath: string, content: string): Promise<void> {
  const file = join(projectDir, relativePath)
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content, 'utf8')
}

function view(entry: string, id = 'home'): ViewContribution {
  return {id, title: 'Home', entry, presentation: 'page'}
}

beforeEach(async () => {
  projectDir = await mkdtemp(join(tmpdir(), 'vite-bmplugin-views-'))
})

afterEach(async () => {
  await rm(projectDir, {recursive: true, force: true})
})

describe('viewBuildTargets', () => {
  it('reads targets from the SDK table for every platform', () => {
    expect(viewBuildTargets(['windows'])).toEqual(['chrome105'])
    expect(viewBuildTargets(['macos', 'linux'])).toEqual(['safari15'])
    expect(viewBuildTargets(['ios'])).toEqual(['ios15'])
    expect(viewBuildTargets(['android'])).toEqual(['chrome91'])
    expect(viewBuildTargets(['car'])).toEqual(['chrome66'])
    expect(viewBuildTargets(['harmony'])).toEqual(['chrome114'])
  })

  it('keeps the oldest target for each browser across platforms', () => {
    expect(viewBuildTargets(['windows', 'macos', 'android', 'ios'])).toEqual(['chrome91', 'ios15', 'safari15'])
    expect(viewBuildTargets(['windows', 'android', 'harmony', 'car'])).toEqual(['chrome66'])
  })
})

describe('hasViewEntries', () => {
  it('treats flat standard views as entries only at the views root', async () => {
    await write('src/views/nested/home.tsx', 'export default 1\n')
    expect(hasViewEntries(join(projectDir, 'src/views'))).toBe(false)

    await write('src/views/home.tsx', 'export default 1\n')
    expect(hasViewEntries(join(projectDir, 'src/views'))).toBe(true)
  })

  it('ignores colocated tests and underscore-prefixed files', async () => {
    await write('src/views/home.test.tsx', 'export default 1\n')
    await write('src/views/home.spec.tsx', 'export default 1\n')
    await write('src/views/_draft.tsx', 'export default 1\n')
    expect(hasViewEntries(join(projectDir, 'src/views'))).toBe(false)
  })

  it('finds directory views and config files at any depth', async () => {
    await write('src/views/settings/advanced/ui.tsx', 'export default 1\n')
    expect(hasViewEntries(join(projectDir, 'src/views'))).toBe(true)
  })
})

describe('planViewBuild', () => {
  it('maps manifest entries to virtual ids and real sources', async () => {
    await write('src/views/home/index.html', '<title>Home</title>\n')
    await write('src/views/settings/advanced/index.html', '<title>Advanced</title>\n')
    const plan = planViewBuild(projectDir, join(projectDir, 'src/views'), [
      view('views/home/index.html'),
      view('views/settings/advanced/index.html', 'advanced')
    ])
    expect(plan.entries.map(entry => entry.entry)).toEqual([
      'views/home/index.html',
      'views/settings/advanced/index.html'
    ])
    expect(plan.entries[0]?.id).toBe(join(projectDir, 'views/home/index.html'))
    expect(plan.entries[0]?.source).toBe(join(projectDir, 'src/views/home/index.html'))
    expect(plan.entries[1]?.id).toBe(join(projectDir, 'views/settings/advanced/index.html'))
  })

  it('rejects entries outside the fixed view layout', async () => {
    await write('src/views/home/index.html', '<title>Home</title>\n')
    expect(() => planViewBuild(projectDir, join(projectDir, 'src/views'), [view('views/home.html')])).toThrow(
      /must be views\/<directory>\/index\.html/
    )
    expect(() => planViewBuild(projectDir, join(projectDir, 'src/views'), [view('other/home/index.html')])).toThrow(
      /must be views\/<directory>\/index\.html/
    )
  })

  it('fails when the declared view has no HTML source', () => {
    expect(() => planViewBuild(projectDir, join(projectDir, 'src/views'), [view('views/home/index.html')])).toThrow(
      /Missing view entry/
    )
  })
})

describe('view modules', () => {
  it('remaps relative imports to the real source tree', async () => {
    await write('src/views/home/index.html', '<title>Home</title>\n')
    await write('src/views/home/main.ts', 'export const value = 1\n')
    await write('src/shared/util.ts', 'export const shared = 1\n')
    const plan = planViewBuild(projectDir, join(projectDir, 'src/views'), [view('views/home/index.html')])
    const html = plan.entries[0]
    if (html === undefined) throw new Error('expected a view entry')
    expect(resolveViewImport(plan, html.id, './main.ts')).toBe(join(projectDir, 'src/views/home/main.ts'))
    expect(resolveViewImport(plan, html.id, './main')).toBe(join(projectDir, 'src/views/home/main.ts'))
    expect(resolveViewImport(plan, html.id, '../../shared/util.ts')).toBe(join(projectDir, 'src/shared/util.ts'))
    expect(resolveViewImport(plan, html.id, './main.ts?raw')).toBe(`${join(projectDir, 'src/views/home/main.ts')}?raw`)
    expect(resolveViewImport(plan, html.id, '@bilimusic/plugin-sdk')).toBeUndefined()
  })

  it('fails when an imported view module does not exist', async () => {
    await write('src/views/home/index.html', '<title>Home</title>\n')
    const plan = planViewBuild(projectDir, join(projectDir, 'src/views'), [view('views/home/index.html')])
    const html = plan.entries[0]
    if (html === undefined) throw new Error('expected a view entry')
    expect(() => resolveViewImport(plan, html.id, './missing.ts')).toThrow(/Cannot resolve view module/)
  })

  it('loads the real HTML for virtual ids and ignores proxy ids', async () => {
    await write('src/views/home/index.html', '<title>Home</title>\n')
    const plan = planViewBuild(projectDir, join(projectDir, 'src/views'), [view('views/home/index.html')])
    const html = plan.entries[0]
    if (html === undefined) throw new Error('expected a view entry')
    await expect(loadViewHtml(plan, html.id)).resolves.toContain('<title>Home</title>')
    await expect(loadViewHtml(plan, `${html.id}?html-proxy&index=0.js`)).resolves.toBeUndefined()
    await expect(loadViewHtml(plan, join(projectDir, 'views/other/index.html'))).resolves.toBeUndefined()
  })
})
