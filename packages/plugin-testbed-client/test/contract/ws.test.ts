import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, it} from 'vitest'
import {FRAME_LIMIT, isTestbedError} from '../../src/index.js'
import {connectWebSocket, type SocketCloseInfo, type SocketMessage} from '../../src/ws.js'
import {startStub, type StubConnection} from '../helpers/stub-server.js'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup()
    } catch {
      // Best-effort cleanup.
    }
  }
})

async function setup(): Promise<{connection: StubConnection; socket: Awaited<ReturnType<typeof connectWebSocket>>}> {
  const dir = await mkdtemp(join(tmpdir(), 'testbed-ws-test-'))
  cleanups.push(() => rm(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 50}))
  const tokenFile = join(dir, 'control.token')
  const stub = await startStub({tokenFile})
  cleanups.push(() => stub.stop())
  const token = stub.token ?? ''
  const socket = await connectWebSocket({url: stub.ws, token, timeoutMs: 2000, maxMessageSize: FRAME_LIMIT})
  cleanups.push(() => socket.close())
  const connection = stub.activeConnection
  if (connection === undefined) throw new Error('stub has no active connection')
  const hello = new Promise<void>(resolve => {
    const off = socket.onMessage(() => {
      off()
      resolve()
    })
  })
  socket.start()
  await hello
  return {connection, socket}
}

function encodeServerFrame(opcode: number, payload: Buffer, fin = true): Buffer {
  const length = payload.length
  let header: Buffer
  if (length <= 125) {
    header = Buffer.from([(fin ? 0x80 : 0) | opcode, length])
  } else if (length <= 0xffff) {
    header = Buffer.alloc(4)
    header[0] = (fin ? 0x80 : 0) | opcode
    header[1] = 126
    header.writeUInt16BE(length, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = (fin ? 0x80 : 0) | opcode
    header[1] = 127
    header.writeBigUInt64BE(BigInt(length), 2)
  }
  return Buffer.concat([header, payload])
}

describe('testbed WebSocket transport (contract)', () => {
  it('reassembles fragmented text and delivers binary frames', async () => {
    const {connection, socket} = await setup()
    const messages: SocketMessage[] = []
    socket.onMessage(message => messages.push(message))
    connection.sendRaw(encodeServerFrame(1, Buffer.from('hel'), false))
    connection.sendRaw(encodeServerFrame(0, Buffer.from('lo'), true))
    connection.sendBinary(Buffer.from([1, 2, 3, 4]))
    await new Promise(resolve => {
      setTimeout(resolve, 50)
    })
    expect(messages).toEqual([
      {type: 'text', data: 'hello'},
      {type: 'binary', data: Buffer.from([1, 2, 3, 4])}
    ])
  })

  it('rejects inbound frames above the frame limit and closes with 1009', async () => {
    const {connection, socket} = await setup()
    const closePromise = new Promise<SocketCloseInfo>(resolve => {
      socket.onClose(resolve)
    })
    const header = Buffer.alloc(10)
    header[0] = 0x81
    header[1] = 127
    header.writeBigUInt64BE(BigInt(FRAME_LIMIT + 1), 2)
    connection.sendRaw(header)
    const info = await closePromise
    expect(info.error?.code).toBe('frame_too_large')
  })

  it('rejects outbound frames above the frame limit before sending', async () => {
    const {socket} = await setup()
    let textError: unknown
    try {
      socket.sendText('x'.repeat(FRAME_LIMIT + 1))
    } catch (error) {
      textError = error
    }
    expect(isTestbedError(textError)).toBe(true)
    expect(isTestbedError(textError) && textError.code).toBe('frame_too_large')
    let binaryError: unknown
    try {
      socket.sendBinary(new Uint8Array(FRAME_LIMIT + 1))
    } catch (error) {
      binaryError = error
    }
    expect(isTestbedError(binaryError)).toBe(true)
    expect(isTestbedError(binaryError) && binaryError.code).toBe('frame_too_large')
  })

  it('closes with a protocol error for invalid UTF-8 and masked server frames', async () => {
    const first = await setup()
    const firstClose = new Promise<SocketCloseInfo>(resolve => {
      first.socket.onClose(resolve)
    })
    first.connection.sendRaw(encodeServerFrame(1, Buffer.from([0xff, 0xfe])))
    const utf8Close = await firstClose
    expect(utf8Close.error?.code).toBe('protocol_error')

    const second = await setup()
    const secondClose = new Promise<SocketCloseInfo>(resolve => {
      second.socket.onClose(resolve)
    })
    // A masked server-to-client frame is forbidden by RFC 6455.
    second.connection.sendRaw(Buffer.from([0x81, 0x80, 0, 0, 0, 0]))
    const maskedClose = await secondClose
    expect(maskedClose.error?.code).toBe('protocol_error')
  })
})
