import type {Json, Sdk} from '@bilimusic/plugin-sdk'
import {bmknowError} from '../contracts/errors.ts'
import {MAX_INDEX_BYTES} from '../contracts/types.ts'
import {sdkCodeOf, storageError} from './storage.ts'

/** Pointer schema stored in KV; bumped when the pointer shape changes. */
export const GENERATION_SCHEMA = 1
/** KV key of the current-generation pointer, scoped to this plugin. */
export const POINTER_KEY = 'index/current'
/** Blob prefix owned by index generations. */
export const INDEX_PREFIX = 'bmknow/index/'
/** Default age after which a generation outside the pointer history is reclaimed. */
export const DEFAULT_GRACE_MS = 60 * 60 * 1000
/** Bounded committed history carried by the pointer for rollback retention. */
export const MAX_HISTORY = 16

const MANIFEST_NAME = 'manifest.bin'
const ENGINE_NAME = 'engine.bin'
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const LIST_LIMIT = 1000
const LOAD_ATTEMPTS = 2

/** KV value that names the generation readers should serve. */
export interface GenerationPointer {
  /** Pointer shape version. */
  schema: typeof GENERATION_SCHEMA
  /** Generation id; also the directory name under {@link INDEX_PREFIX}. */
  generation: string
  /** Blob key of the `bmknow/1` manifest envelope. */
  manifestKey: string
  /** Blob key of the referenced `bmfts/1` engine envelope. */
  engineKey: string
  /** Manifest byte length, checked again on load. */
  manifestBytes: number
  /** Engine-envelope byte length, checked again on load. */
  engineBytes: number
  /** Commit time as Unix milliseconds; also the barrier for cleanup. */
  createdAt: number
  /** Committed predecessors, newest first; only these may roll back. */
  previous: string[]
}

/** One generation read through the current pointer. */
export interface LoadedGeneration {
  /** Pointer that named this generation. */
  pointer: GenerationPointer
  /** Encoded `bmknow/1` manifest. */
  manifest: Uint8Array
  /** Encoded `bmfts/1` engine envelope. */
  engine: Uint8Array
}

/** Raw manifests of one generation, read by id for rollback validation. */
export interface StoredGeneration {
  /** Encoded `bmknow/1` manifest envelope. */
  manifest: Uint8Array
  /** Encoded `bmfts/1` engine envelope. */
  engine: Uint8Array
}

/** Inputs for switching the pointer back to the previous generation. */
export interface RollbackGenerationInput {
  /** Pointer revision observed before validation; omitted reads it just before switching. */
  expectedRevision?: string | null
}

/** Outcome of one pointer rollback. */
export interface RollbackGenerationResult {
  /** Pointer now serving the previous generation. */
  pointer: GenerationPointer
  /** Generation that was current before the rollback. */
  from: string
  /** Generation restored by the rollback. */
  to: string
}

/** Inputs for committing a new generation. */
export interface CommitGenerationInput {
  /** New, unique generation id. */
  generation: string
  /** Encoded `bmknow/1` manifest. */
  manifest: Uint8Array
  /** Encoded `bmfts/1` engine envelope. */
  engine: Uint8Array
  /**
   * Pointer revision observed when the build started, or `null` when no
   * pointer existed. Passing it fences the commit against every build that
   * started earlier; omitting it reads the revision just before the switch.
   */
  expectedRevision?: string | null
}

/** Knobs for {@link GenerationStore.cleanup}. */
export interface CleanupOptions {
  /**
   * Non-current generations to keep for rollback; defaults to 1. The pointer
   * history is capped at {@link MAX_HISTORY}, so larger values retain at most
   * that many.
   */
  keepOld?: number
  /**
   * Age after which a generation outside the pointer history may be
   * reclaimed. Defaults to one hour; keep it above the longest build so
   * cleanup never removes objects of a build still in progress.
   */
  graceMs?: number
}

