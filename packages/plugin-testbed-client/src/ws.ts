import {createHash, randomBytes} from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import type {Socket} from 'node:net'
import {TextDecoder} from 'node:util'
import {FRAME_LIMIT} from './contract.js'
import {TestbedError} from './errors.js'

const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_HTTP_ERROR_BODY = 64 * 1024
const CLOSE_TIMEOUT_MS = 1000
const fatalUtf8 = new TextDecoder('utf-8', {fatal: true})

/** Message delivered by the internal control WebSocket. */
export type SocketMessage = {type: 'text'; data: string} | {type: 'binary'; data: Buffer}

/** Close information delivered once per socket. */
export interface SocketCloseInfo {
  code?: number
  reason?: string
  error?: TestbedError
}

/** Parsed endpoint URL restricted to loopback hosts. */
export interface LoopbackEndpoint {
  protocol: 'ws:' | 'wss:'
  hostname: string
  port: number
  path: string
  url: string
}

/** Options for opening the internal control WebSocket. */
export interface ConnectOptions {
  url: string
  token?: string
  timeoutMs: number
  maxMessageSize?: number
}

/** Parses and validates a loopback WebSocket endpoint. */
export function parseLoopbackEndpoint(raw: string): LoopbackEndpoint {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new TestbedError('invalid_argument', 'testbed endpoint must be a valid WebSocket URL')
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    throw new TestbedError('invalid_argument', 'testbed endpoint must use ws:// or wss://')
  }
  if (!isLoopbackHostname(url.hostname)) {
    throw new TestbedError('invalid_argument', 'testbed endpoint must use a loopback address')
  }
  const defaultPort = url.protocol === 'wss:' ? 443 : 80
  const port = url.port.length > 0 ? Number(url.port) : defaultPort
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new TestbedError('invalid_argument', 'testbed endpoint port is invalid')
  }
  const host = url.hostname.includes(':') ? url.hostname.replace(/^\[|\]$/gu, '') : url.hostname
  return {
    protocol: url.protocol,
    hostname: host,
    port,
    path: `${url.pathname}${url.search}`,
    url: url.href
  }
}

/** Checks whether a URL hostname names the local loopback interface. */
export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/gu, '')
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost'
}

function transportError(message: string, status?: number): TestbedError {
  return new TestbedError('connection_failed', message, status === undefined ? {} : {details: {status}})
}

function parseRemoteError(body: string, status: number): TestbedError {
  try {
    const parsed: unknown = JSON.parse(body)
    if (typeof parsed === 'object' && parsed !== null && 'error' in parsed) {
      const error = parsed.error as {code?: unknown; message?: unknown; details?: unknown}
      if (typeof error.code === 'string' && error.code.length > 0) {
        const message = typeof error.message === 'string' ? error.message : error.code
        return new TestbedError(error.code, message, error.details === undefined ? {} : {details: error.details})
      }
    }
  } catch {
    // Fall through to the status-only error.
  }
  return transportError(`testbed rejected the session (HTTP ${status})`, status)
}

/**
 * Opens a WebSocket with the exact HTTP status and JSON error envelope mapped
 * to {@link TestbedError}. The Node global WebSocket hides non-101 responses,
 * so this client speaks the upgrade handshake directly.
 */
