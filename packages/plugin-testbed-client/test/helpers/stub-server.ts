import {createHash, randomBytes} from 'node:crypto'
import {rmSync, writeFileSync} from 'node:fs'
import http from 'node:http'
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {Socket} from 'node:net'
import {TextDecoder} from 'node:util'
import {
  FRAME_LIMIT,
  PROTOCOL_VERSION,
  TESTBED_CONTRACT,
  type HelloMessage,
  type ReadyRecord,
  type TestbedCapabilities,
  type TestbedEnvironment,
  type TestbedFrontend
} from '../../src/contract.js'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const utf8 = new TextDecoder('utf-8', {fatal: true})

export type StubErrorShape = {code: string; message: string; details?: unknown}

export interface StubReply {
  result?: unknown
  error?: StubErrorShape
}

export type StubHandler = (
  params: unknown,
  connection: StubConnection,
  request: {id: unknown; raw: Record<string, unknown>}
) => StubReply | Promise<StubReply>

export interface StubOptions {
  hostVersion?: string
  platform?: string
  hostApiVersion?: number
  contract?: string
  sessionId?: string
  instanceId?: string
  pid?: number
  identifier?: string
  dataDir?: string
  capabilities?: Partial<TestbedCapabilities>
  frontend?: Partial<TestbedFrontend>
  environment?: Partial<TestbedEnvironment>
  token?: string
  tokenFile?: string
  maxFailedAuth?: number
  handlers?: Record<string, StubHandler>
  helloDelayMs?: number
  omitHello?: boolean
  beforeHelloError?: StubErrorShape | null
  serverMaxMessageSize?: number
}

export type StubSessionMessage = {type: 'text'; data: string} | {type: 'binary'; data: Buffer}

export interface StubConnection {
  readonly id: number
  readonly messages: StubSessionMessage[]
  readonly requests: Array<{method: string; params: unknown; id: unknown}>
  readonly serverResponses: Array<Record<string, unknown>>
  readonly closed: boolean
  sendText(text: string): void
  sendBinary(data: Uint8Array): void
  sendRaw(data: Uint8Array): void
  sendResult(id: unknown, result: unknown): void
  sendError(id: unknown, code: string, message: string, details?: unknown): void
  close(code?: number, reason?: string): void
  destroy(): void
  waitForMessage(index: number, timeoutMs?: number): Promise<StubSessionMessage>
  sendServerRequest(method: string, params: unknown, id: string): void
  requestResolve(
    params: unknown,
    id?: string,
    timeoutMs?: number
  ): Promise<{id: string; reply: Record<string, unknown>; binary?: Buffer; index: number}>
}

const defaultCapabilities: TestbedCapabilities = {
  executablePlugins: false,
  blob: false,
  mcp: false,
  eval: false,
  audit: false,
  frontendCdp: false
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length
  let extended = 0
  let lengthByte = length
  if (length > 0xffff) {
    extended = 8
    lengthByte = 127
  } else if (length > 125) {
    extended = 2
    lengthByte = 126
  }
  const header = Buffer.alloc(2 + extended)
  header[0] = 0x80 | (opcode & 0x0f)
  header[1] = lengthByte
  if (extended === 2) header.writeUInt16BE(length, 2)
  else if (extended === 8) header.writeBigUInt64BE(BigInt(length), 2)
  return Buffer.concat([header, payload])
}

function statusReason(status: number): string {
  switch (status) {
    case 401:
      return 'Unauthorized'
    case 409:
      return 'Conflict'
    case 429:
      return 'Too Many Requests'
    case 503:
      return 'Service Unavailable'
    default:
      return 'Forbidden'
  }
}

function hostAllowed(value: string | undefined): boolean {
  if (value === undefined) return false
  let host = value
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    if (end < 0) return false
    const tail = value.slice(end + 1)
    if (tail.length > 0 && !/^:\d+$/u.test(tail)) return false
    host = value.slice(0, end + 1)
  } else {
    const colon = value.lastIndexOf(':')
    if (colon >= 0) {
      if (!/^\d+$/u.test(value.slice(colon + 1))) return false
      host = value.slice(0, colon)
    }
  }
  const lower = host.toLowerCase()
  return lower === '127.0.0.1' || lower === '[::1]' || lower === 'localhost'
}

