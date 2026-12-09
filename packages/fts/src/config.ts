import type {FtsError} from './errors.js'
import type {TokenizerId} from './types.js'

/** Document id field used when {@link FtsConfig.idField} is omitted. */
const DEFAULT_ID_FIELD = 'id'

/** Term normalization id used when {@link FtsConfig.processTermId} is omitted. */
const DEFAULT_PROCESS_TERM_ID = 'lowercase-v1'

const configKeys = ['idField', 'fields', 'storeFields', 'tokenizerId', 'processTermId'] as const

/**
 * Configuration inputs that affect the structure of a search index. The
 * fingerprint from {@link computeConfigHash} covers exactly these values.
 *
 * Only declarative ids participate: tokenizer and `processTerm` functions are
 * not hashed, so a custom function must expose a stable
 * {@link Tokenizer.id} / `processTermId` instead.
 */
export interface FtsConfig {
  /**
   * Document id field name.
   * @default 'id'
   */
  readonly idField?: string
  /**
   * Searchable fields. Array order is part of the fingerprint because engines
   * may assign field weights by position; it is not sorted.
   */
  readonly fields: readonly string[]
  /**
   * Fields kept inside the engine for filtering and sorting. Array order is
   * part of the fingerprint.
   * @default []
   */
  readonly storeFields?: readonly string[]
  /** Stable tokenizer id, for example `cjk-bigram-v1`. */
  readonly tokenizerId: TokenizerId
  /**
   * Stable id of the term normalization step, for example `lowercase-v1`.
   * @default 'lowercase-v1'
   */
  readonly processTermId?: string
}

/**
 * {@link FtsConfig} with defaults applied, arrays frozen, and unknown keys
 * rejected. Use this form when passing the configuration to an engine that
 * needs the effective values.
 */
export interface NormalizedFtsConfig {
  /** Effective document id field name. */
  readonly idField: string
  /** Frozen searchable fields, in the declared order. */
  readonly fields: readonly string[]
  /** Frozen store fields, in the declared order. */
  readonly storeFields: readonly string[]
  /** Tokenizer id that was configured. */
  readonly tokenizerId: TokenizerId
  /** Effective term normalization id. */
  readonly processTermId: string
}

function invalidConfig(message: string): FtsError {
  return Object.assign(new Error(message), {code: 'invalid_config' as const})
}

function expectRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidConfig(`${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function expectString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw invalidConfig(`${label} must be a non-empty string`)
  }
  return value
}

function expectStringArray(value: unknown, label: string): readonly string[] {
  if (!Array.isArray(value)) throw invalidConfig(`${label} must be an array of strings`)
  const values = value.map((item, index) => expectString(item, `${label}[${index}]`))
  const seen = new Set<string>()
  for (const item of values) {
    if (seen.has(item)) throw invalidConfig(`${label} must not contain duplicates: ${item}`)
    seen.add(item)
  }
  return Object.freeze(values)
}

/**
 * Applies the contract defaults, validates the values, and freezes the result.
 * Dropped functions and runtime statistics are not part of the configuration,
 * so they never reach the fingerprint.
 *
 * @param config - Engine configuration to normalize.
 * @returns The effective configuration with defaults applied.
 * @throws FtsError with code `invalid_config` when the configuration is not an
 * object, a required value is missing, a value is not a non-empty string, a
 * field list contains duplicates, or an unknown key is present.
 */
export function normalizeFtsConfig(config: FtsConfig): NormalizedFtsConfig {
  const input = expectRecord(config, 'fts config')
  for (const key of Object.keys(input)) {
    if (!(configKeys as readonly string[]).includes(key)) {
      throw invalidConfig(`fts config has an unknown key: ${key}`)
    }
  }
  if (input.fields === undefined) throw invalidConfig('fts config.fields is required')
  if (input.tokenizerId === undefined) throw invalidConfig('fts config.tokenizerId is required')
  return Object.freeze({
    idField: input.idField === undefined ? DEFAULT_ID_FIELD : expectString(input.idField, 'fts config.idField'),
    fields: expectStringArray(input.fields, 'fts config.fields'),
    storeFields:
      input.storeFields === undefined
        ? Object.freeze([] as string[])
        : expectStringArray(input.storeFields, 'fts config.storeFields'),
    tokenizerId: expectString(input.tokenizerId, 'fts config.tokenizerId'),
    processTermId:
      input.processTermId === undefined
        ? DEFAULT_PROCESS_TERM_ID
        : expectString(input.processTermId, 'fts config.processTermId')
  })
}

function canonicalConfigJson(config: FtsConfig): string {
  const normalized = normalizeFtsConfig(config)
  // Fixed key order and no insignificant whitespace. Array order is preserved,
  // because fields and storeFields order carries meaning.
  return JSON.stringify({
    idField: normalized.idField,
    fields: normalized.fields,
    storeFields: normalized.storeFields,
    tokenizerId: normalized.tokenizerId,
    processTermId: normalized.processTermId
  })
}

function fnv1a32(text: string): string {
  let hash = 0x811c9dc5
  const mix = (byte: number): void => {
    hash = Math.imul((hash ^ byte) >>> 0, 0x01000193) >>> 0
  }
  // Encode UTF-8 by code point instead of relying on TextEncoder, so the
  // fingerprint is identical in Node, browsers, and embedded JS runtimes.
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x80) {
      mix(code)
    } else if (code < 0x800) {
      mix(0xc0 | (code >> 6))
      mix(0x80 | (code & 0x3f))
    } else if (code < 0x10000) {
      mix(0xe0 | (code >> 12))
      mix(0x80 | ((code >> 6) & 0x3f))
      mix(0x80 | (code & 0x3f))
    } else {
      mix(0xf0 | (code >> 18))
      mix(0x80 | ((code >> 12) & 0x3f))
      mix(0x80 | ((code >> 6) & 0x3f))
      mix(0x80 | (code & 0x3f))
    }
  }
  return hash.toString(16).padStart(8, '0')
}

/**
 * Computes the stable `configHash` recorded in {@link IndexDescriptor} and the
 * index envelope. The input is canonicalized first: defaults are applied,
 * object key order and whitespace do not matter, while the order of `fields`
 * and `storeFields` does. The result is `fnv1a32:<8 lowercase hex digits>`
 * over the UTF-8 bytes of that canonical form.
 *
 * The hash is a consistency check, not a security control: it is neither
 * signed nor collision resistant. Changing the canonical form or algorithm
 * requires a new hash prefix and an index format change.
 *
 * @param config - Engine configuration, normalized or not.
 * @returns The stable configuration fingerprint.
 * @throws FtsError with code `invalid_config` when the configuration is
 * invalid.
 * @see normalizeFtsConfig
 */
export function computeConfigHash(config: FtsConfig): string {
  return `fnv1a32:${fnv1a32(canonicalConfigJson(config))}`
}
