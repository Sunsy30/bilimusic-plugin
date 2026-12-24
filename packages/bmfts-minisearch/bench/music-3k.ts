#!/usr/bin/env node
// Measures the Tier 0 engine on the committed music corpus. The numbers are a
// Node baseline for FTS-12b; the QuickJS/mobile half of that task depends on
// FTS-10 and is intentionally not claimed here. Run after a package build:
//
//   pnpm --filter @sunsy30-repo/bmfts-minisearch run build
//   pnpm --filter @sunsy30-repo/bmfts-minisearch run bench
//
// `--json` prints only the report; `--gate` exits 1 when a D3 budget is missed.
// The default run never fails CI: this lyrics-heavy corpus is expected to
// remain over the 100 KB no-lyrics envelope budget until the gate closure in
// FTS-17b.
//
// Node runs a JIT, which makes these timings an optimistic baseline. QuickJS,
// the embedded target, is an interpreter without a JIT, so FTS-10 owns the
// mobile numbers and their budgets.
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import process from 'node:process'
import {fileURLToPath} from 'node:url'
import type {FtsDocument, IndexDescriptor} from '@sunsy30-repo/bmfts'
import {createIndex, createMemoryIndexStore, ENGINE_ID, ENGINE_VERSION, type BmftsIndex} from '../dist/index.js'

interface CorpusDocument {
  id: string
  title: string
  body: string
  chunkId: string
  docId: string
  lineStart: number
}

interface Budget {
  status: string
  d3: {envelopeBytes: number; openMs: number; openPeakHeapBytes: number; serializeMs: number}
}

interface CaseReport {
  label: string
  documents: number
  characters: number
  storeFields: readonly string[]
  addMs: number
  serializeMs: number
  envelopeBytes: number
  storeWriteMs: number
  storeReadMs: number
  openMs: number
  openPeakHeapBytes: number
  runs: number
  queryMs: {p50: number; p95: number}
  stats: {documents: number; terms: number; bytes: number}
  gate: {passed: boolean; failures: string[]}
}

const packageDirectory = join(fileURLToPath(new URL('..', import.meta.url)))
const corpusDirectory = join(packageDirectory, 'fixtures/music-3k')
const CHAR_TARGETS = [100_000, 300_000, 400_000] as const
const QUERIES = ['音乐', 'music', 'melody', '城市 夜色', 'piano'] as const
const STORE_FIELDS = ['chunkId', 'docId', 'title', 'lineStart'] as const
const QUERY_RUNS = 10

function milliseconds(start: number): number {
  return Number((performance.now() - start).toFixed(1))
}

async function readCorpus(): Promise<CorpusDocument[]> {
  const text = await readFile(join(corpusDirectory, 'documents.jsonl'), 'utf8')
  return text
    .trimEnd()
    .split('\n')
    .map(line => JSON.parse(line) as CorpusDocument)
}

function caseDocuments(documents: readonly CorpusDocument[], target: number): CorpusDocument[] {
  if (target >= documents.reduce((sum, document) => sum + document.title.length + document.body.length, 0)) {
    return [...documents]
  }
  const selected: CorpusDocument[] = []
  let characters = 0
  for (const document of documents) {
    selected.push(document)
    characters += document.title.length + document.body.length
    if (characters >= target) break
  }
  return selected
}

function toFts(document: CorpusDocument): FtsDocument {
  return {
    id: document.id,
    title: document.title,
    body: document.body,
    chunkId: document.chunkId,
    docId: document.docId,
    lineStart: document.lineStart
  }
}

function percentile(values: readonly number[], ratio: number): number {
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))
  return sorted[index] ?? 0
}

async function searchTimings(index: BmftsIndex): Promise<{p50: number; p95: number}> {
  const timings: number[] = []
  for (let run = 0; run < QUERY_RUNS; run += 1) {
    for (const query of QUERIES) {
      const start = performance.now()
      await index.search({query, limit: 10})
      timings.push(performance.now() - start)
    }
  }
  return {
    p50: Number(percentile(timings, 0.5).toFixed(2)),
    p95: Number(percentile(timings, 0.95).toFixed(2))
  }
}

