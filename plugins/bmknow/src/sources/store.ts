import type {Json, Sdk} from '@bilimusic/plugin-sdk'
import {bmknowError} from '../contracts/errors.ts'
import {sdkCodeOf} from '../index/storage.ts'
import {SourceConfigError, validateSourceConfig, validateSourceList, type SourceConfig} from './model.ts'

/** KV key holding the persisted source list. */
export const SOURCES_KEY = 'sources/config'

/** Envelope version; a future format bumps it and converts on load. */
export const SOURCES_SCHEMA = 1

/** KV operations the source store needs. */
export type SourceStorage = Pick<Sdk['storage'], 'get' | 'commit'>

/** Persisted shape of {@link SOURCES_KEY}. */
export interface SourcesEnvelope {
  schema: typeof SOURCES_SCHEMA
  sources: SourceConfig[]
}

/** Result of reading the persisted list. */
export interface LoadedSources {
  /** Valid sources, in stored order. */
  sources: SourceConfig[]
  /** KV revision of the envelope, or `null` before the first save. */
  revision: string | null
  /** Field-level problems for entries that were skipped; empty when intact. */
  problems: string[]
  /** Whether explicit recovery may replace the stored envelope. Future schemas are left intact. */
  recoverable: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function empty(revision: string | null, problems: string[] = [], recoverable = false): LoadedSources {
  return {sources: [], revision, problems, recoverable}
}

/**
 * Reads and validates the persisted source list. A missing key is an empty,
 * valid configuration. A damaged envelope or entry never rejects: the valid
 * entries are returned and the problems are reported so activation can keep
 * the plugin usable and skip tool registration.
 *
 * @param storage - KV namespace holding {@link SOURCES_KEY}.
 * @returns The valid sources, the KV revision, any skipped-entry problems, and
 *   whether explicit recovery may replace the envelope (future schemas are
 *   preserved instead).
 */
export async function loadSources(storage: SourceStorage): Promise<LoadedSources> {
  const [item] = await storage.get([SOURCES_KEY])
  if (item === undefined) return empty(null)
  const value: unknown = item.value
  const futureSchema = isRecord(value) && typeof value.schema === 'number' && value.schema !== SOURCES_SCHEMA
  const damaged = (problems: string[]): LoadedSources => empty(item.revision, problems, !futureSchema)
  if (!isRecord(value)) return damaged(['sources: must be an object'])
  if (value.schema !== SOURCES_SCHEMA) {
    return damaged([`sources.schema: expected ${String(SOURCES_SCHEMA)}`])
  }
  if (!Array.isArray(value.sources)) return damaged(['sources: must be an array'])

  const sources: SourceConfig[] = []
  const problems: string[] = []
  const seen = new Set<string>()
  for (const [index, candidate] of value.sources.entries()) {
    try {
      const source = validateSourceConfig(candidate, `sources[${String(index)}]`)
      if (seen.has(source.id)) {
        problems.push(`sources[${String(index)}].id: duplicate id: ${source.id}`)
        continue
      }
      seen.add(source.id)
      sources.push(source)
    } catch (error) {
      if (!(error instanceof SourceConfigError)) throw error
      problems.push(error.message)
    }
  }
  return {sources, revision: item.revision, problems, recoverable: problems.length > 0}
}

/**
 * Validates and writes the full source list with a compare-and-swap on the
 * observed revision, so a concurrent save cannot be silently overwritten.
 *
 * @param storage - KV namespace holding {@link SOURCES_KEY}.
 * @param sources - Candidate list; ids must be unique.
 * @param expectedRevision - Revision returned by {@link loadSources}.
 * @returns The normalized list and its new KV revision.
 * @throws FtsError `invalid_config` for an invalid list and `config_mismatch`
 * when another writer committed first.
 */
export async function saveSources(
  storage: SourceStorage,
  sources: readonly SourceConfig[],
  expectedRevision: string | null
): Promise<{sources: SourceConfig[]; revision: string}> {
  let validated: SourceConfig[]
  try {
    validated = validateSourceList(sources)
  } catch (error) {
    if (error instanceof SourceConfigError) throw bmknowError('invalid_config', error.message)
    throw error
  }
  const envelope: SourcesEnvelope = {schema: SOURCES_SCHEMA, sources: validated}
  try {
    const revision = await storage.commit({
      set: {[SOURCES_KEY]: envelope as unknown as Json},
      expected: {[SOURCES_KEY]: expectedRevision}
    })
    return {sources: validated, revision}
  } catch (error) {
    if (sdkCodeOf(error) === 'conflict') {
      throw bmknowError('config_mismatch', 'source config: another window saved first', {reason: 'revision_changed'})
    }
    throw error
  }
}

function mergeSource(
  sources: readonly SourceConfig[],
  source: SourceConfig,
  preserveEnabled: boolean
): {sources: SourceConfig[]} {
  const index = sources.findIndex(entry => entry.id === source.id)
  const existing = index < 0 ? undefined : sources[index]
  const next = preserveEnabled && existing !== undefined ? {...source, enabled: existing.enabled} : source
  const merged = sources.slice()
  if (index < 0) merged.push(next)
  else merged[index] = next
  return {sources: merged}
}

/**
 * Replaces the source with the same id or appends it. Saving is refused when
 * the stored envelope contains unreadable entries, because writing the valid
 * subset would discard data the user did not ask to remove. Future-schema
 * envelopes are rejected with `unsupported_schema` and left untouched.
 *
 * The whole read-modify-write uses a single {@link loadSources} revision, so a
 * commit from another window between reading and writing surfaces as
 * `config_mismatch` instead of being overwritten.
 *
 * @param storage - KV namespace holding {@link SOURCES_KEY}.
 * @param source - Validated source to persist.
 * @param options - Set `preserveEnabled` to keep the stored `enabled` flag when
 * replacing an existing id.
 * @returns The saved list and its new KV revision.
 */
export async function upsertSource(
  storage: SourceStorage,
  source: SourceConfig,
  options: {preserveEnabled?: boolean} = {}
): Promise<{sources: SourceConfig[]; revision: string}> {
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
  const {sources} = mergeSource(loaded.sources, source, options.preserveEnabled === true)
  return saveSources(storage, sources, loaded.revision)
}

/**
 * Explicitly recovers an unreadable configuration by dropping entries that
 * failed validation and saving the validated subset plus `source`, using the
 * revision from the same load for the compare-and-swap. Refuses intact
 * envelopes (`not_recoverable`) and future schemas (`unsupported_schema`).
 *
 * @param storage - KV namespace holding {@link SOURCES_KEY}.
 * @param source - Validated source to persist alongside the readable entries.
 * @returns The saved list and its new KV revision.
 */
export async function recoverSource(
  storage: SourceStorage,
  source: SourceConfig
): Promise<{sources: SourceConfig[]; revision: string}> {
  const loaded = await loadSources(storage)
  if (loaded.problems.length === 0) {
    throw bmknowError('invalid_config', 'source config: stored configuration is intact', {
      reason: 'not_recoverable'
    })
  }
  if (!loaded.recoverable) {
    throw bmknowError('invalid_config', 'source config: stored schema is not supported', {
      reason: 'unsupported_schema'
    })
  }
  const {sources} = mergeSource(loaded.sources, source, true)
  return saveSources(storage, sources, loaded.revision)
}
