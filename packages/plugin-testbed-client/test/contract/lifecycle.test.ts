import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, it} from 'vitest'
import {createTestbed, isTestbedError, TestbedError, type ReadyRecord} from '../../src/index.js'
import {StubTestbed, startStub, type StubHandler, type StubOptions} from '../helpers/stub-server.js'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup()
    } catch {
      // Best-effort test cleanup.
    }
  }
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'testbed-client-test-'))
  cleanups.push(() => rm(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 50}))
  return dir
}

async function withStub(options: StubOptions = {}): Promise<{stub: StubTestbed; tokenFile: string}> {
  const dir = await tempDir()
  const tokenFile = join(dir, 'control.token')
  const stub = await startStub({...options, tokenFile})
  cleanups.push(() => stub.stop())
  return {stub, tokenFile}
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<TestbedError> {
  try {
    await promise
  } catch (error) {
    expect(isTestbedError(error)).toBe(true)
    if (!isTestbedError(error)) throw error
    expect(error.code).toBe(code)
    return error
  }
  throw new Error(`expected TestbedError ${code}`)
}

function handlers(entries: Record<string, StubHandler>): Record<string, StubHandler> {
  return entries
}

describe('testbed client connection and lifecycle (contract)', () => {
  it('attaches with a one-time token, reads hello and rotates the token after close', async () => {
    const {stub, tokenFile} = await withStub({hostVersion: '1.2.3', sessionId: 'session-a'})
    const testbed = await createTestbed({
      endpoint: {ws: stub.ws, tokenFile},
      env: {
        hostVersion: '1.2.3',
        offline: true,
        cacheDir: stub.environment.cacheDir,
        cacheMaxBytes: stub.environment.cacheMaxBytes
      }
    })
    cleanups.push(() => testbed.close())
    const session = await testbed.openSession({reset: false})
    expect(session.sessionId).toBe('session-a')
    expect(session.hello.hostVersion).toBe('1.2.3')
    expect(session.hello.environment.offline).toBe(true)
    expect(stub.handshakeCount).toBe(1)
    await expect(readFile(tokenFile, 'utf8')).rejects.toMatchObject({code: 'ENOENT'})
    const firstRequests = stub.activeConnection?.requests.map(request => request.method) ?? []
    expect(firstRequests).toEqual([])
    await session.close()
    expect(session.isClosed).toBe(true)
    expect(stub.token).toBeDefined()
    expect(await readFile(tokenFile, 'utf8')).toBe(stub.token)
    const second = await testbed.openSession({reset: false})
    expect(second.sessionId).toBe('session-a')
    expect(stub.handshakeCount).toBe(2)
    await second.close()
    await testbed.close()
  })

  it('passes through HTTP auth errors from the handshake', async () => {
    const {stub} = await withStub()
    const missing = await createTestbed({endpoint: {ws: stub.ws}})
    cleanups.push(() => missing.close())
    await expectCode(missing.openSession({reset: false}), 'auth_required')

    const dir = await tempDir()
    const wrong = join(dir, 'wrong.token')
    await writeFile(wrong, 'not-the-token', 'utf8')
    const bad = await createTestbed({endpoint: {ws: stub.ws, tokenFile: wrong}})
    cleanups.push(() => bad.close())
    await expectCode(bad.openSession({reset: false}), 'invalid_token')
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expectCode(bad.openSession({reset: false}), 'invalid_token')
    }
    // Five failures total; the next handshake is rate limited even with a valid token.
    const fifth = await expectCode(bad.openSession({reset: false}), 'invalid_token')
    expect(fifth.code).toBe('invalid_token')
    const validTokenFile = join(dir, 'valid.token')
    await writeFile(validTokenFile, stub.token ?? '', 'utf8')
    const limited = await createTestbed({endpoint: {ws: stub.ws, tokenFile: validTokenFile}})
    cleanups.push(() => limited.close())
    const limitedError = await expectCode(limited.openSession({reset: false}), 'invalid_token')
    expect(limitedError.message).toContain('too many')
  })

  it('returns busy for a second active connection while the first session is open', async () => {
    const {stub, tokenFile} = await withStub()
    const dir = await tempDir()
    // The host consumes tokenFile on the first accepted handshake, so the
    // competing client needs its own copy to reach the busy admission check.
    const competingTokenFile = join(dir, 'competing.token')
    await writeFile(competingTokenFile, stub.token ?? '', 'utf8')
    const first = await createTestbed({endpoint: {ws: stub.ws, tokenFile}})
    const second = await createTestbed({endpoint: {ws: stub.ws, tokenFile: competingTokenFile}})
    cleanups.push(() => first.close())
    cleanups.push(() => second.close())
    const session = await first.openSession({reset: false})
    await expectCode(second.openSession({reset: false}), 'busy')
    await session.close()
    // Closing rotates the token; the client re-reads its token file on each open.
    await writeFile(competingTokenFile, stub.token ?? '', 'utf8')
    const reopened = await second.openSession({reset: false})
    await reopened.close()
  })

  it('surfaces a pre-hello error envelope instead of a generic connection error', async () => {
    const {stub, tokenFile} = await withStub({
      beforeHelloError: {code: 'invalid_token', message: 'too many invalid authentication attempts'}
    })
    const testbed = await createTestbed({endpoint: {ws: stub.ws, tokenFile}})
    cleanups.push(() => testbed.close())
    const error = await expectCode(testbed.openSession({reset: false}), 'invalid_token')
    expect(error.message).toContain('too many')
  })

  it('validates hello contract, hostVersion and environment assertions', async () => {
    const {stub, tokenFile} = await withStub({hostVersion: '2.0.0'})
    const mismatch = await createTestbed({
      endpoint: {ws: stub.ws, tokenFile},
      env: {hostVersion: '1.0.0'}
    })
    cleanups.push(() => mismatch.close())
    const hostError = await expectCode(mismatch.openSession({reset: false}), 'environment_mismatch')
    expect((hostError.details as {field: string}).field).toBe('hostVersion')

    const offline = await createTestbed({
      endpoint: {ws: stub.ws, tokenFile},
      env: {offline: false}
    })
    cleanups.push(() => offline.close())
    const offlineError = await expectCode(offline.openSession({reset: false}), 'environment_mismatch')
    expect((offlineError.details as {field: string}).field).toBe('offline')

    const cache = await createTestbed({
      endpoint: {ws: stub.ws, tokenFile},
      env: {cacheDir: 'C:/different-cache'}
    })
    cleanups.push(() => cache.close())
    expect((await expectCode(cache.openSession({reset: false}), 'environment_mismatch')).code).toBe(
      'environment_mismatch'
    )

    const badContractStub = await withStub({contract: 'bilimusic.plugin-testbed/999'})
    const contractTestbed = await createTestbed({
      endpoint: {ws: badContractStub.stub.ws, tokenFile: badContractStub.tokenFile}
    })
    cleanups.push(() => contractTestbed.close())
    await expectCode(contractTestbed.openSession({reset: false}), 'contract_mismatch')
  })

  it('resolves ready files and rejects invalid or missing records', async () => {
    const {stub} = await withStub()
    const dir = await tempDir()
    const readyFile = join(dir, 'ready.json')
    stub.writeReadyFile(readyFile)
    const attached = await createTestbed({endpoint: {readyFile}})
    cleanups.push(() => attached.close())
    const session = await attached.openSession({reset: false})
    expect(session.sessionId).toBe(stub.hello.sessionId)
    await session.close()

    await expectCode(createTestbed({endpoint: {readyFile: join(dir, 'missing.json')}}), 'ready_file_not_found')

    const badJson = join(dir, 'bad.json')
    await writeFile(badJson, '{nope', 'utf8')
    await expectCode(createTestbed({endpoint: {readyFile: badJson}}), 'invalid_ready_file')

    const remote = stub.readyRecord()
    // eslint-disable-next-line sonarjs/no-clear-text-protocols -- asserting non-loopback ws endpoints are rejected
    const remoteRecord: ReadyRecord = {...remote, ws: 'ws://192.0.2.1:1234/session'}
    const remoteFile = join(dir, 'remote.json')
    await writeFile(remoteFile, JSON.stringify(remoteRecord), 'utf8')
    await expectCode(createTestbed({endpoint: {readyFile: remoteFile}}), 'invalid_ready_file')
  })

  it('uses BILIMUSIC_PLUGIN_TESTBED_READY_FILE and lets explicit endpoint win', async () => {
    const {stub} = await withStub()
    const dir = await tempDir()
    const readyFile = join(dir, 'ready.json')
    stub.writeReadyFile(readyFile)
    const previous = process.env.BILIMUSIC_PLUGIN_TESTBED_READY_FILE
    process.env.BILIMUSIC_PLUGIN_TESTBED_READY_FILE = readyFile
    cleanups.push(() => {
      if (previous === undefined) delete process.env.BILIMUSIC_PLUGIN_TESTBED_READY_FILE
      else process.env.BILIMUSIC_PLUGIN_TESTBED_READY_FILE = previous
    })
    const fromEnv = await createTestbed()
    cleanups.push(() => fromEnv.close())
    const session = await fromEnv.openSession({reset: false})
    await session.close()

    const explicit = await createTestbed({endpoint: {ws: stub.ws, tokenFile: stub.tokenFile}})
    cleanups.push(() => explicit.close())
    const explicitSession = await explicit.openSession({reset: false})
    expect(stub.handshakeCount).toBe(2)
    await explicitSession.close()
  })

  it('discovers live instances by runDir/dataDir and handles ambiguity and selection', async () => {
    const one = await withStub({instanceId: 'inst-b'})
    const two = await withStub({instanceId: 'inst-a'})
    const dir = await tempDir()
    const instancesDir = join(dir, 'run', 'instances')
    await mkdir(instancesDir, {recursive: true})
    const writeRecord = async (name: string, record: ReadyRecord): Promise<void> => {
      await writeFile(join(instancesDir, name), JSON.stringify(record), 'utf8')
    }
    await writeRecord('one.json', one.stub.readyRecord())
    await writeRecord('two.json', two.stub.readyRecord())
    await writeFile(join(instancesDir, 'broken.json'), '{broken', 'utf8')
    await writeRecord('wrong-contract.json', {...one.stub.readyRecord(), contract: 'bilimusic.plugin-testbed/2'})
    await writeRecord('dead.json', {
      ...one.stub.readyRecord(),
      instanceId: 'inst-dead',
      ws: 'ws://127.0.0.1:1/session'
    })
    const env = {dataDir: dir}
    const error = await expectCode(createTestbed({env}), 'instance_ambiguous')
    expect((error.details as {instanceIds: string[]}).instanceIds).toEqual(['inst-a', 'inst-b'])

    const selected = await createTestbed({env: {...env, instanceId: 'inst-b'}})
    cleanups.push(() => selected.close())
    const session = await selected.openSession({reset: false})
    expect(session.sessionId).toBe(one.stub.hello.sessionId)
    await session.close()

    await expectCode(createTestbed({env: {...env, instanceId: 'inst-missing'}}), 'instance_not_found')
  })

  it('rejects target/root changes without an enter reset and applies reset on enter/exit', async () => {
    const {stub, tokenFile} = await withStub()
    const stateHandler: StubHandler = () => ({
      result: {
        catalog: null,
        installed: [{id: 'demo.one'}, {id: 'demo.two'}],
        active: ['demo.two', 'demo.three'],
        mcp: null
      }
    })
    const uninstallHandler: StubHandler = params => {
      const id = (params as {id: string}).id
      if (id === 'demo.one') return {result: {ok: true, id}}
      if (id === 'demo.two') return {error: {code: 'not_installed', message: 'not installed'}}
      return {result: {ok: true, id}}
    }
    stub.setHandler('state', stateHandler)
    stub.setHandler('uninstall', uninstallHandler)
    const testbed = await createTestbed({
      endpoint: {ws: stub.ws, tokenFile},
      target: 'project-a/plugin'
    })
    cleanups.push(() => testbed.close())

    await expectCode(testbed.openSession({target: 'project-a/other', reset: false}), 'target_change_requires_reset')
    await expectCode(testbed.openSession({target: 'project-a/other', reset: 'exit'}), 'target_change_requires_reset')
    await expectCode(testbed.openSession({root: 'elsewhere', reset: false}), 'target_change_requires_reset')
    expect(stub.handshakeCount).toBe(0)

    const session = await testbed.openSession({target: 'project-a/other', reset: 'both'})
    expect(stub.handshakeCount).toBe(1)
    const connection = stub.activeConnection
    expect(connection?.requests.map(request => request.method)).toEqual([
      'state',
      'uninstall',
      'uninstall',
      'uninstall'
    ])
    expect(connection?.requests.slice(1).map(request => request.params)).toEqual([
      {id: 'demo.one', retainPrivate: false},
      {id: 'demo.three', retainPrivate: false},
      {id: 'demo.two', retainPrivate: false}
    ])
    await session.close()
    expect(connection?.requests.slice(4).map(request => request.method)).toEqual([
      'state',
      'uninstall',
      'uninstall',
      'uninstall'
    ])
  })

  it('skips reset requests with reset:false and propagates reset failures', async () => {
    const {stub, tokenFile} = await withStub()
    const testbed = await createTestbed({endpoint: {ws: stub.ws, tokenFile}})
    cleanups.push(() => testbed.close())
    const session = await testbed.openSession({reset: false})
    expect(stub.activeConnection?.requests).toEqual([])
    await session.close()
    expect(stub.allConnections[0]?.requests).toEqual([])

    const failing = await withStub({
      handlers: handlers({
        state: () => ({result: {catalog: null, installed: [{id: 'demo.fail'}], active: [], mcp: null}}),
        uninstall: () => ({error: {code: 'storage_error', message: 'cannot remove'}})
      })
    })
    const failed = await createTestbed({endpoint: {ws: failing.stub.ws, tokenFile: failing.tokenFile}})
    cleanups.push(() => failed.close())
    const error = await expectCode(failed.openSession({reset: 'enter'}), 'storage_error')
    expect(error.message).toBe('cannot remove')
    expect(failing.stub.active).toBe(false)
  })

  it('shuts down with the requested exit code and validates shutdown arguments', async () => {
    const {stub, tokenFile} = await withStub()
    const testbed = await createTestbed({endpoint: {ws: stub.ws, tokenFile}})
    cleanups.push(() => testbed.close())
    const session = await testbed.openSession({reset: false})
    await expectCode(session.shutdown(-1), 'invalid_argument')
    await expectCode(session.shutdown(126), 'invalid_argument')
    await expectCode(session.shutdown(1.5), 'invalid_argument')
    await session.shutdown(7)
    expect(stub.stopped).toBe(true)
    expect(stub.activeConnection?.requests).toEqual([expect.objectContaining({method: 'shutdown', params: {code: 7}})])
    expect(session.isClosed).toBe(true)
    await expectCode(session.shutdown(0), 'session_closed')
  })
})
