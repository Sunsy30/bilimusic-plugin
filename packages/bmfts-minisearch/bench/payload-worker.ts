#!/usr/bin/env node
// One isolated measurement sample for a single reference-corpus case. The
// runner spawns a fresh Node process (`--expose-gc`) per sample so JIT state,
// GC timing and heap baselines do not leak across samples or codecs.
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import process from 'node:process'
import {fileURLToPath} from 'node:url'
import type {FtsDocument, IndexDescriptor} from '@sunsy30-repo/bmfts'
import {
  createIndex,
  createMemoryIndexStore,
  ENGINE_VERSION,
  type CreateIndexOptions,
  type PayloadCodec
} from '../dist/index.js'

interface VariantSpec {
  fields: string[]
  body: boolean
}

interface ReferenceManifest {
  spec: {
    tokenizerId: string
    storeFields: string[]
    variants: Record<string, VariantSpec>
  }
}

interface BudgetFile {
  queries: string[]
  corpus: {
    manifest: string
    variants: Record<string, string>
    storeFieldsVariants: string[][]
  }
}

interface WorkerOutput {
  schema: 1
  fixture: 'bmfts-reference-tracks-3k'
  corpus: string
  codec: PayloadCodec
  engine: {id: string; version: string}
  fields: string[]
  storeFields: string[]
  corpusSha256: string
  documents: number
  characters: number
  envelopeBytes: number
  envelopeSha256: string
  stats: {documents: number; terms: number; bytes: number}
  timingsMs: {
    addMs: number
    serializeMs: number
    storeWriteMs: number
    storeReadMs: number
    openMs: number
    reindexStopMs: number
    queryP50Ms: number
    queryP95Ms: number
  }
  memoryBytes: {
    openPeakHeapBytes: number
    openResidentAfterGcBytes: number
  }
  searchHits: Record<string, number>
}

const packageDirectory = join(fileURLToPath(new URL('..', import.meta.url)))

function argument(name: string): string {
  const prefix = `--${name}=`
  const found = process.argv.find(value => value.startsWith(prefix))
  if (found === undefined) throw new Error(`missing --${name}=... argument`)
  return found.slice(prefix.length)
}

function roundMs(value: number): number {
  return Number(value.toFixed(2))
}

function percentile(values: readonly number[], ratio: number): number {
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))
  return sorted[index] ?? 0
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

const gc = (globalThis as {gc?: () => void}).gc
if (gc === undefined) throw new Error('run payload-worker.ts with --expose-gc')

async function collect(): Promise<void> {
  gc?.()
  await new Promise(resolve => setImmediate(resolve))
  gc?.()
}

function usedMemoryBytes(): number {
  const usage = process.memoryUsage()
  return usage.heapUsed + usage.external
}

function codecOptions(codec: PayloadCodec): CreateIndexOptions {
  // The engine default compression level is 6, the level used by the gates.
  return {payloadCodec: codec}
}

function createWriter(config: {fields: string[]; storeFields: string[]; tokenizerId: string}, codec: PayloadCodec) {
  return createIndex(config, codecOptions(codec))
}

async function measureOpen(
  config: {fields: string[]; storeFields: string[]; tokenizerId: string},
  codec: PayloadCodec,
  descriptor: IndexDescriptor,
  stored: Uint8Array,
  queries: readonly string[]
): Promise<{
  openMs: number
  openPeakHeapBytes: number
  openResidentAfterGcBytes: number
  queryP50Ms: number
  queryP95Ms: number
  searchHits: Record<string, number>
}> {
  const reader = createWriter(config, codec)
  try {
    await collect()
    const heapBefore = usedMemoryBytes()
    const openStart = performance.now()
    await reader.open(descriptor, stored)
    const openMs = performance.now() - openStart
    const openPeakHeapBytes = Math.max(0, usedMemoryBytes() - heapBefore)

    const searchHits: Record<string, number> = {}
    const queryTimings: number[] = []
    for (let run = 0; run < 10; run += 1) {
      for (const query of queries) {
        const start = performance.now()
        const response = await reader.search({query, limit: 10})
        queryTimings.push(performance.now() - start)
        if (run === 0) {
          const total = response.total
          if (total === undefined || total === 0) {
            throw new Error(`query ${JSON.stringify(query)} returned no hits`)
          }
          searchHits[query] = total
        }
      }
    }

    await collect()
    const openResidentAfterGcBytes = Math.max(0, usedMemoryBytes() - heapBefore)
    return {
      openMs: roundMs(openMs),
      openPeakHeapBytes: Math.round(openPeakHeapBytes),
      openResidentAfterGcBytes: Math.round(openResidentAfterGcBytes),
      queryP50Ms: roundMs(percentile(queryTimings, 0.5)),
      queryP95Ms: roundMs(percentile(queryTimings, 0.95)),
      searchHits
    }
  } finally {
    await reader.close()
  }
}

