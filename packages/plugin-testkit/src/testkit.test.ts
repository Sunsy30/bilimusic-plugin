import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {PluginError} from '@bilimusic/plugin-sdk'
import type {Activate, Json, PermissionName, Sdk, SettingField} from '@bilimusic/plugin-sdk'
import {afterEach, describe, expect, it} from 'vitest'
import {
  createMockMcp,
  createMockSdk,
  createMockState,
  createTestkit,
  loadPluginFixture,
  validatePermissionRequests,
  type TestkitActivate,
  type MockToolDescriptor
} from './index.js'

const ECHO: MockToolDescriptor = {
  name: 'author.music-tools.echo',
  description: 'Echo the input back',
  inputSchema: {type: 'object', properties: {text: {type: 'string'}}},
  risk: 'read',
  confirm: 'never',
  requiredPermissions: ['player.read']
}

const COLUMNS: SettingField = {
  key: 'columns',
  label: '列数',
  scope: 'device',
  type: 'integer',
  min: 1,
  max: 9,
  default: 3
}

const cleanups: string[] = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(directory => rm(directory, {recursive: true, force: true})))
})

/** The mock registry may fail synchronously or through a rejected promise. */
async function rejection(operation: () => unknown): Promise<PluginError> {
  try {
    await Promise.resolve().then(operation)
  } catch (error) {
    if (error instanceof PluginError) return error
    throw error
  }
  throw new Error('expected the operation to fail')
}

async function fixture(files: Record<string, unknown>): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'plugin-testkit-'))
  cleanups.push(directory)
  for (const [name, value] of Object.entries(files)) await writeFile(join(directory, name), JSON.stringify(value))
  return directory
}

function manifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: 'bmplugin/1',
    id: 'author.music-tools',
    version: '1.2.3',
    hostApiVersion: 2,
    minAppVersion: '0.1.0',
    platforms: ['windows'],
    entry: 'index.mjs',
    permissions: [{name: 'player.read'}],
    ...overrides
  }
}

describe('createMockSdk', () => {
  it('is assignable to the SDK type', () => {
    const sdk: Sdk = createMockSdk(createMockState({pluginId: 'author.music-tools'}))
    expect(typeof sdk.host.getInfo).toBe('function')
  })

  it('accepts a real Activate alongside a mock-typed callback', async () => {
    const kit = createTestkit({
      pluginId: 'author.music-tools',
      permissions: [{name: 'player.read'}, {name: 'mcp.serve'}]
    })
    const realActivate: Activate = async sdk => {
      await sdk.diagnostics.log('info', 'from-real-activate')
    }
    await kit.activate(realActivate)
    await kit.deactivate()

    const mockActivate: TestkitActivate = async sdk => {
      await sdk.mcp.registerTool(ECHO, () => null)
    }
    await kit.activate(mockActivate)
    expect(kit.toolNames).toEqual(['author.music-tools.echo'])
  })

  it('reports missing namespaces as unsupported instead of crashing', async () => {
    const kit = createTestkit({pluginId: 'author.music-tools'})
    await expect(Promise.resolve().then(() => kit.sdk.player.getState())).rejects.toMatchObject({code: 'unsupported'})
  })
})