/** Generation persistence used by index builds and readers. */
export interface GenerationStore {
  /** Reads the current generation, or `null` before the first commit. */
  loadCurrent(): Promise<LoadedGeneration | null>
  /** Reads the current pointer without loading its envelopes, or `null`. */
  currentPointer(): Promise<GenerationPointer | null>
  /** Reads the pointer revision used to fence {@link commit}. */
  currentRevision(): Promise<string | null>
  /** Reads the raw envelopes of one generation id, or `null` when either is missing. */
  readGeneration(generation: string): Promise<StoredGeneration | null>
  /** Writes both envelopes, then switches the pointer. */
  commit(input: CommitGenerationInput): Promise<GenerationPointer>
  /** Atomically switches the pointer back to `previous[0]` when intact. */
  rollback(input?: RollbackGenerationInput): Promise<RollbackGenerationResult>
  /** Deletes stale generations, keeping the current one and `keepOld` others. */
  cleanup(options?: CleanupOptions): Promise<void>
}

/** Dependencies of {@link createGenerationStore}. */
export interface GenerationStoreOptions {
  /** Blob namespace used for generation envelopes and their text objects. */
  blob: Pick<Sdk['blob'], 'put' | 'get' | 'delete' | 'list' | 'stat'>
  /** KV namespace used for the pointer. */
  storage: Pick<Sdk['storage'], 'get' | 'commit'>
  /** Clock for `createdAt` and the orphan grace window; defaults to `Date.now`. */
  now?: () => number
}

/** Blob keys of one generation, in commit order. */
export interface GenerationKeys {
  /** Engine envelope written first. */
  engineKey: string
  /** Manifest envelope written second. */
  manifestKey: string
}

/**
 * Validates a generation id and derives its blob keys. Ids become path
 * segments, so `..`, `:` and `\` are rejected before they can escape the
 * prefix or collide with host-reserved characters.
 *
 * @param generation - Candidate id.
 * @returns The engine and manifest keys.
 */
export function generationKeys(generation: string): GenerationKeys {
  if (!ID_PATTERN.test(generation) || generation.includes('..')) {
    throw bmknowError('invalid_config', 'generation id: expected 1-64 lowercase id characters')
  }
  const base = `${INDEX_PREFIX}${generation}`
  return {engineKey: `${base}/${ENGINE_NAME}`, manifestKey: `${base}/${MANIFEST_NAME}`}
}

function expectBytes(bytes: Uint8Array, field: string): Uint8Array {
  if (bytes.byteLength === 0) throw bmknowError('invalid_config', `${field}: must not be empty`)
  if (bytes.byteLength > MAX_INDEX_BYTES) {
    throw bmknowError('index_too_large', `${field}: exceeds ${String(MAX_INDEX_BYTES)} bytes`)
  }
  return bytes
}

function expectEnvelopeBytes(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0 || (value as number) > MAX_INDEX_BYTES) {
    throw bmknowError('parse_error', `generation pointer: ${field} is not a valid envelope size`)
  }
  return value as number
}

function expectHistory(value: unknown, current: string): string[] {
  if (!Array.isArray(value) || value.length > MAX_HISTORY) {
    throw bmknowError('parse_error', 'generation pointer: bad history')
  }
  const seen = new Set<string>()
  return value.map(item => {
    if (typeof item !== 'string') throw bmknowError('parse_error', 'generation pointer: bad history entry')
    try {
      generationKeys(item)
    } catch {
      throw bmknowError('parse_error', 'generation pointer: bad history entry')
    }
    if (seen.has(item) || item === current) {
      throw bmknowError('parse_error', 'generation pointer: duplicate history entry')
    }
    seen.add(item)
    return item
  })
}

function expectPointer(value: unknown): GenerationPointer {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw bmknowError('parse_error', 'generation pointer: expected an object')
  }
  const record = value as Record<string, unknown>
  if (record.schema !== GENERATION_SCHEMA) {
    throw bmknowError('parse_error', 'generation pointer: unsupported schema')
  }
  const generation = record.generation
  if (typeof generation !== 'string') throw bmknowError('parse_error', 'generation pointer: bad generation')
  let keys: GenerationKeys
  try {
    keys = generationKeys(generation)
  } catch {
    throw bmknowError('parse_error', 'generation pointer: bad generation id')
  }
  if (record.manifestKey !== keys.manifestKey || record.engineKey !== keys.engineKey) {
    throw bmknowError('parse_error', 'generation pointer: keys do not match the generation')
  }
  const createdAt = record.createdAt
  if (!Number.isSafeInteger(createdAt) || (createdAt as number) < 0) {
    throw bmknowError('parse_error', 'generation pointer: bad creation time')
  }
  return {
    schema: GENERATION_SCHEMA,
    generation,
    manifestKey: keys.manifestKey,
    engineKey: keys.engineKey,
    manifestBytes: expectEnvelopeBytes(record.manifestBytes, 'manifestBytes'),
    engineBytes: expectEnvelopeBytes(record.engineBytes, 'engineBytes'),
    createdAt: createdAt as number,
    previous: record.previous === undefined ? [] : expectHistory(record.previous, generation)
  }
}

