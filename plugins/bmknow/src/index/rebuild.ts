import type {Sdk} from '@bilimusic/plugin-sdk'
import {decodeBmknowEnvelope} from '../contracts/envelope.ts'
import {bmknowError} from '../contracts/errors.ts'
import type {KnowledgeStatus} from '../contracts/results.ts'
import {loadSourceDocuments} from '../sources/documents.ts'
import type {SourceConfig} from '../sources/model.ts'
import {loadSources} from '../sources/store.ts'
import {createBmknowEngine} from './engine.ts'
import {createGenerationStore, type GenerationStore} from './generation.ts'
import {POINTER_KEY} from './generation.ts'
import {importSources, type ImportPhase, type ImportSourceInput} from './import.ts'
import {sha256Hex} from './sha256.ts'
import {
  createReindexGate,
  DEFAULT_MEMORY_LIMIT_BYTES,
  isReindexServicePolicy,
  type RebuildMetrics,
  type RebuildMetricsReport,
  type RebuildMetricsSink,
  type ReindexGate,
  type ReindexServicePolicy
} from './serving.ts'
import {sdkCodeOf} from './storage.ts'
import {statusKnowledge} from './status.ts'
import {utf8Encode} from './utf8.ts'

/** Storage namespaces and knobs used by a rebuild. */
export interface RebuildOptions {
  storage: Pick<Sdk['storage'], 'get' | 'commit'>
  blob: Pick<Sdk['blob'], 'get' | 'put' | 'delete' | 'list' | 'stat' | 'usage'>
  /** Clock for generation ids, manifest timestamps and metrics; defaults to `Date.now`. */
  now?: () => number
  /** Generation id generator; defaults to a time and random based id. */
  generation?: () => string
  /** How search behaves while the new generation is built; defaults to `serve-old`. */
  policy?: ReindexServicePolicy
  /** Shared gate to coordinate with searches; a local gate is used when omitted. */
  lifecycle?: ReindexGate
  /** Heap-usage probe; absent or `null` results record an unmeasured peak. */
  heapProbe?: () => number | null
  /** Heap ceiling; defaults to the Tier 0 48 MiB host limit. */
  memoryLimitBytes?: number
  /** Receives measurements for both successful and failed rebuilds. */
  metricsSink?: RebuildMetricsSink
}

/** Outcome of one rebuild. */
export interface RebuildResult {
  /** New generation id, or `null` when the index was cleared. */
  generation: string | null
  /** Documents in the committed generation. */
  documents: number
  /** Chunks in the committed generation. */
  chunks: number
  /** True when no source had documents and the current pointer was cleared. */
  cleared: boolean
  /** True when clearing removed an existing pointer. */
  hadIndex: boolean
  /** Status snapshot read after the change. */
  status: KnowledgeStatus
  /** Time, availability and heap measurements for this run. */
  metrics: RebuildMetrics
}

/** Storage namespaces and fence for rolling back one generation. */
export interface RollbackIndexOptions {
  storage: Pick<Sdk['storage'], 'get' | 'commit'>
  blob: Pick<Sdk['blob'], 'get' | 'put' | 'delete' | 'list' | 'stat' | 'usage'>
  /** Pointer revision observed before inspecting the rollback target. */
  expectedRevision?: string | null
  /** Clock for the restored pointer; defaults to `Date.now`. */
  now?: () => number
}

/** Outcome of one rollback. */
export interface RollbackIndexResult {
  /** Generation now served again. */
  generation: string
  /** Generation that was current before the rollback. */
  from: string
  /** Status snapshot read after the pointer switch. */
  status: KnowledgeStatus
}

interface MemorySampler {
  sample(phase: string, enforce?: boolean): void
  peak(): number | null
}

let generationSequence = 0

function nextGenerationId(now: () => number): string {
  generationSequence += 1
  const timestamp = now()
  const seed = `${String(timestamp)}:${String(generationSequence)}:${String(Math.random())}`
  return `g${timestamp.toString(36)}-${sha256Hex(utf8Encode(seed)).slice(0, 12)}`
}

function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  const code = (error as {code?: unknown}).code
  return typeof code === 'string' ? code : undefined
}