export function connectWebSocket(options: ConnectOptions): Promise<TestbedSocket> {
  const endpoint = parseLoopbackEndpoint(options.url)
  const maxMessageSize = options.maxMessageSize ?? FRAME_LIMIT
  const key = randomBytes(16).toString('base64')
  // RFC 6455 defines Sec-WebSocket-Accept as SHA-1 of the key and GUID; it is
  // a handshake integrity check, not a cryptographic signature.
  const expectedAccept = createHash('sha1').update(`${key}${WEBSOCKET_GUID}`).digest('base64')
  const headers: Record<string, string> = {
    Connection: 'Upgrade',
    Upgrade: 'websocket',
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': key
  }
  if (options.token !== undefined && options.token.length > 0) {
    headers.Authorization = `Bearer ${options.token}`
  }
  const transport = endpoint.protocol === 'wss:' ? https : http
  return new Promise<TestbedSocket>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const clearTimer = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
    }
    const fail = (error: TestbedError): void => {
      if (settled) return
      settled = true
      clearTimer()
      reject(error)
    }
    const request = transport.request({
      hostname: endpoint.hostname,
      port: endpoint.port,
      path: endpoint.path,
      method: 'GET',
      headers
    })
    timer = setTimeout(() => {
      request.destroy()
      fail(new TestbedError('connection_failed', 'timed out connecting to testbed control endpoint'))
    }, options.timeoutMs)

    request.on('upgrade', (response: http.IncomingMessage, socket: Socket, head: Buffer) => {
      if (settled) {
        socket.destroy()
        return
      }
      const accept = response.headers['sec-websocket-accept']
      const upgrade = response.headers.upgrade
      if (
        response.statusCode !== 101 ||
        accept !== expectedAccept ||
        typeof upgrade !== 'string' ||
        upgrade.toLowerCase() !== 'websocket'
      ) {
        socket.destroy()
        fail(new TestbedError('protocol_error', 'invalid WebSocket upgrade response from testbed'))
        return
      }
      settled = true
      clearTimer()
      resolve(new TestbedSocket(socket, head, maxMessageSize))
    })

    request.on('response', (response: http.IncomingMessage) => {
      const chunks: Buffer[] = []
      let received = 0
      response.on('data', (chunk: Buffer) => {
        if (received >= MAX_HTTP_ERROR_BODY) return
        const remaining = MAX_HTTP_ERROR_BODY - received
        const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk
        chunks.push(slice)
        received += slice.length
      })
      response.on('end', () => {
        const status = response.statusCode ?? 0
        fail(parseRemoteError(Buffer.concat(chunks).toString('utf8'), status))
      })
      response.on('error', () => {
        fail(transportError('testbed rejected the session', response.statusCode ?? 0))
      })
    })

    request.on('error', () => {
      fail(transportError('unable to connect to testbed control endpoint'))
    })

    request.end()
  })
}

function encodeClientFrame(opcode: number, payload: Buffer): Buffer {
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
  const mask = randomBytes(4)
  const header = Buffer.alloc(2 + extended + 4)
  header[0] = 0x80 | (opcode & 0x0f)
  header[1] = lengthByte | 0x80
  if (extended === 2) header.writeUInt16BE(length, 2)
  else if (extended === 8) header.writeBigUInt64BE(BigInt(length), 2)
  mask.copy(header, 2 + extended)
  const masked = Buffer.allocUnsafe(length)
  for (let index = 0; index < length; index += 1) {
    masked[index] = (payload[index] ?? 0) ^ (mask[index % 4] ?? 0)
  }
  return Buffer.concat([header, masked])
}

/** Minimal RFC 6455 client socket used by the control session. */
export class TestbedSocket {
  private buffer: Buffer
  private readonly fragmentChunks: Buffer[] = []
  private fragmentOpcode: 1 | 2 | undefined
  private fragmentLength = 0
  private closeSent = false
  private disposed = false
  private finished = false
  private closeTimer: ReturnType<typeof setTimeout> | undefined
  private readonly closePromise: Promise<void>
  private resolveClose: (() => void) | undefined
  private readonly messageListeners = new Set<(message: SocketMessage) => void>()
  private readonly closeListeners = new Set<(info: SocketCloseInfo) => void>()
  private pendingError: TestbedError | undefined
  private started = false

