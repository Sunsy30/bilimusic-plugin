import {join} from 'node:path'
import {afterEach, describe, expect, it} from 'vitest'
import {openControlConnection} from '../../src/connection.js'
import type {ControlConnection, ResolveReply} from '../../src/connection.js'
import {TestbedError} from '../../src/errors.js'
import {makeTempDir, removeDir} from '../helpers/fixtures.js'
import {startStub} from '../helpers/stub-server.js'
import type {StubTestbed} from '../helpers/stub-server.js'

interface DirectClient {
  dir: string
  stub: StubTestbed
  connection: ControlConnection
  close(): Promise<void>
}

const clients: DirectClient[] = []

afterEach(async () => {
  while (clients.length > 0) {
    const client = clients.pop()
    if (client === undefined) continue
    try {
      await client.connection.close()
    } catch {
      // already closed
    }
    try {
      await client.stub.stop()
    } finally {
      await removeDir(client.dir)
    }
  }
})

async function openDirect(options: {
  resolveTimeoutMs?: number
  resolvePackage?: (params: unknown) => Promise<ResolveReply>
}): Promise<DirectClient> {
  const dir = await makeTempDir()
  const stub = await startStub({tokenFile: join(dir, 'control.token')})
  const token = stub.token
  if (token === undefined) throw new Error('stub token missing')
  const connection = await openControlConnection({
    ws: stub.ws,
    token,
    timeoutMs: 3000,
    ...(options.resolveTimeoutMs === undefined ? {} : {resolveTimeoutMs: options.resolveTimeoutMs}),
    ...(options.resolvePackage === undefined ? {} : {resolvePackage: options.resolvePackage})
  })
  const client: DirectClient = {
    dir,
    stub,
    connection,
    async close(): Promise<void> {
      await connection.close()
      await stub.stop()
      await removeDir(dir)
    }
  }
  clients.push(client)
  return client
}

function deferred<T>(): {promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void} {
  let resolvePromise!: (value: T) => void
  let rejectPromise!: (error: unknown) => void
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve
    rejectPromise = reject
  })
  return {promise, resolve: resolvePromise, reject: rejectPromise}
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for condition')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

const validParams = {
  id: 'demo.dep',
  range: '^1.0.0',
  platform: 'windows',
  source: 'override'
}

const payload = Buffer.from('binary-package-payload')
const validReply: ResolveReply = {
  found: true,
  header: {id: 'demo.dep', version: '1.0.0', sha256: 'a'.repeat(64), size: payload.length},
  binary: payload
}