// Pay the first-run JIT and GC costs once, outside the measured cases. Both
// storeFields variants go through the same code path, so one warmup pass per
// variant is enough to keep the first case from carrying the cold start.
async function warmup(documents: readonly CorpusDocument[]): Promise<void> {
  const sample = documents.slice(0, Math.min(64, documents.length))
  for (const storeFields of [STORE_FIELDS, []]) {
    const index = createIndex({
      fields: ['title', 'body'],
      storeFields: [...storeFields],
      tokenizerId: 'cjk-bigram-v1'
    })
    try {
      await index.add(sample.map(toFts))
      const envelope = await index.serialize()
      const descriptor = index.descriptor as IndexDescriptor
      const store = createMemoryIndexStore()
      await store.write('warmup/index.bmfts', envelope)
      const stored = await store.read('warmup/index.bmfts')
      if (stored === null) throw new Error('the warmup IndexStore did not return the envelope')
      await index.close()
      const opened = createIndex({
        fields: ['title', 'body'],
        storeFields: [...storeFields],
        tokenizerId: 'cjk-bigram-v1'
      })
      try {
        await opened.open(descriptor, stored)
        await opened.search({query: QUERIES[0] ?? 'music', limit: 10})
      } finally {
        await opened.close()
      }
    } finally {
      await index.close()
    }
  }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

function budgetFailures(
  budget: Budget,
  measured: {envelopeBytes: number; openMs: number; serializeMs: number; openPeakHeapBytes: number}
): string[] {
  const failures: string[] = []
  if (measured.envelopeBytes > budget.d3.envelopeBytes) {
    failures.push(`envelope ${String(measured.envelopeBytes)} B > ${String(budget.d3.envelopeBytes)} B`)
  }
  if (measured.openMs > budget.d3.openMs) {
    failures.push(`open ${String(measured.openMs)} ms > ${String(budget.d3.openMs)} ms`)
  }
  if (measured.serializeMs > budget.d3.serializeMs) {
    failures.push(`serialize ${String(measured.serializeMs)} ms > ${String(budget.d3.serializeMs)} ms`)
  }
  if (measured.openPeakHeapBytes > budget.d3.openPeakHeapBytes) {
    failures.push(`open heap ${String(measured.openPeakHeapBytes)} B > ${String(budget.d3.openPeakHeapBytes)} B`)
  }
  return failures
}

async function measureCase(
  label: string,
  documents: readonly CorpusDocument[],
  budget: Budget,
  storeFields: readonly string[]
): Promise<CaseReport> {
  const characters = documents.reduce((sum, document) => sum + document.title.length + document.body.length, 0)
  const index = createIndex({
    fields: ['title', 'body'],
    storeFields: [...storeFields],
    tokenizerId: 'cjk-bigram-v1'
  })
  try {
    const addStart = performance.now()
    await index.add(documents.map(toFts))
    const addMs = milliseconds(addStart)

    const serializeStart = performance.now()
    const envelope = await index.serialize()
    const serializeMs = milliseconds(serializeStart)

    const store = createMemoryIndexStore()
    const writeStart = performance.now()
    await store.write('music-3k/index.bmfts', envelope)
    const storeWriteMs = milliseconds(writeStart)
    const readStart = performance.now()
    const stored = await store.read('music-3k/index.bmfts')
    const storeReadMs = milliseconds(readStart)
    if (stored === null || stored.byteLength !== envelope.byteLength) {
      throw new Error('the memory IndexStore did not return the serialized envelope')
    }

    const descriptor = index.descriptor as IndexDescriptor
    // Measure open() without the source index: close it first and let the
    // optional --expose-gc run reclaim it, otherwise the delta includes two
    // live copies and overstates the load budget.
    await index.close()
    const collect = (globalThis as {gc?: () => void}).gc
    // Two passes across a macrotask let the first pass finalize the closed
    // index so the baseline does not leak it into the open heap delta.
    collect?.()
    await new Promise(resolve => setImmediate(resolve))
    collect?.()
    const heapBefore = process.memoryUsage().heapUsed
    const opened = createIndex({
      fields: ['title', 'body'],
      storeFields: [...storeFields],
      tokenizerId: 'cjk-bigram-v1'
    })
    const openStart = performance.now()
    await opened.open(descriptor, stored)
    const openMs = milliseconds(openStart)
    const openPeakHeapBytes = Math.max(0, process.memoryUsage().heapUsed - heapBefore)
    const queryMs = await searchTimings(opened)
    const stats = await opened.stats()
    await opened.close()

    return {
      label,
      documents: documents.length,
      characters,
      storeFields: [...storeFields],
      addMs,
      serializeMs,
      envelopeBytes: envelope.byteLength,
      storeWriteMs,
      storeReadMs,
      openMs,
      openPeakHeapBytes,
      runs: 1,
      queryMs,
      stats,
      gate: {passed: false, failures: []}
    }
  } finally {
    await index.close()
  }
}

function aggregate(label: string, runs: readonly CaseReport[], budget: Budget): CaseReport {
  const first = runs[0]
  if (first === undefined) throw new Error(`no runs recorded for ${label}`)
  for (const run of runs) {
    if (
      run.envelopeBytes !== first.envelopeBytes ||
      run.documents !== first.documents ||
      run.stats.terms !== first.stats.terms
    ) {
      throw new Error(`runs for ${label} disagree on deterministic output`)
    }
  }
  const measured = {
    envelopeBytes: first.envelopeBytes,
    openMs: median(runs.map(run => run.openMs)),
    serializeMs: median(runs.map(run => run.serializeMs)),
    openPeakHeapBytes: median(runs.map(run => run.openPeakHeapBytes))
  }
  const failures = budgetFailures(budget, measured)
  return {
    ...first,
    label,
    addMs: median(runs.map(run => run.addMs)),
    storeWriteMs: median(runs.map(run => run.storeWriteMs)),
    storeReadMs: median(runs.map(run => run.storeReadMs)),
    openMs: measured.openMs,
    openPeakHeapBytes: measured.openPeakHeapBytes,
    runs: runs.length,
    queryMs: {
      p50: median(runs.map(run => run.queryMs.p50)),
      p95: median(runs.map(run => run.queryMs.p95))
    },
    gate: {passed: failures.length === 0, failures}
  }
}

const VARIANTS = [
  {label: (base: string) => base, storeFields: STORE_FIELDS as readonly string[]},
  {label: (base: string) => `${base} no-stores`, storeFields: [] as readonly string[]}
] as const

// Three runs per variant, interleaved so neither variant always runs last:
// the later slot in a slice benefits from code warmed by the earlier one.
// Each metric is aggregated by median across the three runs.
const RUN_ORDER = [0, 1, 1, 0, 0, 1] as const
const RUNS_PER_VARIANT = 3

async function measureSlice(base: string, documents: readonly CorpusDocument[], budget: Budget): Promise<CaseReport[]> {
  const recorded: CaseReport[][] = VARIANTS.map(() => [])
  for (const variantIndex of RUN_ORDER) {
    const variant = VARIANTS[variantIndex]
    const slot = recorded[variantIndex]
    if (variant === undefined || slot === undefined) throw new Error('invalid run order')
    slot.push(await measureCase(variant.label(base), documents, budget, variant.storeFields))
  }
  return recorded.map((runs, variantIndex) => {
    const variant = VARIANTS[variantIndex]
    if (variant === undefined) throw new Error('missing variant')
    return aggregate(variant.label(base), runs, budget)
  })
}

async function main(): Promise<void> {
  const budget = JSON.parse(await readFile(join(packageDirectory, 'perf-budget.json'), 'utf8')) as Budget
  if (budget.status !== 'draft') throw new Error('perf-budget.json is no longer a draft; update this bench')
  const corpus = await readCorpus()
  await warmup(corpus)
  const cases: CaseReport[] = []
  for (const target of CHAR_TARGETS) {
    const documents = caseDocuments(corpus, target)
    cases.push(...(await measureSlice(`${String(Math.round(target / 1000))}k chars`, documents, budget)))
  }
  cases.push(...(await measureSlice('music-3k', corpus, budget)))

  const report = {
    schema: 1,
    generatedBy: 'bench/music-3k.ts',
    engine: {id: ENGINE_ID, version: ENGINE_VERSION},
    tokenizerId: 'cjk-bigram-v1',
    corpus: 'fixtures/music-3k/documents.jsonl',
    budgetStatus: budget.status,
    budget: budget.d3,
    aggregation: {runsPerVariant: RUNS_PER_VARIANT, statistic: 'median'},
    runtime: {node: process.version, platform: process.platform, arch: process.arch},
    queries: QUERIES,
    cases
  }

  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    process.stdout.write(
      `bmfts-minisearch Tier 0 bench (${report.engine.id}@${report.engine.version}, node ${process.version})\n`
    )
    for (const item of cases) {
      process.stdout.write(
        `  ${item.label.padEnd(22)} docs=${String(item.documents).padStart(4)} chars=${String(item.characters).padStart(7)} envelope=${String(item.envelopeBytes).padStart(8)} B open=${String(item.openMs).padStart(6)} ms add=${String(item.addMs).padStart(5)} ms p95=${String(item.queryMs.p95).padStart(6)} ms ${item.gate.passed ? 'PASS' : 'FAIL'}\n`
      )
      for (const failure of item.gate.failures) process.stdout.write(`      - ${failure}\n`)
    }
  }

  if (process.argv.includes('--gate') && cases.some(item => !item.gate.passed)) process.exitCode = 1
}

await main()
