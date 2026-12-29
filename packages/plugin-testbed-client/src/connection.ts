import {FRAME_LIMIT, PROTOCOL_VERSION, TESTBED_CONTRACT} from './contract.js'
import type {HelloMessage, WireErrorPayload} from './contract.js'
import {TestbedError} from './errors.js'
import {hasAndroidEndpoint} from './environment.js'
import type {E2eEnvironment} from './environment.js'
import {connectWebSocket, type SocketMessage, type TestbedSocket} from './ws.js'

interface PendingRequest {
  method: string
  resolve: (value: unknown) => void
  reject: (error: TestbedError) => void
  timer: ReturnType<typeof setTimeout>
}

/** ResolvePackage success header sent before the binary package frame. */
export interface ResolveHeader {
  id: string
  version: string
  sha256: string
  size: number
}

/** Reply produced by the local package resolver for a server-initiated request. */
export type ResolveReply = {found: true; header: ResolveHeader; binary: Uint8Array} | {found: false}

export type ResolvePackageHandler = (params: unknown) => Promise<ResolveReply>

export interface ControlOptions {
  timeoutMs: number
  resolveTimeoutMs?: number
  resolvePackage?: ResolvePackageHandler
}

const DEFAULT_RESOLVE_TIMEOUT_MS = 30_000
const MAX_ERROR_MESSAGE_LENGTH = 1024
const SHA256_PATTERN = /^[0-9a-f]{64}$/u

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new TestbedError('protocol_error', 'testbed sent invalid JSON')
  }
}

function readErrorPayload(value: unknown): WireErrorPayload {
  if (!isObject(value) || typeof value.code !== 'string' || typeof value.message !== 'string') {
    throw new TestbedError('protocol_error', 'testbed sent a malformed error envelope')
  }
  return {
    code: value.code,
    message: value.message,
    ...(value.details === undefined ? {} : {details: value.details})
  }
}

function validateHelloFrontend(frontend: unknown): void {
  if (!isObject(frontend) || typeof frontend.kind !== 'string') {
    throw new TestbedError('protocol_error', 'testbed hello is missing frontend')
  }
  if (!Array.isArray(frontend.capabilities) || !frontend.capabilities.every(item => typeof item === 'string')) {
    throw new TestbedError('protocol_error', 'testbed hello frontend capabilities are invalid')
  }
  if (frontend.url !== undefined && typeof frontend.url !== 'string') {
    throw new TestbedError('protocol_error', 'testbed hello frontend url is invalid')
  }
  if (frontend.transport !== undefined && frontend.transport !== 'direct' && frontend.transport !== 'adb-webview') {
    throw new TestbedError('protocol_error', 'testbed hello frontend transport is invalid')
  }
}

function parseHello(value: unknown): HelloMessage {
  if (!isObject(value) || value.type !== 'hello') {
    throw new TestbedError('protocol_error', 'testbed did not send a hello message')
  }
  if (typeof value.contract !== 'string') {
    throw new TestbedError('protocol_error', 'testbed hello is missing contract')
  }
  if (value.contract !== TESTBED_CONTRACT) {
    throw new TestbedError('contract_mismatch', 'testbed uses an unsupported contract')
  }
  if (typeof value.hostVersion !== 'string' || value.hostVersion.length === 0) {
    throw new TestbedError('protocol_error', 'testbed hello is missing hostVersion')
  }
  if (value.platform !== undefined && (typeof value.platform !== 'string' || value.platform.length === 0)) {
    throw new TestbedError('protocol_error', 'testbed hello platform is invalid')
  }
  if (typeof value.sessionId !== 'string' || value.sessionId.length === 0) {
    throw new TestbedError('protocol_error', 'testbed hello is missing sessionId')
  }
  if (!isObject(value.capabilities)) {
    throw new TestbedError('protocol_error', 'testbed hello is missing capabilities')
  }
  validateHelloFrontend(value.frontend)
  if (!isObject(value.environment) || typeof value.environment.offline !== 'boolean') {
    throw new TestbedError('protocol_error', 'testbed hello is missing environment')
  }
  const environment = value.environment
  if (environment.cacheDir !== undefined && typeof environment.cacheDir !== 'string') {
    throw new TestbedError('protocol_error', 'testbed hello environment.cacheDir is invalid')
  }
  if (environment.cacheMaxBytes !== undefined && typeof environment.cacheMaxBytes !== 'number') {
    throw new TestbedError('protocol_error', 'testbed hello environment.cacheMaxBytes is invalid')
  }
  return value as unknown as HelloMessage
}

