import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {afterEach, describe, expect, it} from 'vitest'
import {applyResult, openStubClient, sampleState} from '../helpers/client.js'
import type {StubClient} from '../helpers/client.js'
import {
  makeTempDir,
  pluginBytes,
  removeDir,
  writeConfigModule,
  writePluginBuild,
  writePluginDir
} from '../helpers/fixtures.js'
import type {StubSessionMessage} from '../helpers/stub-server.js'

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

async function temp(prefix = 'plugin-testbed-install-'): Promise<string> {
  const dir = await makeTempDir(prefix)
  tempDirs.push(dir)
  return dir
}

function binaryFrom(messages: StubSessionMessage[], index: number): Buffer | undefined {
  const message = messages[index + 1]
  return message?.type === 'binary' ? message.data : undefined
}

function planFixture(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'plan-1',
    snapshotDigest: 'digest-before',
    installRevision: 'rev-1',
    packages: [
      {
        id: 'demo.target',
        name: 'Demo Target',
        author: {name: 'Demo'},
        version: '2.0.0',
        digest: 'sha-target',
        required: true,
        alreadyActive: false,
        permissions: [{name: 'chapters.read'}]
      }
    ],
    optionalIds: [],
    skipped: {},
    ...overrides
  }
}

describe('session.install', () => {
  it('previews and applies an install, resolving pinned local packages over the session', async () => {
    const root = await temp()
    const projectDir = join(root, 'packages', 'target')
    await mkdir(projectDir, {recursive: true})
    const devBuild = await writePluginBuild(
      projectDir,
      {id: 'demo.target', version: '2.0.0', permissions: [{name: 'chapters.read'}]},
      'dev'
    )
    const productionBuild = await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'}, 'production')
    expect(productionBuild).not.toBe(devBuild)
    const localDir = join(root, 'local-pkg')
    await writePluginDir(localDir, {id: 'demo.local', version: '0.3.2'})
    await writeConfigModule(root, 'bmplugin.config.mjs', {
      dependencies: {
        'demo.base': '^1.2',
        'demo.local': {range: '^0.3.0', path: './local-pkg'},
        'demo.optional': {range: '^2.0.0', optional: true, path: './missing'}
      }
    })
    const targetBytes = Buffer.from(
      pluginBytes({id: 'demo.target', version: '2.0.0', permissions: [{name: 'chapters.read'}]})
    )
    const localBytes = Buffer.from(pluginBytes({id: 'demo.local', version: '0.3.2'}))
    const resolutions: Array<{
      params: unknown
      reply: Record<string, unknown>
      binary?: Buffer
      index: number
    }> = []
    let preview = true
    const client = await track(
      openStubClient({
        testbed: {root, target: projectDir, resolveTimeoutMs: 2000},
        stub: {
          handlers: {
            install: async (params, connection) => {
              const record = params as Record<string, unknown>
              const ids = record.localOverrides as string[]
              for (const id of ids) {
                const resolveParams = {
                  id,
                  range: id === 'demo.target' ? '*' : '^0.3.0',
                  platform: 'windows',
                  source: 'override'
                }
                const resolved = await connection.requestResolve(resolveParams)
                resolutions.push({params: resolveParams, ...resolved})
              }
              return {
                result: preview ? {plan: planFixture()} : applyResult({changed: true})
              }
            }
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    const previewResult = await session.install({preview: true})
    expect(previewResult.plan).toMatchObject({id: 'plan-1'})
    expect(previewResult).not.toHaveProperty('snapshot')
    const request = client.stub.activeConnection?.requests[0]
    expect(request?.method).toBe('install')
    expect(request?.params).toEqual({
      dependencies: {'demo.base': '^1.2', 'demo.local': '^0.3.0'},
      target: 'demo.target',
      omit: ['demo.optional'],
      localOverrides: ['demo.local', 'demo.target'],
      grants: 'declared',
      preview: true
    })
    expect(resolutions).toHaveLength(2)
    const targetResolution = resolutions.find(entry => (entry.params as {id: string}).id === 'demo.target')
    expect(targetResolution?.params).toEqual({
      id: 'demo.target',
      range: '*',
      platform: 'windows',
      source: 'override'
    })
    expect(targetResolution?.reply.v).toBe(1)
    expect(targetResolution?.reply.id).toMatch(/^resolve-/u)
    expect(targetResolution?.reply.result).toMatchObject({
      id: 'demo.target',
      version: '2.0.0',
      size: targetBytes.length
    })
    expect((targetResolution?.reply.result as {sha256?: unknown}).sha256).toMatch(/^[0-9a-f]{64}$/u)
    expect(
      binaryFrom(client.stub.activeConnection?.messages ?? [], targetResolution?.index ?? -1)?.equals(targetBytes)
    ).toBe(true)
    const localResolution = resolutions.find(entry => (entry.params as {id: string}).id === 'demo.local')
    expect(localResolution?.reply).toMatchObject({
      result: {id: 'demo.local', version: '0.3.2', size: localBytes.length}
    })
    expect(
      binaryFrom(client.stub.activeConnection?.messages ?? [], localResolution?.index ?? -1)?.equals(localBytes)
    ).toBe(true)

    preview = false
    const applyOutcome = await session.install()
    expect(applyOutcome).toMatchObject({
      plan: {id: 'plan-1'},
      snapshot: sampleState,
      resolved: {'demo.target': '2.0.0'},
      changed: true,
      granted: {'demo.target': [{name: 'chapters.read'}]}
    })
    expect(client.stub.activeConnection?.requests[1]?.params).toMatchObject({preview: false})
  })

  it('passes grant choices and explicit dependency overrides on the wire', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    await writeConfigModule(root, 'bmplugin.config.mjs', {
      dependencies: {'demo.config': '^1.0.0'},
      fallbackPaths: ['./config-fallback']
    })
    const localDir = join(root, 'dep')
    await writePluginDir(localDir, {id: 'demo.dep', version: '2.1.0'})
    const client = await track(
      openStubClient({
        testbed: {root, target: projectDir},
        stub: {
          handlers: {
            install: async (params, connection) => {
              const record = params as Record<string, unknown>
              if (record.preview === true) return {result: {plan: planFixture()}}
              const overrides = record.localOverrides as string[]
              if (overrides.includes('demo.dep')) {
                await connection.requestResolve({
                  id: 'demo.dep',
                  range: '^2.0.0',
                  platform: 'windows',
                  source: 'override'
                })
              }
              return {result: applyResult()}
            }
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    await session
      .install({
        dependencies: {
          'demo.base': '^1.0.0',
          'demo.dep': {range: '^2.0.0', path: './dep'},
          'demo.skip': '^1.0.0'
        },
        omit: ['demo.skip'],
        fallbackPaths: ['./explicit-fallback'],
        grants: {demo: {invalid: true}} as unknown as never
      })
      .catch(() => undefined)
    expect(client.stub.activeConnection?.requests).toEqual([])
    await session.install({
      dependencies: {
        'demo.base': '^1.0.0',
        'demo.dep': {range: '^2.0.0', path: './dep'},
        'demo.skip': '^1.0.0'
      },
      omit: ['demo.skip'],
      fallbackPaths: ['./explicit-fallback'],
      grants: {'demo.target': [{name: 'chapters.read', scope: {kind: 'all'}}]},
      preview: false
    })
    expect(client.stub.activeConnection?.requests[0]?.params).toEqual({
      dependencies: {'demo.base': '^1.0.0', 'demo.dep': '^2.0.0'},
      target: 'demo.target',
      omit: ['demo.skip'],
      localOverrides: ['demo.dep', 'demo.target'],
      grants: {'demo.target': [{name: 'chapters.read', scope: {kind: 'all'}}]},
      preview: false
    })
    await session.install({grants: 'none', preview: true})
    expect(client.stub.activeConnection?.requests[1]?.params).toMatchObject({grants: {}})
    await session.install({preview: true})
    expect(client.stub.activeConnection?.requests[2]?.params).toMatchObject({grants: 'declared'})
  })

  it('validates install options, dependencies, target and config before sending', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    const client = await track(openStubClient({testbed: {root, target: projectDir}}))
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    await expect(session.install({dependencies: null} as unknown as never)).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(
      session.install({dependencies: {'demo.dep': '^1.0.0'}, preview: 'yes' as unknown as boolean})
    ).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(session.install({dependencies: {'demo.dep': '^1.0.0'}, unknown: true} as never)).rejects.toMatchObject(
      {code: 'invalid_argument'}
    )
    await expect(session.install({dependencies: {'demo.dep': '^1.0.0'}, omit: ['demo.target']})).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(session.install({dependencies: {'demo.dep': '^1.0.0'}, omit: ['BAD']})).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(session.install({dependencies: {'BAD': '^1.0.0'}})).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(session.install({dependencies: {'demo.dep': 'not a range!!'}})).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(session.install({dependencies: {'demo.dep': {range: '^1.0.0', platforms: []}}})).rejects.toMatchObject(
      {code: 'invalid_argument'}
    )
    await expect(
      session.install({dependencies: {'demo.dep': {range: '^1.0.0', platforms: ['windows', 'windows']}}})
    ).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(
      session.install({dependencies: {'demo.dep': {range: '^1.0.0', optional: 'yes' as unknown as boolean}}})
    ).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(session.install({dependencies: {'demo.dep': 'x'.repeat(161)}})).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    const many: Record<string, string> = {}
    for (let index = 0; index < 25; index += 1) many[`demo.dep-${String(index)}`] = '^1.0.0'
    await expect(session.install({dependencies: many})).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(
      session.install({
        dependencies: {'demo.dep': {range: '^1.0.0', path: './'}},
        fallbackPaths: Array.from({length: 17}, (_, index) => `./f${String(index)}`)
      })
    ).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(
      session.install({
        dependencies: {'demo.dep': {range: '^1.0.0', path: './'}},
        fallbackPaths: ['./same', './same']
      })
    ).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(session.install()).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(session.install({dependencies: {'demo.target': '^1.0.0'}})).rejects.toMatchObject({
      code: 'target_in_dependencies'
    })
    await expect(
      session.install({dependencies: {'demo.target': '^1.0.0', 'demo.dep': {range: '^1.0.0', path: './missing'}}})
    ).rejects.toMatchObject({code: 'target_in_dependencies'})
    await expect(
      session.install({grants: 'all' as never, dependencies: {'demo.base': '^1.0.0'}})
    ).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(session.install({grants: {'BAD': []}, dependencies: {'demo.base': '^1.0.0'}})).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(
      session.install({grants: {'demo.base': 'nope' as never}, dependencies: {'demo.base': '^1.0.0'}})
    ).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(
      session.install({grants: {'demo.base': [{bad: true}] as never}, dependencies: {'demo.base': '^1.0.0'}})
    ).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(
      session.install({grants: {'demo.base': [{name: 'x', extra: 1}] as never}, dependencies: {'demo.base': '^1.0.0'}})
    ).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(
      session.install({grants: {'demo.base': [{name: 'x', scope: 1n}]}, dependencies: {'demo.base': '^1.0.0'}})
    ).rejects.toMatchObject({code: 'invalid_argument'})
    expect(client.stub.activeConnection?.requests).toEqual([])
  })

  it('requires a config when dependencies are implicit and accepts explicit dependencies without one', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    const client = await track(
      openStubClient({
        testbed: {root, target: projectDir},
        stub: {
          handlers: {
            install: () => ({result: {plan: planFixture()}})
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    await expect(session.install({preview: true})).rejects.toMatchObject({code: 'invalid_argument'})
    const result = await session.install({dependencies: {'demo.base': '^1.0.0'}, preview: true})
    expect(result.plan.id).toBe('plan-1')
    expect(client.stub.activeConnection?.requests[0]?.params).toEqual({
      dependencies: {'demo.base': '^1.0.0'},
      target: 'demo.target',
      omit: [],
      localOverrides: ['demo.target'],
      grants: 'declared',
      preview: true
    })
  })

  it('propagates remote install errors and rejects malformed install responses', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    let mode = 'error'
    let queue: unknown[] = []
    const malformedPreview: unknown[] = [
      {},
      {plan: {}},
      {plan: planFixture({id: 1})},
      {plan: planFixture({packages: [{}]})},
      {plan: planFixture({optionalIds: [1]})},
      {plan: planFixture({skipped: {a: 1}})}
    ]
    const malformedApply: unknown[] = [
      {},
      {plan: planFixture()},
      applyResult({changed: 'yes'}),
      applyResult({resolved: {a: 1}}),
      applyResult({granted: {a: 'nope'}}),
      applyResult({granted: {'demo.target': [{name: 1}]}}),
      applyResult({snapshot: {installed: 'bad'}}),
      applyResult({snapshot: {...sampleState, installed: [{id: 'demo.target'}]}}),
      applyResult({snapshot: {catalog: null, installed: [], active: []}}),
      applyResult({snapshot: {catalog: {revision: 1}, installed: [], active: [], mcp: null}})
    ]
    const client = await track(
      openStubClient({
        testbed: {root, target: projectDir},
        stub: {
          handlers: {
            install: () => {
              if (mode === 'error') {
                return {
                  error: {
                    code: 'permission_required',
                    message: 'permission denied',
                    details: {permission: 'chapters.read'}
                  }
                }
              }
              return {result: queue.shift()}
            }
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    await expect(session.install({dependencies: {'demo.base': '^1.0.0'}, preview: true})).rejects.toMatchObject({
      code: 'permission_required',
      message: 'permission denied',
      details: {permission: 'chapters.read'}
    })
    mode = 'malformed'
    queue = malformedPreview
    for (let index = 0; index < malformedPreview.length; index += 1) {
      await expect(session.install({dependencies: {'demo.base': '^1.0.0'}, preview: true})).rejects.toMatchObject({
        code: 'protocol_error'
      })
    }
    queue = malformedApply
    for (let index = 0; index < malformedApply.length; index += 1) {
      await expect(session.install({dependencies: {'demo.base': '^1.0.0'}})).rejects.toMatchObject({
        code: 'protocol_error'
      })
    }
  })

  it('uses the production build fallback and accepts a .bmplugin target file', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.2.3'}, 'production')
    const observed: Array<{id: unknown; version: unknown; sha256: unknown; size: unknown}> = []
    const client = await track(
      openStubClient({
        testbed: {root, target: projectDir},
        stub: {
          handlers: {
            install: async (params, connection) => {
              const out = await connection.requestResolve({
                id: 'demo.target',
                range: '*',
                platform: 'windows',
                source: 'override'
              })
              const result = out.reply.result as {id: string; version: string; sha256: string; size: number}
              observed.push(result)
              return {result: {plan: planFixture()}}
            }
          }
        }
      })
    )
    await client.session?.install({dependencies: {}, preview: true})
    expect(observed).toHaveLength(1)
    expect(observed[0]).toMatchObject({id: 'demo.target', version: '1.2.3'})
    expect(typeof observed[0]?.sha256).toBe('string')
    expect(typeof observed[0]?.size).toBe('number')
    expect(client.stub.activeConnection?.requests[0]?.params).toMatchObject({target: 'demo.target'})

    const fileDir = join(root, 'file-target')
    await mkdir(fileDir, {recursive: true})
    const {writeFile} = await import('node:fs/promises')
    const archivePath = join(fileDir, 'target.bmplugin')
    const bytes = pluginBytes({id: 'demo.file', version: '3.0.0'})
    await writeFile(archivePath, bytes)
    observed.length = 0
    const fileClient = await track(
      openStubClient({
        testbed: {root, target: archivePath},
        stub: {
          handlers: {
            install: async (_params, connection) => {
              const out = await connection.requestResolve({
                id: 'demo.file',
                range: '*',
                platform: 'windows',
                source: 'override'
              })
              observed.push(out.reply.result as {id: unknown; version: unknown; sha256: unknown; size: unknown})
              return {result: {plan: planFixture()}}
            }
          }
        }
      })
    )
    await fileClient.session?.install({dependencies: {}, preview: true})
    expect(observed[0]).toMatchObject({id: 'demo.file', version: '3.0.0', size: bytes.length})
  })

  it('reports target build and path errors before sending install', async () => {
    const root = await temp()
    const emptyProject = join(root, 'empty')
    await mkdir(emptyProject, {recursive: true})
    const emptyClient = await track(openStubClient({testbed: {root, target: emptyProject}}))
    await expect(emptyClient.session?.install({dependencies: {}})).rejects.toMatchObject({
      code: 'plugin_build_not_found'
    })
    expect(emptyClient.stub.activeConnection?.requests).toEqual([])
    const missingRoot = join(root, 'other')
    const missingClient = await track(openStubClient({testbed: {root: missingRoot, target: './nope'}}))
    await expect(missingClient.session?.install({dependencies: {}})).rejects.toMatchObject({
      code: 'plugin_path_not_found'
    })
  })
})

describe('patchInstall', () => {
  it('computes a complete local override snapshot and merges overrides and removals', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    const depDir = join(root, 'dep')
    await writePluginDir(depDir, {id: 'demo.dep', version: '1.2.0'})
    const nextDir = join(root, 'next')
    await writePluginDir(nextDir, {id: 'demo.next', version: '0.5.0'})
    const otherDir = join(root, 'other')
    await writePluginDir(otherDir, {id: 'demo.other', version: '1.1.0'})
    await writeConfigModule(root, 'bmplugin.config.mjs', {
      dependencies: {
        'demo.base': '^1.0.0',
        'demo.dep': {range: '^1.0.0', path: './dep'},
        'demo.other': {range: '^1.0.0', path: './other'}
      }
    })
    const resolved: Array<{id: unknown; source: unknown; range: unknown}> = []
    const client = await track(
      openStubClient({
        testbed: {root, target: projectDir},
        stub: {
          handlers: {
            install: () => ({result: applyResult()}),
            patchInstall: async (params, connection) => {
              const record = params as Record<string, unknown>
              for (const id of record.localOverrides as string[]) {
                const out = await connection.requestResolve({
                  id,
                  range: (record.override as Record<string, string>)[id] ?? '*',
                  platform: 'windows',
                  source: 'override'
                })
                resolved.push({id, source: 'override', range: (record.override as Record<string, string>)[id]})
                if ((out.reply.error as {code?: string} | undefined)?.code === 'plugin_path_not_found') {
                  return {error: {code: 'plugin_path_not_found', message: 'missing'}}
                }
              }
              return {result: applyResult()}
            }
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    await session.install()
    await session.patchInstall({
      override: {
        'demo.base': {range: '^2.0.0'},
        'demo.dep': '^2.0.0'
      }
    })
    expect(client.stub.activeConnection?.requests[1]).toMatchObject({
      method: 'patchInstall',
      params: {
        override: {'demo.base': '^2.0.0', 'demo.dep': '^2.0.0'},
        remove: [],
        localOverrides: ['demo.other'],
        grants: 'declared'
      }
    })
    expect(client.stub.activeConnection?.requests[1]?.params).not.toHaveProperty('preview')
    await session.patchInstall({
      override: {
        'demo.next': {range: '^0.5.0', path: './next'},
        'demo.base': '^3.0.0',
        'demo.other': '^1.0.0'
      },
      remove: ['demo.base']
    })
    expect(client.stub.activeConnection?.requests[2]).toMatchObject({
      method: 'patchInstall',
      params: {
        override: {'demo.next': '^0.5.0'},
        remove: ['demo.base'],
        localOverrides: ['demo.next'],
        grants: 'declared'
      }
    })
    expect(resolved).toEqual([
      {id: 'demo.other', source: 'override', range: undefined},
      {id: 'demo.next', source: 'override', range: '^0.5.0'}
    ])
    const out = client.stub.activeConnection?.messages.find(message => message.type === 'binary')
    expect(out).toBeDefined()
  })

  it('skips optional missing-path overrides, rejects invalid inputs and validates the result', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    let result: unknown = applyResult()
    const client = await track(
      openStubClient({
        testbed: {root, target: projectDir},
        stub: {
          handlers: {
            install: () => ({result: {plan: planFixture()}}),
            patchInstall: () => ({result})
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    await session.patchInstall({
      override: {
        'demo.optional': {range: '^1.0.0', optional: true, path: './missing'},
        'demo.base': '^1.0.0'
      }
    })
    expect(client.stub.activeConnection?.requests[0]?.params).toEqual({
      override: {'demo.base': '^1.0.0'},
      remove: [],
      localOverrides: [],
      grants: 'declared'
    })
    await expect(session.patchInstall({override: {'BAD': '^1.0.0'}})).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(session.patchInstall({override: {'demo.x': 'nope'}})).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(session.patchInstall({override: {'demo.target': '^1.0.0'}})).rejects.toMatchObject({
      code: 'target_in_dependencies'
    })
    await expect(session.patchInstall({remove: ['demo.target']})).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(session.patchInstall({remove: ['BAD']})).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(session.patchInstall({unknown: true} as never)).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(session.patchInstall({grants: 'all' as never})).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    result = {plan: planFixture()}
    await expect(session.patchInstall({override: {'demo.base': '^1.0.0'}})).rejects.toMatchObject({
      code: 'protocol_error'
    })
  })

  it('rejects a project config that lists the target as a dependency', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'})
    await writeConfigModule(root, 'bmplugin.config.mjs', {
      dependencies: {'demo.target': '^1.0.0'}
    })
    const client = await track(openStubClient({testbed: {root, target: projectDir}}))
    await expect(client.session?.patchInstall()).rejects.toMatchObject({code: 'target_in_dependencies'})
    await expect(client.session?.install()).rejects.toMatchObject({code: 'target_in_dependencies'})
  })
})

describe('state, activation and uninstall', () => {
  it('returns validated state and sends activation and uninstall requests', async () => {
    const state = {
      catalog: {revision: 1, expiresAt: 9007199254740991, expired: false},
      installed: [
        {
          id: 'demo.target',
          version: '1.0.0',
          enabled: true,
          trusted: true,
          compatible: true,
          revoked: false,
          grants: [{name: 'chapters.read', scope: {kind: 'all'}}],
          permissions: [{name: 'chapters.read'}]
        }
      ],
      active: ['demo.target'],
      mcp: null
    }
    const client = await track(
      openStubClient({
        stub: {
          handlers: {
            state: () => ({result: state}),
            activate: params => ({
              result: {ok: true, id: (params as {id: string}).id, active: true}
            }),
            deactivate: params => ({
              result: {ok: true, id: (params as {id: string}).id, active: false}
            }),
            uninstall: params => ({
              result: {ok: true, id: (params as {id: string}).id}
            })
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    expect(await session.state()).toEqual(state)
    expect(await session.activate('demo.target')).toEqual({ok: true, id: 'demo.target', active: true})
    expect(await session.deactivate('demo.target')).toEqual({ok: true, id: 'demo.target', active: false})
    expect(await session.uninstall('demo.target')).toEqual({ok: true, id: 'demo.target'})
    expect(await session.uninstall('demo.target', {retainPrivate: false})).toEqual({
      ok: true,
      id: 'demo.target'
    })
    const requests = client.stub.activeConnection?.requests ?? []
    expect(requests.map(request => ({method: request.method, params: request.params}))).toEqual([
      {method: 'state', params: {}},
      {method: 'activate', params: {id: 'demo.target'}},
      {method: 'deactivate', params: {id: 'demo.target'}},
      {method: 'uninstall', params: {id: 'demo.target'}},
      {method: 'uninstall', params: {id: 'demo.target', retainPrivate: false}}
    ])
    for (const request of requests) expect(typeof request.id).toBe('string')
  })

  it('accepts idempotent installs and reports revoked plugin state', async () => {
    const root = await temp()
    const projectDir = join(root, 'project')
    await mkdir(projectDir, {recursive: true})
    await writePluginBuild(projectDir, {id: 'demo.target', version: '1.0.0'}, 'production')
    const revokedState = {
      catalog: null,
      installed: [
        {
          id: 'demo.target',
          version: '1.0.0',
          enabled: false,
          trusted: false,
          compatible: true,
          revoked: true,
          grants: [],
          permissions: []
        }
      ],
      active: [],
      mcp: null
    }
    const client = await track(
      openStubClient({
        testbed: {root, target: projectDir},
        stub: {
          handlers: {
            install: () => ({
              result: applyResult({
                changed: false,
                snapshot: revokedState,
                resolved: {'demo.target': '1.0.0'},
                granted: {}
              })
            }),
            state: () => ({result: revokedState})
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    const outcome = await session.install({dependencies: {}})
    expect(outcome.changed).toBe(false)
    expect(outcome.snapshot.installed[0]?.revoked).toBe(true)
    expect(await session.state()).toMatchObject({installed: [{id: 'demo.target', revoked: true}]})
  })

  it('passes remote errors through and validates local arguments and malformed results', async () => {
    let mode = 'error'
    const client = await track(
      openStubClient({
        stub: {
          handlers: {
            state: () => ({result: mode === 'error' ? {installed: 'bad', active: []} : sampleState}),
            activate: () => {
              if (mode === 'error') return {error: {code: 'not_installed', message: 'missing'}}
              return {result: {ok: true, id: 'wrong', active: true}}
            },
            deactivate: () => {
              if (mode === 'error') return {error: {code: 'not_installed', message: 'missing'}}
              return {result: {ok: true, id: 'demo.target', active: true}}
            },
            uninstall: () => {
              if (mode === 'error') return {error: {code: 'not_installed', message: 'missing'}}
              return {result: {ok: true, id: 'other'}}
            }
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    await expect(session.state()).rejects.toMatchObject({code: 'protocol_error'})
    await expect(session.activate('demo.target')).rejects.toMatchObject({code: 'not_installed'})
    await expect(session.deactivate('demo.target')).rejects.toMatchObject({code: 'not_installed'})
    await expect(session.uninstall('demo.target')).rejects.toMatchObject({code: 'not_installed'})
    await expect(session.activate('BAD')).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(session.deactivate('BAD')).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(session.uninstall('BAD')).rejects.toMatchObject({code: 'invalid_argument'})
    await expect(session.uninstall('demo.target', {retainPrivate: 'no' as unknown as boolean})).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(session.uninstall('demo.target', {extra: true} as never)).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    mode = 'malformed'
    expect(await session.state()).toEqual(sampleState)
    await expect(session.activate('demo.target')).rejects.toMatchObject({code: 'protocol_error'})
    await expect(session.deactivate('demo.target')).rejects.toMatchObject({code: 'protocol_error'})
    await expect(session.uninstall('demo.target')).rejects.toMatchObject({code: 'protocol_error'})
  })

  it('rejects state shapes with invalid catalog, installed, active or grants fields', async () => {
    const badStates: unknown[] = [
      [],
      {catalog: null, installed: [], active: []},
      {catalog: {revision: 1, expiresAt: '', expired: false}, installed: [], active: [], mcp: null},
      {catalog: {revision: '1', expiresAt: 1, expired: false}, installed: [], active: [], mcp: null},
      {catalog: {revision: -1, expiresAt: 1, expired: false}, installed: [], active: [], mcp: null},
      {catalog: {revision: 1, expiresAt: 1.5, expired: false}, installed: [], active: [], mcp: null},
      {catalog: null, installed: [null], active: [], mcp: null},
      {
        catalog: null,
        installed: [
          {
            id: 'a',
            version: '1.0.0',
            enabled: true,
            trusted: true,
            compatible: true,
            revoked: false,
            grants: [],
            permissions: []
          }
        ],
        active: [1],
        mcp: null
      },
      {
        catalog: null,
        installed: [
          {
            id: 'demo.target',
            version: '1.0.0',
            enabled: true,
            trusted: true,
            compatible: true,
            revoked: false,
            grants: [{name: 'x', extra: 1}],
            permissions: []
          }
        ],
        active: [],
        mcp: null
      }
    ]
    let index = 0
    const client = await track(
      openStubClient({
        stub: {
          handlers: {
            state: () => ({result: badStates[index++]})
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    for (let count = 0; count < badStates.length; count += 1) {
      await expect(session.state()).rejects.toMatchObject({code: 'protocol_error'})
    }
  })

  it('rejects state, activation and uninstall after close', async () => {
    const client = await track(openStubClient())
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    await session.close()
    await expect(session.state()).rejects.toMatchObject({code: 'session_closed'})
    await expect(session.activate('demo.target')).rejects.toMatchObject({code: 'session_closed'})
    await expect(session.deactivate('demo.target')).rejects.toMatchObject({code: 'session_closed'})
    await expect(session.uninstall('demo.target')).rejects.toMatchObject({code: 'session_closed'})
    await expect(session.install({dependencies: {}, preview: true})).rejects.toMatchObject({code: 'session_closed'})
    await expect(session.patchInstall()).rejects.toMatchObject({code: 'session_closed'})
  })
})

describe('session.reload', () => {
  it('sends reload with explicit or omitted id and validates the resolved plugin id', async () => {
    const client = await track(
      openStubClient({
        stub: {
          handlers: {
            reload: params => {
              const id = (params as {id?: string} | undefined)?.id ?? 'demo.target'
              return {result: {ok: true, id, active: true}}
            }
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    expect(await session.reload()).toEqual({ok: true, id: 'demo.target', active: true})
    expect(await session.reload('demo.other')).toEqual({ok: true, id: 'demo.other', active: true})
    const requests = client.stub.activeConnection?.requests ?? []
    expect(requests.map(request => ({method: request.method, params: request.params}))).toEqual([
      {method: 'reload', params: {}},
      {method: 'reload', params: {id: 'demo.other'}}
    ])
  })

  it('rejects invalid ids, remote unsupported errors and malformed reload results', async () => {
    let mode = 'unsupported'
    let result: unknown = {ok: true, id: 'demo.target', active: true}
    const client = await track(
      openStubClient({
        stub: {
          handlers: {
            reload: params => {
              if (mode === 'unsupported') {
                return {error: {code: 'unsupported_capability', message: 'reload is not supported'}}
              }
              if (mode === 'not-installed') return {error: {code: 'not_installed', message: 'missing'}}
              if (typeof result === 'object' && result !== null && 'id' in result) {
                const requested = (params as {id?: string} | undefined)?.id
                if (requested !== undefined && (result as {id?: unknown}).id === 'requested') {
                  return {result: {...result, id: requested}}
                }
              }
              return {result}
            }
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    await expect(session.reload()).rejects.toMatchObject({code: 'unsupported_capability'})
    mode = 'not-installed'
    await expect(session.reload('demo.target')).rejects.toMatchObject({code: 'not_installed'})
    mode = 'result'
    const before = client.stub.activeConnection?.requests.length ?? 0
    await expect(session.reload('BAD')).rejects.toMatchObject({code: 'invalid_argument'})
    expect(client.stub.activeConnection?.requests.length ?? 0).toBe(before)
    result = {ok: true, id: 'requested', active: true}
    expect(await session.reload('demo.custom')).toEqual({ok: true, id: 'demo.custom', active: true})
    for (const bad of [
      {ok: true, id: 'demo.target'},
      {ok: true, id: 'demo.target', active: false},
      {ok: true, id: 'BAD', active: true},
      {ok: true, id: 'other.plugin', active: true},
      {ok: false, id: 'demo.target', active: true}
    ]) {
      result = bad
      await expect(session.reload('demo.target')).rejects.toMatchObject({code: 'protocol_error'})
    }
    result = {ok: true, id: 'demo.resolved', active: true}
    await expect(session.reload()).resolves.toEqual({ok: true, id: 'demo.resolved', active: true})
  })

  it('rejects reload after close', async () => {
    const client = await track(openStubClient())
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    await session.close()
    await expect(session.reload()).rejects.toMatchObject({code: 'session_closed'})
    await expect(session.reload('demo.target')).rejects.toMatchObject({code: 'session_closed'})
  })
})
