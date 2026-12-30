import http from 'node:http'
import https from 'node:https'
import {readFile} from 'node:fs/promises'
import {TESTBED_CONTRACT} from './contract.js'
import type {ReadyRecord} from './contract.js'
import {TestbedError} from './errors.js'
import {parseLoopbackEndpoint} from './ws.js'

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Validates a parsed ready record and normalizes its known fields. */
export function validateReadyRecord(value: unknown): ReadyRecord {
  if (!isObject(value)) {
    throw new TestbedError('invalid_ready_file', 'testbed ready record must be a JSON object')
  }
  if (typeof value.contract !== 'string') {
    throw new TestbedError('invalid_ready_file', 'testbed ready record is missing contract')
  }
  if (value.contract !== TESTBED_CONTRACT) {
    throw new TestbedError('contract_mismatch', 'testbed ready record uses an unsupported contract')
  }
  if (typeof value.instanceId !== 'string' || value.instanceId.length === 0) {
    throw new TestbedError('invalid_ready_file', 'testbed ready record is missing instanceId')
  }
  if (typeof value.pid !== 'number' || !Number.isInteger(value.pid) || value.pid <= 0) {
    throw new TestbedError('invalid_ready_file', 'testbed ready record has an invalid pid')
  }
  if (typeof value.ws !== 'string') {
    throw new TestbedError('invalid_ready_file', 'testbed ready record is missing ws')
  }
  try {
    parseLoopbackEndpoint(value.ws)
  } catch {
    throw new TestbedError('invalid_ready_file', 'testbed ready record ws must be a loopback WebSocket URL')
  }
  if (typeof value.tokenFile !== 'string' || value.tokenFile.length === 0) {
    throw new TestbedError('invalid_ready_file', 'testbed ready record is missing tokenFile')
  }
  if (typeof value.hostVersion !== 'string' || value.hostVersion.length === 0) {
    throw new TestbedError('invalid_ready_file', 'testbed ready record is missing hostVersion')
  }
  validateReadyEnvironment(value.environment)
  validateReadyOptionalFields(value)
  return value as unknown as ReadyRecord
}

function validateReadyOptionalFields(value: Record<string, unknown>): void {
  if (value.platform !== undefined && (typeof value.platform !== 'string' || value.platform.length === 0)) {
    throw new TestbedError('invalid_ready_file', 'testbed ready record platform is invalid')
  }
  if (value.launchId !== undefined && (typeof value.launchId !== 'string' || value.launchId.length === 0)) {
    throw new TestbedError('invalid_ready_file', 'testbed ready record launchId is invalid')
  }
  if (value.frontend !== undefined) validateReadyFrontend(value.frontend)
  if (value.url !== undefined && typeof value.url !== 'string') {
    throw new TestbedError('invalid_ready_file', 'testbed ready record url is invalid')
  }
  if (value.port !== undefined && (typeof value.port !== 'number' || !Number.isInteger(value.port))) {
    throw new TestbedError('invalid_ready_file', 'testbed ready record port is invalid')
  }
}

function validateReadyFrontend(frontend: unknown): void {
  if (!isObject(frontend) || typeof frontend.kind !== 'string') {
    throw new TestbedError('invalid_ready_file', 'testbed ready record frontend is invalid')
  }
  if (!Array.isArray(frontend.capabilities) || !frontend.capabilities.every(item => typeof item === 'string')) {
    throw new TestbedError('invalid_ready_file', 'testbed ready record frontend capabilities are invalid')
  }
  if (frontend.url !== undefined && typeof frontend.url !== 'string') {
    throw new TestbedError('invalid_ready_file', 'testbed ready record frontend url is invalid')
  }
  if (frontend.transport !== undefined && frontend.transport !== 'direct' && frontend.transport !== 'adb-webview') {
    throw new TestbedError('invalid_ready_file', 'testbed ready record frontend transport is invalid')
  }
}

function validateReadyEnvironment(environment: unknown): void {
  if (!isObject(environment) || typeof environment.offline !== 'boolean') {
    throw new TestbedError('invalid_ready_file', 'testbed ready record is missing environment.offline')
  }
  if (environment.cacheDir !== undefined && typeof environment.cacheDir !== 'string') {
    throw new TestbedError('invalid_ready_file', 'testbed ready record environment.cacheDir is invalid')
  }
  if (
    environment.cacheMaxBytes !== undefined &&
    (typeof environment.cacheMaxBytes !== 'number' || !Number.isFinite(environment.cacheMaxBytes))
  ) {
    throw new TestbedError('invalid_ready_file', 'testbed ready record environment.cacheMaxBytes is invalid')
  }
}

/** Parses ready-record JSON text and validates it. */
export function parseReadyRecord(text: string): ReadyRecord {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new TestbedError('invalid_ready_file', 'testbed ready record is not valid JSON')
  }
  return validateReadyRecord(parsed)
}

/** Reads and validates a ready record from disk. */
export async function readReadyFile(path: string): Promise<ReadyRecord> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    throw new TestbedError(
      'ready_file_not_found',
      'testbed ready file could not be read; ensure the testbed is running or pass env.testbed to spawn one'
    )
  }
  return parseReadyRecord(text)
}

/** Reads the one-time control token file; whitespace around the token is ignored. */
export async function readTokenFile(path: string): Promise<string> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    throw new TestbedError('auth_token_unavailable', 'testbed control token file could not be read')
  }
  const token = text.trim()
  if (token.length === 0) {
    throw new TestbedError('auth_token_unavailable', 'testbed control token file is empty')
  }
  return token
}

/** Returns whether a process id currently exists locally. */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Probes the unauthenticated `/health` endpoint derived from a loopback ws URL. */
export function probeHealth(wsUrl: string, timeoutMs: number): Promise<boolean> {
  let endpoint: ReturnType<typeof parseLoopbackEndpoint>
  try {
    endpoint = parseLoopbackEndpoint(wsUrl)
  } catch {
    return Promise.resolve(false)
  }
  const secure = endpoint.protocol === 'wss:'
  const transport = secure ? https : http
  return new Promise<boolean>(resolve => {
    let finished = false
    const finish = (value: boolean): void => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      resolve(value)
    }
    const request = transport.request({
      hostname: endpoint.hostname,
      port: endpoint.port,
      path: '/health',
      method: 'GET',
      headers: {Connection: 'close'}
    })
    const timer = setTimeout(() => {
      request.destroy()
      finish(false)
    }, timeoutMs)
    request.on('response', response => {
      const chunks: Buffer[] = []
      let received = 0
      response.on('data', (chunk: Buffer) => {
        if (received >= 8192) return
        const slice = chunk.subarray(0, 8192 - received)
        chunks.push(slice)
        received += slice.length
      })
      response.on('end', () => {
        if (response.statusCode !== 200) {
          finish(false)
          return
        }
        try {
          const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          const ok = isObject(parsed) && parsed.ok === true && parsed.contract === TESTBED_CONTRACT
          finish(ok)
        } catch {
          finish(false)
        }
      })
      response.on('error', () => finish(false))
    })
    request.on('error', () => finish(false))
    request.end()
  })
}

/** Probes liveness and reachability for a validated ready record. */
export async function isLiveReadyRecord(record: ReadyRecord, timeoutMs = 1000): Promise<boolean> {
  if (!isProcessAlive(record.pid)) return false
  return probeHealth(record.ws, timeoutMs)
}