/** Compares requested environment assertions with the hello report. */
export function validateHelloEnvironment(hello: HelloMessage, env: E2eEnvironment): void {
  const checks: {field: string; expected: unknown; actual: unknown}[] = []
  if (hasAndroidEndpoint(env)) {
    checks.push({field: 'platform', expected: 'android', actual: hello.platform ?? null})
    checks.push({field: 'offline', expected: true, actual: hello.environment.offline})
  }
  if (env.hostVersion !== undefined) {
    checks.push({field: 'hostVersion', expected: env.hostVersion, actual: hello.hostVersion})
  }
  if (env.offline !== undefined) {
    checks.push({field: 'offline', expected: env.offline, actual: hello.environment.offline})
  }
  if (env.cacheDir !== undefined) {
    checks.push({field: 'cacheDir', expected: env.cacheDir, actual: hello.environment.cacheDir})
  }
  if (env.cacheMaxBytes !== undefined) {
    checks.push({
      field: 'cacheMaxBytes',
      expected: env.cacheMaxBytes,
      actual: hello.environment.cacheMaxBytes
    })
  }
  for (const check of checks) {
    if (check.expected !== check.actual) {
      throw new TestbedError('environment_mismatch', `testbed environment mismatch: ${check.field}`, {
        details: check
      })
    }
  }
}

interface ResolveExchange {
  cancelled: boolean
  timer: ReturnType<typeof setTimeout> | undefined
}

function truncateResolveMessage(message: string): string {
  if (message.length <= MAX_ERROR_MESSAGE_LENGTH) return message
  return `${message.slice(0, MAX_ERROR_MESSAGE_LENGTH)}…`
}

function resolveErrorCode(error: unknown): {code: string; message: string} {
  if (error instanceof TestbedError && error.code.length > 0) {
    return {code: error.code, message: truncateResolveMessage(error.message)}
  }
  return {code: 'invalid_package', message: 'local package resolution failed'}
}

function validResolveReply(reply: ResolveReply): boolean {
  if (!reply.found) return true
  const {header, binary} = reply
  return (
    typeof header.id === 'string' &&
    header.id.length > 0 &&
    typeof header.version === 'string' &&
    header.version.length > 0 &&
    SHA256_PATTERN.test(header.sha256) &&
    Number.isInteger(header.size) &&
    header.size >= 1 &&
    header.size <= FRAME_LIMIT &&
    binary.length === header.size
  )
}

/** Control-plane WebSocket connection with request/response routing. */
export class ControlConnection {
  private readonly pending = new Map<string, PendingRequest>()
  private readonly closeListeners = new Set<() => void>()
  private nextId = 0
  private helloValue: HelloMessage | undefined
  private closed = false
  private closing = false
  private helloResolve: ((hello: HelloMessage) => void) | undefined
  private helloReject: ((error: TestbedError) => void) | undefined
  private helloPromise: Promise<HelloMessage>
  private closePromise: Promise<void>
  private resolveExchange: ResolveExchange | undefined

  constructor(
    private readonly socket: TestbedSocket,
    private readonly options: ControlOptions
  ) {
    this.helloPromise = new Promise<HelloMessage>((resolve, reject) => {
      this.helloResolve = resolve
      this.helloReject = reject
    })
    this.closePromise = new Promise<void>(resolve => {
      socket.onClose(info => {
        this.handleClose(info.error, info.code, info.reason)
        resolve()
      })
    })
    socket.onMessage(message => {
      this.handleMessage(message)
    })
  }