function createMemorySampler(probe: RebuildOptions['heapProbe'], limit: number): MemorySampler {
  let peak: number | null = null
  return {
    sample(phase: string, enforce = true): void {
      if (probe === undefined) return
      const used = probe()
      if (typeof used !== 'number' || !Number.isFinite(used) || used < 0) return
      if (peak === null || used > peak) peak = used
      if (enforce && used >= limit) {
        throw bmknowError('memory_limit', 'rebuild: memory limit reached; retry with pause or fewer sources', {
          phase,
          usedBytes: Math.trunc(used),
          limitBytes: limit
        })
      }
    },
    peak(): number | null {
      return peak
    }
  }
}

async function loadIntactSources(storage: RebuildOptions['storage']) {
  const loaded = await loadSources(storage)
  if (loaded.problems.length > 0) {
    if (!loaded.recoverable) {
      throw bmknowError('invalid_config', 'source config: stored schema is not supported', {
        reason: 'unsupported_schema'
      })
    }
    throw bmknowError('invalid_config', 'source config: stored configuration is unreadable', {
      reason: 'unreadable_config'
    })
  }
  return loaded.sources
}

async function loadImportInputs(
  sources: readonly SourceConfig[],
  options: RebuildOptions
): Promise<ImportSourceInput[]> {
  const inputs: ImportSourceInput[] = []
  for (const source of sources) {
    const documents = await loadSourceDocuments({storage: options.storage, blob: options.blob}, source.id)
    if (documents.length === 0) continue
    inputs.push({source, documents})
  }
  return inputs
}

async function clearCurrent(storage: RebuildOptions['storage']): Promise<boolean> {
  const [item] = await storage.get([POINTER_KEY])
  if (item === undefined) return false
  try {
    await storage.commit({delete: [POINTER_KEY], expected: {[POINTER_KEY]: item.revision}})
  } catch (error) {
    if (sdkCodeOf(error) === 'conflict') {
      throw bmknowError('config_mismatch', 'index pointer: another build committed first', {
        reason: 'revision_changed'
      })
    }
    throw error
  }
  return true
}

function buildMetrics(
  policy: ReindexServicePolicy,
  startedAt: number,
  pauseStartedAt: number | null,
  finishedAt: number,
  unavailableSources: readonly string[] | undefined,
  peakHeapBytes: number | null,
  memoryLimitBytes: number
): RebuildMetrics {
  const durationMs = Math.max(0, finishedAt - startedAt)
  const downtimeMs = pauseStartedAt === null ? 0 : Math.max(0, finishedAt - pauseStartedAt)
  const metrics: RebuildMetrics = {policy, durationMs, downtimeMs, peakHeapBytes, memoryLimitBytes}
  if (policy === 'pause') {
    metrics.unavailable = {sources: [...(unavailableSources ?? [])], durationMs: downtimeMs}
  }
  return metrics
}

/**
 * Rebuilds the whole index generation from the configured sources and their
 * stored documents. Sources without stored documents are skipped; when no
 * source has documents, the current pointer is removed so searches return an
 * empty result instead of stale content. The previous generation stays on
 * disk, and in `serve-old` stays served, until the new one commits; a failed
 * rebuild or pointer switch never loses the old index.
 *
 * Under `pause`, the shared gate makes searches return no hits and waits for
 * in-flight searches before loading source documents; the lease is released
 * in the same run, so searches resume on the old or new generation after
 * success or failure. Under `serve-old`, old searches keep serving the old
 * pointer while the new generation builds, and in-flight reads finish against
 * the generation they loaded. Heap usage is sampled at build checkpoints; a
 * `serve-old` build that reaches the limit aborts before commit with
 * `memory_limit` and keeps the old generation.
 *
 * @param options - KV, Blob, policy, gate, heap and id/clock knobs.
 * @returns The new generation counters, status and recorded metrics.
 */