async function warmup(
  config: {fields: string[]; storeFields: string[]; tokenizerId: string},
  codec: PayloadCodec,
  documents: readonly FtsDocument[],
  queries: readonly string[]
): Promise<void> {
  const sample = documents.slice(0, Math.min(64, documents.length))
  const writer = createWriter(config, codec)
  let payload: Uint8Array
  let descriptor: IndexDescriptor
  try {
    await writer.add([...sample])
    payload = await writer.serialize()
    descriptor = writer.descriptor as IndexDescriptor
  } finally {
    await writer.close()
  }
  const store = createMemoryIndexStore()
  await store.write('warmup/index.bmfts', payload)
  const stored = await store.read('warmup/index.bmfts')
  if (stored === null) throw new Error('warmup store read returned null')
  const reader = createWriter(config, codec)
  try {
    await reader.open(descriptor, stored)
    const query = queries[0] ?? 'music'
    await reader.search({query, limit: 10})
  } finally {
    await reader.close()
  }
}

async function run(): Promise<WorkerOutput> {
  const corpus = argument('corpus')
  const storeName = argument('store')
  const codec = argument('codec') as PayloadCodec
  const budget = JSON.parse(await readFile(join(packageDirectory, 'perf-budget.json'), 'utf8')) as BudgetFile
  const manifest = JSON.parse(
    await readFile(join(packageDirectory, budget.corpus.manifest), 'utf8')
  ) as ReferenceManifest
  const variant = manifest.spec.variants[corpus]
  const documentsFile = budget.corpus.variants[corpus]
  if (variant === undefined || documentsFile === undefined) throw new Error(`unknown corpus variant ${corpus}`)

  const storeFields = storeName === 'none' ? [] : budget.corpus.storeFieldsVariants.find(fields => fields.length > 0)
  if (storeFields === undefined) throw new Error('the budget has no bmknow store fields variant')

  const corpusBytes = await readFile(join(packageDirectory, documentsFile))
  const corpusSha256 = sha256(corpusBytes)
  const records = corpusBytes
    .toString('utf8')
    .trimEnd()
    .split('\n')
    .map(line => JSON.parse(line) as FtsDocument)
  const fields = [...variant.fields]
  const config = {fields, storeFields: [...storeFields], tokenizerId: manifest.spec.tokenizerId}
  const queries = [...budget.queries]

  await warmup(config, codec, records, queries)
  await collect()

  const writer = createWriter(config, codec)
  try {
    const addStart = performance.now()
    await writer.add(records)
    const addMs = performance.now() - addStart

    const serializeStart = performance.now()
    const envelope = await writer.serialize()
    const serializeMs = performance.now() - serializeStart
    const descriptor = writer.descriptor as IndexDescriptor
    const engineId = writer.id
    const stats = await writer.stats()

    const store = createMemoryIndexStore()
    const writeStart = performance.now()
    await store.write('reference/index.bmfts', envelope)
    const storeWriteMs = performance.now() - writeStart
    const readStart = performance.now()
    const stored = await store.read('reference/index.bmfts')
    const storeReadMs = performance.now() - readStart
    if (stored === null || stored.byteLength !== envelope.byteLength) {
      throw new Error('memory store did not round-trip the serialized envelope')
    }

    // Close the writer and reclaim it before sampling the open() baseline so
    // the delta reflects the opened index rather than two live copies.
    await writer.close()
    await collect()
    const open = await measureOpen(config, codec, descriptor, stored, queries)

    const reindexStopMs = roundMs(addMs + serializeMs + storeWriteMs + storeReadMs + open.openMs)
    const characters = records.reduce((sum, record) => {
      const values = record as unknown as Record<string, unknown>
      let total = sum
      for (const field of fields) {
        const value = values[field]
        if (typeof value === 'string') total += value.length
      }
      return total
    }, 0)

    return {
      schema: 1,
      fixture: 'bmfts-reference-tracks-3k',
      corpus,
      codec,
      engine: {id: engineId, version: ENGINE_VERSION},
      fields,
      storeFields: [...storeFields],
      corpusSha256,
      documents: records.length,
      characters,
      envelopeBytes: envelope.byteLength,
      envelopeSha256: sha256(envelope),
      stats,
      timingsMs: {
        addMs: roundMs(addMs),
        serializeMs: roundMs(serializeMs),
        storeWriteMs: roundMs(storeWriteMs),
        storeReadMs: roundMs(storeReadMs),
        openMs: open.openMs,
        reindexStopMs,
        queryP50Ms: open.queryP50Ms,
        queryP95Ms: open.queryP95Ms
      },
      memoryBytes: {
        openPeakHeapBytes: open.openPeakHeapBytes,
        openResidentAfterGcBytes: open.openResidentAfterGcBytes
      },
      searchHits: open.searchHits
    }
  } finally {
    await writer.close()
  }
}

const output = await run()
process.stdout.write(`${JSON.stringify(output)}\n`)
