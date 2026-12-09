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

export interface FtsError extends Error {
  readonly code: FtsErrorCode
  readonly details?: Record<string, unknown>
}

/** Every registered code, in contract order. */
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
