import type {Json, Sdk} from '@bilimusic/plugin-sdk'
import {bmknowError} from '../contracts/errors.ts'
import {MAX_INDEX_BYTES} from '../contracts/types.ts'

/** Pointer schema stored in KV; bumped when the pointer shape changes. */
export const GENERATION_SCHEMA = 1
/** KV key of the current-generation pointer, scoped to this plugin. */
export const POINTER_KEY = 'index/current'
/** Blob prefix owned by index generations. */
export const INDEX_PREFIX = 'bmknow/index/'

const MANIFEST_NAME = 'manifest.bin'
const ENGINE_NAME = 'engine.bin'
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
const LIST_LIMIT = 1000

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
  /** Commit time as Unix milliseconds; metadata only. */
  createdAt: number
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

/** Inputs for committing a new generation. */
export interface CommitGenerationInput {
  /** New, unique generation id. */
  generation: string
  /** Encoded `bmknow/1` manifest. */
  manifest: Uint8Array
  /** Encoded `bmfts/1` engine envelope. */
  engine: Uint8Array
}

/** Knobs for {@link GenerationStore.cleanup}. */
export interface CleanupOptions {
  /** Non-current generations to keep for rollback; defaults to 1. */
  keepOld?: number
}

/** Generation persistence used by index builds and readers. */
export interface GenerationStore {
  /** Reads the current generation, or `null` before the first commit. */
  loadCurrent(): Promise<LoadedGeneration | null>
  /** Writes both envelopes, then switches the pointer. */
  commit(input: CommitGenerationInput): Promise<GenerationPointer>
  /** Deletes old generations, keeping the current one and `keepOld` others. */
  cleanup(options?: CleanupOptions): Promise<void>
}

/** Dependencies of {@link createGenerationStore}. */
export interface GenerationStoreOptions {
  /** Blob namespace used for generation envelopes. */
  blob: Pick<Sdk['blob'], 'put' | 'get' | 'delete' | 'list'>
  /** KV namespace used for the pointer. */
  storage: Pick<Sdk['storage'], 'get' | 'commit'>
  /** Clock for `createdAt`; defaults to `Date.now`. */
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
  const manifestBytes = record.manifestBytes
  const engineBytes = record.engineBytes
  const createdAt = record.createdAt
  if (
    !Number.isSafeInteger(manifestBytes) ||
    (manifestBytes as number) <= 0 ||
    !Number.isSafeInteger(engineBytes) ||
    (engineBytes as number) <= 0
  ) {
    throw bmknowError('parse_error', 'generation pointer: bad envelope sizes')
  }
  if (!Number.isSafeInteger(createdAt) || (createdAt as number) < 0) {
    throw bmknowError('parse_error', 'generation pointer: bad creation time')
  }
  return {
    schema: GENERATION_SCHEMA,
    generation,
    manifestKey: keys.manifestKey,
    engineKey: keys.engineKey,
    manifestBytes: manifestBytes as number,
    engineBytes: engineBytes as number,
    createdAt: createdAt as number
  }
}

interface GenerationGroup {
  latest: number
  keys: string[]
}

function generationOf(key: string): string | undefined {
  const relative = key.slice(INDEX_PREFIX.length)
  const separator = relative.indexOf('/')
  if (separator <= 0) return undefined
  const name = relative.slice(separator + 1)
  if (name !== MANIFEST_NAME && name !== ENGINE_NAME) return undefined
  return relative.slice(0, separator)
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
      const generation = generationOf(item.key)
      if (generation === undefined) continue
      const group = groups.get(generation) ?? {latest: 0, keys: []}
      group.latest = Math.max(group.latest, item.updatedAt)
      group.keys.push(item.key)
      groups.set(generation, group)
    }
    done = page.next === undefined || page.next === cursor
    cursor = page.next
  }
  return groups
}

function keptGenerations(
  groups: Map<string, GenerationGroup>,
  current: string | undefined,
  keepOld: number
): Set<string> {
  const keep = new Set<string>(current === undefined ? [] : [current])
  let preserved = 0
  const ordered = [...groups.entries()].sort((left, right) => right[1].latest - left[1].latest)
  for (const [generation] of ordered) {
    if (keep.has(generation) || preserved >= keepOld) continue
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

  const readPointer = async (): Promise<{pointer: GenerationPointer; revision: string} | null> => {
    const [item] = await storage.get([POINTER_KEY])
    if (item === undefined) return null
    return {pointer: expectPointer(item.value), revision: item.revision}
  }

  return {
    async loadCurrent(): Promise<LoadedGeneration | null> {
      const current = await readPointer()
      if (current === null) return null
      const pointer = current.pointer
      const [manifest, engine] = await Promise.all([
        blob.get({key: pointer.manifestKey}),
        blob.get({key: pointer.engineKey})
      ])
      if (manifest === null || engine === null) {
        throw bmknowError('parse_error', 'generation pointer: referenced envelope is missing')
      }
      if (manifest.byteLength !== pointer.manifestBytes || engine.byteLength !== pointer.engineBytes) {
        throw bmknowError('parse_error', 'generation pointer: envelope size does not match')
      }
      return {pointer, manifest, engine}
    },

    async commit(input: CommitGenerationInput): Promise<GenerationPointer> {
      const keys = generationKeys(input.generation)
      const manifest = expectBytes(input.manifest, 'manifest')
      const engine = expectBytes(input.engine, 'engine')
      // Create-only writes: reusing an id must not mix two builds.
      await blob.put({key: keys.engineKey, bytes: engine, expected: null})
      await blob.put({key: keys.manifestKey, bytes: manifest, expected: null})
      const current = await readPointer()
      const pointer: GenerationPointer = {
        schema: GENERATION_SCHEMA,
        generation: input.generation,
        manifestKey: keys.manifestKey,
        engineKey: keys.engineKey,
        manifestBytes: manifest.byteLength,
        engineBytes: engine.byteLength,
        createdAt: now()
      }
      await storage.commit({
        set: {[POINTER_KEY]: pointer as unknown as Json},
        expected: {[POINTER_KEY]: current?.revision ?? null}
      })
      return pointer
    },

    async cleanup(cleanup: CleanupOptions = {}): Promise<void> {
      const keepOld = cleanup.keepOld ?? 1
      if (!Number.isSafeInteger(keepOld) || keepOld < 0) {
        throw bmknowError('invalid_config', 'cleanup: keepOld must be a non-negative integer')
      }
      const groups = await listGroups(blob)
      const current = await readPointer()
      const keep = keptGenerations(groups, current?.pointer.generation, keepOld)
      for (const [generation, group] of groups) {
        if (keep.has(generation)) continue
        for (const key of group.keys) await blob.delete({key})
      }
    }
  }
}
