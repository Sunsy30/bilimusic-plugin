import {
  computeConfigHash,
  type FtsConfig,
  type FtsFormat,
  type IndexDescriptor,
  type TokenizerId
} from '@sunsy30-repo/bmfts'
import {bmknowError} from './errors.ts'

/** Engine format referenced by every bmknow manifest. */
export const ENGINE_FORMAT: FtsFormat = 'bmfts/1'

/** Envelope schema version referenced by every bmknow manifest. */
export const ENGINE_SCHEMA_VERSION = 1

/** Searchable engine fields, in weighting order. */
export const ENGINE_FIELDS = ['title', 'headingPath', 'body'] as const

/** Fields kept inside the engine for retrieval mapping, never the full text. */
export const ENGINE_STORE_FIELDS = ['chunkId', 'docId', 'title', 'lineStart'] as const

/** Tokenizer shared with bmfts. */
export const ENGINE_TOKENIZER_ID: TokenizerId = 'cjk-bigram-v1'

/** Engines registered for bmknow v0. */
export const REGISTERED_ENGINE_IDS = ['bmfts.minisearch', 'bmfts.frozen'] as const

/** Engine configuration whose fingerprint goes into the manifest descriptor. */
export const ENGINE_CONFIG: FtsConfig = {
  fields: [...ENGINE_FIELDS],
  storeFields: [...ENGINE_STORE_FIELDS],
  tokenizerId: ENGINE_TOKENIZER_ID
}

/** Fingerprint of {@link ENGINE_CONFIG}; it changes whenever the fields do. */
export const ENGINE_CONFIG_HASH = computeConfigHash(ENGINE_CONFIG)

const DESCRIPTOR_KEYS = [
  'format',
  'schemaVersion',
  'engine',
  'configHash',
  'fields',
  'storeFields',
  'tokenizerId',
  'createdAt'
]
const ENGINE_KEYS = ['id', 'version']

function expectRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw bmknowError('parse_error', `${field}: must be an object`)
  }
  return value as Record<string, unknown>
}

function expectKeys(record: Record<string, unknown>, allowed: readonly string[], field: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw bmknowError('parse_error', `${field}.${key}: unknown field`)
  }
}

function expectString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw bmknowError('parse_error', `${field}: must be a non-empty string`)
  }
  if (value.length > maxLength) throw bmknowError('parse_error', `${field}: is too long`)
  return value
}

function expectStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw bmknowError('parse_error', `${field}: must be an array of strings`)
  }
  return [...value] as string[]
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index])
}

/**
 * Validates an engine descriptor embedded in a bmknow manifest and checks it
 * against the bmknow engine configuration. A descriptor produced by a
 * different engine or field layout would make chunk ids point at the wrong
 * postings, so it is rejected instead of migrated in place.
 *
 * @param value - Candidate descriptor from a decoded payload.
 * @returns A copy in canonical key order.
 */
export function parseEngineDescriptor(value: unknown): IndexDescriptor {
  const record = expectRecord(value, 'descriptor')
  expectKeys(record, DESCRIPTOR_KEYS, 'descriptor')
  const engine = expectRecord(record.engine, 'descriptor.engine')
  expectKeys(engine, ENGINE_KEYS, 'descriptor.engine')
  const format = expectString(record.format, 'descriptor.format', 32)
  if (format !== ENGINE_FORMAT) {
    throw bmknowError('unsupported_format', 'descriptor.format: unexpected engine format')
  }
  if (record.schemaVersion !== ENGINE_SCHEMA_VERSION) {
    throw bmknowError('unsupported_format', 'descriptor.schemaVersion: unsupported engine schema')
  }
  const engineId = expectString(engine.id, 'descriptor.engine.id', 64)
  if (!(REGISTERED_ENGINE_IDS as readonly string[]).includes(engineId)) {
    throw bmknowError('unsupported_format', 'descriptor.engine.id: engine is not registered')
  }
  const engineVersion = expectString(engine.version, 'descriptor.engine.version', 64)
  const fields = expectStringArray(record.fields, 'descriptor.fields')
  if (!sameStrings(fields, ENGINE_FIELDS)) {
    throw bmknowError('config_mismatch', 'descriptor.fields: does not match the bmknow engine fields')
  }
  const storeFields = expectStringArray(record.storeFields, 'descriptor.storeFields')
  if (!sameStrings(storeFields, ENGINE_STORE_FIELDS)) {
    throw bmknowError('config_mismatch', 'descriptor.storeFields: does not match the bmknow engine fields')
  }
  const tokenizerId = expectString(record.tokenizerId, 'descriptor.tokenizerId', 64)
  if (tokenizerId !== ENGINE_TOKENIZER_ID) {
    throw bmknowError('config_mismatch', 'descriptor.tokenizerId: does not match the bmknow tokenizer')
  }
  const configHash = expectString(record.configHash, 'descriptor.configHash', 64)
  if (configHash !== ENGINE_CONFIG_HASH) {
    throw bmknowError('config_mismatch', 'descriptor.configHash: does not match the bmknow engine config')
  }
  const createdAt = record.createdAt
  if (typeof createdAt !== 'number' || !Number.isInteger(createdAt) || createdAt < 0) {
    throw bmknowError('parse_error', 'descriptor.createdAt: must be a non-negative integer')
  }
  return {
    format: ENGINE_FORMAT,
    schemaVersion: ENGINE_SCHEMA_VERSION,
    engine: {id: engineId, version: engineVersion},
    configHash,
    fields,
    storeFields,
    tokenizerId: tokenizerId as TokenizerId,
    createdAt
  }
}
