#!/usr/bin/env node
// FTS-17b payload harness for the bmfts-reference-tracks-3k fixtures. Every
// sample runs in a fresh Node process (`--expose-gc`) with the same corpus,
// storeFields and query set, interleaved across codecs so Phase 0 json, Phase 1
// json-deflate and Frozen snapshots are compared side by side.
//
// Usage (after building the package):
//   pnpm --filter @sunsy30-repo/bmfts-minisearch run bench
//   pnpm --filter @sunsy30-repo/bmfts-minisearch run bench -- --json
//   pnpm --filter @sunsy30-repo/bmfts-minisearch run bench -- --gate
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import process from 'node:process'
import {fileURLToPath} from 'node:url'
import type {PayloadCodec} from '../dist/index.js'

interface Budget {
  schema: number
  status: string
  updatedBy: string
  corpus: {
    name: string
    manifest: string
    variants: Record<string, string>
    tokenizerId: string
    storeFields: string[]
    storeFieldsVariants: string[][]
  }
  codecs: PayloadCodec[]
  queries: string[]
  gates: {
    envelopeMaxBytes: {
      maxBytes: number
      cases: {corpus: string; codec: PayloadCodec; storeFields: string[]}[]
    }
    open: {
      maxMs: number
      maxPeakHeapBytes: number
      codecs: PayloadCodec[]
      samplesMin: number
      samplesMax: number
      borderlineMs: [number, number]
    }
    phase1Relative: {
      subject: PayloadCodec
      baseline: PayloadCodec
      openMaxRatio: number
      openMaxRatioMode: 'advisory'
      openPeakHeapMaxRatio: number
    }
  }
  targets: {
    serializeMs: number
    reindexStopMs: number
    reindexStopCodecs: PayloadCodec[]
  }
}

interface Manifest {
  variants: Record<string, {bytes: number; sha256: string}>
}

