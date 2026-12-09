/**
 * Stable error code. Callers branch on `error.code` and must not parse the
 * message; adding a code is a contract change that requires a version bump.
 */
export type FtsErrorCode =
  | 'invalid_config'
  | 'config_mismatch'
  | 'unsupported_format'
  | 'invalid_document'
  | 'duplicate_id'
  | 'index_too_large'
  | 'storage_quota'
  | 'parse_error'
  | 'timeout'
  | 'memory_limit'
  | 'source_too_large'

/** Error thrown by FTS engines and orchestration code. */
export interface FtsError extends Error {
  /** Registered code describing the failure. */
  readonly code: FtsErrorCode
  /** Optional structured context for diagnostics. */
  readonly details?: Record<string, unknown>
}

/**
 * Every registered error code, in contract order. Iterating this array is the
 * supported way to enumerate codes; the order is stable.
 */
export const FTS_ERROR_CODES = Object.freeze([
  'invalid_config',
  'config_mismatch',
  'unsupported_format',
  'invalid_document',
  'duplicate_id',
  'index_too_large',
  'storage_quota',
  'parse_error',
  'timeout',
  'memory_limit',
  'source_too_large'
] as const satisfies readonly FtsErrorCode[])