describe('createTestkit', () => {
  it('activates, registers and calls tools, then disposes them on deactivate', async () => {
    const kit = createTestkit({
      pluginId: 'author.music-tools',
      permissions: [{name: 'player.read'}, {name: 'mcp.serve'}]
    })
    expect(kit.active).toBe(false)

    await kit.activate(async sdk => {
      await sdk.mcp.registerTool(ECHO, args => ({echo: args}))
      sdk.commands.bind('echo', args => ({echo: args}))
    })

    expect(kit.active).toBe(true)
    expect(kit.toolNames).toEqual(['author.music-tools.echo'])
    await expect(kit.callTool('author.music-tools.echo', {text: '你好'})).resolves.toEqual({echo: {text: '你好'}})
    await expect(kit.sdk.commands.execute('echo', 1)).resolves.toEqual({echo: 1})

    await kit.deactivate()
    expect(kit.active).toBe(false)
    expect(kit.toolNames).toEqual([])
    expect((await rejection(() => kit.callTool('author.music-tools.echo'))).code).toBe('invalid_argument')
    expect((await rejection(() => kit.sdk.commands.execute('echo', 1))).code).toBe('not_found')
  })

  it('rolls back registrations when activation fails', async () => {
    const kit = createTestkit({
      pluginId: 'author.music-tools',
      permissions: [{name: 'player.read'}, {name: 'mcp.serve'}]
    })
    await expect(
      kit.activate(async sdk => {
        await sdk.mcp.registerTool(ECHO, () => null)
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')

    expect(kit.active).toBe(false)
    expect(kit.toolNames).toEqual([])
    await expect(kit.activate(() => undefined)).resolves.toBeUndefined()
  })

  it('refuses to activate twice or call tools while inactive', async () => {
    const kit = createTestkit({pluginId: 'author.music-tools', permissions: [{name: 'player.read'}]})
    expect((await rejection(() => kit.callTool('author.music-tools.echo'))).code).toBe('invalid_argument')

    await kit.activate(() => undefined)
    expect((await rejection(() => kit.activate(() => undefined))).code).toBe('conflict')
  })

  it('drops tools on revocation and does not restore them on a later grant', async () => {
    const kit = createTestkit({
      pluginId: 'author.music-tools',
      permissions: [{name: 'player.read'}, {name: 'mcp.serve'}]
    })
    const seen: string[] = []
    await kit.activate(async sdk => {
      await sdk.mcp.registerTool(ECHO, () => null)
      sdk.host.on('permissionChanged', event => {
        seen.push(`${event.value.name}:${String(event.value.granted)}`)
      })
    })

    expect((await rejection(() => kit.callTool('author.music-tools.missing'))).code).toBe('not_found')

    kit.revoke('player.read')
    expect(seen).toEqual(['player.read:false'])
    expect(kit.toolNames).toEqual([])
    expect(kit.mcp.has('author.music-tools.echo')).toBe(false)
    expect((await rejection(() => kit.callTool('author.music-tools.echo'))).code).toBe('not_found')

    kit.grant('player.read')
    expect(seen).toEqual(['player.read:false', 'player.read:true'])
    expect(kit.toolNames).toEqual([])
    expect((await rejection(() => kit.callTool('author.music-tools.echo'))).code).toBe('not_found')
  })

  it('requires mcp.serve to register a tool', async () => {
    const kit = createTestkit({pluginId: 'author.music-tools', permissions: [{name: 'player.read'}]})
    const error = await rejection(() => kit.sdk.mcp.registerTool(ECHO, () => null))
    expect(error.code).toBe('permission_denied')
    expect(error.message).toContain('mcp.serve')
  })

  it('drops every tool when mcp.serve is revoked', async () => {
    const kit = createTestkit({
      pluginId: 'author.music-tools',
      permissions: [{name: 'player.read'}, {name: 'mcp.serve'}]
    })
    await kit.activate(async sdk => {
      await sdk.mcp.registerTool(ECHO, () => null)
    })
    expect(kit.toolNames).toEqual(['author.music-tools.echo'])

    kit.revoke('mcp.serve')
    expect(kit.toolNames).toEqual([])
    expect(kit.mcp.has('author.music-tools.echo')).toBe(false)
    expect((await rejection(() => kit.callTool('author.music-tools.echo'))).code).toBe('not_found')
    expect((await rejection(() => kit.sdk.mcp.registerTool(ECHO, () => null))).code).toBe('permission_denied')

    kit.grant('mcp.serve')
    expect(kit.toolNames).toEqual([])
    await kit.sdk.mcp.registerTool(ECHO, () => null)
    expect(kit.toolNames).toEqual(['author.music-tools.echo'])
  })

  it('gates listTools, callTool, has, size and unregisterTool on mcp.serve', async () => {
    const granted = new Set<PermissionName>(['player.read', 'mcp.serve'])
    const mcp = createMockMcp({pluginId: 'author.music-tools', granted: () => granted})
    await mcp.registerTool(ECHO, () => null)
    expect(mcp.has(ECHO.name)).toBe(true)
    expect(mcp.size).toBe(1)

    granted.delete('mcp.serve')
    expect(mcp.listTools()).toEqual([])
    expect(mcp.has(ECHO.name)).toBe(false)
    expect(mcp.size).toBe(0)
    expect((await rejection(() => mcp.callTool(ECHO.name))).code).toBe('not_found')
    expect((await rejection(() => mcp.unregisterTool(ECHO.name))).code).toBe('permission_denied')
    expect((await rejection(() => mcp.registerTool(ECHO, () => null))).code).toBe('permission_denied')

    granted.add('mcp.serve')
    expect(mcp.has(ECHO.name)).toBe(true)
    expect(mcp.size).toBe(1)
    await mcp.unregisterTool(ECHO.name)
    expect(mcp.has(ECHO.name)).toBe(false)
  })

  it('only grants permissions the manifest declared', async () => {
    const kit = createTestkit({pluginId: 'author.music-tools', permissions: [{name: 'player.read'}]})
    const info = await kit.sdk.host.getInfo()
    expect(Object.keys(info.capabilities)).toEqual(['player.read'])
    await expect(kit.sdk.host.requestPermission('library.read')).resolves.toBe('denied')
    await expect(kit.sdk.host.requestPermission('player.read')).resolves.toBe('granted')
    expect((await rejection(() => kit.grant('library.read'))).code).toBe('invalid_argument')
    expect(
      (
        await rejection(() =>
          createTestkit({
            pluginId: 'author.music-tools',
            permissions: [{name: 'player.read'}],
            grantedPermissions: ['library.read']
          })
        )
      ).code
    ).toBe('invalid_argument')
  })

  it('fails activation when a tool requires an undeclared permission', async () => {
    const kit = createTestkit({
      pluginId: 'author.music-tools',
      permissions: [{name: 'player.read'}, {name: 'mcp.serve'}]
    })
    await expect(
      kit.activate(async sdk => {
        await sdk.mcp.registerTool({...ECHO, requiredPermissions: ['library.read']}, () => null)
      })
    ).rejects.toMatchObject({code: 'permission_denied'})
    expect(kit.active).toBe(false)
  })

  it('unregisters a tool idempotently', async () => {
    const kit = createTestkit({
      pluginId: 'author.music-tools',
      permissions: [{name: 'player.read'}, {name: 'mcp.serve'}]
    })
    await kit.activate(async sdk => {
      const registration = await sdk.mcp.registerTool(ECHO, () => null)
      expect(registration.name).toBe(ECHO.name)
    })
    await kit.sdk.mcp.unregisterTool(ECHO.name)
    expect(kit.toolNames).toEqual([])
    await expect(kit.sdk.mcp.unregisterTool(ECHO.name)).resolves.toBeUndefined()
    await kit.close()
  })

  it('close() permanently shuts the testkit down', async () => {
    const kit = createTestkit({
      pluginId: 'author.music-tools',
      permissions: [{name: 'player.read'}, {name: 'mcp.serve'}]
    })
    await kit.activate(async sdk => {
      await sdk.mcp.registerTool(ECHO, () => null)
    })
    await kit.close()
    expect(kit.active).toBe(false)
    expect(kit.toolNames).toEqual([])
    expect((await rejection(() => kit.callTool('author.music-tools.echo'))).code).toBe('invalid_argument')
    expect((await rejection(() => kit.grant('player.read'))).code).toBe('invalid_argument')
    await expect(kit.close()).resolves.toBeUndefined()
  })

  it('refuses to register a tool whose permissions were not granted', async () => {
    const kit = createTestkit({
      pluginId: 'author.music-tools',
      permissions: [{name: 'player.read'}, {name: 'mcp.serve'}],
      grantedPermissions: ['mcp.serve']
    })
    const error = await rejection(() => kit.sdk.mcp.registerTool(ECHO, () => null))
    expect(error.code).toBe('permission_denied')
    expect(error.message).toContain('player.read')
  })

  it('validates tool descriptors and rejects duplicate names', async () => {
    const kit = createTestkit({
      pluginId: 'author.music-tools',
      permissions: [{name: 'player.read'}, {name: 'mcp.serve'}]
    })
    expect(
      (await rejection(() => kit.sdk.mcp.registerTool({...ECHO, name: 'author.music-tools.1echo'}, () => null))).code
    ).toBe('invalid_argument')
    expect(
      (await rejection(() => kit.sdk.mcp.registerTool({...ECHO, name: 'author.music_tools.echo'}, () => null))).code
    ).toBe('invalid_argument')
    expect((await rejection(() => kit.sdk.mcp.registerTool({...ECHO, name: 'other.tool.echo'}, () => null))).code).toBe(
      'invalid_argument'
    )
    expect((await rejection(() => kit.sdk.mcp.registerTool({...ECHO, description: '  '}, () => null))).code).toBe(
      'invalid_argument'
    )
    await kit.sdk.mcp.registerTool(ECHO, () => null)
    expect((await rejection(() => kit.sdk.mcp.registerTool(ECHO, () => null))).code).toBe('conflict')
  })

  it('applies setting defaults, validates updates and notifies listeners', async () => {
    const kit = createTestkit({pluginId: 'author.music-tools', settings: {version: 2, fields: [COLUMNS]}})
    await expect(kit.sdk.settings.read()).resolves.toEqual({version: 2, revision: 's0', values: {columns: 3}})

    const updates: Json[] = []
    kit.sdk.settings.onChanged(snapshot => {
      updates.push(snapshot.values.columns ?? null)
    })
    const updated = await kit.sdk.settings.update({expectedRevision: 's0', patch: {columns: 5}})
    expect(updated).toEqual({version: 2, revision: 's1', values: {columns: 5}})
    expect(updates).toEqual([5])

    expect((await rejection(() => kit.sdk.settings.update({expectedRevision: 's0', patch: {columns: 6}}))).code).toBe(
      'conflict'
    )
    expect((await rejection(() => kit.sdk.settings.update({expectedRevision: 's1', patch: {columns: 99}}))).code).toBe(
      'invalid_argument'
    )
  })

  it('records diagnostics logs and paginates them', async () => {
    const kit = createTestkit({pluginId: 'author.music-tools', now: () => 1_700_000_000_000})
    await kit.sdk.diagnostics.log('info', 'activated', {reason: 'command'})
    const page = await kit.sdk.diagnostics.readOwn()
    expect(page.items).toEqual([
      {level: 'info', event: 'activated', fields: {reason: 'command'}, atMs: 1_700_000_000_000}
    ])
    expect(page.revision).toBe('l1')
    expect(page.next).toBeUndefined()
  })
})

describe('mock storage and blob', () => {
  it('commits with revisions and rejects stale expectations atomically', async () => {
    const kit = createTestkit({pluginId: 'author.music-tools'})
    await expect(kit.storage.commit({set: {settings: {volume: 1}}})).resolves.toBe('r1')
    await expect(kit.storage.get(['settings'])).resolves.toEqual([
      {key: 'settings', value: {volume: 1}, revision: 'r1'}
    ])

    expect(
      (await rejection(() => kit.storage.commit({set: {settings: {volume: 2}}, expected: {settings: null}}))).code
    ).toBe('conflict')
    expect((await rejection(() => kit.storage.commit({set: {other: 1}, expected: {settings: 'r0'}}))).code).toBe(
      'conflict'
    )
    await expect(kit.storage.get(['settings'])).resolves.toEqual([
      {key: 'settings', value: {volume: 1}, revision: 'r1'}
    ])
    await expect(kit.storage.commit({set: {other: 1}, expected: {settings: 'r1'}})).resolves.toBe('r2')
  })

  it('scans keys in code-unit order independent of locale', async () => {
    const kit = createTestkit({pluginId: 'author.music-tools'})
    await kit.storage.commit({set: {B: 1, a: 2, '音': 3, A: 4}})
    const page = await kit.storage.scan({})
    expect(page.items.map(item => item.key)).toEqual(['A', 'B', 'a', '音'])
  })

  it('isolates partitions and refuses values JSON cannot encode', async () => {
    const kit = createTestkit({pluginId: 'author.music-tools'})
    await kit.storage.commit({set: {token: 'device'}})
    await kit.storage.commit({partition: {connection: 'bili'}, set: {token: 'account'}})

    await expect(kit.storage.get(['token'])).resolves.toMatchObject([{value: 'device'}])
    await expect(kit.storage.get(['token'], {partition: {connection: 'bili'}})).resolves.toMatchObject([
      {value: 'account'}
    ])
    expect(
      (await rejection(() => kit.storage.commit({set: {bytes: new Uint8Array([1]) as unknown as Json}}))).code
    ).toBe('invalid_argument')
    expect((await rejection(() => kit.storage.commit({set: {ratio: Number.NaN}}))).code).toBe('invalid_argument')
  })

  it('round-trips blobs and copies stored bytes', async () => {
    const kit = createTestkit({pluginId: 'author.music-tools'})
    const bytes = new Uint8Array([1, 2, 3])
    await kit.blob.put('bmfts/a', bytes)
    bytes.fill(9)

    const read = await kit.blob.get('bmfts/a')
    expect(read).toEqual(new Uint8Array([1, 2, 3]))
    read?.fill(7)
    await expect(kit.blob.get('bmfts/a')).resolves.toEqual(new Uint8Array([1, 2, 3]))

    await kit.blob.put('meta.json', new Uint8Array([4]))
    await expect(kit.blob.list('bmfts/')).resolves.toMatchObject([{key: 'bmfts/a', bytes: 3}])
    await expect(kit.blob.usage()).resolves.toEqual({bytes: 4, entries: 2})
    await expect(kit.blob.delete('bmfts/a')).resolves.toBe(true)
    await expect(kit.blob.get('bmfts/a')).resolves.toBeNull()
    expect((await rejection(() => kit.blob.put('音'.repeat(61), new Uint8Array()))).code).toBe('invalid_argument')
  })
})

describe('plugin fixtures', () => {
  it('loads a manifest and its tool descriptors', async () => {
    const directory = await fixture({'manifest.json': manifest(), 'tools.json': [ECHO]})
    const loaded = await loadPluginFixture(directory)
    expect(loaded.directory).toBe(directory)
    expect(loaded.manifest.id).toBe('author.music-tools')
    expect(loaded.tools).toEqual([ECHO])
  })

  it('treats a missing tools.json as no tools', async () => {
    const loaded = await loadPluginFixture(await fixture({'manifest.json': manifest()}))
    expect(loaded.tools).toEqual([])
  })

  it('rejects entries that escape the fixture and unknown permissions', async () => {
    expect((await rejectionFixture(manifest({entry: '../outside.mjs'}))).code).toBe('invalid_argument')
    expect((await rejectionFixture(manifest({entry: '/absolute/index.mjs'}))).code).toBe('invalid_argument')
    expect((await rejectionFixture(manifest({permissions: [{name: 'nope.nope'}]}))).code).toBe('invalid_argument')
  })

  it('rejects unsupported manifest format, API version and platforms', async () => {
    expect((await rejectionFixture(manifest({format: 'bmplugin/2'}))).code).toBe('invalid_argument')
    expect((await rejectionFixture(manifest({hostApiVersion: 3}))).code).toBe('invalid_argument')
    expect((await rejectionFixture(manifest({platforms: ['solaris']}))).code).toBe('invalid_argument')
    expect((await rejectionFixture(manifest({platforms: []}))).code).toBe('invalid_argument')
  })

  it('rejects a non-array permissions field', async () => {
    expect((await rejectionFixture(manifest({permissions: {name: 'player.read'}}))).code).toBe('invalid_argument')
  })

  it('rejects non-object tool entries', async () => {
    const directory = await fixture({'manifest.json': manifest(), 'tools.json': [null]})
    await expect(loadPluginFixture(directory)).rejects.toMatchObject({code: 'invalid_argument'})
  })

  it('accepts canonical two-label plugin ids and rejects malformed ones', async () => {
    const loaded = await loadPluginFixture(await fixture({'manifest.json': manifest({id: 'bilimusic.bmknow'})}))
    expect(loaded.manifest.id).toBe('bilimusic.bmknow')
    expect((await rejectionFixture(manifest({id: 'bmknow'}))).code).toBe('invalid_argument')
    expect((await rejectionFixture(manifest({id: 'a.b.c'}))).code).toBe('invalid_argument')
    expect((await rejectionFixture(manifest({id: 'Author.tool'}))).code).toBe('invalid_argument')
  })

  it('rejects tool descriptors that do not belong to the plugin', async () => {
    const directory = await fixture({'manifest.json': manifest(), 'tools.json': [{...ECHO, name: 'other.tool.echo'}]})
    await expect(loadPluginFixture(directory)).rejects.toMatchObject({code: 'invalid_argument'})
  })
})

async function rejectionFixture(contents: Record<string, unknown>): Promise<PluginError> {
  try {
    await loadPluginFixture(await fixture({'manifest.json': contents}))
  } catch (error) {
    if (error instanceof PluginError) return error
    throw error
  }
  throw new Error('expected the fixture to be rejected')
}

describe('validatePermissionRequests', () => {
  it('deduplicates names and rejects names the installed SDK does not define', () => {
    expect(validatePermissionRequests([{name: 'player.read'}, {name: 'player.read'}])).toEqual(['player.read'])
    expect(() => validatePermissionRequests([{name: 'nope.nope' as PermissionName}])).toThrow(PluginError)
  })
})
