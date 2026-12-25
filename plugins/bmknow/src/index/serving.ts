import type {Json, Platform, Sdk} from '@bilimusic/plugin-sdk'
import {bmknowError} from '../contracts/errors.ts'
import type {ReindexServicePolicy} from '../settings/defaults.ts'
import {sdkCodeOf} from './storage.ts'

export type {ReindexServicePolicy} from '../settings/defaults.ts'

/** KV key holding the persisted user choice. */
export const REINDEX_POLICY_KEY = 'settings/reindex'

/** Envelope version; a future shape bumps it and converts on load. */
export const REINDEX_POLICY_SCHEMA = 1

/** Tier 0 host heap ceiling used when the host does not report a lower one. */
export const DEFAULT_MEMORY_LIMIT_BYTES = 48 * 1024 * 1024

/** Optional heap-usage probe; `null` means the runtime cannot measure it. */
export type HeapProbe = () => number | null

/** Settings fields required to read or write the reindex policy. */
export type ReindexPolicyStorage = Pick<Sdk['storage'], 'get' | 'commit'>

interface PolicyEnvelope {
  schema: typeof REINDEX_POLICY_SCHEMA
  policy: ReindexServicePolicy
}

/**
 * Whether `value` is one of the two supported reindex-service policies.
 *
 * @param value - Candidate value from storage or a view action.
 * @returns True for `pause` or `serve-old`.
 */
export function isReindexServicePolicy(value: unknown): value is ReindexServicePolicy {
  return value === 'pause' || value === 'serve-old'
}

/**
 * Default rebuild serving policy for a host platform: desktop keeps serving
 * the old generation, while mobile and other memory-constrained hosts pause
 * search first. Omitting the platform keeps the historical desktop default.
 *
 * @param platform - Host platform reported by `sdk.host.getInfo()`.
 * @returns `serve-old` on desktop, otherwise `pause`.
 */
export function defaultReindexServicePolicy(platform?: Platform): ReindexServicePolicy {
  if (platform === undefined) return 'serve-old'
  return platform === 'macos' || platform === 'windows' || platform === 'linux' ? 'serve-old' : 'pause'
}

/**
 * Reads the stored policy, or the platform default when the key is absent or
 * unreadable. A damaged policy record must not stop settings or search from
 * working; the next save replaces it.
 *
 * @param storage - KV namespace holding {@link REINDEX_POLICY_KEY}.
 * @param platform - Host platform used for the default.
 * @returns The effective policy.
 */
export async function loadReindexServicePolicy(
  storage: Pick<Sdk['storage'], 'get'>,
  platform?: Platform
): Promise<ReindexServicePolicy> {
  const [item] = await storage.get([REINDEX_POLICY_KEY])
  if (item !== undefined) {
    const value: unknown = item.value
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const record = value as Record<string, unknown>
      if (record.schema === REINDEX_POLICY_SCHEMA && isReindexServicePolicy(record.policy)) return record.policy
    }
  }
  return defaultReindexServicePolicy(platform)
}

/**
 * Persists the user's policy choice with a compare-and-swap on the observed
 * KV revision. Future-schema records are refused instead of overwritten.
 *
 * @param storage - KV namespace holding {@link REINDEX_POLICY_KEY}.
 * @param policy - `pause` or `serve-old`.
 * @returns The normalized policy written.
 * @throws FtsError `invalid_config` for an invalid policy or future schema,
 *   `config_mismatch` when another writer committed first.
 */
export async function saveReindexServicePolicy(
  storage: ReindexPolicyStorage,
  policy: unknown
): Promise<ReindexServicePolicy> {
  if (!isReindexServicePolicy(policy)) {
    throw bmknowError('invalid_config', 'reindex policy: expected pause or serve-old')
  }
  const [item] = await storage.get([REINDEX_POLICY_KEY])
  if (item !== undefined) {
    const value: unknown = item.value
    const schema =
      typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>).schema
        : undefined
    if (typeof schema === 'number' && schema !== REINDEX_POLICY_SCHEMA) {
      throw bmknowError('invalid_config', 'reindex policy: stored schema is not supported', {
        reason: 'unsupported_schema'
      })
    }
  }
  const envelope: PolicyEnvelope = {schema: REINDEX_POLICY_SCHEMA, policy}
  try {
    await storage.commit({
      set: {[REINDEX_POLICY_KEY]: envelope as unknown as Json},
      expected: {[REINDEX_POLICY_KEY]: item?.revision ?? null}
    })
  } catch (error) {
    if (sdkCodeOf(error) === 'conflict') {
      throw bmknowError('config_mismatch', 'reindex policy: another window saved first', {reason: 'revision_changed'})
    }
    throw error
  }
  return policy
}

/**
 * Best-effort heap probe for runtimes that expose `performance.memory`.
 * QuickJS and Node do not, so callers treat `null` as "not measured".
 *
 * @returns Used heap bytes when available, otherwise `null`.
 */