  constructor(
    private readonly socket: Socket,
    head: Buffer,
    private readonly maxMessageSize: number
  ) {
    this.buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0)
    this.closePromise = new Promise<void>(resolve => {
      this.resolveClose = resolve
    })
    socket.setNoDelay(true)
    socket.pause()
    socket.on('data', (chunk: Buffer) => {
      this.onData(chunk)
    })
    socket.on('error', () => {
      this.finish()
    })
    socket.on('close', () => {
      this.finish()
    })
    socket.on('end', () => {
      this.finish()
    })
  }

  /** Starts delivering buffered and subsequent inbound frames. */
  start(): void {
    if (this.started) return
    this.started = true
    if (this.buffer.length > 0) this.drain()
    this.socket.resume()
  }

  onMessage(listener: (message: SocketMessage) => void): () => void {
    this.messageListeners.add(listener)
    return () => this.messageListeners.delete(listener)
  }

  onClose(listener: (info: SocketCloseInfo) => void): () => void {
    this.closeListeners.add(listener)
    return () => this.closeListeners.delete(listener)
  }

  sendText(text: string): void {
    if (this.disposed) throw new TestbedError('connection_closed', 'testbed session is closed')
    const payload = Buffer.from(text, 'utf8')
    if (payload.length > this.maxMessageSize) {
      throw new TestbedError('frame_too_large', 'outbound text frame exceeds the frame limit')
    }
    this.writeFrame(1, payload)
  }

  sendBinary(data: Uint8Array): void {
    if (this.disposed) throw new TestbedError('connection_closed', 'testbed session is closed')
    const payload = Buffer.from(data)
    if (payload.length > this.maxMessageSize) {
      throw new TestbedError('frame_too_large', 'outbound binary frame exceeds the frame limit')
    }
    this.writeFrame(2, payload)
  }

  close(code = 1000, reason = ''): Promise<void> {
    if (!this.disposed) {
      this.disposed = true
      if (!this.socket.destroyed && !this.closeSent) {
        const reasonBuffer = Buffer.from(reason, 'utf8').subarray(0, 123)
        const payload = Buffer.alloc(2 + reasonBuffer.length)
        payload.writeUInt16BE(code, 0)
        reasonBuffer.copy(payload, 2)
        try {
          this.writeFrame(8, payload)
        } catch {
          // The transport is already unusable; closing below still settles.
        }
        this.closeSent = true
        this.socket.end()
        this.closeTimer = setTimeout(() => {
          this.socket.destroy()
        }, CLOSE_TIMEOUT_MS)
        this.closeTimer.unref?.()
      } else if (!this.socket.destroyed) {
        this.socket.destroy()
      }
    }
    return this.closePromise
  }

  terminate(): void {
    this.disposed = true
    if (!this.socket.destroyed) this.socket.destroy()
  }

  private writeFrame(opcode: number, payload: Buffer): void {
    if (this.socket.destroyed) throw new TestbedError('connection_closed', 'testbed session is closed')
    this.socket.write(encodeClientFrame(opcode, payload))
  }

  private onData(chunk: Buffer): void {
    if (this.finished) return
    this.buffer = this.buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.buffer, chunk])
    this.drain()
  }

  private drain(): void {
    try {
      this.parseFrames()
    } catch (error) {
      if (error instanceof TestbedError) this.protocolFailure(error)
      else this.protocolFailure(new TestbedError('protocol_error', 'failed to parse testbed frame'))
    }
  }

  private parseFrames(): void {
    for (;;) {
      if (this.finished) return
      if (this.buffer.length < 2) return
      const first = this.buffer[0] ?? 0
      const second = this.buffer[1] ?? 0
      const fin = (first & 0x80) !== 0
      if ((first & 0x70) !== 0) throw new TestbedError('protocol_error', 'reserved WebSocket bits are set')
      const opcode = first & 0x0f
      if ((second & 0x80) !== 0) throw new TestbedError('protocol_error', 'server WebSocket frame is masked')
      let length = second & 0x7f
      let offset = 2
      if (length === 126) {
        if (this.buffer.length < 4) return
        length = this.buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (this.buffer.length < 10) return
        const bigLength = this.buffer.readBigUInt64BE(2)
        if (bigLength > BigInt(this.maxMessageSize)) {
          throw new TestbedError('frame_too_large', 'inbound WebSocket frame exceeds the frame limit')
        }
        length = Number(bigLength)
        offset = 10
      }
      if (length > this.maxMessageSize) {
        throw new TestbedError('frame_too_large', 'inbound WebSocket frame exceeds the frame limit')
      }
      const control = (opcode & 0x08) !== 0
      if (control && (!fin || length > 125)) {
        throw new TestbedError('protocol_error', 'invalid WebSocket control frame')
      }
      if (opcode !== 0 && opcode !== 1 && opcode !== 2 && opcode !== 8 && opcode !== 9 && opcode !== 10) {
        throw new TestbedError('protocol_error', 'unsupported WebSocket opcode')
      }
      if (this.buffer.length < offset + length) return
      const payload = Buffer.from(this.buffer.subarray(offset, offset + length))
      this.buffer = this.buffer.subarray(offset + length)
      this.handleFrame(fin, opcode, payload)
    }
  }

  private handleFrame(fin: boolean, opcode: number, payload: Buffer): void {
    if (opcode === 8) {
      this.handleCloseFrame(payload)
      return
    }
    if (opcode === 9) {
      this.writeFrame(10, payload)
      return
    }
    if (opcode === 10) return
    if (opcode === 0) {
      if (this.fragmentOpcode === undefined) {
        throw new TestbedError('protocol_error', 'unexpected WebSocket continuation frame')
      }
      this.appendFragment(payload)
      if (fin) this.finishMessage()
      return
    }
    if (this.fragmentOpcode !== undefined) {
      throw new TestbedError('protocol_error', 'WebSocket data frame interrupted a fragmented message')
    }
    if (fin) {
      this.deliver(opcode === 1 ? 1 : 2, payload)
      return
    }
    this.fragmentOpcode = opcode === 1 ? 1 : 2
    this.fragmentLength = 0
    this.fragmentChunks.length = 0
    this.appendFragment(payload)
  }

  private appendFragment(payload: Buffer): void {
    this.fragmentLength += payload.length
    if (this.fragmentLength > this.maxMessageSize) {
      throw new TestbedError('frame_too_large', 'inbound WebSocket message exceeds the frame limit')
    }
    this.fragmentChunks.push(payload)
  }

  private finishMessage(): void {
    const opcode = this.fragmentOpcode ?? 2
    const payload = Buffer.concat(this.fragmentChunks)
    this.fragmentChunks.length = 0
    this.fragmentOpcode = undefined
    this.fragmentLength = 0
    this.deliver(opcode, payload)
  }

  private deliver(opcode: 1 | 2, payload: Buffer): void {
    if (opcode === 1) {
      let text: string
      try {
        text = fatalUtf8.decode(payload)
      } catch {
        throw new TestbedError('protocol_error', 'inbound text frame is not valid UTF-8')
      }
      for (const listener of this.messageListeners) listener({type: 'text', data: text})
      return
    }
    for (const listener of this.messageListeners) listener({type: 'binary', data: payload})
  }

  private handleCloseFrame(payload: Buffer): void {
    if (payload.length === 1) throw new TestbedError('protocol_error', 'invalid WebSocket close frame')
    let code: number | undefined
    let reason: string | undefined
    if (payload.length >= 2) {
      code = payload.readUInt16BE(0)
      try {
        reason = fatalUtf8.decode(payload.subarray(2))
      } catch {
        throw new TestbedError('protocol_error', 'WebSocket close reason is not valid UTF-8')
      }
    }
    if (!this.closeSent) {
      try {
        const echo = Buffer.alloc(2)
        echo.writeUInt16BE(code ?? 1000, 0)
        this.writeFrame(8, echo)
        this.closeSent = true
      } catch {
        // Ignore close echo failures; the peer is closing anyway.
      }
    }
    this.disposed = true
    this.finish({code, reason})
    this.socket.end()
  }

  private protocolFailure(error: TestbedError): void {
    if (this.finished) return
    this.pendingError = error
    if (!this.closeSent && !this.socket.destroyed) {
      try {
        const payload = Buffer.alloc(2)
        payload.writeUInt16BE(error.code === 'frame_too_large' ? 1009 : 1002, 0)
        this.writeFrame(8, payload)
        this.closeSent = true
      } catch {
        // The socket is already closing.
      }
    }
    this.disposed = true
    if (!this.socket.destroyed) this.socket.destroy()
    this.finish()
  }

  private finish(closeInfo: SocketCloseInfo = {}): void {
    if (this.finished) return
    this.finished = true
    if (this.closeTimer !== undefined) clearTimeout(this.closeTimer)
    const info: SocketCloseInfo = {
      ...closeInfo,
      ...(this.pendingError === undefined ? {} : {error: this.pendingError})
    }
    for (const listener of this.closeListeners) listener(info)
    this.resolveClose?.()
  }
}
