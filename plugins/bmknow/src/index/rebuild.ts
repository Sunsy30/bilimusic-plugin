import type {Sdk} from '@bilimusic/plugin-sdk'
import {bmknowError} from '../contracts/errors.ts'
import type {KnowledgeStatus} from '../contracts/results.ts'
import {loadSourceDocuments} from '../sources/documents.ts'
import {loadSources} from '../sources/store.ts'
import {POINTER_KEY} from './generation.ts'
import {createGenerationStore} from './generation.ts'
import {importSources, type ImportSourceInput} from './import.ts'
import {sha256Hex} from './sha256.ts'
import {sdkCodeOf} from './storage.ts'
import {statusKnowledge} from './status.ts'
import {utf8Encode} from './utf8.ts'

/** Storage namespaces and knobs used by a rebuild. */
export interface RebuildOptions {
  storage: Pick<Sdk['storage'], 'get' | 'commit'>
  blob: Pick<Sdk['blob'], 'get' | 'put' | 'delete' | 'list' | 'stat' | 'usage'>
  /** Clock for generation ids and manifest timestamps; defaults to `Date.now`. */
  now?: () => number
  /** Generation id generator; defaults to a time and random based id. */
  generation?: () => string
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
}

let generationSequence = 0

function nextGenerationId(now: () => number): string {
  generationSequence += 1
  const timestamp = now()
  const seed = `${String(timestamp)}:${String(generationSequence)}:${String(Math.random())}`
  return `g${timestamp.toString(36)}-${sha256Hex(utf8Encode(seed)).slice(0, 12)}`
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

async function loadImportInputs(options: RebuildOptions): Promise<ImportSourceInput[]> {
  const sources = await loadIntactSources(options.storage)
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

/**
 * Rebuilds the whole index generation from the configured sources and their
 * stored documents. Sources without stored documents are skipped; when no
 * source has documents, the current pointer is removed so searches return an
 * empty result instead of stale content. The previous generation stays served
 * until the new one commits, so a failed rebuild never loses the old index.
 *
 * @param options - KV, Blob and id/clock knobs.
 * @returns The new generation counters and the status read afterwards.
 */
export async function rebuildIndex(options: RebuildOptions): Promise<RebuildResult> {
  const now = options.now ?? Date.now
  const inputs = await loadImportInputs(options)
  if (inputs.length === 0) {
    const hadIndex = await clearCurrent(options.storage)
    const status = await statusKnowledge({blob: options.blob, storage: options.storage})
    return {generation: null, documents: 0, chunks: 0, cleared: true, hadIndex, status}
  }
  const store = createGenerationStore({blob: options.blob, storage: options.storage, now})
  const expectedRevision = await store.currentRevision()
  const generation = options.generation !== undefined ? options.generation() : nextGenerationId(now)
  const imported = await importSources({
    generation,
    sources: inputs,
    blob: options.blob,
    storage: options.storage,
    expectedRevision,
    now
  })
  const status = await statusKnowledge({blob: options.blob, storage: options.storage})
  return {
    generation,
    documents: imported.documents,
    chunks: imported.chunks,
    cleared: false,
    hadIndex: false,
    status
  }
}