export function readHeapUsage(): number | null {
  if (typeof performance === 'undefined') return null
  const memory = (performance as Performance & {memory?: {usedJSHeapSize?: unknown}}).memory
  const used = memory?.usedJSHeapSize
  return typeof used === 'number' && Number.isFinite(used) ? used : null
}

/** Sources that could not be searched while a `pause` rebuild ran. */
export interface UnavailableMetrics {
  /** Rebuilt source ids that were unavailable. */
  sources: string[]
  /** Time those sources were unavailable, in milliseconds. */
  durationMs: number
}

/** Measurements recorded for every rebuild, successful or failed. */
export interface RebuildMetrics {
  /** Serving policy in effect for this rebuild. */
  policy: ReindexServicePolicy
  /** Total rebuild time in milliseconds. */
  durationMs: number
  /** Time search service was stopped; zero for `serve-old`. */
  downtimeMs: number
  /** Present for `pause`: which sources were unavailable and for how long. */
  unavailable?: UnavailableMetrics
  /** Highest heap usage sampled during the build, or `null` when not measured. */
  peakHeapBytes: number | null
  /** Heap ceiling applied to the build. */
  memoryLimitBytes: number
}

/** Report passed to {@link RebuildMetricsSink}. */
export interface RebuildMetricsReport {
  /** Measurements for the rebuild. */
  metrics: RebuildMetrics
  /** True when the rebuild committed or cleared the index successfully. */
  ok: boolean
  /** Stable FTS error code when the rebuild failed. */
  errorCode?: string
}

/** Optional sink used by settings to log rebuild measurements. */
export type RebuildMetricsSink = (report: RebuildMetricsReport) => void

/** Search admission granted by a {@link ReindexGate}. */
export interface SearchAdmission {
  /** True while the gate is pausing search for a rebuild. */
  paused: boolean
  /** Releases this search once its result is ready. */
  done(): void
}

/** Lease returned by {@link ReindexGate.begin}; release on every outcome. */
export interface ReindexLease {
  /** Clears the active rebuild state; safe to call once. */
  release(): void
}

/** Current state of a {@link ReindexGate}. */
export interface ReindexGateState {
  /** Policy of the active rebuild, or `null` when idle. */
  policy: ReindexServicePolicy | null
  /** True from `begin()` until the lease is released. */
  rebuilding: boolean
  /** True while new searches are paused. */
  paused: boolean
}

/**
 * In-memory coordination between rebuilds and searches in one plugin backend.
 * With `pause`, new searches see `paused` immediately and the rebuild waits
 * for already-running searches before releasing the old generation. With
 * `serve-old`, searches keep running while the new generation builds.
 */
export interface ReindexGate {
  /** Marks a rebuild active and returns its release lease. */
  begin(policy: ReindexServicePolicy): Promise<ReindexLease>
  /** Admits a search or reports that search is paused. */
  enterSearch(): SearchAdmission
  /** Snapshot of the current rebuild state. */
  state(): ReindexGateState
}

/**
 * Creates a gate for one plugin backend. The same gate must be shared by the
 * settings rebuild action and the search tool so pause takes effect.
 *
 * @returns A fresh in-memory gate.
 */
export function createReindexGate(): ReindexGate {
  let rebuilding = false
  let paused = false
  let activePolicy: ReindexServicePolicy | null = null
  let activeSearches = 0
  let waiters: Array<() => void> = []

  const releaseWaiters = (): void => {
    if (activeSearches > 0 || waiters.length === 0) return
    const pending = waiters
    waiters = []
    for (const wake of pending) wake()
  }

  return {
    async begin(policy: ReindexServicePolicy): Promise<ReindexLease> {
      if (!isReindexServicePolicy(policy)) {
        throw bmknowError('invalid_config', 'reindex policy: expected pause or serve-old')
      }
      if (rebuilding) {
        throw bmknowError('timeout', 'rebuild: another rebuild is in progress', {reason: 'rebuild_in_progress'})
      }
      rebuilding = true
      activePolicy = policy
      paused = policy === 'pause'
      if (paused && activeSearches > 0) {
        await new Promise<void>(resolve => {
          waiters.push(resolve)
        })
      }
      let released = false
      return {
        release(): void {
          if (released) return
          released = true
          rebuilding = false
          paused = false
          activePolicy = null
        }
      }
    },

    enterSearch(): SearchAdmission {
      if (paused) return {paused: true, done: () => undefined}
      activeSearches += 1
      let finished = false
      return {
        paused: false,
        done(): void {
          if (finished) return
          finished = true
          activeSearches -= 1
          releaseWaiters()
        }
      }
    },

    state(): ReindexGateState {
      return {policy: activePolicy, rebuilding, paused}
    }
  }
}