describe('resolvePackage control exchange', () => {
  it('replies with a result header followed by the binary frame and keeps the session usable', async () => {
    const client = await openDirect({resolvePackage: () => Promise.resolve(validReply)})
    const server = client.stub.activeConnection
    if (server === undefined) throw new Error('missing connection')
    server.sendServerRequest('resolvePackage', validParams, 'r-1')
    const text = await server.waitForMessage(0)
    if (text.type !== 'text') throw new Error('expected text')
    expect(JSON.parse(text.data)).toEqual({
      v: 1,
      id: 'r-1',
      result: {id: 'demo.dep', version: '1.0.0', sha256: 'a'.repeat(64), size: payload.length}
    })
    const binary = await server.waitForMessage(1)
    expect(binary.type).toBe('binary')
    if (binary.type === 'binary') expect(binary.data.equals(payload)).toBe(true)
    const state = await client.connection.request('state', {})
    expect(state).toEqual({catalog: null, installed: [], active: [], mcp: null})
  })

  it('replies with not_found without a binary frame', async () => {
    const client = await openDirect({resolvePackage: (): Promise<ResolveReply> => Promise.resolve({found: false})})
    const server = client.stub.activeConnection
    if (server === undefined) throw new Error('missing connection')
    server.sendServerRequest('resolvePackage', {...validParams, source: 'fallback'}, 'r-2')
    const text = await server.waitForMessage(0)
    if (text.type !== 'text') throw new Error('expected text')
    expect(JSON.parse(text.data)).toEqual({v: 1, id: 'r-2', result: {not_found: true}})
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(server.messages).toHaveLength(1)
  })

  it('maps errors to code and truncated message without details', async () => {
    let call = 0
    const client = await openDirect({
      resolvePackage: () => {
        call += 1
        if (call === 1) {
          return Promise.reject(
            new TestbedError('plugin_path_not_found', 'x'.repeat(2000), {
              details: {checkedPaths: ['C:/secret/local/path']}
            })
          )
        }
        if (call === 2) return Promise.reject(new Error('raw internal failure at C:/secret'))
        return Promise.reject(new TestbedError('', 'empty code'))
      }
    })
    const server = client.stub.activeConnection
    if (server === undefined) throw new Error('missing connection')
    server.sendServerRequest('resolvePackage', validParams, 'r-3')
    const first = await server.waitForMessage(0)
    if (first.type !== 'text') throw new Error('expected text')
    const firstReply = JSON.parse(first.data) as {error: {code: string; message: string; details?: unknown}}
    expect(firstReply.error.code).toBe('plugin_path_not_found')
    expect(firstReply.error.message).toBe(`${'x'.repeat(1024)}…`)
    expect(firstReply.error.details).toBeUndefined()
    expect(Object.keys(firstReply.error).sort((left, right) => left.localeCompare(right))).toEqual(['code', 'message'])

    server.sendServerRequest('resolvePackage', validParams, 'r-4')
    const second = await server.waitForMessage(1)
    if (second.type !== 'text') throw new Error('expected text')
    expect(JSON.parse(second.data)).toEqual({
      v: 1,
      id: 'r-4',
      error: {code: 'invalid_package', message: 'local package resolution failed'}
    })

    server.sendServerRequest('resolvePackage', validParams, 'r-5')
    const third = await server.waitForMessage(2)
    if (third.type !== 'text') throw new Error('expected text')
    expect(JSON.parse(third.data)).toEqual({
      v: 1,
      id: 'r-5',
      error: {code: 'invalid_package', message: 'local package resolution failed'}
    })
  })

  it('rejects inconsistent resolver replies as local_package_invalid', async () => {
    let call = 0
    const client = await openDirect({
      resolvePackage: () => {
        call += 1
        if (call === 1) {
          return Promise.resolve({
            found: true,
            header: {id: 'demo.dep', version: '1.0.0', sha256: 'a'.repeat(64), size: 99},
            binary: payload
          })
        }
        if (call === 2) {
          return Promise.resolve({
            found: true,
            header: {id: '', version: '1.0.0', sha256: 'a'.repeat(64), size: payload.length},
            binary: payload
          })
        }
        return Promise.resolve({
          found: true,
          header: {id: 'demo.dep', version: '1.0.0', sha256: 'A'.repeat(64), size: payload.length},
          binary: payload
        })
      }
    })
    const server = client.stub.activeConnection
    if (server === undefined) throw new Error('missing connection')
    for (let index = 0; index < 3; index += 1) {
      server.sendServerRequest('resolvePackage', validParams, `r-bad-${String(index)}`)
      const message = await server.waitForMessage(index)
      if (message.type !== 'text') throw new Error('expected text')
      expect(JSON.parse(message.data)).toEqual({
        v: 1,
        id: `r-bad-${String(index)}`,
        error: {code: 'local_package_invalid', message: 'local package reply is invalid'}
      })
    }
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(server.messages).toHaveLength(3)
  })

  it('times out slowly resolving packages and ignores late results', async () => {
    const gate = deferred<ResolveReply>()
    let calls = 0
    const client = await openDirect({
      resolveTimeoutMs: 40,
      resolvePackage: () => {
        calls += 1
        return calls === 1 ? gate.promise : Promise.resolve(validReply)
      }
    })
    const server = client.stub.activeConnection
    if (server === undefined) throw new Error('missing connection')
    server.sendServerRequest('resolvePackage', validParams, 'r-slow')
    const timeoutMessage = await server.waitForMessage(0)
    if (timeoutMessage.type !== 'text') throw new Error('expected text')
    expect(JSON.parse(timeoutMessage.data)).toMatchObject({
      v: 1,
      id: 'r-slow',
      error: {code: 'resolve_timeout'}
    })
    gate.resolve(validReply)
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(server.messages).toHaveLength(1)
    server.sendServerRequest('resolvePackage', validParams, 'r-next')
    const next = await server.waitForMessage(1)
    if (next.type !== 'text') throw new Error('expected text')
    expect(JSON.parse(next.data)).toMatchObject({v: 1, id: 'r-next', result: {id: 'demo.dep'}})
    const nextBinary = await server.waitForMessage(2)
    expect(nextBinary.type).toBe('binary')
  })

  it('rejects concurrent resolvePackage requests while one is in flight', async () => {
    const gate = deferred<ResolveReply>()
    let calls = 0
    const client = await openDirect({
      resolvePackage: () => {
        calls += 1
        if (calls === 1) return gate.promise
        return Promise.resolve(validReply)
      }
    })
    const server = client.stub.activeConnection
    if (server === undefined) throw new Error('missing connection')
    server.sendServerRequest('resolvePackage', validParams, 'r-a')
    await waitUntil(() => calls === 1)
    server.sendServerRequest('resolvePackage', {...validParams, id: 'demo.other'}, 'r-b')
    const conflict = await server.waitForMessage(0)
    if (conflict.type !== 'text') throw new Error('expected text')
    expect(JSON.parse(conflict.data)).toMatchObject({
      v: 1,
      id: 'r-b',
      error: {code: 'invalid_request'}
    })
    gate.resolve(validReply)
    const result = await server.waitForMessage(1)
    if (result.type !== 'text') throw new Error('expected text')
    expect(JSON.parse(result.data)).toMatchObject({v: 1, id: 'r-a', result: {id: 'demo.dep'}})
    const binary = await server.waitForMessage(2)
    expect(binary.type).toBe('binary')
  })
})