class StubSocket {
  private buffer: Buffer
  private fragmentOpcode: 1 | 2 | undefined
  private fragmentChunks: Buffer[] = []
  closed = false
  closeSent = false
  private messageListeners: Array<(message: StubSessionMessage) => void> = []
  private closeListeners: Array<() => void> = []

  constructor(
    private readonly socket: Socket,
    head: Buffer,
    private readonly maxMessageSize: number
  ) {
    this.buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk])
      try {
        this.parse()
      } catch {
        this.destroy()
      }
    })
    socket.on('error', () => this.finish())
    socket.on('close', () => this.finish())
    socket.on('end', () => this.finish())
    if (this.buffer.length > 0) queueMicrotask(() => this.parse())
  }

  onMessage(listener: (message: StubSessionMessage) => void): void {
    this.messageListeners.push(listener)
  }

  onClose(listener: () => void): void {
    this.closeListeners.push(listener)
  }

  sendText(text: string): void {
    if (this.closed) return
    this.write(encodeFrame(1, Buffer.from(text, 'utf8')))
  }

  sendBinary(data: Uint8Array): void {
    if (this.closed) return
    this.write(encodeFrame(2, Buffer.from(data)))
  }

  sendRaw(data: Uint8Array): void {
    if (this.closed) return
    this.write(Buffer.from(data))
  }

  sendClose(code = 1000, reason = ''): void {
    if (this.closed || this.closeSent) return
    this.closeSent = true
    const reasonBytes = Buffer.from(reason, 'utf8').subarray(0, 123)
    const payload = Buffer.alloc(2 + reasonBytes.length)
    payload.writeUInt16BE(code, 0)
    reasonBytes.copy(payload, 2)
    this.write(encodeFrame(8, payload))
  }

  end(): void {
    try {
      this.socket.end()
    } catch {
      // Already closed.
    }
  }

  destroy(): void {
    try {
      this.socket.destroy()
    } catch {
      // Already closed.
    }
    this.finish()
  }

  private write(data: Buffer): void {
    try {
      this.socket.write(data)
    } catch {
      this.finish()
    }
  }

  private parse(): void {
    for (;;) {
      if (this.closed) return
      if (this.buffer.length < 2) return
      const first = this.buffer[0] ?? 0
      const second = this.buffer[1] ?? 0
      const fin = (first & 0x80) !== 0
      const opcode = first & 0x0f
      const masked = (second & 0x80) !== 0
      if (!masked) throw new Error('client frame must be masked')
      let length = second & 0x7f
      let offset = 2
      if (length === 126) {
        if (this.buffer.length < 4) return
        length = this.buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (this.buffer.length < 10) return
        length = Number(this.buffer.readBigUInt64BE(2))
        offset = 10
      }
      if (length > this.maxMessageSize) {
        this.sendClose(1009, 'frame too large')
        this.end()
        return
      }
      if (this.buffer.length < offset + 4 + length) return
      const mask = this.buffer.subarray(offset, offset + 4)
      offset += 4
      const payload = Buffer.alloc(length)
      for (let index = 0; index < length; index += 1) {
        payload[index] = (this.buffer[offset + index] ?? 0) ^ (mask[index % 4] ?? 0)
      }
      this.buffer = this.buffer.subarray(offset + length)
      if (opcode === 8) {
        if (payload.length >= 2) {
          const code = payload.readUInt16BE(0)
          if (!this.closeSent) this.sendClose(code)
        }
        this.finish()
        this.end()
        return
      }
      if (opcode === 9) {
        this.write(encodeFrame(10, payload))
        continue
      }
      if (opcode === 10) continue
      if (opcode === 0) {
        if (this.fragmentOpcode === undefined) throw new Error('unexpected continuation')
        this.fragmentChunks.push(payload)
        if (fin) {
          const whole = Buffer.concat(this.fragmentChunks)
          this.fragmentChunks = []
          const op = this.fragmentOpcode
          this.fragmentOpcode = undefined
          this.emitMessage(op, whole)
        }
        continue
      }
      if (opcode !== 1 && opcode !== 2) throw new Error('unsupported opcode')
      if (!fin) {
        this.fragmentOpcode = opcode
        this.fragmentChunks = [payload]
        continue
      }
      this.emitMessage(opcode, payload)
    }
  }

  private emitMessage(opcode: 1 | 2, payload: Buffer): void {
    const message: StubSessionMessage =
      opcode === 1 ? {type: 'text', data: utf8.decode(payload)} : {type: 'binary', data: payload}
    for (const listener of this.messageListeners) listener(message)
  }

  private finish(): void {
    if (this.closed) return
    this.closed = true
    for (const listener of this.closeListeners) listener()
  }
}

