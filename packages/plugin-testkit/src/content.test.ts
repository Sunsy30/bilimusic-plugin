import {describe, expect, it} from 'vitest'
import {createTestkit} from './index.js'

const views = [
  {
    id: 'home',
    title: 'Home',
    presentation: 'page',
    renderer: 'standard',
    uiEntry: 'code/ui.js',
    registration: 'actions'
  }
] as const
const list = {id: 'list', contract: 'bilimusic.content.browse', version: 1}
const find = {id: 'find', contract: 'bilimusic.content.resolve', version: 1}
function fixture() {
  return createTestkit({
    pluginId: 'fixture.songs',
    now: () => 1234,
    permissions: [
      {name: 'views.open', scope: {renderers: ['standard']}},
      {
        name: 'http.request',
        scope: {allow: [{origin: 'https://example.org', pathPrefix: '/covers', methods: ['GET']}]}
      },
      {name: 'extensions.provide', scope: {contracts: [list.contract, find.contract]}},
      {name: 'player.read'},
      {name: 'player.control', scope: {actions: ['play']}},
      {name: 'player.queue.write', scope: {actions: ['removeEntries', 'moveEntry', 'addList']}},
      {name: 'catalog.search'}
    ],
    contributes: {
      views: [...views],
      providers: [
        {...list, title: 'List'},
        {...find, title: 'Find'}
      ]
    }
  })
}
describe('content host', () => {
  it('opens a standard page, delivers views.opened and accepts views.post state updates', async () => {
    const kit = fixture()
    await kit.activate(sdk => {
      sdk.views.on('opened', async event => {
        if (event.value.id !== 'home') return
        await sdk.views.post(event.value.instance, 'state', {title: 'Pushed'})
      })
    })
    const page = await kit.content.open('home', {title: 'Initial'})
    expect(kit.content.pages.get(page)?.value).toEqual({title: 'Pushed'})
    await kit.close()
  })

  it('uses the real SDK dispatch path and scopes artwork and events to a page', async () => {
    const kit = fixture()
    const times: number[] = []
    await kit.activate(sdk => {
      sdk.views.on('opened', e => {
        times.push(e.atMs)
      })
      sdk.views.on('closed', e => {
        times.push(e.atMs)
      })
      sdk.commands.bind('open', () => sdk.views.open('home', {title: 'Refresh'}))
      sdk.views.handle('actions', {
        refresh: () => ({title: 'Refreshed'}),
        cover: () => sdk.views.referenceArtwork({url: 'https://example.org/covers/a.jpg'}),
        malformed: () => sdk.views.referenceArtwork({url: 'not a URL'}),
        denied: () => sdk.views.referenceArtwork({url: 'https://example.org/covers2/a.jpg'})
      })
    })
    const {content, sdk} = kit
    await expect(sdk.commands.execute('open')).rejects.toMatchObject({code: 'permission_denied'})
    const page = (await content.command('open')) as string
    expect(content.pages.get(page)?.value).toEqual({title: 'Refresh'})
    expect(await content.send(page, 'refresh')).toEqual({title: 'Refreshed'})
    await expect(content.send(page, 'denied')).rejects.toMatchObject({code: 'permission_denied'})
    await expect(content.send(page, 'malformed')).rejects.toMatchObject({code: 'permission_denied'})
    const ref = (await content.send(page, 'cover')) as string
    expect(content.artwork(page, ref)).toEqual({url: 'https://example.org/covers/a.jpg'})
    expect(() => content.artwork('another', ref)).toThrow()
    await sdk.views.close(page)
    expect(times).toEqual([1234, 1234])
    expect(() => content.artwork(page, ref)).toThrow()
    await expect(content.send(page, 'refresh')).rejects.toMatchObject({code: 'stale_context'})
    await kit.close()
  })
  it('freezes occurrence order, resolves only the selected row and rejects stale edits', async () => {
    const kit = fixture()
    const calls: unknown[] = []
    await kit.activate(sdk => {
      sdk.extensions.provide(list, () => ({
        directory: 'rank',
        listRevision: 'v1',
        reread: true,
        total: 60,
        items: Array.from({length: 60}, (_, n) => ({
          sourceEntryId: 'item-' + String(n + 1),
          title: 'Song',
          playback: {kind: 'resolve', resolver: 'find'}
        }))
      }))
      sdk.extensions.provide(find, ({input}) => {
        calls.push(input)
        return {kind: 'track', track: 'same'}
      })
      sdk.commands.bind('play', () => sdk.player.playList({snapshot: 'rank', sourceEntryId: 'item-37'}))
      sdk.commands.bind('remove', async args =>
        sdk.player.editQueue(args as Parameters<typeof sdk.player.editQueue>[0])
      )
    })
    await expect(kit.sdk.commands.execute('play')).rejects.toMatchObject({code: 'permission_denied'})
    await kit.content.command('play')
    await kit.content.settled()
    const page = await kit.sdk.player.getQueueEntries()
    expect(page.items).toHaveLength(50)
    expect(page.current).toEqual(page.items[36]?.queueEntryId)
    expect(page.items[36]?.status).toBe('ready')
    expect(calls).toEqual([{sourceEntryId: 'item-37', directory: 'rank', listRevision: 'v1', purpose: 'play'}])
    expect((await kit.sdk.player.getQueueEntries(page.next)).items).toHaveLength(10)
    const change = {
      revision: page.revision,
      edit: {kind: 'removeEntries', entryIds: [page.items[0]?.queueEntryId ?? '']}
    }
    await kit.content.command('remove', change)
    await expect(kit.content.command('remove', change)).rejects.toMatchObject({code: 'conflict'})
    await expect(kit.sdk.player.getQueueEntries(page.next)).rejects.toMatchObject({code: 'conflict'})
    kit.revoke('player.read')
    await expect(kit.sdk.player.getQueueEntries()).rejects.toMatchObject({code: 'permission_denied'})
    await kit.close()
  })
  it('invalidates an in-flight provider on revoke even after regrant', async () => {
    const kit = fixture()
    let finish = () => {}
    const pending = new Promise<void>(resolve => {
      finish = resolve
    })
    await kit.activate(sdk => {
      sdk.extensions.provide(list, async () => {
        await pending
        return {directory: 'rank', listRevision: 'r', reread: true, items: []}
      })
    })
    const result = kit.content.browse({directory: 'rank'})
    kit.revoke('extensions.provide')
    kit.grant('extensions.provide')
    finish()
    await expect(result).rejects.toMatchObject({code: 'stale_context'})
    await kit.close()
  })
})
