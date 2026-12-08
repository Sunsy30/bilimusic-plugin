import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {readPluginArchive} from '@bilimusic/plugin-tools/core'
import {createBuilder} from 'vite'
import {afterEach, describe, expect, it} from 'vitest'
import {bilimusic} from './index.js'

const roots: string[] = []

// A 1x1 PNG: the adapter validates referenced theme assets, not just paths.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

async function write(root: string, relativePath: string, content: string | Uint8Array): Promise<void> {
  const file = join(root, relativePath)
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content)
}

async function fixture(files: Record<string, string | Uint8Array>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'vite-bmplugin-resources-'))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) await write(root, path, content)
  return root
}

async function runBuild(root: string): Promise<void> {
  const builder = await createBuilder({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [bilimusic()]
  })
  await builder.buildApp()
}

async function archiveFor(root: string) {
  const bytes = new Uint8Array(await readFile(join(root, 'dist/plugin/production/author.resources-1.0.0.bmplugin')))
  return readPluginArchive(bytes)
}

function text(files: Map<string, Uint8Array>, path: string): string {
  const file = files.get(path)
  if (file === undefined) throw new Error(`expected ${path} in the archive`)
  return new TextDecoder().decode(file)
}

const base = {
  'package.json': '{"name": "author.resources", "version": "1.0.0", "type": "module"}\n',
  'bmplugin.config.ts': "export default {manifest: {id: 'author.resources'}}\n",
  'src/themes/ocean.ts':
    "export default {kind: 'theme', title: 'Ocean', light: {background: '#ffffff'}, backgrounds: {app: 'themes/app.png'}}\n",
  'src/icons/atom.ts': "export default {kind: 'icon-theme', title: 'Atom', icons: {play: ['M8 5v14l11-7Z']}}\n",
  'assets/logo.txt': 'logo\n',
  LICENSE: 'root license\n'
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})))
})

describe('bilimusic resource build', () => {
  it('writes theme and icon documents, copies resources, and stays manifest-only', async () => {
    const root = await fixture({...base, 'src/themes/app.png': PNG})
    await runBuild(root)

    const archive = await archiveFor(root)
    const files = [...archive.files.keys()].sort((left, right) => left.localeCompare(right))
    expect(files).toEqual([
      'assets/logo.txt',
      'icons/atom.json',
      'manifest.json',
      'themes/app.png',
      'themes/ocean.json'
    ])
    expect(archive.manifest.entry).toBeNull()
    expect(archive.manifest.contributes?.themes).toEqual([{id: 'ocean', title: 'Ocean', entry: 'themes/ocean.json'}])
    expect(archive.manifest.contributes?.iconThemes).toEqual([{id: 'atom', title: 'Atom', entry: 'icons/atom.json'}])
    expect(JSON.parse(text(archive.files, 'themes/ocean.json'))).toEqual({
      light: {background: '#ffffff'},
      backgrounds: {app: 'themes/app.png'}
    })
    expect(JSON.parse(text(archive.files, 'icons/atom.json'))).toEqual({
      format: 'vector-v1',
      icons: {play: ['M8 5v14l11-7Z']}
    })
    expect(text(archive.files, 'assets/logo.txt')).toBe('logo\n')
  })

  it('rejects a theme that references a missing asset', async () => {
    const root = await fixture(base)
    await expect(runBuild(root)).rejects.toThrow(/references a missing asset: themes\/app\.png/)
  })

  it('rejects a theme asset that is not valid for its slot', async () => {
    const root = await fixture({...base, 'src/themes/app.png': 'not a png'})
    await expect(runBuild(root)).rejects.toThrow(/not a valid backgrounds asset: themes\/app\.png/)
  })

  it('lets a generated theme document win over a same-named source JSON file', async () => {
    const root = await fixture({
      ...base,
      'src/themes/app.png': PNG,
      'src/themes/ocean.json': '{"light": {"background": "#000000"}}\n'
    })
    await runBuild(root)

    const archive = await archiveFor(root)
    expect(JSON.parse(text(archive.files, 'themes/ocean.json'))).toEqual({
      light: {background: '#ffffff'},
      backgrounds: {app: 'themes/app.png'}
    })
  })
})
