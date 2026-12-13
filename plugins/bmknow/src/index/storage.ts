import {bmknowError} from '../contracts/errors.ts'

/** Reads the SDK error code without depending on the SDK error class. */
export function sdkCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  const code = (error as {code: unknown}).code
  return typeof code === 'string' ? code : undefined
}

/**
 * Maps host storage failures to registered FTS codes: a create-only conflict
 * means the object or generation already exists, and quota or object-count
 * limits mean storage is full.
 */
export function storageError(error: unknown, field: string): never {
  const code = sdkCodeOf(error)
  if (code === 'blob_revision_conflict') {
    throw bmknowError('duplicate_id', `${field}: object already exists`, {reason: 'object_exists'})
  }
  if (code === 'storage_full' || code === 'storage_too_large' || code === 'storage_insufficient_space') {
    throw bmknowError('storage_quota', `${field}: storage quota or size limit reached`, {reason: code})
  }
  throw error
}