async function readPointerFrom(
  storage: GenerationStoreOptions['storage']
): Promise<{pointer: GenerationPointer; revision: string} | null> {
  const [item] = await storage.get([POINTER_KEY])
  if (item === undefined) return null
  return {pointer: expectPointer(item.value), revision: item.revision}
}

async function readStoredGeneration(
  blob: GenerationStoreOptions['blob'],
  generation: string
): Promise<StoredGeneration | null> {
  const keys = generationKeys(generation)
  const [manifest, engine] = await Promise.all([blob.get({key: keys.manifestKey}), blob.get({key: keys.engineKey})])
  if (manifest === null || engine === null) return null
  return {manifest, engine}
}

/**
 * Reports whether the current pointer already names `generation`, either as
 * the served generation or in its committed history.
 *
 * A failed commit is ambiguous: the host may apply the pointer and then fail
 * to report success. Callers must not delete a generation's objects unless
 * this returns `false`. An unreadable pointer counts as `true`.
 *
 * This relies on the KV namespace ordering a read after a failed commit, as
 * the desktop host's SQLite store does. A store without that guarantee can
 * still lose the generation; `cleanup` is not a substitute for the check.
 *
 * @param storage - KV namespace holding the pointer.
 * @param generation - Generation id written by the attempted commit.
 * @returns Whether the pointer references the generation.
 */
export async function pointerNamesGeneration(
  storage: GenerationStoreOptions['storage'],
  generation: string
): Promise<boolean> {
  try {
    const current = await readPointerFrom(storage)
    if (current === null) return false
    return current.pointer.generation === generation || current.pointer.previous.includes(generation)
  } catch {
    return true
  }
}

interface GenerationEntry {
  revision: string
  updatedAt: number
}

interface GenerationGroup {
  latest: number
  entries: Map<string, GenerationEntry>
  hasManifest: boolean
  hasEngine: boolean
}

/** Splits `bmknow/index/<generation>/<name>` into its generation and name. */
function generationEntry(key: string): {generation: string; name: string} | undefined {
  const relative = key.slice(INDEX_PREFIX.length)
  const separator = relative.indexOf('/')
  if (separator <= 0 || separator === relative.length - 1) return undefined
  return {generation: relative.slice(0, separator), name: relative.slice(separator + 1)}
}

async function listGroups(blob: GenerationStoreOptions['blob']): Promise<Map<string, GenerationGroup>> {
  const groups = new Map<string, GenerationGroup>()
  let cursor: string | undefined
  let done = false
  while (!done) {
    const page = await blob.list({
      prefix: INDEX_PREFIX,
      limit: LIST_LIMIT,
      ...(cursor === undefined ? {} : {cursor})
    })
    for (const item of page.items) {
      const entry = generationEntry(item.key)
      if (entry === undefined) continue
      const group = groups.get(entry.generation) ?? {
        latest: 0,
        entries: new Map(),
        hasManifest: false,
        hasEngine: false
      }
      group.latest = Math.max(group.latest, item.updatedAt)
      group.entries.set(item.key, {revision: item.revision, updatedAt: item.updatedAt})
      if (entry.name === MANIFEST_NAME) group.hasManifest = true
      if (entry.name === ENGINE_NAME) group.hasEngine = true
      groups.set(entry.generation, group)
    }
    done = page.next === undefined || page.next === cursor
    cursor = page.next
  }
  return groups
}

/**
 * Picks the old generations kept for rollback. Candidates come from the
 * pointer history, so a complete build that lost a CAS race never displaces a
 * committed predecessor; a history entry whose objects are gone is skipped.
 */