export class StubTestbed {
  readonly options: StubOptions
  readonly tokenFile: string | undefined
  token: string | undefined
  port = 0
  server: http.Server | undefined
  readonly connections = new Set<StubConnection>()
  readonly allConnections: StubConnection[] = []
  failedAuth = 0
  active = false
  stopped = false
  shuttingDown = false
  lastRequestHeaders: IncomingMessage['headers'] = {}
  handshakeCount = 0
  private currentConnection: StubConnectionImpl | undefined
  private nextConnectionId = 0
  private nextResolveId = 0
  private readonly handlerMap: Map<string, StubHandler>

  constructor(options: StubOptions = {}) {
    this.options = options
    this.tokenFile = options.tokenFile
    this.token = options.token ?? randomBytes(16).toString('hex')
    this.handlerMap = new Map(Object.entries(options.handlers ?? {}))
    if (this.tokenFile !== undefined) writeFileSync(this.tokenFile, this.token, 'utf8')
  }

  get url(): string {
    return `http://127.0.0.1:${String(this.port)}`
  }

  get ws(): string {
    return `ws://127.0.0.1:${String(this.port)}/session`
  }

  get contract(): string {
    return this.options.contract ?? TESTBED_CONTRACT
  }

  get environment(): TestbedEnvironment {
    return {
      offline: true,
      capabilities: [],
      cacheDir: this.options.dataDir ?? '/stub/cache',
      cacheMaxBytes: 512 * 1024 * 1024,
      ...this.options.environment
    }
  }

  get capabilities(): TestbedCapabilities {
    return {...defaultCapabilities, ...this.options.capabilities} as TestbedCapabilities
  }

  get frontend(): TestbedFrontend {
    return {kind: 'none', capabilities: [], ...this.options.frontend}
  }

  get instanceId(): string {
    return this.options.instanceId ?? `stub-${String(this.port)}`
  }

  get hello(): HelloMessage {
    return {
      type: 'hello',
      contract: this.contract,
      hostVersion: this.options.hostVersion ?? '0.0.0-stub',
      ...(this.options.platform === undefined ? {} : {platform: this.options.platform}),
      capabilities: this.capabilities,
      frontend: this.frontend,
      environment: this.environment,
      sessionId: this.options.sessionId ?? 'stub-session'
    }
  }

  readyRecord(): ReadyRecord {
    return {
      contract: this.contract,
      instanceId: this.instanceId,
      pid: this.options.pid ?? process.pid,
      port: this.port,
      url: this.url,
      ws: this.ws,
      tokenFile: this.tokenFile ?? '',
      identifier: this.options.identifier ?? 'app.bilimusic.stub',
      dataDir: this.options.dataDir ?? '/stub/data',
      hostVersion: this.options.hostVersion ?? '0.0.0-stub',
      hostApiVersion: this.options.hostApiVersion ?? 2,
      platform: this.options.platform ?? process.platform,
      frontend: this.frontend,
      capabilities: this.capabilities,
      environment: this.environment
    }
  }

  writeReadyFile(path: string): void {
    writeFileSync(path, `${JSON.stringify(this.readyRecord())}\n`, 'utf8')
  }

  setHandler(method: string, handler: StubHandler): void {
    this.handlerMap.set(method, handler)
  }

  async start(): Promise<void> {
    this.server = http.createServer((request, response) => {
      this.handleHttp(request, response)
    })
    this.server.on('upgrade', (request, socket, head) => {
      this.handleUpgrade(request, socket as Socket, head)
    })
    await new Promise<void>((resolve, reject) => {
      this.server?.once('error', reject)
      this.server?.listen(0, '127.0.0.1', () => resolve())
    })
    const address = this.server.address()
    if (address === null || typeof address === 'string') throw new Error('stub server has no port')
    this.port = address.port
  }

  async stop(): Promise<void> {
    this.stopped = true
    for (const connection of this.connections) connection.destroy()
    this.connections.clear()
    if (this.server !== undefined) {
      await new Promise<void>(resolve => {
        this.server?.close(() => resolve())
      })
      this.server = undefined
    }
  }

  get activeConnection(): StubConnection | undefined {
    return this.currentConnection
  }