export async function rebuildIndex(options: RebuildOptions): Promise<RebuildResult> {
  const policy = options.policy ?? 'serve-old'
  if (!isReindexServicePolicy(policy)) {
    throw bmknowError('invalid_config', 'reindex policy: expected pause or serve-old')
  }
  const memoryLimitBytes = options.memoryLimitBytes ?? DEFAULT_MEMORY_LIMIT_BYTES
  if (!Number.isSafeInteger(memoryLimitBytes) || memoryLimitBytes <= 0) {
    throw bmknowError('invalid_config', 'rebuild: memoryLimitBytes must be a positive integer')
  }
  const now = options.now ?? Date.now
  const lifecycle = options.lifecycle ?? createReindexGate()
  const sampler = createMemorySampler(options.heapProbe, memoryLimitBytes)
  const startedAt = now()
  const pauseStartedAt = policy === 'pause' ? startedAt : null
  const lease = await lifecycle.begin(policy)

  let unavailableSources: string[] | undefined
  let result: Omit<RebuildResult, 'metrics'> | undefined
  let failed = false
  let failure: unknown
  try {
    // Read the small source configuration first so pause metrics can name the
    // affected sources even when the heap guard trips at the very start.
    const sources = await loadIntactSources(options.storage)
    if (policy === 'pause') unavailableSources = sources.filter(source => source.enabled).map(source => source.id)
    sampler.sample('start')
    const inputs = await loadImportInputs(sources, options)
    sampler.sample('loaded')
    if (inputs.length === 0) {
      const hadIndex = await clearCurrent(options.storage)
      const status = await statusKnowledge({blob: options.blob, storage: options.storage})
      result = {generation: null, documents: 0, chunks: 0, cleared: true, hadIndex, status}
    } else {
      const store = createGenerationStore({blob: options.blob, storage: options.storage, now})
      const expectedRevision = await store.currentRevision()
      const generation = options.generation !== undefined ? options.generation() : nextGenerationId(now)
      const imported = await importSources({
        generation,
        sources: inputs,
        blob: options.blob,
        storage: options.storage,
        expectedRevision,
        now,
        onPhase: (phase: ImportPhase) => sampler.sample(phase)
      })
      // The pointer already switched; any post-commit sample only records peak.
      sampler.sample('committed', false)
      const status = await statusKnowledge({blob: options.blob, storage: options.storage})
      result = {
        generation,
        documents: imported.documents,
        chunks: imported.chunks,
        cleared: false,
        hadIndex: false,
        status
      }
    }
  } catch (error) {
    failed = true
    failure = error
  }

  const metrics = buildMetrics(
    policy,
    startedAt,
    pauseStartedAt,
    now(),
    unavailableSources,
    sampler.peak(),
    memoryLimitBytes
  )
  lease.release()
  const report: RebuildMetricsReport = {metrics, ok: !failed}
  const code = errorCodeOf(failure)
  if (failed && code !== undefined) report.errorCode = code
  try {
    options.metricsSink?.(report)
  } catch {
    // Metrics reporting must not replace the rebuild outcome.
  }

  if (failed) throw failure
  if (result === undefined) throw bmknowError('parse_error', 'rebuild: did not produce a result')
  return {...result, metrics}
}

/**
 * Rolls the current pointer back to the newest committed generation in its
 * history after validating that generation's manifest and read-only engine
 * snapshot. The switch uses a pointer revision fence, so a concurrent build
 * cannot be overwritten; a missing or damaged target leaves the current
 * generation served.
 *
 * @param options - KV, Blob, fence and clock knobs.
 * @returns The restored generation and the status after the switch.
 */
export async function rollbackIndex(options: RollbackIndexOptions): Promise<RollbackIndexResult> {
  const now = options.now ?? Date.now
  const store: GenerationStore = createGenerationStore({blob: options.blob, storage: options.storage, now})
  // Read the fence before the pointer: a build that commits in between then
  // makes the switch conflict instead of rolling back a generation the caller
  // never validated.
  const expectedRevision =
    options.expectedRevision !== undefined ? options.expectedRevision : await store.currentRevision()
  const current = await store.currentPointer()
  if (current === null) {
    throw bmknowError('invalid_config', 'rollback: no current generation', {reason: 'no_current_generation'})
  }
  const target = current.previous[0]
  if (target === undefined) {
    throw bmknowError('invalid_config', 'rollback: no previous generation', {reason: 'no_previous_generation'})
  }
  const stored = await store.readGeneration(target)
  if (stored === null) throw bmknowError('parse_error', 'rollback: previous generation is missing')
  const payload = decodeBmknowEnvelope(stored.manifest)
  const engine = createBmknowEngine()
  try {
    await engine.open(payload.descriptor, stored.engine)
  } finally {
    await engine.close()
  }
  const rolled = await store.rollback({expectedRevision})
  const status = await statusKnowledge({blob: options.blob, storage: options.storage})
  return {generation: rolled.pointer.generation, from: rolled.from, status}
}
