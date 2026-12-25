import type {FtsError, FtsErrorCode} from '@sunsy30-repo/bmfts'

/**
 * Creates a contract error with a stable code and optional details.
 *
 * @param code - Registered FTS error code.
 * @param message - Diagnostic message; callers branch on `code`, not text.
 * @param details - Optional structured context.
 * @returns An Error carrying the FTS fields.
 */
export function ftsError(code: FtsErrorCode, message: string, details?: Record<string, unknown>): FtsError {
  const error = new Error(message) as FtsError
  Object.assign(error, details === undefined ? {code} : {code, details})
  return error
}