  /** Sends a control request and waits for its matching response envelope. */
  request<T>(method: string, params: unknown, timeoutMs = this.options.timeoutMs): Promise<T> {
    if (this.closed || this.closing) {
      return Promise.reject(new TestbedError('connection_closed', 'testbed session is closed'))
    }
    const id = `client-${String(++this.nextId)}`
    const envelope = {
      v: PROTOCOL_VERSION,
      id,
      method,
      ...(params === undefined ? {} : {params})
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(
          new TestbedError('request_timeout', 'testbed request timed out', {
            details: {method}
          })
        )
      }, timeoutMs)
      timer.unref?.()
      this.pending.set(id, {
        method,
        resolve: value => resolve(value as T),
        reject,
        timer
      })
      try {
        this.socket.sendText(JSON.stringify(envelope))
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(
          error instanceof TestbedError
            ? error
            : new TestbedError('connection_closed', 'unable to send testbed request')
        )
      }
    })
  }

  /** Notifies when the connection closes unexpectedly or otherwise. */
  onClose(listener: () => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  get open(): boolean {
    return !this.closed && !this.closing
  }

  /** Waits for and validates the hello message. */
  async waitForHello(timeoutMs = this.options.timeoutMs): Promise<HelloMessage> {
    if (this.helloValue !== undefined) return this.helloValue
    if (this.closed) {
      throw new TestbedError('connection_closed', 'testbed closed the session before hello')
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        this.helloPromise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new TestbedError('request_timeout', 'timed out waiting for testbed hello'))
          }, timeoutMs)
          timer.unref?.()
        })
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  /** Closes the WebSocket and waits for the transport to finish. */
  async close(): Promise<void> {
    if (!this.closed) {
      this.closing = true
      this.failPending(new TestbedError('connection_closed', 'testbed session closed'))
      await Promise.race([
        this.socket.close(1000, 'client closing'),
        new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 1500)
          timer.unref?.()
        })
      ])
    }
    await this.closePromise
  }

  /** Immediately destroys the transport. */
  terminate(): void {
    this.closing = true
    this.socket.terminate()
    this.handleClose()
  }

  private handleMessage(message: SocketMessage): void {
    if (message.type === 'binary') {
      this.protocolFailure(new TestbedError('protocol_error', 'unexpected binary frame from testbed'))
      return
    }
    let parsed: unknown
    try {
      parsed = parseJson(message.data)
    } catch (error) {
      this.protocolFailure(
        error instanceof TestbedError ? error : new TestbedError('protocol_error', 'invalid testbed message')
      )
      return
    }
    if (this.helloValue === undefined) {
      this.handlePreHello(parsed)
      return
    }
    this.handleEnvelope(parsed)
  }

  private handlePreHello(parsed: unknown): void {
    if (isObject(parsed) && 'error' in parsed && parsed.error !== undefined) {
      try {
        const payload = readErrorPayload(parsed.error)
        this.rejectHandshake(new TestbedError(payload.code, payload.message, {details: payload.details}))
      } catch (error) {
        this.protocolFailure(
          error instanceof TestbedError ? error : new TestbedError('protocol_error', 'invalid testbed message')
        )
      }
      return
    }
    try {
      const hello = parseHello(parsed)
      this.helloValue = hello
      this.helloResolve?.(hello)
      this.helloResolve = undefined
      this.helloReject = undefined
    } catch (error) {
      this.protocolFailure(
        error instanceof TestbedError ? error : new TestbedError('protocol_error', 'invalid testbed message')
      )
    }
  }

  private handleEnvelope(parsed: unknown): void {
    if (!isObject(parsed)) {
      this.protocolFailure(new TestbedError('protocol_error', 'testbed sent a non-object envelope'))
      return
    }
    if (parsed.v !== PROTOCOL_VERSION) {
      this.protocolFailure(
        new TestbedError('contract_mismatch', 'testbed response has an unsupported protocol version')
      )
      return
    }
    if (typeof parsed.method === 'string') {
      void this.handleServerRequest(parsed)
      return
    }
    if (parsed.error !== undefined && parsed.error !== null) {
      this.handleErrorResponse(parsed)
      return
    }
    this.handleResultResponse(parsed)
  }

  private handleErrorResponse(parsed: Record<string, unknown>): void {
    let payload: WireErrorPayload
    try {
      payload = readErrorPayload(parsed.error)
    } catch (error) {
      this.protocolFailure(
        error instanceof TestbedError ? error : new TestbedError('protocol_error', 'invalid testbed message')
      )
      return
    }
    const id = parsed.id
    if (typeof id !== 'string' && id !== null && id !== undefined) {
      this.protocolFailure(new TestbedError('protocol_error', 'testbed error envelope has an invalid id'))
      return
    }
    if (typeof id !== 'string') return
    const pending = this.takePending(id)
    if (pending === undefined) return
    pending.reject(new TestbedError(payload.code, payload.message, {details: payload.details}))
  }

  private handleResultResponse(parsed: Record<string, unknown>): void {
    if (!Object.prototype.hasOwnProperty.call(parsed, 'result')) {
      this.protocolFailure(new TestbedError('protocol_error', 'testbed response has no result or error'))
      return
    }
    const id = parsed.id
    if (typeof id !== 'string') {
      this.protocolFailure(new TestbedError('protocol_error', 'testbed result envelope has an invalid id'))
      return
    }
    const pending = this.takePending(id)
    if (pending === undefined) return
    pending.resolve(parsed.result)
  }

  private takePending(id: string): PendingRequest | undefined {
    const pending = this.pending.get(id)
    if (pending === undefined) return undefined
    this.pending.delete(id)
    clearTimeout(pending.timer)
    return pending
  }

  private async handleServerRequest(parsed: Record<string, unknown>): Promise<void> {
    const id = parsed.id
    const method = parsed.method
    if (typeof id !== 'string' || id.length === 0 || typeof method !== 'string') {
      this.protocolFailure(new TestbedError('protocol_error', 'testbed request envelope is malformed'))
      return
    }
    if (method !== 'resolvePackage') {
      this.sendResolveError(id, 'unsupported_capability', 'unsupported server request method')
      return
    }
    if (this.resolveExchange !== undefined) {
      this.sendResolveError(id, 'invalid_request', 'another resolvePackage request is already active')
      return
    }
    const handler = this.options.resolvePackage
    if (handler === undefined) {
      this.sendResolveError(id, 'unsupported_capability', 'resolvePackage is not configured')
      return
    }
    const exchange: ResolveExchange = {cancelled: false, timer: undefined}
    this.resolveExchange = exchange
    const timeoutMs = this.options.resolveTimeoutMs ?? DEFAULT_RESOLVE_TIMEOUT_MS
    const timeout = new Promise<never>((_resolve, reject) => {
      exchange.timer = setTimeout(() => {
        reject(new TestbedError('resolve_timeout', 'resolvePackage timed out'))
      }, timeoutMs)
      exchange.timer.unref?.()
    })
    try {
      const reply = await Promise.race([handler(parsed.params), timeout])
      if (exchange.cancelled || !this.open) return
      if (!validResolveReply(reply)) {
        this.sendResolveError(id, 'local_package_invalid', 'local package reply is invalid')
        return
      }
      if (!reply.found) {
        this.sendText({v: PROTOCOL_VERSION, id, result: {not_found: true}})
        return
      }
      const header: ResolveHeader = {
        id: reply.header.id,
        version: reply.header.version,
        sha256: reply.header.sha256,
        size: reply.header.size
      }
      this.sendText({v: PROTOCOL_VERSION, id, result: header})
      this.socket.sendBinary(reply.binary)
    } catch (error) {
      if (!exchange.cancelled && this.open) {
        const mapped = resolveErrorCode(error)
        this.sendResolveError(id, mapped.code, mapped.message)
      }
    } finally {
      if (exchange.timer !== undefined) clearTimeout(exchange.timer)
      if (this.resolveExchange === exchange) this.resolveExchange = undefined
    }
  }

  private sendText(envelope: Record<string, unknown>): void {
    if (!this.open) return
    try {
      this.socket.sendText(JSON.stringify(envelope))
    } catch {
      // Transport closure will surface through the close handler.
    }
  }

  private sendResolveError(id: string, code: string, message: string): void {
    if (!this.open) return
    this.sendText({
      v: PROTOCOL_VERSION,
      id,
      error: {code, message: truncateResolveMessage(message)}
    })
  }

  private protocolFailure(error: TestbedError): void {
    if (this.closed) return
    this.failHandshake(error)
    this.failPending(error)
    this.closing = true
    this.socket.terminate()
    this.handleClose(error)
  }

  private failHandshake(error: TestbedError): void {
    if (this.helloValue !== undefined) return
    this.helloReject?.(error)
    this.helloResolve = undefined
    this.helloReject = undefined
  }

  private rejectHandshake(error: TestbedError): void {
    this.failHandshake(error)
    this.closing = true
    this.socket.terminate()
    this.handleClose(error)
  }

  private failPending(error: TestbedError): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
      this.pending.delete(id)
    }
  }

  private handleClose(error?: TestbedError, code?: number, reason?: string): void {
    if (this.closed) return
    this.closed = true
    this.closing = true
    if (this.resolveExchange !== undefined) {
      this.resolveExchange.cancelled = true
      if (this.resolveExchange.timer !== undefined) clearTimeout(this.resolveExchange.timer)
      this.resolveExchange = undefined
    }
    const closeError =
      error ??
      new TestbedError('connection_closed', 'testbed closed the control session', {
        ...(code === undefined && reason === undefined ? {} : {details: {code, reason}})
      })
    this.failHandshake(closeError)
    this.failPending(closeError)
    for (const listener of this.closeListeners) listener()
  }
}

/** Opens the WebSocket and completes the hello exchange. */
export async function openControlConnection(options: {
  ws: string
  token?: string
  timeoutMs: number
  resolveTimeoutMs?: number
  resolvePackage?: ResolvePackageHandler
}): Promise<ControlConnection> {
  const socket = await connectWebSocket({
    url: options.ws,
    ...(options.token === undefined ? {} : {token: options.token}),
    timeoutMs: options.timeoutMs,
    maxMessageSize: FRAME_LIMIT
  })
  const connection = new ControlConnection(socket, {
    timeoutMs: options.timeoutMs,
    ...(options.resolveTimeoutMs === undefined ? {} : {resolveTimeoutMs: options.resolveTimeoutMs}),
    ...(options.resolvePackage === undefined ? {} : {resolvePackage: options.resolvePackage})
  })
  const helloPromise = connection.waitForHello(options.timeoutMs)
  socket.start()
  await helloPromise
  return connection
}
