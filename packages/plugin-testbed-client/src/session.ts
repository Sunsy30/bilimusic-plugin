import type {HelloMessage} from './contract.js'
import {MAX_SHUTDOWN_CODE} from './contract.js'
import type {ControlConnection} from './connection.js'
import {TestbedError} from './errors.js'
import type {EvalConfig} from './types.js'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function collectResetIds(state: unknown): string[] {
  if (!isObject(state) || !Array.isArray(state.installed) || !Array.isArray(state.active)) {
    throw new TestbedError('protocol_error', 'testbed returned an invalid state summary')
  }
  const ids = new Set<string>()
  for (const entry of state.installed) {
    if (!isObject(entry) || typeof entry.id !== 'string' || entry.id.length === 0) {
      throw new TestbedError('protocol_error', 'testbed state contains an invalid installed entry')
    }
    ids.add(entry.id)
  }
  for (const id of state.active) {
    if (typeof id !== 'string' || id.length === 0) {
      throw new TestbedError('protocol_error', 'testbed state contains an invalid active entry')
    }
    ids.add(id)
  }
  return [...ids].sort((left, right) => left.localeCompare(right))
}

/**
 * Removes every installed or active plugin and clears their private data.
 * Package cache contents are left untouched.
 */
export async function resetTestbedState(connection: ControlConnection, timeoutMs: number): Promise<void> {
  const state = await connection.request<unknown>('state', {}, timeoutMs)
  const ids = collectResetIds(state)
  for (const id of ids) {
    try {
      const result = await connection.request<unknown>('uninstall', {id, retainPrivate: false}, timeoutMs)
      if (!isObject(result) || result.ok !== true) {
        throw new TestbedError('protocol_error', 'testbed returned an invalid uninstall result')
      }
    } catch (error) {
      if (error instanceof TestbedError && error.code === 'not_installed') continue
      throw error
    }
  }
}

/** Options passed from the owning testbed into a session. */
export interface SessionInit {
  connection: ControlConnection
  hello: HelloMessage
  evalConfig?: EvalConfig
  resetOnExit: boolean
  requestTimeoutMs: number
  onClosed?: () => void
}

/** An active testbed control session. */
export class Session {
  /** Session identifier reported by the testbed hello message. */
  readonly sessionId: string
  /** Read-only hello metadata reported by the testbed. */
  readonly hello: Readonly<HelloMessage>
  private readonly connection: ControlConnection
  private readonly resetOnExit: boolean
  private readonly requestTimeoutMs: number
  private readonly onClosed: (() => void) | undefined
  private readonly unsubscribeClose: () => void
  private closed = false
  private notified = false
  private skipExitReset = false
  private closePromise: Promise<void> | undefined

  constructor(init: SessionInit) {
    this.connection = init.connection
    this.hello = init.hello
    this.sessionId = init.hello.sessionId
    this.resetOnExit = init.resetOnExit
    this.requestTimeoutMs = init.requestTimeoutMs
    this.onClosed = init.onClosed
    this.unsubscribeClose = this.connection.onClose(() => {
      this.markClosed()
    })
  }

  /** Whether the session transport is closed. */
  get isClosed(): boolean {
    return this.closed
  }

  /** Closes the session, running the exit reset when configured. */
  close(): Promise<void> {
    this.closePromise ??= this.performClose()
    return this.closePromise
  }

  /** Releases the session when leaving an `await using` scope. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close()
  }

  /** Requests testbed shutdown and closes the session transport. */
  async shutdown(code?: number): Promise<void> {
    if (this.closed) throw new TestbedError('session_closed', 'testbed session is already closed')
    if (code !== undefined && (!Number.isInteger(code) || code < 0 || code > MAX_SHUTDOWN_CODE)) {
      throw new TestbedError('invalid_argument', 'shutdown code must be an integer between 0 and 125')
    }
    if (this.closePromise !== undefined) {
      throw new TestbedError('session_closed', 'testbed session is closing')
    }
    this.skipExitReset = true
    let failure: unknown
    try {
      const result = await this.connection.request<unknown>(
        'shutdown',
        code === undefined ? {} : {code},
        this.requestTimeoutMs
      )
      if (!isObject(result) || result.ok !== true) {
        throw new TestbedError('protocol_error', 'testbed returned an invalid shutdown result')
      }
    } catch (error) {
      failure = error
    }
    try {
      await this.connection.close()
    } catch {
      // The transport may already be closed after shutdown.
    }
    this.markClosed()
    if (failure !== undefined) {
      throw failure instanceof Error ? failure : new TestbedError('internal_error', 'shutdown failed')
    }
  }

  /** Sends a control request on this session. */
  protected request<T>(method: string, params?: unknown): Promise<T> {
    if (this.closed) {
      return Promise.reject(new TestbedError('session_closed', 'testbed session is closed'))
    }
    return this.connection.request<T>(method, params ?? {}, this.requestTimeoutMs)
  }

  private async performClose(): Promise<void> {
    if (this.closed) {
      this.markClosed()
      return
    }
    let resetError: TestbedError | undefined
    if (this.resetOnExit && !this.skipExitReset && this.connection.open) {
      try {
        await resetTestbedState(this.connection, this.requestTimeoutMs)
      } catch (error) {
        if (error instanceof TestbedError && error.code === 'connection_closed') {
          // The peer closed before the reset could complete.
        } else if (error instanceof TestbedError) {
          resetError = error
        } else {
          resetError = new TestbedError('internal_error', 'testbed reset failed unexpectedly')
        }
      }
    }
    try {
      await this.connection.close()
    } catch {
      // Closing is best effort once the transport is gone.
    }
    this.markClosed()
    if (resetError !== undefined) throw resetError
  }

  private markClosed(): void {
    this.closed = true
    this.unsubscribeClose()
    if (!this.notified) {
      this.notified = true
      this.onClosed?.()
    }
  }
}
