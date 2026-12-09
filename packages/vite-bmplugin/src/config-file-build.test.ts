import {execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readPluginArchive} from '@bilimusic/plugin-tools/core'
import {createBuilder} from 'vite'
import {afterEach, beforeAll, describe, expect, it} from 'vitest'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const tsc = join(packageRoot, 'node_modules/typescript/bin/tsc')
const roots: string[] = []

async function write(root: string, relativePath: string, content: string): Promise<void> {
  const file = join(root, relativePath)
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content, 'utf8')
}

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(packageRoot, '.tmp-config-build-'))
  roots.push(root)
  await mkdir(join(root, 'node_modules/@bilimusic'), {recursive: true})
  await symlink(
    packageRoot,
    join(root, 'node_modules/@bilimusic/vite-bmplugin'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  await write(
    root,
    'vite.config.ts',
    `import {defineConfig} from 'vite'
import {bilimusic} from '@bilimusic/vite-bmplugin'

export default defineConfig({
  plugins: [bilimusic()]
})
`
  )
  await write(root, 'package.json', '{"name": "author.config", "version": "1.0.0", "type": "module"}\n')
  await write(root, 'bmplugin.config.ts', "export default {manifest: {id: 'author.config'}}\n")
  await write(root, 'src/main.ts', 'export function activate(): void {}\n')
  await write(root, 'src/views/home/view.config.ts', "export default {kind: 'view', title: 'Home'}\n")
  await write(
    root,
    'src/views/home/index.html',
    '<!doctype html>\n<html><head><title>Home</title></head><body><div id="app"></div><script type="module" src="./main.ts"></script></body></html>\n'
  )
  await write(root, 'src/views/home/main.ts', "document.body.dataset.ready = 'yes'\n")
  return root
}

beforeAll(() => {
  // A config file imports the published entry points, so they must be built first.
  if (!existsSync(tsc)) throw new Error(`missing TypeScript at ${tsc}`)
  execFileSync(process.execPath, [tsc, '-p', join(packageRoot, 'tsconfig.build.json')], {stdio: 'pipe'})
}, 120_000)

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})))
})

describe('config-file builds', () => {
  it('builds every environment from a vite.config.ts that imports the adapter', async () => {
    const root = await fixture()
    const builder = await createBuilder({root, configFile: join(root, 'vite.config.ts'), logLevel: 'silent'})
    await builder.buildApp()

    const archiveDirectory = join(root, 'dist/plugin/production')
    const archives = (await readdir(archiveDirectory)).filter(file => file.endsWith('.bmplugin'))
    expect(archives).toHaveLength(1)
    const bytes = new Uint8Array(await readFile(join(archiveDirectory, archives[0] ?? '')))
    const archive = readPluginArchive(bytes)
    expect(archive.manifest.id).toBe('author.config')
    expect(archive.files.has('views/home/index.html')).toBe(true)
    expect(Object.keys(builder.environments).sort((left, right) => left.localeCompare(right))).toEqual([
      'client',
      'views'
    ])
  }, 120_000)
})
