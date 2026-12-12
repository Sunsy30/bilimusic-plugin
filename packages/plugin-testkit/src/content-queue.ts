import {createHash} from 'node:crypto'
import {
  PluginError,
  type BrowseRequest,
  type BrowseResult,
  type ContentEntry,
  type QueueEntry,
  type QueueEntryEdit,
  type QueuePosition,
  type PlayListRequest
} from '@bilimusic/plugin-sdk'
import {validateProtocolPayload} from '@bilimusic/plugin-sdk/contract'

type Browse = (req: BrowseRequest) => Promise<BrowseResult>
type Source = {directory: string; listRevision: string; item: ContentEntry}
type Row = {id: string; source: Source; bindingVersion: number; track?: string; failed?: boolean}
function stale(): never {
  throw new PluginError('stale_context', 'Directory changed')
}
function invalid(): never {
  throw new PluginError('invalid_argument', 'Invalid queue entry or placement')
}
function conflict(): never {
  throw new PluginError('conflict', 'Queue changed')
}

async function indexed(browse: Browse, first: BrowseResult, items: Map<string, ContentEntry>) {
  const {directory, listRevision, total, order} = first
  if (!order || !first.reread || total === undefined || first.continuous || order.offset !== 0) invalid()
  const ids = [...order.ids]
  while (ids.length < total) {
    const page = await browse({directory, listRevision, orderOffset: ids.length})
    if (
      !page.reread ||
      page.total !== total ||
      !page.order?.ids.length ||
      page.order.digest !== order.digest ||
      page.order.offset !== ids.length
    )
      stale()
    ids.push(...page.order.ids)
  }
  if (
    ids.length !== total ||
    new Set(ids).size !== total ||
    createHash('sha256').update(JSON.stringify(ids)).digest('hex') !== order.digest
  )
    stale()
  const missing = ids.filter(id => !items.has(id))
  for (let start = 0; start < missing.length; start += 32) {
    const entries = missing.slice(start, start + 32)
    const result = await browse({directory, listRevision, entries, limit: entries.length})
    for (const item of result.items) items.set(item.sourceEntryId, item)
  }
  return ids.map(id => items.get(id) ?? stale())
}

function mergeRows(items: Map<string, ContentEntry>, page: BrowseResult) {
  const previous = items.size
  for (const entry of page.items) {
    const old = items.get(entry.sourceEntryId)
    if (old && old.title !== entry.title) stale()
    if (!old) items.set(entry.sourceEntryId, entry)
  }
  if (page.next && items.size === previous) invalid()
}
async function sourceRows(browse: Browse, directory: string, selected?: string): Promise<Source[]> {
  const first = await browse({directory, limit: 200})
  const {listRevision, total} = first
  const items = new Map(first.items.map(item => [item.sourceEntryId, item]))
  if (selected !== undefined && !items.has(selected)) stale()
  let cursor = first.next
  const cursors = new Set<string>()
  while (!first.continuous && !first.order && cursor) {
    if (cursors.has(cursor)) invalid()
    cursors.add(cursor)
    const page = await browse({directory, listRevision, limit: 200, cursor})
    if (page.reread !== first.reread || page.continuous || page.total !== total) stale()
    mergeRows(items, page)
    cursor = page.next
  }
  const rows = first.order ? await indexed(browse, first, items) : [...items.values()]
  if (!rows.length || (total !== undefined && total !== rows.length)) invalid()
  return rows.map(item => ({item, directory, listRevision}))
}

function display(row: Row): QueueEntry {
  const {sourceEntryId, title, artists, album, durationMs} = row.source.item
  const value = {
    queueEntryId: row.id,
    sourceEntryId,
    title,
    bindingVersion: row.bindingVersion,
    ...(artists && {artists}),
    ...(album && {album}),
    ...(durationMs !== undefined && {durationMs})
  }
  return row.track
    ? {...value, status: 'ready', track: row.track}
    : {...value, status: row.failed ? 'unavailable' : 'pending'}
}

export class ContentQueue {
  private serial = 0
  private version = 0
  private intent = 0
  private rows: Row[] = []
  private current?: string
  private queueId = 'initial'
  constructor(
    private readonly browse: Browse,
    private readonly authorize: (entries: Source[]) => void
  ) {}
  private get revision() {
    return 'revision-' + String(this.version)
  }
  private position(): QueuePosition {
    return {queueId: this.queueId, revision: this.revision, ...(this.current && {current: this.current})}
  }
  private async prepare(directory: string, selected?: string) {
    const sources = await sourceRows(this.browse, directory, selected)
    this.authorize(sources)
    return sources.map(source => ({id: 'entry-' + String(++this.serial), source, bindingVersion: 0}))
  }
  async play({snapshot, sourceEntryId}: PlayListRequest, check: () => void) {
    const token = ++this.intent
    const rows = await this.prepare(snapshot, sourceEntryId)
    check()
    if (token !== this.intent) throw new PluginError('cancelled', 'Playback superseded')
    this.current = rows.find(r => r.source.item.sourceEntryId === sourceEntryId)?.id ?? stale()
    this.rows = rows
    this.queueId = 'queue-' + String(++this.version)
    return this.position()
  }
  read(cursor?: string) {
    const [rev, offset] = cursor?.split('/') ?? [this.revision, '0']
    if (rev !== this.revision) conflict()
    const start = Number(offset)
    if (!Number.isSafeInteger(start) || start < 0 || start % 50 || start > this.rows.length) invalid()
    const end = start + 50
    return validateProtocolPayload('QueueEntries', {
      ...this.position(),
      items: this.rows.slice(start, end).map(display),
      ...(end < this.rows.length && {next: this.revision + '/' + String(end)})
    })
  }
  async edit(revision: string, edit: QueueEntryEdit, check: () => void) {
    if (revision !== this.revision) conflict()
    const next = this.rows.slice()
    if (edit.kind === 'removeEntries') {
      const remove = new Set(edit.entryIds)
      const kept = next.filter(row => !remove.has(row.id))
      if (!remove.size || remove.size !== edit.entryIds.length || kept.length + remove.size !== next.length) invalid()
      if (this.current && remove.has(this.current)) this.current = undefined
      this.rows = kept
    } else {
      const incoming = edit.kind === 'addList' ? await this.prepare(edit.snapshot) : this.move(next, edit)
      check()
      if (revision !== this.revision) conflict()
      const index = this.placement(next, edit.where)
      if (index < 0 || index > next.length) invalid()
      this.rows = [...next.slice(0, index), ...incoming, ...next.slice(index)]
    }
    this.version++
    return this.revision
  }
  private placement(next: Row[], where: 'next' | 'last' | number) {
    if (where === 'next') return next.findIndex(row => row.id === this.current) + 1
    return where === 'last' ? next.length : where
  }
  private move(next: Row[], edit: Extract<QueueEntryEdit, {kind: 'moveEntry'}>) {
    const i = next.findIndex(row => row.id === edit.queueEntryId)
    if (i < 0 || (edit.where === 'next' && this.current === edit.queueEntryId)) invalid()
    return next.splice(i, 1)
  }
  target(id: string) {
    const row = this.rows.find(r => r.id === id) ?? stale()
    const version = row.bindingVersion
    return {
      source: row.source,
      commit: (track?: string) => {
        if (!this.rows.includes(row) || row.bindingVersion !== version) stale()
        row.bindingVersion++
        row.track = track
        row.failed = !track
        this.version++
        return display(row)
      }
    }
  }
  clear() {
    this.intent++
    this.version++
    this.current = undefined
    this.rows = []
    this.queueId = 'empty-' + String(this.version)
  }
}
