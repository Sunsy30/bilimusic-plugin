import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import type {CommandRunner, PublishDependencies} from '@bilimusic/plugin-tools/core'
import {buildPluginArchive} from '@bilimusic/plugin-tools/core'
import {afterEach, describe, expect, it} from 'vitest'
import {publishProject} from './publish.js'

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
const packageJson = {
  name: '@example/tool',
  type: 'module',
  version: '1.0.0',
  description: 'Demo tool',
  keywords: ['demo'],
  repository: 'git+https://github.com/example/tool.git',
  bugs: {url: 'https://github.com/example/tool/issues'}
}
const manifest = {
  format: 'bmplugin/1',
  id: 'author.tool',
  version: '1.0.0',
  hostApiVersion: 2,
  minAppVersion: '0.5.2',
  platforms: ['windows'],
  entry: null,
  permissions: []
}

function archiveBytes(): Uint8Array {
  return buildPluginArchive([
    ['manifest.json', Buffer.from(JSON.stringify(manifest))],
    ['code/main.js', Buffer.from('demo')]
  ])
}

async function write(root: string, path: string, contents: string | Uint8Array): Promise<void> {
  const file = join(root, path)
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, contents)
}

async function project(): Promise<{root: string; registry: string; archive: Uint8Array}> {
  const root = await mkdtemp(join(tmpdir(), 'vite-bmplugin-publish-'))
  const registry = await mkdtemp(join(tmpdir(), 'vite-bmplugin-registry-'))
  await write(root, 'package.json', `${JSON.stringify(packageJson)}\n`)
  await write(
    root,
    'bmplugin.config.ts',
    "export default {manifest: {id: 'author.tool'}, marketplace: {category: 'tool'}}\n"
  )
  await write(root, 'marketplace/icon.png', png)
  await write(root, 'marketplace/screenshots/01-home.png', png)
  const archive = archiveBytes()
  await write(root, 'dist/plugin/production/author.tool-1.0.0.bmplugin', archive)
  return {root, registry, archive}
}

function assetResponse(bytes: Uint8Array): Response {
  const body = new ArrayBuffer(bytes.length)
  new Uint8Array(body).set(bytes)
  return new Response(body, {status: 200, headers: {'content-length': String(bytes.length)}})
}

function ghStub(onPr: () => void): CommandRunner {
  return async (args, options = {}) => {
    await Promise.resolve()
    const [command, path] = args
    if (command === 'api' && path === 'user') return JSON.stringify({login: 'licpp'})
    if (command === 'api' && path === 'repos/licpp/BiliMusic-Plugins')
      return JSON.stringify({
        default_branch: 'main',
        full_name: 'licpp/BiliMusic-Plugins',
        name: 'BiliMusic-Plugins',
        id: 1,
        owner: {login: 'licpp'}
      })
    if (command === 'api' && path?.includes('/git/ref/heads/')) return JSON.stringify({object: {sha: 'abc'}})
    if (command === 'api' && path?.includes('/contents/')) throw Object.assign(new Error('HTTP 404'), {missing: true})
    if (command === 'api' && path?.endsWith('/git/refs')) return JSON.stringify({ref: 'refs/heads/plugins/author.tool'})
    if (command === 'api' && path === 'graphql')
      return JSON.stringify({data: {createCommitOnBranch: {commit: {oid: 'def'}}}})
    if (command === 'pr' && path === 'create') {
      onPr()
      expect(args).toContain('Publish author.tool 1.0.0')
      expect(options.stdin).toContain('author.tool@1.0.0')
      return 'https://github.com/licpp/BiliMusic-Plugins/pull/9'
    }
    throw new Error(`unexpected gh call: ${args.join(' ')}`)
  }
}

let roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.map(root => rm(root, {recursive: true, force: true})))
  roots = []
})

describe('publishProject', () => {
  it('previews metadata and marketplace images without opening a PR', async () => {
    const {root, registry} = await project()
    roots.push(root, registry)
    let opened = false
    let output = ''
    const dependencies: PublishDependencies = {
      cli: () => {
        opened = true
        return Promise.reject(new Error('dry run must not call gh'))
      },
      log: message => {
        output = message
      }
    }
    const published = await publishProject({
      projectDir: root,
      dryRun: true,
      registryDir: registry,
      releaseRepo: 'example/tool',
      dependencies
    })
    expect(opened).toBe(false)
    expect(published.metadata.repository).toBe('https://github.com/example/tool')
    const preview = JSON.parse(output) as {
      files: Record<string, unknown>
      pullRequest: {title: string; body: string}
    }
    expect(preview.pullRequest.title).toBe('Publish author.tool 1.0.0')
    expect(preview.files['plugins/authors/author.json']).toMatchObject({id: 'author', name: 'author'})
    expect(preview.files['plugins/packages/author.tool/plugin.json']).toMatchObject({
      name: '@example/tool',
      description: 'Demo tool',
      category: 'tool',
      keywords: ['demo'],
      icon: 'assets/author.tool/icon.png',
      screenshots: ['assets/author.tool/01-home.png'],
      repository: 'https://github.com/example/tool',
      supportUrl: 'https://github.com/example/tool/issues'
    })
    expect(preview.files['plugins/assets/author.tool/icon.png']).toEqual({bytes: png.length})
  })

  it('publishes only after the existing Release asset matches sha256 and size', async () => {
    const {root, archive} = await project()
    roots.push(root)
    let prs = 0
    const dependencies: PublishDependencies = {
      cli: ghStub(() => {
        prs += 1
      }),
      fetchAsset: () => Promise.resolve(assetResponse(archive)),
      log: () => {}
    }
    const published = await publishProject({
      projectDir: root,
      releaseRepo: 'example/tool',
      dependencies
    })
    expect(prs).toBe(1)
    expect(published.result.url).toBe('https://github.com/licpp/BiliMusic-Plugins/pull/9')
  })

  it('rejects a Release asset whose bytes do not match the local archive', async () => {
    const {root, archive} = await project()
    roots.push(root)
    let prs = 0
    const dependencies: PublishDependencies = {
      cli: ghStub(() => {
        prs += 1
      }),
      fetchAsset: () => Promise.resolve(assetResponse(new Uint8Array(archive.length))),
      log: () => {}
    }
    await expect(publishProject({projectDir: root, releaseRepo: 'example/tool', dependencies})).rejects.toThrow(
      /SHA-256 mismatch/
    )
    expect(prs).toBe(0)
  })
})
