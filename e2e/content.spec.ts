import {createHash} from 'node:crypto'
import {expect, it} from 'vitest'
import {createTestkit} from '../packages/plugin-testkit/src/index.js'

const ids = Array.from({length: 3000}, (_, i) => 'item-' + String(i + 1))
const digest = createHash('sha256').update(JSON.stringify(ids)).digest('hex')
const provider = {id: 'list', contract: 'bilimusic.content.browse', version: 1}
const resolver = {id: 'find', contract: 'bilimusic.content.resolve', version: 1}

function item(sourceEntryId: string) {
  return {sourceEntryId, title: 'Repeated song', playback: {kind: 'resolve', resolver: 'find'}}
}

it('preserves the ordered 3000-row digest across provider and player pages, resolving only occurrence 37', async () => {
  expect(digest).toBe('3108f411eace3436b66b5baae461a0ae2a2b120ac8845df911114a75fca541c3')
  const kit = createTestkit({
    pluginId: 'fixture.queue',
    permissions: [
      {name: 'player.control'},
      {name: 'player.read'},
      {name: 'catalog.search'},
      {name: 'extensions.provide', scope: {contracts: [provider.contract, resolver.contract]}}
    ],
    contributes: {
      providers: [
        {...provider, title: 'Songs'},
        {...resolver, title: 'Resolve'}
      ]
    }
  })
  const resolved: string[] = []
  await kit.activate(sdk => {
    sdk.extensions.provide(provider, ({input}) => {
      const {
        directory,
        entries,
        limit,
        orderOffset = 0
      } = input as {directory: string; entries?: string[]; limit: number; orderOffset?: number}
      const base = {directory, listRevision: 'v1', reread: true, total: ids.length}
      if (entries) return {...base, items: entries.map(item).reverse()}
      return {
        ...base,
        items: orderOffset ? [] : ids.slice(0, limit).map(item),
        order: {offset: orderOffset, ids: ids.slice(orderOffset, orderOffset + 200), digest}
      }
    })
    sdk.extensions.provide(resolver, ({input}) => {
      resolved.push((input as {sourceEntryId: string}).sourceEntryId)
      return {kind: 'track', track: 'same'}
    })
    sdk.commands.bind('play', () => sdk.player.playList({snapshot: 'rank', sourceEntryId: 'item-37'}))
  })
  await kit.content.command('play')
  await kit.content.settled()
  const first = await kit.sdk.player.getQueueEntries()
  expect(first.current).toBe(first.items[36]?.queueEntryId)
  const rows = [...first.items]
  let next = first.next
  while (next) {
    const page = await kit.sdk.player.getQueueEntries(next)
    expect(page.revision).toBe(first.revision)
    rows.push(...page.items)
    next = page.next
  }
  expect(rows.map(row => row.sourceEntryId)).toEqual(ids)
  expect(new Set(rows.map(row => row.queueEntryId)).size).toBe(ids.length)
  expect(rows.filter(row => row.status === 'ready')).toHaveLength(1)
  expect(resolved).toEqual(['item-37'])
  await kit.close()
})
