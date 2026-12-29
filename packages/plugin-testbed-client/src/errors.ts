/**
 * Error raised by the plugin testbed client.
 *
 * Remote contract errors keep the server-provided `code` and `message`. Local
 * validation and transport failures use documented client-side codes so
 * callers can branch on `error.code` without parsing messages.
 */
export class TestbedError extends Error {
  /** Stable error code, either from the testbed error envelope or a local client rule. */
  readonly code: string
  /** Optional structured details from a remote envelope or the client. */
  readonly details?: unknown

  constructor(code: string, message: string, options: {details?: unknown; cause?: unknown} = {}) {
    super(message, options.cause === undefined ? undefined : {cause: options.cause})
    this.name = 'TestbedError'
    this.code = code
    if (options.details !== undefined) this.details = options.details
  }
}

/** Returns whether an unknown value is a {@link TestbedError}. */
export function isTestbedError(value: unknown): value is TestbedError {
  return value instanceof TestbedError
}