  rotateToken(): string {
    const token = randomBytes(16).toString('hex')
    this.token = token
    if (this.tokenFile !== undefined) writeFileSync(this.tokenFile, token, 'utf8')
    return token
  }

  private respondJson(response: ServerResponse, status: number, body: unknown): void {
    const data = JSON.stringify(body)
    response.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(data),
      'Cache-Control': 'no-store'
    })
    response.end(data)
  }

  private errorResponse(response: ServerResponse, status: number, code: string, message: string): void {
    this.respondJson(response, status, {v: PROTOCOL_VERSION, error: {code, message}})
  }

  private writeSocketResponse(socket: Socket, status: number, code: string, message: string): void {
    const body = JSON.stringify({v: PROTOCOL_VERSION, error: {code, message}})
    const reason = statusReason(status)
    socket.write(
      `HTTP/1.1 ${String(status)} ${reason}\r\n` +
        'Content-Type: application/json\r\n' +
        `Content-Length: ${String(Buffer.byteLength(body))}\r\n` +
        'Cache-Control: no-store\r\n' +
        'Connection: close\r\n\r\n' +
        body
    )
    socket.end()
  }

  private admit(token: string | undefined): {ok: true} | {status: number; code: string; message: string} {
    if (token === undefined || token.length === 0) {
      return {status: 401, code: 'auth_required', message: 'bearer token is required'}
    }
    if (this.stopped || this.shuttingDown) {
      return {status: 503, code: 'stopped', message: 'control plane is stopped'}
    }
    if (this.active) {
      return {status: 409, code: 'busy', message: 'a control session is already active'}
    }
    if (this.failedAuth >= (this.options.maxFailedAuth ?? 5)) {
      return {status: 429, code: 'invalid_token', message: 'too many invalid authentication attempts'}
    }
    if (this.token === undefined || token !== this.token) {
      this.failedAuth += 1
      return {status: 403, code: 'invalid_token', message: 'invalid control token'}
    }
    return {ok: true}
  }

  private handleHttp(request: IncomingMessage, response: ServerResponse): void {
    this.lastRequestHeaders = request.headers
    for (const name of ['origin', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest']) {
      if (request.headers[name] !== undefined) {
        this.errorResponse(response, 403, 'forbidden_origin', 'browser-originated requests are not allowed')
        return
      }
    }
    if (!hostAllowed(request.headers.host)) {
      this.errorResponse(response, 403, 'forbidden_request', 'host is not allowed')
      return
    }
    const url = request.url ?? '/'
    if (url === '/health' && request.method === 'GET') {
      if (this.stopped || this.shuttingDown) {
        this.respondJson(response, 503, {ok: false, contract: this.contract})
      } else {
        this.respondJson(response, 200, {ok: true, contract: this.contract})
      }
      return
    }
    if (url === '/session' && request.method === 'GET') {
      const authorization = request.headers.authorization
      const token = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : undefined
      const admitted = this.admit(token)
      if (!('ok' in admitted)) {
        this.errorResponse(response, admitted.status, admitted.code, admitted.message)
        return
      }
      this.errorResponse(response, 400, 'invalid_request', 'WebSocket upgrade required')
      return
    }
    this.respondJson(response, 404, {v: PROTOCOL_VERSION, error: {code: 'not_found', message: 'not found'}})
  }

  private handleUpgrade(request: IncomingMessage, socket: Socket, head: Buffer): void {
    this.lastRequestHeaders = request.headers
    for (const name of ['origin', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest']) {
      if (request.headers[name] !== undefined) {
        this.writeSocketResponse(socket, 403, 'forbidden_origin', 'browser-originated requests are not allowed')
        return
      }
    }
    if (!hostAllowed(request.headers.host)) {
      this.writeSocketResponse(socket, 403, 'forbidden_request', 'host is not allowed')
      return
    }
    const url = request.url ?? '/'
    if (url !== '/session') {
      this.writeSocketResponse(socket, 404, 'not_found', 'not found')
      return
    }
    const authorization = request.headers.authorization
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : undefined
    const admitted = this.admit(token)
    if (!('ok' in admitted)) {
      this.writeSocketResponse(socket, admitted.status, admitted.code, admitted.message)
      return
    }
    const key = request.headers['sec-websocket-key']
    if (typeof key !== 'string' || key.length === 0) {
      this.writeSocketResponse(socket, 400, 'invalid_request', 'Sec-WebSocket-Key is required')
      return
    }
    this.active = true
    this.failedAuth = 0
    this.handshakeCount += 1
    if (this.tokenFile !== undefined) {
      try {
        rmSync(this.tokenFile, {force: true})
      } catch {
        // Ignore missing token files.
      }
    }
    this.token = undefined
    const accept = createHash('sha1').update(`${key}${WS_GUID}`).digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    )
    const stubSocket = new StubSocket(socket, head, this.options.serverMaxMessageSize ?? FRAME_LIMIT)
    const connection = new StubConnectionImpl(this, this.nextConnectionId++, stubSocket)
    this.currentConnection = connection
    this.connections.add(connection)
    this.allConnections.push(connection)
    connection.onClosed(() => {
      this.connections.delete(connection)
      if (this.currentConnection === connection) this.currentConnection = undefined
      this.active = false
      if (!this.stopped && !this.shuttingDown) this.rotateToken()
    })
    this.onSessionOpen(connection)
  }

  private onSessionOpen(connection: StubConnectionImpl): void {
    if (this.options.beforeHelloError !== undefined && this.options.beforeHelloError !== null) {
      const error = this.options.beforeHelloError
      connection.sendText(
        JSON.stringify({v: PROTOCOL_VERSION, id: null, error: {code: error.code, message: error.message}})
      )
      connection.close(1000)
      return
    }
    if (this.options.omitHello === true) return
    const send = (): void => {
      if (connection.closed) return
      const hello = {...this.hello, contract: this.contract}
      connection.sendText(JSON.stringify(hello))
    }
    if (this.options.helloDelayMs !== undefined && this.options.helloDelayMs > 0) {
      setTimeout(send, this.options.helloDelayMs)
    } else {
      queueMicrotask(send)
    }
  }

  handlerFor(method: string): StubHandler | undefined {
    return this.handlerMap.get(method)
  }

  buildErrorReply(id: unknown, error: StubErrorShape): string {
    return JSON.stringify({v: PROTOCOL_VERSION, id, error})
  }
}

