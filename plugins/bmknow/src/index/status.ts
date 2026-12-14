import type {Sdk} from '@bilimusic/plugin-sdk'
import {decodeBmknowEnvelope} from '../contracts/envelope.ts'
import type {KnowledgeStatus, QuotaUsage} from '../contracts/results.ts'
import {createGenerationStore, type GenerationStoreOptions} from './generation.ts'

/** Dependencies for {@link statusKnowledge}. */
export interface StatusOptions extends Pick<GenerationStoreOptions, 'storage'> {
  /** Blob namespace used by the generation store, plus `usage()` for quota. */
  blob: GenerationStoreOptions['blob'] & Pick<Sdk['blob'], 'usage'>
}

const ZERO_QUOTA: QuotaUsage = {limitBytes: 0, usedBytes: 0, objectCount: 0, physicalBytes: 0}

function snapshot(quota: QuotaUsage): QuotaUsage {
  return {
    limitBytes: quota.limitBytes,
    usedBytes: quota.usedBytes,
    objectCount: quota.objectCount,
    physicalBytes: quota.physicalBytes
  }
}

function emptyStatus(quota: QuotaUsage): KnowledgeStatus {
  return {
    state: 'empty',
    generation: null,
    createdAt: null,
    indexBytes: 0,
    manifestBytes: 0,
    engineBytes: 0,
    docs: 0,
    sources: 0,
    enabledSources: 0,
    chunks: 0,
    quota: snapshot(quota),
    tier: 'tier0'
  }
}

function errorStatus(quota: QuotaUsage, error: unknown): KnowledgeStatus {
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : 'parse_error'
  const message = error instanceof Error ? error.message : String(error)
  return {...emptyStatus(quota), state: 'error', error: {code, message}}
}

/**
 * Reports the current generation, index counts, serialized size and Blob
 * quota. A damaged committed generation or a failed quota read becomes
 * `state: 'error'` with a stable error summary instead of failing the
 * diagnostic call.
 *
 * @param options - Blob and KV namespaces holding the index and quota.
 * @returns Status snapshot for the knowledge base.
 */
export async function statusKnowledge(options: StatusOptions): Promise<KnowledgeStatus> {
  let quota: QuotaUsage
  try {
    quota = await options.blob.usage()
  } catch (error) {
    return errorStatus(ZERO_QUOTA, error)
  }
  let loaded: Awaited<ReturnType<ReturnType<typeof createGenerationStore>['loadCurrent']>>
  try {
    loaded = await createGenerationStore({blob: options.blob, storage: options.storage}).loadCurrent()
  } catch (error) {
    return errorStatus(quota, error)
  }
  if (loaded === null) return emptyStatus(quota)
  try {
    const payload = decodeBmknowEnvelope(loaded.manifest)
    return {
      state: 'ready',
      generation: loaded.pointer.generation,
      createdAt: loaded.pointer.createdAt,
      indexBytes: loaded.manifest.byteLength + loaded.engine.byteLength,
      manifestBytes: loaded.manifest.byteLength,
      engineBytes: loaded.engine.byteLength,
      docs: payload.documents.length,
      sources: payload.sources.length,
      enabledSources: payload.sources.filter(source => source.enabled).length,
      chunks: payload.chunks.length,
      quota: snapshot(quota),
      tier: 'tier0',
      configHash: payload.descriptor.configHash
    }
  } catch (error) {
    return errorStatus(quota, error)
  }
}
