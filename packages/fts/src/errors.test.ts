import {describe, expect, it} from 'vitest'
import {FTS_ERROR_CODES, type FtsErrorCode} from './errors.js'

// Reverse enumeration: a new union member without a key fails to compile.
const registered: Record<FtsErrorCode, true> = {
  invalid_config: true,
  config_mismatch: true,
  unsupported_format: true,
  invalid_document: true,
  duplicate_id: true,
  index_too_large: true,
  storage_quota: true,
  parse_error: true,
  timeout: true,
  memory_limit: true,
  source_too_large: true
}

describe('FTS error codes', () => {
  it('lists the registered codes in contract order', () => {
    expect([...FTS_ERROR_CODES]).toEqual([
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
    ])
  })

  it('has no duplicates', () => {
    expect(new Set(FTS_ERROR_CODES).size).toBe(FTS_ERROR_CODES.length)
  })

  it('keeps the runtime list and the union in sync', () => {
    expect(Object.keys(registered).sort((left, right) => left.localeCompare(right))).toEqual(
      [...FTS_ERROR_CODES].sort((left, right) => left.localeCompare(right))
    )
  })
})