export class StubConnectionImpl implements StubConnection {
  readonly id: number
  readonly messages: StubSessionMessage[] = []
  readonly requests: Array<{method: string; params: unknown; id: unknown}> = []
  readonly serverResponses: Array<Record<string, unknown>> = []
  private readonly closeCallbacks: Array<() => void> = []
  private readonly waiters: Array<{index: number; resolve: (message: StubSessionMessage) => void}> = []
  private resolveCounter = 0

  constructor(
    private readonly stub: StubTestbed,
    id: number,
    private readonly socket: StubSocket
  ) {
    this.id = id
    socket.onMessage(message => {
      this.messages.push(message)
      this.deliverWaiters(message)
      if (message.type === 'text') this.handleText(message.data)
    })
    socket.onClose(() => {
      for (const callback of this.closeCallbacks) callback()
    })
  }

  get closed(): boolean {
    return this.socket.closed
  }

  onClosed(callback: () => void): void {
    this.closeCallbacks.push(callback)
  }

  sendText(text: string): void {
    this.socket.sendText(text)
  }

  sendBinary(data: Uint8Array): void {
    this.socket.sendBinary(data)
  }

  sendRaw(data: Uint8Array): void {
    this.socket.sendRaw(data)
  }

  close(code = 1000, reason = ''): void {
    this.socket.sendClose(code, reason)
    this.socket.end()
  }

  destroy(): void {
    this.socket.destroy()
  }

