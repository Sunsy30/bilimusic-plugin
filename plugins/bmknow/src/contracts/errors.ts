import type {FtsError, FtsErrorCode} from '@sunsy30-repo/bmfts'

/**
 * Creates an error carrying one registered FTS code. Messages never include
 * knowledge content, paths or urls, so they are safe to surface and log.
 *
 * @param code - Registered contract error code.
 * @param message - Structural, content-free description.
 * @param details - Optional machine-readable context.
 * @returns The typed error.
 */
export function bmknowError(code: FtsErrorCode, message: string, details?: Record<string, unknown>): FtsError {
  const error = new Error(message) as Error & {code: FtsErrorCode; details?: Record<string, unknown>}
  error.code = code
  if (details !== undefined) error.details = details
  return error
}