function keptGenerations(
  groups: Map<string, GenerationGroup>,
  current: GenerationPointer | undefined,
  keepOld: number
): Set<string> {
  const keep = new Set<string>(current === undefined ? [] : [current.generation])
  let preserved = 0
  for (const generation of current?.previous ?? []) {
    if (preserved >= keepOld) break
    const group = groups.get(generation)
    if (group === undefined || !group.hasManifest || !group.hasEngine) continue
    keep.add(generation)
    preserved += 1
  }
  return keep
}

/**
 * Builds the generation repository. `commit` writes the engine and manifest
 * before switching the KV pointer, so a failure leaves the previous
 * generation current; an incomplete write is an orphan that `cleanup` later
 * removes.
 *
 * @param options - Blob, KV and clock used by the repository.
 * @returns Repository bound to those namespaces.
 */
export function createGenerationStore(options: GenerationStoreOptions): GenerationStore {
  const now = options.now ?? Date.now
  const {blob, storage} = options

  const readPointer = (): Promise<{pointer: GenerationPointer; revision: string} | null> => readPointerFrom(storage)

  const readPair = async (pointer: GenerationPointer): Promise<LoadedGeneration | null> => {
    // Read one byte past the declared size so an oversized object fails the
    // size check instead of the host's per-call cap.
    const [manifest, engine] = await Promise.all([
      blob.get({key: pointer.manifestKey, length: pointer.manifestBytes + 1}),
      blob.get({key: pointer.engineKey, length: pointer.engineBytes + 1})
    ])
    if (manifest === null || engine === null) return null
    if (manifest.byteLength !== pointer.manifestBytes || engine.byteLength !== pointer.engineBytes) {
      throw bmknowError('parse_error', 'generation pointer: envelope size does not match')
    }
    return {pointer, manifest, engine}
  }

  const currentIntact = async (pointer: GenerationPointer): Promise<boolean> => {
    const [manifest, engine] = await Promise.all([
      blob.stat({key: pointer.manifestKey}),
      blob.stat({key: pointer.engineKey})
    ])
    return manifest?.sizeBytes === pointer.manifestBytes && engine?.sizeBytes === pointer.engineBytes
  }

  const deleteStale = async (blobApi: GenerationStoreOptions['blob'], key: string, expected: string): Promise<void> => {
    try {
      await blobApi.delete({key, expected})
    } catch (error) {
      // The object was rewritten or removed after it was listed: it belongs
      // to a newer build or another cleanup pass, so leave it.
      const code = sdkCodeOf(error)
      if (code === 'blob_revision_conflict' || code === 'not_found') return
      throw error
    }
  }

  return {
    async loadCurrent(): Promise<LoadedGeneration | null> {
      let current = await readPointer()
      if (current === null) return null
      for (let attempt = 0; attempt < LOAD_ATTEMPTS; attempt += 1) {
        const loaded = await readPair(current.pointer)
        const after = await readPointer()
        if (after === null) return loaded
        if (after.revision === current.revision) {
          if (loaded !== null) return loaded
          throw bmknowError('parse_error', 'generation pointer: referenced envelope is missing')
        }
        current = after
      }
      throw bmknowError('timeout', 'generation pointer: kept changing while loading')
    },

    async currentPointer(): Promise<GenerationPointer | null> {
      return (await readPointer())?.pointer ?? null
    },

    async currentRevision(): Promise<string | null> {
      return (await readPointer())?.revision ?? null
    },

    async readGeneration(generation: string): Promise<StoredGeneration | null> {
      return readStoredGeneration(blob, generation)
    },

    async commit(input: CommitGenerationInput): Promise<GenerationPointer> {
      const keys = generationKeys(input.generation)
      const manifest = expectBytes(input.manifest, 'manifest')
      const engine = expectBytes(input.engine, 'engine')
      const observed = await readPointer()
      const expectedRevision =
        input.expectedRevision !== undefined ? input.expectedRevision : (observed?.revision ?? null)
      // Filtering the new id keeps the history invariant the reader enforces
      // when a reclaimed id is reused; otherwise the committed pointer would
      // be unreadable.
      const previous =
        observed === null
          ? []
          : [observed.pointer.generation, ...observed.pointer.previous]
              .filter(generation => generation !== input.generation)
              .slice(0, MAX_HISTORY)
      // Create-only writes: reusing an id must not mix two builds.
      try {
        await blob.put({key: keys.engineKey, bytes: engine, expected: null})
      } catch (error) {
        storageError(error, 'engine')
      }
      try {
        await blob.put({key: keys.manifestKey, bytes: manifest, expected: null})
      } catch (error) {
        storageError(error, 'manifest')
      }
      const pointer: GenerationPointer = {
        schema: GENERATION_SCHEMA,
        generation: input.generation,
        manifestKey: keys.manifestKey,
        engineKey: keys.engineKey,
        manifestBytes: manifest.byteLength,
        engineBytes: engine.byteLength,
        createdAt: now(),
        previous
      }
      try {
        await storage.commit({
          set: {[POINTER_KEY]: pointer as unknown as Json},
          expected: {[POINTER_KEY]: expectedRevision}
        })
      } catch (error) {
        if (sdkCodeOf(error) === 'conflict') {
          throw bmknowError('duplicate_id', 'generation pointer: another build committed first', {
            reason: 'pointer_changed'
          })
        }
        throw error
      }
      return pointer
    },

    async rollback(input: RollbackGenerationInput = {}): Promise<RollbackGenerationResult> {
      const current = await readPointer()
      if (current === null) {
        throw bmknowError('invalid_config', 'rollback: no current generation', {reason: 'no_current_generation'})
      }
      const target = current.pointer.previous[0]
      if (target === undefined) {
        throw bmknowError('invalid_config', 'rollback: no previous generation', {reason: 'no_previous_generation'})
      }
      const stored = await readStoredGeneration(blob, target)
      if (
        stored === null ||
        stored.manifest.byteLength === 0 ||
        stored.engine.byteLength === 0 ||
        stored.manifest.byteLength > MAX_INDEX_BYTES ||
        stored.engine.byteLength > MAX_INDEX_BYTES
      ) {
        throw bmknowError('parse_error', 'rollback: previous generation is incomplete')
      }
      const keys = generationKeys(target)
      const previous = [current.pointer.generation, ...current.pointer.previous.slice(1)]
        .filter(generation => generation !== target)
        .slice(0, MAX_HISTORY)
      const pointer: GenerationPointer = {
        schema: GENERATION_SCHEMA,
        generation: target,
        manifestKey: keys.manifestKey,
        engineKey: keys.engineKey,
        manifestBytes: stored.manifest.byteLength,
        engineBytes: stored.engine.byteLength,
        createdAt: now(),
        previous
      }
      const expectedRevision = input.expectedRevision !== undefined ? input.expectedRevision : current.revision
      try {
        await storage.commit({
          set: {[POINTER_KEY]: pointer as unknown as Json},
          expected: {[POINTER_KEY]: expectedRevision}
        })
      } catch (error) {
        if (sdkCodeOf(error) === 'conflict') {
          throw bmknowError('duplicate_id', 'rollback: another build or rollback committed first', {
            reason: 'pointer_changed'
          })
        }
        throw error
      }
      return {pointer, from: current.pointer.generation, to: target}
    },

    async cleanup(cleanup: CleanupOptions = {}): Promise<void> {
      const keepOld = cleanup.keepOld ?? 1
      const graceMs = cleanup.graceMs ?? DEFAULT_GRACE_MS
      if (!Number.isSafeInteger(keepOld) || keepOld < 0) {
        throw bmknowError('invalid_config', 'cleanup: keepOld must be a non-negative integer')
      }
      if (!Number.isSafeInteger(graceMs) || graceMs < 0) {
        throw bmknowError('invalid_config', 'cleanup: graceMs must be a non-negative integer')
      }
      const groups = await listGroups(blob)
      const current = await readPointer()
      if (current !== null && !(await currentIntact(current.pointer))) {
        // Deleting alternatives while the served generation is damaged would
        // leave nothing loadable; report the damage instead.
        throw bmknowError('parse_error', 'cleanup: current generation is not intact')
      }
      // Groups newer than the pointer may be a build in flight; the grace
      // window bounds how long such an abandoned build can hold quota.
      const cutoff = Math.max(current?.pointer.createdAt ?? 0, now() - graceMs)
      const keep = keptGenerations(groups, current?.pointer, keepOld)
      for (const [generation, group] of groups) {
        if (keep.has(generation)) continue
        if (group.latest >= cutoff) continue
        for (const [key, entry] of group.entries) await deleteStale(blob, key, entry.revision)
      }
    }
  }
}
