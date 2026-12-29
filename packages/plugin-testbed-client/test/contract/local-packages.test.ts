import {mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {afterEach, describe, expect, it} from 'vitest'
import {applyResult, openStubClient} from '../helpers/client.js'
import type {StubClient} from '../helpers/client.js'
import {
  makeTempDir,
  pluginBytes,
  removeDir,
  writeConfigModule,
  writePluginBuild,
  writePluginDir
} from '../helpers/fixtures.js'
import type {StubConnection, StubSessionMessage} from '../helpers/stub-server.js'

const clients: StubClient[] = []
const tempDirs: string[] = []

afterEach(async () => {
  while (clients.length > 0) await clients.pop()?.close()
  while (tempDirs.length > 0) await removeDir(tempDirs.pop() ?? '')
})

async function track(client: Promise<StubClient>): Promise<StubClient> {
  const opened = await client
  clients.push(opened)
  return opened
}

async function temp(prefix = 'plugin-testbed-local-'): Promise<string> {
  const dir = await makeTempDir(prefix)
  tempDirs.push(dir)
  return dir
}

interface ResolveRequest {
  id: string
  range: string
  platform?: string
  source?: 'override' | 'fallback'
}

interface Resolution {
  request: ResolveRequest
  reply: Record<string, unknown>
  binary: Buffer | undefined
}

async function runResolves(options: {
  root: string
  projectDir: string
  config: {dependencies: Record<string, unknown>; fallbackPaths?: string[]}
  requests: ResolveRequest[]
  install?: Record<string, unknown>
}): Promise<{client: StubClient; resolutions: Resolution[]}> {
  await writeConfigModule(options.root, 'bmplugin.config.mjs', options.config)
  const resolutions: Resolution[] = []
  const client = await track(
    openStubClient({
      testbed: {root: options.root, target: options.projectDir, resolveTimeoutMs: 3000},
      stub: {
        handlers: {
          install: async (params, connection) => {
            const record = params as Record<string, unknown>
            for (const request of options.requests) {
              const wireParams = {
                id: request.id,
                range: request.range,
                platform: request.platform ?? 'windows',
                source: request.source ?? 'override'
              }
              const answers = await resolveRequest(connection, wireParams)
              resolutions.push({
                request: wireParams,
                reply: answers.reply,
                binary: answers.binary
              })
            }
            const preview = record.preview === true
            return {
              result: preview
                ? {
                    plan: {
                      id: 'plan-1',
                      snapshotDigest: 'd',
                      installRevision: 'r',
                      packages: [],
                      optionalIds: [],
                      skipped: {}
                    }
                  }
                : applyResult()
            }
          }
        }
      }
    })
  )
  await client.session?.install({
    ...(options.install ?? {}),
    preview: options.install?.preview === false ? false : true
  })
  return {client, resolutions}
}

async function resolveRequest(
  connection: StubConnection,
  params: unknown
): Promise<{reply: Record<string, unknown>; binary: Buffer | undefined}> {
  const index = connection.messages.length
  const id = `resolve-${String(index)}`
  connection.sendServerRequest('resolvePackage', params, id)
  const textMessage: StubSessionMessage = await connection.waitForMessage(index)
  if (textMessage.type !== 'text') throw new Error('expected text reply')
  const reply = JSON.parse(textMessage.data) as Record<string, unknown>
  const result = reply.result
  const expectsBinary =
    reply.error === undefined &&
    typeof result === 'object' &&
    result !== null &&
    (result as {not_found?: boolean}).not_found !== true
  if (!expectsBinary) return {reply, binary: undefined}
  const binaryMessage = await connection.waitForMessage(index + 1)
  if (binaryMessage.type !== 'binary') throw new Error('expected binary reply')
  return {reply, binary: binaryMessage.data}
}

describe('local package resolution', () => {
  it('resolves .bmplugin files, package dirs, dev builds and production fallbacks', async () => {
    const root = await temp()
    const projectDir = join(root, 'target-project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    const pkgs = join(root, 'pkgs')
    await mkdir(pkgs, {recursive: true})
    const fileBytes = pluginBytes({id: 'demo.file', version: '1.2.0'})
    await writeFile(join(pkgs, 'file.bmplugin'), fileBytes)
    await writePluginDir(join(pkgs, 'pkgdir'), {id: 'demo.pkg', version: '1.3.0'})
    await writePluginBuild(join(pkgs, 'devproj'), {id: 'demo.dev', version: '0.9.0'}, 'production')
    await writePluginBuild(join(pkgs, 'devproj'), {id: 'demo.dev', version: '1.1.0'}, 'dev')
    await writePluginBuild(join(pkgs, 'prodproj'), {id: 'demo.prod', version: '1.0.1'}, 'production')
    const requests: ResolveRequest[] = [
      {id: 'demo.file', range: '^1.0.0'},
      {id: 'demo.pkg', range: '^1.0.0'},
      {id: 'demo.dev', range: '^1.0.0'},
      {id: 'demo.prod', range: '^1.0.0'},
      {id: 'demo.target', range: '*'}
    ]
    const {resolutions} = await runResolves({
      root,
      projectDir,
      config: {
        dependencies: {
          'demo.file': {range: '^1.0.0', path: './pkgs/file.bmplugin'},
          'demo.pkg': {range: '^1.0.0', path: './pkgs/pkgdir'},
          'demo.dev': {range: '^1.0.0', path: './pkgs/devproj'},
          'demo.prod': {range: '^1.0.0', path: './pkgs/prodproj'}
        }
      },
      requests
    })
    const expected: Record<string, {version: string; bytes: Uint8Array}> = {
      'demo.file': {version: '1.2.0', bytes: fileBytes},
      'demo.pkg': {version: '1.3.0', bytes: pluginBytes({id: 'demo.pkg', version: '1.3.0'})},
      'demo.dev': {version: '1.1.0', bytes: pluginBytes({id: 'demo.dev', version: '1.1.0'})},
      'demo.prod': {version: '1.0.1', bytes: pluginBytes({id: 'demo.prod', version: '1.0.1'})},
      'demo.target': {version: '1.0.0', bytes: pluginBytes({id: 'demo.target', version: '1.0.0'})}
    }
    for (const [index, request] of requests.entries()) {
      const resolution = resolutions[index]
      if (resolution === undefined) throw new Error('missing resolution')
      const want = expected[request.id]
      if (want === undefined) throw new Error('missing expectation')
      expect(resolution.reply.v).toBe(1)
      expect(typeof resolution.reply.id).toBe('string')
      expect(resolution.reply.result).toMatchObject({
        id: request.id,
        version: want.version,
        size: want.bytes.length
      })
      expect((resolution.reply.result as {sha256?: unknown}).sha256).toMatch(/^[0-9a-f]{64}$/u)
      expect(resolution.binary?.equals(Buffer.from(want.bytes))).toBe(true)
    }
  })

  it('reports missing paths and builds without leaking local paths on the wire', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    await mkdir(join(root, 'empty-dir'), {recursive: true})
    const {client, resolutions} = await runResolves({
      root,
      projectDir,
      config: {
        dependencies: {
          'demo.missing': {range: '^1.0.0', path: './does-not-exist'},
          'demo.empty': {range: '^1.0.0', path: './empty-dir'},
          'demo.optional': {range: '^1.0.0', optional: true, path: './also-missing'}
        }
      },
      requests: [
        {id: 'demo.missing', range: '^1.0.0'},
        {id: 'demo.empty', range: '^1.0.0'}
      ]
    })
    expect(client.stub.activeConnection?.requests[0]?.params).toEqual({
      dependencies: {'demo.empty': '^1.0.0', 'demo.missing': '^1.0.0'},
      target: 'demo.target',
      omit: ['demo.optional'],
      localOverrides: ['demo.empty', 'demo.missing', 'demo.target'],
      grants: 'declared',
      preview: true
    })
    expect(resolutions[0]?.reply.error).toMatchObject({code: 'plugin_path_not_found'})
    expect(resolutions[1]?.reply.error).toMatchObject({code: 'plugin_build_not_found'})
    for (const resolution of resolutions) {
      const error = resolution.reply.error as Record<string, unknown>
      expect(Object.keys(error).sort((left, right) => left.localeCompare(right))).toEqual(['code', 'message'])
      expect(String(error.message)).not.toContain(root)
      expect(resolution.binary).toBeUndefined()
    }
  })

  it('skips missing optional paths but treats corrupt optional packages as hard errors', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    await writeFile(join(root, 'corrupt.bmplugin'), Buffer.from('not a zip archive'))
    const {client, resolutions} = await runResolves({
      root,
      projectDir,
      config: {
        dependencies: {
          'demo.optmissing': {range: '^1.0.0', optional: true, path: './missing'},
          'demo.optcorrupt': {range: '^1.0.0', optional: true, path: './corrupt.bmplugin'},
          'demo.optdir': {range: '^1.0.0', optional: true, path: './dir-no-build'}
        }
      },
      requests: [{id: 'demo.optcorrupt', range: '^1.0.0'}]
    })
    await mkdir(join(root, 'dir-no-build'), {recursive: true})
    expect(client.stub.activeConnection?.requests[0]?.params).toMatchObject({
      dependencies: {'demo.optcorrupt': '^1.0.0'},
      omit: ['demo.optdir', 'demo.optmissing'],
      localOverrides: ['demo.optcorrupt', 'demo.target']
    })
    expect(resolutions[0]?.reply.error).toMatchObject({code: 'local_package_invalid'})
    expect((resolutions[0]?.reply.error as Record<string, unknown>).details).toBeUndefined()
  })

  it('returns strict local errors for id mismatch, range, platform and invalid packages', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    await writePluginDir(join(root, 'wrong-id'), {id: 'demo.other', version: '1.0.0'})
    await writePluginDir(join(root, 'old-range'), {id: 'demo.range', version: '0.5.0'})
    await writePluginDir(join(root, 'linux-only'), {
      id: 'demo.platform',
      version: '1.0.0',
      platforms: ['linux']
    })
    await writeFile(join(root, 'corrupt.bmplugin'), Buffer.from('garbage'))
    await writePluginDir(join(root, 'extra-file'), {id: 'demo.dirbad', version: '1.0.0'})
    await writeFile(join(root, 'extra-file', 'README.md'), 'not allowed in archive')
    const {resolutions} = await runResolves({
      root,
      projectDir,
      config: {
        dependencies: {
          'demo.idmismatch': {range: '^1.0.0', path: './wrong-id'},
          'demo.range': {range: '^1.0.0', path: './old-range'},
          'demo.platform': {range: '^1.0.0', path: './linux-only'},
          'demo.corrupt': {range: '^1.0.0', path: './corrupt.bmplugin'},
          'demo.dirbad': {range: '^1.0.0', path: './extra-file'}
        }
      },
      requests: [
        {id: 'demo.idmismatch', range: '^1.0.0'},
        {id: 'demo.range', range: '^1.0.0'},
        {id: 'demo.platform', range: '^1.0.0'},
        {id: 'demo.corrupt', range: '^1.0.0'},
        {id: 'demo.dirbad', range: '^1.0.0'}
      ]
    })
    expect(resolutions.map(entry => (entry.reply.error as {code: string}).code)).toEqual([
      'local_package_id_mismatch',
      'dependency_range_unsatisfied',
      'package_incompatible',
      'local_package_invalid',
      'local_package_invalid'
    ])
    for (const resolution of resolutions) {
      expect((resolution.reply.error as Record<string, unknown>).details).toBeUndefined()
      expect(resolution.binary).toBeUndefined()
    }
  })

  it('rejects malformed resolvePackage requests as invalid_request', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    const malformed: unknown[] = [
      null,
      'text',
      {},
      {id: 'demo.x', range: '^1.0.0', platform: 'windows'},
      {id: 'demo.x', range: '^1.0.0', platform: 'windows', source: 'other'},
      {id: 'BAD', range: '^1.0.0', platform: 'windows', source: 'override'},
      {id: 'demo.x', range: 'bad range', platform: 'windows', source: 'override'},
      {id: 'demo.x', range: '^1.0.0', platform: 'windows', source: 'override', extra: true}
    ]
    await writeConfigModule(root, 'bmplugin.config.mjs', {dependencies: {}})
    const replies: Array<Record<string, unknown>> = []
    const client = await track(
      openStubClient({
        testbed: {root, target: projectDir},
        stub: {
          handlers: {
            install: async (_params, connection) => {
              for (const params of malformed) {
                const answer = await resolveRequest(connection, params)
                replies.push(answer.reply)
              }
              return {
                result: {
                  plan: {
                    id: 'p',
                    snapshotDigest: 'd',
                    installRevision: 'r',
                    packages: [],
                    optionalIds: [],
                    skipped: {}
                  }
                }
              }
            }
          }
        }
      })
    )
    await client.session?.install({preview: true})
    expect(replies).toHaveLength(malformed.length)
    for (const reply of replies) {
      expect(reply.error).toMatchObject({code: 'invalid_request'})
      expect(reply.result).toBeUndefined()
    }
    expect(replies.every(reply => (reply.error as Record<string, unknown>).details === undefined)).toBe(true)
  })

  it('answers unsupported server request methods with unsupported_capability', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    await writeConfigModule(root, 'bmplugin.config.mjs', {dependencies: {}})
    let reply: Record<string, unknown> | undefined
    const client = await track(
      openStubClient({
        testbed: {root, target: projectDir},
        stub: {
          handlers: {
            install: async (_params, connection) => {
              const index = connection.messages.length
              connection.sendServerRequest('unknownMethod', {}, 'srv-1')
              const message = await connection.waitForMessage(index)
              if (message.type === 'text') reply = JSON.parse(message.data) as Record<string, unknown>
              return {
                result: {
                  plan: {
                    id: 'p',
                    snapshotDigest: 'd',
                    installRevision: 'r',
                    packages: [],
                    optionalIds: [],
                    skipped: {}
                  }
                }
              }
            }
          }
        }
      })
    )
    await client.session?.install({preview: true})
    if (reply === undefined) throw new Error('missing reply')
    expect(reply.v).toBe(1)
    expect(reply.id).toBe('srv-1')
    expect(reply.error).toMatchObject({code: 'unsupported_capability'})
    expect(typeof (reply.error as Record<string, unknown>).message).toBe('string')
  })

  it('resolves fallback roots, highest versions, ignored dirs and sparse mismatches', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    await writePluginDir(join(root, 'fb-entry'), {id: 'demo.fb', version: '1.1.0'})
    const fbRoot = join(root, 'fb-root')
    await writePluginDir(join(fbRoot, 'nested', 'a'), {id: 'demo.fb', version: '1.4.0'})
    await writeFile(join(fbRoot, 'nested', 'b.bmplugin'), pluginBytes({id: 'demo.fb', version: '1.3.0'}))
    for (const ignored of ['node_modules', '.git', '.bilimusic']) {
      await writePluginDir(join(fbRoot, ignored, 'pkg'), {id: 'demo.fb', version: '9.9.9'})
    }
    await writePluginDir(join(fbRoot, 'deep', 'x', 'y', 'z', 'w', 'q'), {
      id: 'demo.fb',
      version: '8.8.8'
    })
    await writePluginDir(join(fbRoot, 'other-id'), {id: 'demo.other', version: '7.7.7'})
    await writePluginDir(join(fbRoot, 'linux-only'), {
      id: 'demo.fb',
      version: '6.6.6',
      platforms: ['linux']
    })
    await writePluginDir(join(fbRoot, 'too-new'), {id: 'demo.fb', version: '2.0.0'})
    await writeFile(join(fbRoot, 'corrupt.bmplugin'), Buffer.from('not an archive'))
    const {resolutions} = await runResolves({
      root,
      projectDir,
      config: {
        dependencies: {'demo.fb': {range: '^1.0.0', fallbackPath: './fb-entry'}},
        fallbackPaths: ['./fb-root']
      },
      requests: [{id: 'demo.fb', range: '^1.0.0', platform: 'windows', source: 'fallback'}]
    })
    expect(resolutions[0]?.reply).toMatchObject({
      result: {id: 'demo.fb', version: '1.4.0'}
    })
    const expectedBytes = pluginBytes({id: 'demo.fb', version: '1.4.0'})
    expect(resolutions[0]?.binary?.equals(Buffer.from(expectedBytes))).toBe(true)
  })

  it('uses entry-level fallbackPath and returns not_found for sparse fallback misses', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    const entryBytes = pluginBytes({id: 'demo.fb', version: '1.2.0'})
    const entryFile = join(root, 'entry.bmplugin')
    await writeFile(entryFile, entryBytes)
    const {resolutions} = await runResolves({
      root,
      projectDir,
      config: {
        dependencies: {
          'demo.fb': {range: '^1.0.0', fallbackPath: './entry.bmplugin'},
          'demo.none': {range: '^1.0.0', fallbackPath: './missing'}
        },
        fallbackPaths: ['./empty-root']
      },
      requests: [
        {id: 'demo.fb', range: '^1.0.0', source: 'fallback'},
        {id: 'demo.none', range: '^1.0.0', source: 'fallback'},
        {id: 'demo.other', range: '^1.0.0', source: 'fallback'}
      ]
    })
    expect(resolutions[0]?.reply).toMatchObject({result: {id: 'demo.fb', version: '1.2.0'}})
    expect(resolutions[0]?.binary?.equals(Buffer.from(entryBytes))).toBe(true)
    expect(resolutions[1]?.reply).toMatchObject({result: {not_found: true}})
    expect(resolutions[1]?.binary).toBeUndefined()
    expect(resolutions[2]?.reply).toMatchObject({result: {not_found: true}})
  })

  it('reports ambiguous fallback packages sharing id and version with different bytes', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    await writePluginDir(join(root, 'fb', 'one'), {
      id: 'demo.amb',
      version: '1.0.0',
      code: 'export function activate() { return 1 }'
    })
    await writePluginDir(join(root, 'fb', 'two'), {
      id: 'demo.amb',
      version: '1.0.0',
      code: 'export function activate() { return 2 }'
    })
    const {resolutions} = await runResolves({
      root,
      projectDir,
      config: {
        dependencies: {'demo.amb': {range: '^1.0.0'}},
        fallbackPaths: ['./fb']
      },
      requests: [{id: 'demo.amb', range: '^1.0.0', platform: 'windows', source: 'fallback'}]
    })
    expect(resolutions[0]?.reply.error).toMatchObject({code: 'local_package_ambiguous'})
    expect((resolutions[0]?.reply.error as Record<string, unknown>).details).toBeUndefined()
  })

  it('skips fallback packages outside the region constraints and respects the depth limit', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    // Package dirs up to four levels below the root are scanned; deeper ones are not.
    await writePluginDir(join(root, 'fb', 'd1', 'd2', 'd3', 'pkg-depth'), {
      id: 'demo.depth',
      version: '1.0.0'
    })
    await writePluginDir(join(root, 'fb', 'x1', 'x2', 'x3', 'x4', 'pkg-deep'), {
      id: 'demo.deep',
      version: '1.0.0'
    })
    const {resolutions} = await runResolves({
      root,
      projectDir,
      config: {
        dependencies: {
          'demo.depth': {range: '^1.0.0'},
          'demo.deep': {range: '^1.0.0'}
        },
        fallbackPaths: ['./fb']
      },
      requests: [
        {id: 'demo.depth', range: '^1.0.0', platform: 'windows', source: 'fallback'},
        {id: 'demo.deep', range: '^1.0.0', platform: 'windows', source: 'fallback'}
      ]
    })
    expect(resolutions[0]?.reply).toMatchObject({result: {id: 'demo.depth', version: '1.0.0'}})
    expect(resolutions[1]?.reply).toMatchObject({result: {not_found: true}})
  })
})
