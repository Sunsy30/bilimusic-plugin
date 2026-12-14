import {createTestkit} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {importSources} from '../src/index/import.ts'
import {utf8Encode} from '../src/index/utf8.ts'
import {activate} from '../src/main.ts'
import {PLUGIN_ID} from '../src/plugin.ts'
import type {SourceConfig} from '../src/sources/model.ts'

const SOURCE: SourceConfig = {
  id: 'notes',
  title: 'Notes',
  kind: 'manual',
  location: 'notes.md',
  chunk: {maxChars: 800, overlap: 0},
  enabled: true
}

async function activated() {
  const kit = createTestkit({
    pluginId: PLUGIN_ID,
    permissions: [{name: 'views.open', scope: {renderers: ['standard']}}, {name: 'storage.blob'}, {name: 'mcp.serve'}]
  })
  await kit.activate(activate)
  return kit
}

describe('bmknow activation', () => {
  it('registers the storage-backed tools and removes them on deactivation', async () => {
    const kit = await activated()
    expect(kit.toolNames).toEqual(['sunsy30.bmknow.read', 'sunsy30.bmknow.search'])
    await kit.deactivate()
    expect(kit.toolNames).toEqual([])
  })

  it('hides and rejects the tools when storage.blob is revoked', async () => {
    const kit = await activated()
    expect(kit.toolNames).toEqual(['sunsy30.bmknow.read', 'sunsy30.bmknow.search'])
    kit.revoke('storage.blob')
    expect(kit.toolNames).toEqual([])
    await expect(
      Promise.resolve().then(() => kit.callTool('sunsy30.bmknow.search', {query: 'alpha'}))
    ).rejects.toMatchObject({
      code: 'permission_denied'
    })
    await kit.close()
  })

  it('serves search and read from the committed generation', async () => {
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
    expect(await kit.callTool('sunsy30.bmknow.read', {docId: 'notes/notes.md', lineEnd: 1})).toMatchObject({
      text: '# Alpha'
    })
    await kit.close()
  })
})
