import {inspect} from 'node:util'
import {afterEach, describe, expect, it} from 'vitest'
import {FRAME_LIMIT, HIDE_DEEP, isHiddenDeep, isTestbedError, type HiddenDeep, type Raw} from '../../src/index.js'
import {openStubClient} from '../helpers/client.js'
import type {StubClient} from '../helpers/client.js'

const clients: StubClient[] = []

afterEach(async () => {
  while (clients.length > 0) await clients.pop()?.close()
})

async function track(client: Promise<StubClient>): Promise<StubClient> {
  const opened = await client
  clients.push(opened)
  return opened
}

function sentinelAt(value: Raw, ...keys: Array<string | number>): HiddenDeep {
  let current: Raw = value
  for (const key of keys) {
    if (typeof key === 'number') {
      current = (current as Raw[])[key] as Raw
    } else {
      current = (current as Record<string, Raw>)[key] as Raw
    }
  }
  if (!isHiddenDeep(current)) throw new Error('expected hidden-deep sentinel')
  return current
}

describe('session.eval', () => {
  it('sends resolved defaults and applies option precedence', async () => {
    const client = await track(
      openStubClient({
        testbed: {evalConfig: {maxDepth: 4, maxLength: 5000}},
        session: {evalConfig: {maxDepth: 6}},
        stub: {
          capabilities: {eval: true},
          handlers: {
            eval: () => ({result: {value: {ready: true}, hideDeep: []}})
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    const value = await session.eval<{ready: true}>('({ready: true})')
    expect(value).toEqual({ready: true})
    const request = client.stub.activeConnection?.requests[0]
    expect(request?.method).toBe('eval')
    expect(request?.params).toEqual({
      expression: '({ready: true})',
      timeoutMs: 2000,
      maxDepth: 6,
      maxLength: 5000
    })

    await session.eval('x', {plugin: 'demo.target', timeoutMs: 500, maxDepth: 3, maxLength: 200})
    const second = client.stub.activeConnection?.requests[1]
    expect(second?.params).toEqual({
      expression: 'x',
      plugin: 'demo.target',
      timeoutMs: 500,
      maxDepth: 3,
      maxLength: 200
    })
  })

  it('uses core defaults without any configured evalConfig', async () => {
    const client = await track(
      openStubClient({
        stub: {handlers: {eval: () => ({result: {value: 1, hideDeep: []}})}}
      })
    )
    await client.session?.eval('1')
    expect(client.stub.activeConnection?.requests[0]?.params).toEqual({
      expression: '1',
      timeoutMs: 2000,
      maxDepth: 5,
      maxLength: FRAME_LIMIT
    })
    expect(await client.session?.eval('1')).toBe(1)
  })

  it('restores hidden-deep sentinels with escaped JSON pointers and sentinel semantics', async () => {
    const value = {
      a: {'x/y': {'m~n': [null, {b: null}]}},
      untouched: {ok: true}
    }
    const hideDeep = ['/a/x~1y/m~0n/0', '/a/x~1y/m~0n/1/b']
    const client = await track(
      openStubClient({
        stub: {
          handlers: {
            eval: () => ({result: {value, hideDeep}})
          }
        }
      })
    )
    const result = await client.session?.eval('expr')
    if (result === undefined) throw new Error('missing result')
    const root = result as Record<string, Raw>
    expect(Object.keys(root).sort((left, right) => left.localeCompare(right))).toEqual(['a', 'untouched'])
    expect(root.untouched).toEqual({ok: true})
    expect(Object.hasOwn(root, 'hideDeep')).toBe(false)
    const first = sentinelAt(root, 'a', 'x/y', 'm~n', 0)
    const second = sentinelAt(root, 'a', 'x/y', 'm~n', 1, 'b')
    expect(isHiddenDeep(first)).toBe(true)
    expect(first.path).toBe(hideDeep[0])
    expect(second.path).toBe(hideDeep[1])
    expect(first.reason).toBe('maxDepth')
    expect(first[HIDE_DEEP]).toBe(true)
    expect(String(first)).toBe('<hideDeep>')
    expect(`${first as unknown as string}`).toBe('<hideDeep>')
    expect(first.toString()).toBe('<hideDeep>')
    expect(first.toJSON()).toBe('<hideDeep>')
    expect(JSON.stringify(first)).toBe('"<hideDeep>"')
    expect(inspect(first)).toBe('<hideDeep>')
    expect(JSON.stringify({nested: first})).toBe('{"nested":"<hideDeep>"}')
    expect((first as unknown as {then?: unknown}).then).toBeUndefined()
    expect(await Promise.resolve(first)).toBe(first)
    expect(() => structuredClone(first)).toThrow()
    expect(() => (first as unknown as Record<string, unknown>).data).toThrow(
      expect.objectContaining({code: 'hide_deep_access'})
    )
    try {
      const data = (first as unknown as Record<string, unknown>).data
      throw new Error(`expected hide_deep_access, got ${String(data)}`)
    } catch (error) {
      expect(isTestbedError(error)).toBe(true)
      if (isTestbedError(error)) {
        expect(error.code).toBe('hide_deep_access')
        expect(error.details).toEqual({path: hideDeep[0], property: 'data'})
      }
    }
    expect(() => Number(first)).toThrow(expect.objectContaining({code: 'hide_deep_access'}))
    expect(isHiddenDeep({path: '/a', reason: 'maxDepth'})).toBe(false)
    expect(isHiddenDeep(null)).toBe(false)
  })

  it('accepts canonical success frames and forwards failure frames and remote errors', async () => {
    let mode: 'canonical' | 'frame-error' | 'wire-error' = 'canonical'
    const client = await track(
      openStubClient({
        stub: {
          handlers: {
            eval: (_params, connection, request) => {
              if (mode === 'canonical') return {result: {value: 'canonical', hideDeep: []}}
              if (mode === 'frame-error') {
                return {
                  result: {
                    ok: false,
                    error: {code: 'eval_error', message: 'boom', details: {line: 1}}
                  }
                }
              }
              connection.sendError(request.id, 'eval_timeout', 'timed out', {timeoutMs: 10})
              return {result: undefined}
            }
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    expect(await session.eval('canonical')).toBe('canonical')
    mode = 'frame-error'
    await expect(session.eval('boom')).rejects.toMatchObject({
      code: 'eval_error',
      message: 'boom',
      details: {line: 1}
    })
    mode = 'wire-error'
    await expect(session.eval('slow')).rejects.toMatchObject({
      code: 'eval_timeout',
      message: 'timed out',
      details: {timeoutMs: 10}
    })
  })

  it('rejects oversized results with exact estimatedLength details', async () => {
    const value = 'hello'
    const hideDeep: string[] = []
    const exact = Buffer.byteLength(JSON.stringify({value, hideDeep}), 'utf8')
    const client = await track(
      openStubClient({
        testbed: {evalConfig: {maxLength: exact + 20}},
        stub: {
          handlers: {
            eval: () => ({result: {value, hideDeep}})
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    await expect(session.eval('value', {maxLength: exact - 1})).rejects.toMatchObject({
      code: 'eval_result_too_large',
      details: {estimatedLength: exact, maxLength: exact - 1}
    })
    expect(await session.eval('value', {maxLength: exact})).toBe('hello')
    await expect(session.eval('value', {maxLength: 4})).rejects.toMatchObject({
      code: 'eval_result_too_large',
      details: {maxLength: 4}
    })
  })

  it('counts truncated pointer metadata toward maxLength', async () => {
    const value = {a: null}
    const hideDeep = ['/a']
    const exact = Buffer.byteLength(JSON.stringify({value, hideDeep}), 'utf8')
    const client = await track(
      openStubClient({
        stub: {handlers: {eval: () => ({result: {value, hideDeep}})}}
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    await expect(session.eval('x', {maxLength: exact - 1})).rejects.toMatchObject({
      code: 'eval_result_too_large',
      details: {estimatedLength: exact}
    })
    const result = await session.eval('x', {maxLength: exact})
    expect(isHiddenDeep(result)).toBe(false)
    expect(isHiddenDeep((result as {a: unknown}).a)).toBe(true)
  })

  it('validates eval arguments locally without sending requests', async () => {
    const client = await track(openStubClient())
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    const invalidCalls: Array<() => Promise<unknown>> = [
      () => session.eval(123 as unknown as string),
      () => session.eval('x', {unknown: true} as never),
      () => session.eval('x', {plugin: 'Not Valid'}),
      () => session.eval('x', {timeoutMs: 0}),
      () => session.eval('x', {timeoutMs: 10001}),
      () => session.eval('x', {timeoutMs: 1.5}),
      () => session.eval('x', {maxDepth: 1}),
      () => session.eval('x', {maxDepth: 2.5}),
      () => session.eval('x', {maxLength: 0}),
      () => session.eval('x', {maxLength: FRAME_LIMIT + 1})
    ]
    for (const call of invalidCalls) {
      await expect(call()).rejects.toMatchObject({code: 'invalid_argument'})
    }
    expect(client.stub.activeConnection?.requests).toEqual([])
  })

  it('rejects malformed results and invalid hideDeep metadata as protocol errors', async () => {
    const responses: unknown[] = [
      null,
      {},
      {value: 1},
      {hideDeep: []},
      {value: 1, hideDeep: 'not-array'},
      {value: 1, hideDeep: [1]},
      {value: 1, hideDeep: ['']},
      {value: 1, hideDeep: ['missing-slash']},
      {value: 1, hideDeep: ['/a', '/a']},
      {value: {a: 1}, hideDeep: ['/a']},
      {value: {a: null}, hideDeep: ['/a/b']},
      {value: {a: null}, hideDeep: ['/a~2']},
      {value: [null], hideDeep: ['/2']},
      {value: [null], hideDeep: ['/01']},
      {value: undefined, hideDeep: []}
    ]
    let index = 0
    const client = await track(
      openStubClient({
        stub: {
          handlers: {
            eval: () => ({result: responses[index++]})
          }
        }
      })
    )
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    for (let count = 0; count < responses.length; count += 1) {
      await expect(session.eval('bad')).rejects.toMatchObject({code: 'protocol_error'})
    }
    const malformedErrors: unknown[] = [{ok: false}, {ok: false, error: {code: 1, message: 'bad'}}, {error: 'nope'}]
    for (const error of malformedErrors) {
      responses.length = 0
      responses.push(error)
      index = 0
      await expect(session.eval('bad')).rejects.toMatchObject({code: 'protocol_error'})
    }
    await expect(session.eval('x')).rejects.toMatchObject({code: 'protocol_error'})
  })

  it('validates evalConfig at testbed creation and session open', async () => {
    await expect(track(openStubClient({testbed: {evalConfig: {maxDepth: 1}}}))).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    const client = await track(openStubClient({testbed: {evalConfig: {maxDepth: 3}}, skipOpen: true}))
    await expect(client.testbed.openSession({reset: false, evalConfig: {maxDepth: 1}})).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(client.testbed.openSession({reset: false, evalConfig: {unknown: 1} as never})).rejects.toMatchObject({
      code: 'invalid_argument'
    })
  })

  it('rejects eval after the session is closed', async () => {
    const client = await track(openStubClient())
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    await session.close()
    await expect(session.eval('1')).rejects.toMatchObject({code: 'session_closed'})
  })
})