interface Sample {
  schema: number
  fixture: string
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

interface CaseSpec {
  key: string
  corpus: string
  store: 'none' | 'bmknow'
  codec: PayloadCodec
}

interface Summary {
  min: number
  max: number
  median: number
}

interface Aggregate {
  key: string
  corpus: string
  store: 'none' | 'bmknow'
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
  samples: number
  openMs: Summary
  openPeakHeapBytes: Summary
  openResidentAfterGcBytes: Summary
  addMs: Summary
  serializeMs: Summary
  storeWriteMs: Summary
  storeReadMs: Summary
  reindexStopMs: Summary
  queryP50Ms: Summary
  queryP95Ms: Summary
  searchHits: Record<string, number>
  envelopeChange: {
    deltaBytesVsPhase0: number
    percentVsPhase0: number
    deltaBytesVsPhase1: number
    percentVsPhase1: number
  }
}

interface RelativeReport {
  corpus: string
  store: 'none' | 'bmknow'
  phase1OverPhase0: {openMsRatio: number; openPeakHeapRatio: number}
  frozenDeflateOverPhase1: {openMsRatio: number; openPeakHeapRatio: number}
}

interface Failure {
  rule: string
  case?: string
  message: string
}

interface TargetMiss {
  case: string
  metric: string
  median: number
  limit: number
}

const packageDirectory = join(fileURLToPath(new URL('..', import.meta.url)))
const workerPath = join(packageDirectory, 'bench/payload-worker.ts')
const budgetPath = join(packageDirectory, 'perf-budget.json')
const CLI_ARGS = process.argv.slice(2)

function median(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function summarize(values: readonly number[], digits: number): Summary {
  const sorted = [...values].sort((left, right) => left - right)
  const first = sorted[0] ?? 0
  const last = sorted[sorted.length - 1] ?? 0
  return {
    min: roundTo(first, digits),
    max: roundTo(last, digits),
    median: roundTo(median(sorted), digits)
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

async function loadBudget(): Promise<Budget> {
  return JSON.parse(await readFile(budgetPath, 'utf8')) as Budget
}

function parseSamplesOption(budget: Budget): number {
  const found = CLI_ARGS.find(argument => argument.startsWith('--samples='))
  if (found === undefined) return budget.gates.open.samplesMin
  const value = Number(found.slice('--samples='.length))
  if (!Number.isInteger(value) || value < budget.gates.open.samplesMin || value > budget.gates.open.samplesMax) {
    throw new Error(
      `--samples must be an integer between ${String(budget.gates.open.samplesMin)} and ${String(budget.gates.open.samplesMax)}`
    )
  }
  return value
}

function buildCases(budget: Budget): CaseSpec[] {
  const stores: {name: 'none' | 'bmknow'; fields: string[]}[] = [
    {name: 'none', fields: []},
    {
      name: 'bmknow',
      fields: budget.corpus.storeFieldsVariants.find(fields => fields.length > 0) ?? []
    }
  ]
  if (stores[1]?.fields.length === 0) throw new Error('perf-budget.json has no bmknow storeFields variant')
  return Object.keys(budget.corpus.variants).flatMap(corpus =>
    stores.flatMap(store =>
      budget.codecs.map(codec => ({
        key: `${corpus}/${store.name}/${codec}`,
        corpus,
        store: store.name,
        codec
      }))
    )
  )
}

async function verifyCorpusHashes(budget: Budget): Promise<void> {
  const manifest = JSON.parse(await readFile(join(packageDirectory, budget.corpus.manifest), 'utf8')) as Manifest
  for (const [corpus, relativePath] of Object.entries(budget.corpus.variants)) {
    const bytes = await readFile(join(packageDirectory, relativePath))
    const expected = manifest.variants[corpus]
    if (expected === undefined) throw new Error(`manifest has no variant ${corpus}`)
    if (bytes.byteLength !== expected.bytes) {
      throw new Error(`corpus ${corpus} bytes ${String(bytes.byteLength)} != manifest ${String(expected.bytes)}`)
    }
    if (sha256(bytes) !== expected.sha256) throw new Error(`corpus ${corpus} sha256 does not match the manifest`)
  }
}

function runSample(spec: CaseSpec): Sample {
  const result = spawnSync(
    process.execPath,
    ['--expose-gc', workerPath, `--corpus=${spec.corpus}`, `--store=${spec.store}`, `--codec=${spec.codec}`],
    {cwd: packageDirectory, encoding: 'utf8', timeout: 300_000, maxBuffer: 4 * 1024 * 1024}
  )
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim().slice(-1600)
    throw new Error(`worker failed for ${spec.key} (exit ${String(result.status)}): ${detail}`)
  }
  const lastLine = result.stdout.trim().split('\n').at(-1)
  if (lastLine === undefined) throw new Error(`worker ${spec.key} printed no JSON`)
  return JSON.parse(lastLine) as Sample
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

function aggregateCase(spec: CaseSpec, samples: readonly Sample[]): Aggregate {
  const first = samples[0]
  if (first === undefined) throw new Error(`no samples for ${spec.key}`)
  for (const sample of samples.slice(1)) {
    if (
      sample.envelopeBytes !== first.envelopeBytes ||
      sample.envelopeSha256 !== first.envelopeSha256 ||
      sample.corpusSha256 !== first.corpusSha256 ||
      sample.documents !== first.documents ||
      sample.characters !== first.characters ||
      !sameJson(sample.stats, first.stats) ||
      !sameJson(sample.engine, first.engine) ||
      !sameJson(sample.fields, first.fields) ||
      !sameJson(sample.storeFields, first.storeFields) ||
      !sameJson(sample.searchHits, first.searchHits)
    ) {
      throw new Error(`samples for ${spec.key} disagree on deterministic output`)
    }
  }
  return {
    key: spec.key,
    corpus: spec.corpus,
    store: spec.store,
    codec: spec.codec,
    engine: first.engine,
    fields: first.fields,
    storeFields: first.storeFields,
    corpusSha256: first.corpusSha256,
    documents: first.documents,
    characters: first.characters,
    envelopeBytes: first.envelopeBytes,
    envelopeSha256: first.envelopeSha256,
    stats: first.stats,
    samples: samples.length,
    openMs: summarize(
      samples.map(sample => sample.timingsMs.openMs),
      2
    ),
    openPeakHeapBytes: summarize(
      samples.map(sample => sample.memoryBytes.openPeakHeapBytes),
      0
    ),
    openResidentAfterGcBytes: summarize(
      samples.map(sample => sample.memoryBytes.openResidentAfterGcBytes),
      0
    ),
    addMs: summarize(
      samples.map(sample => sample.timingsMs.addMs),
      2
    ),
    serializeMs: summarize(
      samples.map(sample => sample.timingsMs.serializeMs),
      2
    ),
    storeWriteMs: summarize(
      samples.map(sample => sample.timingsMs.storeWriteMs),
      2
    ),
    storeReadMs: summarize(
      samples.map(sample => sample.timingsMs.storeReadMs),
      2
    ),
    reindexStopMs: summarize(
      samples.map(sample => sample.timingsMs.reindexStopMs),
      2
    ),
    queryP50Ms: summarize(
      samples.map(sample => sample.timingsMs.queryP50Ms),
      2
    ),
    queryP95Ms: summarize(
      samples.map(sample => sample.timingsMs.queryP95Ms),
      2
    ),
    searchHits: first.searchHits,
    envelopeChange: {
      deltaBytesVsPhase0: 0,
      percentVsPhase0: 0,
      deltaBytesVsPhase1: 0,
      percentVsPhase1: 0
    }
  }
}

function attachEnvelopeChanges(aggregates: Aggregate[]): void {
  const byKey = new Map(aggregates.map(item => [item.key, item]))
  for (const item of aggregates) {
    const phase0 = byKey.get(`${item.corpus}/${item.store}/json`)
    const phase1 = byKey.get(`${item.corpus}/${item.store}/json-deflate`)
    if (phase0 === undefined || phase1 === undefined) throw new Error(`missing baselines for ${item.key}`)
    item.envelopeChange = {
      deltaBytesVsPhase0: item.envelopeBytes - phase0.envelopeBytes,
      percentVsPhase0: roundTo(((item.envelopeBytes - phase0.envelopeBytes) / phase0.envelopeBytes) * 100, 2),
      deltaBytesVsPhase1: item.envelopeBytes - phase1.envelopeBytes,
      percentVsPhase1: roundTo(((item.envelopeBytes - phase1.envelopeBytes) / phase1.envelopeBytes) * 100, 2)
    }
  }
}

function relativeRatios(aggregates: Aggregate[], budget: Budget): RelativeReport[] {
  const byKey = new Map(aggregates.map(item => [item.key, item]))
  const reports: RelativeReport[] = []
  for (const corpus of Object.keys(budget.corpus.variants)) {
    for (const store of ['none', 'bmknow'] as const) {
      const phase0 = byKey.get(`${corpus}/${store}/json`)
      const phase1 = byKey.get(`${corpus}/${store}/json-deflate`)
      const frozen = byKey.get(`${corpus}/${store}/frozen-deflate`)
      if (phase0 === undefined || phase1 === undefined)
        throw new Error(`missing Phase 0/1 cases for ${corpus}/${store}`)
      const ratio = (subject: number, baseline: number): number =>
        baseline === 0 ? Number.POSITIVE_INFINITY : roundTo(subject / baseline, 4)
      reports.push({
        corpus,
        store,
        phase1OverPhase0: {
          openMsRatio: ratio(phase1.openMs.median, phase0.openMs.median),
          openPeakHeapRatio: ratio(phase1.openPeakHeapBytes.median, phase0.openPeakHeapBytes.median)
        },
        frozenDeflateOverPhase1: {
          openMsRatio: frozen === undefined ? 0 : ratio(frozen.openMs.median, phase1.openMs.median),
          openPeakHeapRatio:
            frozen === undefined ? 0 : ratio(frozen.openPeakHeapBytes.median, phase1.openPeakHeapBytes.median)
        }
      })
    }
  }
  return reports
}

function envelopeGateFailures(aggregates: Aggregate[], budget: Budget): Failure[] {
  const failures: Failure[] = []
  const {cases, maxBytes} = budget.gates.envelopeMaxBytes
  for (const caseSpec of cases) {
    const item = aggregates.find(
      candidate =>
        candidate.corpus === caseSpec.corpus &&
        candidate.codec === caseSpec.codec &&
        sameJson(candidate.storeFields, caseSpec.storeFields)
    )
    if (item === undefined) throw new Error('budget envelope gate references a missing case')
    if (item.envelopeBytes > maxBytes) {
      failures.push({
        rule: 'envelopeMaxBytes',
        case: item.key,
        message: `envelope ${String(item.envelopeBytes)} B > ${String(maxBytes)} B`
      })
    }
  }
  return failures
}

function openGateFailures(aggregates: Aggregate[], budget: Budget): Failure[] {
  const failures: Failure[] = []
  const gate = budget.gates.open
  for (const item of aggregates) {
    if (!gate.codecs.includes(item.codec)) continue
    if (item.openMs.median > gate.maxMs) {
      failures.push({
        rule: 'openMs',
        case: item.key,
        message: `open median ${String(item.openMs.median)} ms > ${String(gate.maxMs)} ms`
      })
    }
    if (item.openPeakHeapBytes.median > gate.maxPeakHeapBytes) {
      failures.push({
        rule: 'openPeakHeapBytes',
        case: item.key,
        message: `open heap median ${String(item.openPeakHeapBytes.median)} B > ${String(gate.maxPeakHeapBytes)} B`
      })
    }
  }
  return failures
}

function ratioFailures(
  subject: Aggregate,
  baseline: Aggregate,
  rule: string,
  subjectValue: number,
  baselineValue: number,
  maxRatio: number,
  metric: string
): Failure[] {
  const ratio = baselineValue === 0 ? Number.POSITIVE_INFINITY : subjectValue / baselineValue
  if (ratio <= maxRatio) return []
  return [
    {
      rule,
      case: subject.key,
      message: `${metric} ratio ${ratio.toFixed(3)}x > ${String(maxRatio)}x vs ${baseline.key}`
    }
  ]
}

function phase1Pairs(
  aggregates: Aggregate[],
  budget: Budget
): {subject: Aggregate; baseline: Aggregate; relative: Budget['gates']['phase1Relative']}[] {
  const byKey = new Map(aggregates.map(item => [item.key, item]))
  const relative = budget.gates.phase1Relative
  const pairs: {subject: Aggregate; baseline: Aggregate; relative: Budget['gates']['phase1Relative']}[] = []
  for (const corpus of Object.keys(budget.corpus.variants)) {
    for (const store of ['none', 'bmknow'] as const) {
      const subject = byKey.get(`${corpus}/${store}/${relative.subject}`)
      const baseline = byKey.get(`${corpus}/${store}/${relative.baseline}`)
      if (subject === undefined || baseline === undefined) {
        throw new Error(`missing Phase 1 relative cases for ${corpus}/${store}`)
      }
      pairs.push({subject, baseline, relative})
    }
  }
  return pairs
}

function phase1GateFailures(aggregates: Aggregate[], budget: Budget): Failure[] {
  const failures: Failure[] = []
  for (const {subject, baseline, relative} of phase1Pairs(aggregates, budget)) {
    failures.push(
      ...ratioFailures(
        subject,
        baseline,
        'phase1Relative.openPeakHeapBytes',
        subject.openPeakHeapBytes.median,
        baseline.openPeakHeapBytes.median,
        relative.openPeakHeapMaxRatio,
        'open heap'
      )
    )
  }
  return failures
}

function phase1OpenAdvisories(aggregates: Aggregate[], budget: Budget): Failure[] {
  if (budget.gates.phase1Relative.openMaxRatioMode !== 'advisory') {
    throw new Error('perf-budget.json phase1Relative.openMaxRatioMode must be advisory')
  }
  const advisories: Failure[] = []
  for (const {subject, baseline, relative} of phase1Pairs(aggregates, budget)) {
    advisories.push(
      ...ratioFailures(
        subject,
        baseline,
        'phase1Relative.openMs',
        subject.openMs.median,
        baseline.openMs.median,
        relative.openMaxRatio,
        'open'
      )
    )
  }
  return advisories
}

function evaluateGates(aggregates: Aggregate[], budget: Budget): Failure[] {
  return [
    ...envelopeGateFailures(aggregates, budget),
    ...openGateFailures(aggregates, budget),
    ...phase1GateFailures(aggregates, budget)
  ]
}

function evaluateTargets(aggregates: Aggregate[], budget: Budget): TargetMiss[] {
  const misses: TargetMiss[] = []
  for (const item of aggregates) {
    if (item.serializeMs.median > budget.targets.serializeMs) {
      misses.push({
        case: item.key,
        metric: 'serializeMs',
        median: item.serializeMs.median,
        limit: budget.targets.serializeMs
      })
    }
    if (
      budget.targets.reindexStopCodecs.includes(item.codec) &&
      item.reindexStopMs.median > budget.targets.reindexStopMs
    ) {
      misses.push({
        case: item.key,
        metric: 'reindexStopMs',
        median: item.reindexStopMs.median,
        limit: budget.targets.reindexStopMs
      })
    }
  }
  return misses
}

function pushSample(samples: Map<string, Sample[]>, spec: CaseSpec, sample: Sample): void {
  const list = samples.get(spec.key)
  if (list === undefined) throw new Error(`unknown case ${spec.key}`)
  list.push(sample)
}

function runSampleRounds(
  samples: Map<string, Sample[]>,
  cases: readonly CaseSpec[],
  startRound: number,
  rounds: number
): void {
  for (let step = 0; step < rounds; step += 1) {
    const round = startRound + step
    const ordered = cases.map((_, index) => cases[(index + round) % cases.length] as CaseSpec)
    for (const spec of ordered) pushSample(samples, spec, runSample(spec))
  }
}

function caseOpenMedian(samples: Map<string, Sample[]>, spec: CaseSpec): number {
  const values = (samples.get(spec.key) ?? []).map(sample => sample.timingsMs.openMs)
  return median([...values].sort((left, right) => left - right))
}

function collectSamples(
  cases: readonly CaseSpec[],
  budget: Budget,
  initialSamples: number,
  samples: Map<string, Sample[]>
): void {
  runSampleRounds(samples, cases, 0, initialSamples)
  if (initialSamples >= budget.gates.open.samplesMax) return
  const [borderlineLow, borderlineHigh] = budget.gates.open.borderlineMs
  const borderline = cases.filter(spec => {
    const value = caseOpenMedian(samples, spec)
    return value >= borderlineLow && value <= borderlineHigh
  })
  if (borderline.length === 0) return
  runSampleRounds(samples, borderline, initialSamples, budget.gates.open.samplesMax - initialSamples)
}

function buildReport(
  cases: readonly CaseSpec[],
  budget: Budget,
  initialSamples: number,
  samples: Map<string, Sample[]>
): {
  schema: number
  generatedBy: string
  fixture: string
  runtime: {node: string; platform: string; arch: string; exposeGc: boolean}
  budget: {status: string; updatedBy: string}
  sampling: {
    samplesMin: number
    samplesMax: number
    borderlineMs: [number, number]
    borderlineExtended: string[]
    sampleUnit: string
  }
  queries: string[]
  cases: Aggregate[]
  relative: RelativeReport[]
  advisories: Failure[]
  gates: {passed: boolean; failures: Failure[]}
  targets: {serializeMs: number; reindexStopMs: number; misses: TargetMiss[]}
} {
  const aggregates = cases.map(spec => aggregateCase(spec, samples.get(spec.key) ?? []))
  attachEnvelopeChanges(aggregates)
  const failures = evaluateGates(aggregates, budget)
  const advisories = phase1OpenAdvisories(aggregates, budget)
  return {
    schema: 2,
    generatedBy: 'bench/payload-bench.ts',
    fixture: budget.corpus.name,
    runtime: {node: process.version, platform: process.platform, arch: process.arch, exposeGc: true},
    budget: {status: budget.status, updatedBy: budget.updatedBy},
    sampling: {
      samplesMin: initialSamples,
      samplesMax: budget.gates.open.samplesMax,
      borderlineMs: budget.gates.open.borderlineMs,
      borderlineExtended: cases
        .filter(spec => (samples.get(spec.key) ?? []).length > initialSamples)
        .map(spec => spec.key),
      sampleUnit: 'fresh Node process'
    },
    queries: budget.queries,
    cases: aggregates,
    relative: relativeRatios(aggregates, budget),
    advisories,
    gates: {passed: failures.length === 0, failures},
    targets: {
      serializeMs: budget.targets.serializeMs,
      reindexStopMs: budget.targets.reindexStopMs,
      misses: evaluateTargets(aggregates, budget)
    }
  }
}

type BenchReport = ReturnType<typeof buildReport>

function caseLine(item: Aggregate): string {
  const change = item.envelopeChange.percentVsPhase1
  const sign = change >= 0 ? '+' : ''
  return `  ${item.key.padEnd(34)} bytes=${String(item.envelopeBytes).padStart(7)} (${sign}${change.toFixed(2)}% vs P1) open=${item.openMs.median.toFixed(1).padStart(6)} ms [${item.openMs.min.toFixed(1)}..${item.openMs.max.toFixed(1)}] heap=${(item.openPeakHeapBytes.median / (1024 * 1024)).toFixed(2)} MiB stop=${item.reindexStopMs.median.toFixed(0).padStart(4)} ms n=${String(item.samples)}\n`
}

function relativeLine(item: RelativeReport): string {
  const p1 = item.phase1OverPhase0
  const frozen = item.frozenDeflateOverPhase1
  return `  ${item.corpus}/${item.store}: open ${p1.openMsRatio.toFixed(3)}x heap ${p1.openPeakHeapRatio.toFixed(3)}x (frozen-deflate/json-deflate open ${frozen.openMsRatio.toFixed(3)}x heap ${frozen.openPeakHeapRatio.toFixed(3)}x)\n`
}

function writeTextReport(report: BenchReport): void {
  const {sampling} = report
  process.stdout.write(
    `bmfts-minisearch payload bench (${report.fixture}, node ${report.runtime.node}, samples ${String(sampling.samplesMin)}..${String(sampling.samplesMax)})\n`
  )
  for (const item of report.cases) process.stdout.write(caseLine(item))
  process.stdout.write('Phase 1 relative (json-deflate / json):\n')
  for (const item of report.relative) process.stdout.write(relativeLine(item))
  if (report.advisories.length === 0) {
    process.stdout.write('Advisories (non-blocking): PASS\n')
  } else {
    process.stdout.write('Advisories (non-blocking):\n')
    for (const advisory of report.advisories) {
      process.stdout.write(`  - [${advisory.rule}] ${advisory.case ?? ''}: ${advisory.message}\n`)
    }
  }
  if (report.gates.passed) {
    process.stdout.write('Hard gates: PASS\n')
  } else {
    process.stdout.write('Hard gates: FAIL\n')
    for (const failure of report.gates.failures) {
      process.stdout.write(`  - [${failure.rule}] ${failure.case ?? ''}: ${failure.message}\n`)
    }
  }
  process.stdout.write(
    report.targets.misses.length === 0
      ? 'Advisory targets: PASS\n'
      : `Advisory targets: misses=${String(report.targets.misses.length)} (not hard gates)\n`
  )
  for (const miss of report.targets.misses) {
    process.stdout.write(`  - [${miss.metric}] ${miss.case}: median ${String(miss.median)} > ${String(miss.limit)}\n`)
  }
}

async function main(): Promise<void> {
  const budget = await loadBudget()
  if (budget.status === 'draft') throw new Error('perf-budget.json is still a draft; finish FTS-17b before gating')
  await verifyCorpusHashes(budget)
  const initialSamples = parseSamplesOption(budget)
  const cases = buildCases(budget)
  const samples = new Map<string, Sample[]>(cases.map(spec => [spec.key, []]))
  collectSamples(cases, budget, initialSamples, samples)
  const report = buildReport(cases, budget, initialSamples, samples)
  if (CLI_ARGS.includes('--json')) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  else writeTextReport(report)
  if (CLI_ARGS.includes('--gate') && !report.gates.passed) process.exitCode = 1
}

await main()