  waitForMessage(index: number, timeoutMs = 5000): Promise<StubSessionMessage> {
    const existing = this.messages[index]
    if (existing !== undefined) return Promise.resolve(existing)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const at = this.waiters.findIndex(waiter => waiter.resolve === wrappedResolve)
        if (at >= 0) this.waiters.splice(at, 1)
        reject(new Error(`timed out waiting for stub message ${String(index)}`))
      }, timeoutMs)
      const wrappedResolve = (message: StubSessionMessage): void => {
        clearTimeout(timer)
        resolve(message)
      }
      this.waiters.push({index, resolve: wrappedResolve})
    })
  }

  sendServerRequest(method: string, params: unknown, id: string): void {
    this.sendText(JSON.stringify({v: PROTOCOL_VERSION, id, method, params}))
  }

  nextResolveId(): string {
    this.resolveCounter += 1
    return `resolve-${String(this.resolveCounter)}`
  }

  async requestResolve(
    params: unknown,
    id = this.nextResolveId(),
    timeoutMs = 5000
  ): Promise<{id: string; reply: Record<string, unknown>; binary?: Buffer; index: number}> {
    const index = this.messages.length
    this.sendServerRequest('resolvePackage', params, id)
    const textMessage = await this.waitForMessage(index, timeoutMs)
    if (textMessage.type !== 'text') throw new Error('expected text reply for resolvePackage')
    const parsed: unknown = JSON.parse(textMessage.data)
    if (!isObject(parsed)) throw new Error('expected object reply for resolvePackage')
    const result = parsed.result
    const expectsBinary = parsed.error === undefined && isObject(result) && result.not_found !== true
    if (!expectsBinary) return {id, reply: parsed, index}
    const binaryMessage = await this.waitForMessage(index + 1, timeoutMs)
    if (binaryMessage.type !== 'binary') throw new Error('expected binary frame after resolvePackage header')
    return {id, reply: parsed, binary: binaryMessage.data, index}
  }

  private deliverWaiters(message: StubSessionMessage): void {
    for (let index = this.waiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.waiters[index]
      if (waiter !== undefined && this.messages.length - 1 >= waiter.index) {
        this.waiters.splice(index, 1)
        waiter.resolve(message)
      }
    }
  }

  private handleText(text: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      this.sendError(null, 'invalid_request', 'request must be valid JSON')
      return
    }
    if (!isObject(parsed)) {
      this.sendError(null, 'invalid_request', 'request must be an object')
      return
    }
    const id = parsed.id ?? null
    if (parsed.v !== PROTOCOL_VERSION) {
      this.sendError(id, 'contract_mismatch', 'unsupported control protocol version')
      return
    }
    if (typeof parsed.method !== 'string') {
      if (Object.hasOwn(parsed, 'result') || Object.hasOwn(parsed, 'error')) {
        this.serverResponses.push(parsed)
        return
      }
      this.sendError(id, 'invalid_request', 'method is required')
      return
    }
    const method = parsed.method
    const params = parsed.params ?? {}
    this.requests.push({method, params, id})
    const handler = this.stub.handlerFor(method)
    if (handler !== undefined) {
      void (async () => {
        try {
          const reply = await handler(params, this, {id, raw: parsed})
          if (reply.error !== undefined) {
            this.sendError(id, reply.error.code, reply.error.message, reply.error.details)
          } else {
            this.sendText(JSON.stringify({v: PROTOCOL_VERSION, id, result: reply.result}))
          }
        } catch {
          this.sendError(id, 'internal_error', 'stub handler failed')
        }
      })()
      return
    }
    if (method === 'shutdown') {
      const codeValue = isObject(params) ? params.code : undefined
      if (codeValue !== undefined) {
        if (typeof codeValue !== 'number' || !Number.isInteger(codeValue) || codeValue < 0 || codeValue > 125) {
          this.sendError(id, 'invalid_request', 'shutdown code must be between 0 and 125')
          return
        }
      }
      this.stub.shuttingDown = true
      this.stub.stopped = true
      this.sendText(JSON.stringify({v: PROTOCOL_VERSION, id, result: {ok: true}}))
      queueMicrotask(() => {
        this.close(1000)
      })
      return
    }
    if (method === 'state') {
      this.sendResult(id, {catalog: null, installed: [], active: [], mcp: null})
      return
    }
    if (method === 'uninstall') {
      const pluginId = isObject(params) ? params.id : undefined
      if (typeof pluginId !== 'string' || pluginId.length === 0) {
        this.sendError(id, 'invalid_request', 'params.id is required')
        return
      }
      this.sendResult(id, {ok: true, id: pluginId})
      return
    }
    this.sendError(id, 'unsupported_capability', `unsupported method: ${method}`)
  }

  sendResult(id: unknown, result: unknown): void {
    this.sendText(JSON.stringify({v: PROTOCOL_VERSION, id, result}))
  }

  sendError(id: unknown, code: string, message: string, details?: unknown): void {
    const error: Record<string, unknown> = {code, message}
    if (details !== undefined) error.details = details
    this.sendText(JSON.stringify({v: PROTOCOL_VERSION, id, error}))
  }

  sendMalformed(text: string): void {
    this.sendText(text)
  }
}

export async function startStub(options: StubOptions = {}): Promise<StubTestbed> {
  const stub = new StubTestbed(options)
  await stub.start()
  return stub
}
