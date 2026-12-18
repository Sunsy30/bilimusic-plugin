import {createTestkit} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {importSources} from '../src/index/import.ts'
import {utf8Encode} from '../src/index/utf8.ts'
import {activate} from '../src/main.ts'
import {PLUGIN_ID} from '../src/plugin.ts'
import type {SourceConfig} from '../src/sources/model.ts'
import {SOURCES_KEY} from '../src/sources/store.ts'

const SOURCE: SourceConfig = {
  id: 'notes',
  title: 'Notes',
  kind: 'manual',
  location: 'notes.md',
  chunk: {maxChars: 800, overlap: 0},
  enabled: true
}

async function activated(seed?: Record<string, unknown>) {
  const kit = createTestkit({
    pluginId: PLUGIN_ID,
    permissions: [{name: 'views.open', scope: {renderers: ['standard']}}, {name: 'storage.blob'}, {name: 'mcp.serve'}]
  })
  if (seed !== undefined) await kit.storage.commit({set: seed as never})
  await kit.activate(activate)
  return kit
}

describe('bmknow activation', () => {
  it('registers the storage-backed tools and removes them on deactivation', async () => {
    const kit = await activated()
    expect(kit.toolNames).toEqual([
      'sunsy30.bmknow.context',
      'sunsy30.bmknow.read',
      'sunsy30.bmknow.search',
      'sunsy30.bmknow.status'
    ])
    await kit.deactivate()
    expect(kit.toolNames).toEqual([])
  })

  it('activates and keeps settings usable when the host gates MCP off', async () => {
    const kit = createTestkit({
      pluginId: PLUGIN_ID,
      permissions: [
        {name: 'views.open', scope: {renderers: ['standard']}},
        {name: 'storage.blob'},
        {name: 'mcp.serve', required: false}
      ],
      grantedPermissions: ['views.open', 'storage.blob']
    })
    await kit.activate(activate)
    expect(kit.toolNames).toEqual([])
    await kit.deactivate()
    await kit.close()
  })

  it('skips registration when the host reports mcp.serve unavailable', async () => {
    const kit = createTestkit({
      pluginId: PLUGIN_ID,
      permissions: [
        {name: 'views.open', scope: {renderers: ['standard']}},
        {name: 'storage.blob'},
        {name: 'mcp.serve', required: false}
      ],
      unavailablePermissions: ['mcp.serve']
    })
    await kit.activate(activate)
    expect(kit.toolNames).toEqual([])
    expect(kit.logs).toEqual([])
    await kit.close()
  })

  it('keeps the plugin active when a tool registration is rejected', async () => {
    const kit = createTestkit({
      pluginId: PLUGIN_ID,
      permissions: [
        {name: 'views.open', scope: {renderers: ['standard']}},
        {name: 'storage.blob'},
        {name: 'mcp.serve', required: false}
      ],
      grantedPermissions: ['views.open', 'mcp.serve']
    })
    await kit.activate(activate)
    expect(kit.toolNames).toEqual([])
    expect(kit.logs).toEqual([
      expect.objectContaining({
        level: 'warning',
        event: 'mcp.tool.registration_failed',
        fields: {tool: 'sunsy30.bmknow.search', code: 'permission_denied'}
      }),
      expect.objectContaining({
        level: 'warning',
        event: 'mcp.tool.registration_failed',
        fields: {tool: 'sunsy30.bmknow.read', code: 'permission_denied'}
      }),
      expect.objectContaining({
        level: 'warning',
        event: 'mcp.tool.registration_failed',
        fields: {tool: 'sunsy30.bmknow.context', code: 'permission_denied'}
      }),
      expect.objectContaining({
        level: 'warning',
        event: 'mcp.tool.registration_failed',
        fields: {tool: 'sunsy30.bmknow.status', code: 'permission_denied'}
      })
    ])
    await kit.close()
  })

  it('hides and rejects the tools when storage.blob is revoked', async () => {
    const kit = await activated()
    expect(kit.toolNames).toEqual([
      'sunsy30.bmknow.context',
      'sunsy30.bmknow.read',
      'sunsy30.bmknow.search',
      'sunsy30.bmknow.status'
    ])
    kit.revoke('storage.blob')
    expect(kit.toolNames).toEqual([])
    await expect(kit.callTool('sunsy30.bmknow.search', {query: 'alpha'})).rejects.toMatchObject({
      code: 'not_found'
    })
    await kit.close()
  })

  it('serves search, read, context and status from the committed generation', async () => {
    const kit = await activated()
    await importSources({
      generation: 'g1',
      sources: [
        {
          source: SOURCE,
          documents: [{path: 'notes.md', bytes: utf8Encode('# Alpha\n\nAlpha beta gamma.\n')}]
        }
      ],
      blob: kit.blobApi,
      storage: kit.storage
    })

    expect(await kit.callTool('sunsy30.bmknow.search', {query: 'alpha', limit: 1})).toMatchObject({
      generation: 'g1',
      hits: [{docId: 'notes/notes.md'}]
    })
    expect(await kit.callTool('sunsy30.bmknow.read', {docId: 'notes/notes.md', lineEnd: 1, after: 0})).toMatchObject({
      text: '# Alpha'
    })
    const search = (await kit.callTool('sunsy30.bmknow.search', {query: 'alpha', limit: 1})) as {
      hits: {chunkId: string}[]
    }
    const hit = search.hits[0]
    if (hit === undefined) throw new Error('expected a search hit')
    expect(await kit.callTool('sunsy30.bmknow.context', {docId: 'notes/notes.md', chunkId: hit.chunkId})).toMatchObject(
      {chunkId: hit.chunkId, docId: 'notes/notes.md'}
    )
    expect(await kit.callTool('sunsy30.bmknow.status')).toMatchObject({state: 'ready', generation: 'g1'})
    await kit.close()
  })

  it('pushes the loaded settings state when the settings view opens', async () => {
    const kit = createTestkit({
      pluginId: PLUGIN_ID,
      permissions: [
        {name: 'views.open', scope: {renderers: ['standard']}},
        {name: 'storage.blob'},
        {name: 'files.read'},
        {name: 'mcp.serve', required: false}
      ],
      unavailablePermissions: ['mcp.serve'],
      contributes: {
        views: [
          {
            id: 'settings',
            title: '知识库设置',
            presentation: 'page',
            renderer: 'standard',
            registration: 'settings',
            uiEntry: 'code/settings.js'
          }
        ]
      }
    })
    await kit.storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [SOURCE]} as never}})
    await kit.activate(activate)
    const page = await kit.content.open('settings', null)
    expect(kit.content.pages.get(page)?.value).toMatchObject({
      loaded: true,
      error: '',
      sources: [{id: 'notes', title: 'Notes', enabled: true, documents: 0}],
      index: {state: 'empty'}
    })
    const refreshed = await kit.content.send(page, 'refresh')
    expect(refreshed).toMatchObject({loaded: true, sources: [{id: 'notes'}]})
    await kit.close()
  })

  it('registers and serves the source tools when a configuration is persisted', async () => {
    const kit = await activated({[SOURCES_KEY]: {schema: 1, sources: [SOURCE]}})
    expect(kit.toolNames).toEqual([
      'sunsy30.bmknow.context',
      'sunsy30.bmknow.describe-source',
      'sunsy30.bmknow.list-sources',
      'sunsy30.bmknow.read',
      'sunsy30.bmknow.search',
      'sunsy30.bmknow.status'
    ])
    await expect(kit.callTool('sunsy30.bmknow.list-sources')).resolves.toEqual({
      sources: [
        {
          id: 'notes',
          title: 'Notes',
          kind: 'manual',
          enabled: true,
          chunk: {maxChars: 800, overlap: 0}
        }
      ]
    })
    await expect(kit.callTool('sunsy30.bmknow.describe-source', {id: 'notes'})).resolves.toMatchObject({
      id: 'notes',
      title: 'Notes'
    })
    await kit.close()
  })

  it('reports a damaged configuration even when MCP is gated off', async () => {
    const kit = createTestkit({
      pluginId: PLUGIN_ID,
      permissions: [
        {name: 'views.open', scope: {renderers: ['standard']}},
        {name: 'storage.blob'},
        {name: 'mcp.serve', required: false}
      ],
      grantedPermissions: ['views.open', 'storage.blob'],
      unavailablePermissions: ['mcp.serve']
    })
    await kit.storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [{id: 'broken'}]}} as never})
    await kit.activate(activate)
    expect(kit.toolNames).toEqual([])
    expect(kit.logs).toEqual([
      expect.objectContaining({
        level: 'warning',
        event: 'sources.config_invalid',
        fields: {problemCount: 1}
      })
    ])
    await kit.close()
  })

  it('skips the source tools when the stored configuration is damaged', async () => {
    const kit = await activated({[SOURCES_KEY]: {schema: 1, sources: [{id: 'broken'}]}})
    expect(kit.toolNames).toEqual([
      'sunsy30.bmknow.context',
      'sunsy30.bmknow.read',
      'sunsy30.bmknow.search',
      'sunsy30.bmknow.status'
    ])
    expect(kit.logs).toEqual([
      expect.objectContaining({
        level: 'warning',
        event: 'sources.config_invalid',
        fields: {problemCount: 1}
      })
    ])
    await kit.close()
  })

  it('logs a warning and keeps the base tools when reading the configuration fails', async () => {
    const kit = createTestkit({
      pluginId: PLUGIN_ID,
      permissions: [{name: 'views.open', scope: {renderers: ['standard']}}, {name: 'storage.blob'}, {name: 'mcp.serve'}]
    })
    const failure = Object.assign(new Error('storage offline: /secret/path'), {code: 'storage_unavailable'})
    kit.storage.get = () => Promise.reject(failure)
    await kit.activate(activate)
    expect(kit.toolNames).toEqual([
      'sunsy30.bmknow.context',
      'sunsy30.bmknow.read',
      'sunsy30.bmknow.search',
      'sunsy30.bmknow.status'
    ])
    expect(kit.logs).toEqual([
      expect.objectContaining({
        level: 'warning',
        event: 'sources.config_unreadable',
        fields: {code: 'storage_unavailable'}
      })
    ])
    expect(JSON.stringify(kit.logs)).not.toContain('/secret/path')
    await kit.close()
  })

  it('keeps the KV-backed source tools when storage.blob is revoked', async () => {
    const kit = await activated({[SOURCES_KEY]: {schema: 1, sources: [SOURCE]}})
    expect(kit.toolNames).toHaveLength(6)
    kit.revoke('storage.blob')
    expect(kit.toolNames).toEqual(['sunsy30.bmknow.describe-source', 'sunsy30.bmknow.list-sources'])
    await kit.close()
  })
})
