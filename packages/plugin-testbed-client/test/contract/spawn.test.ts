import {access, mkdtemp, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach, describe, expect, it} from 'vitest'
import {createTestbed, isTestbedError, TESTBED_CONTRACT, type TestbedError} from '../../src/index.js'
import {isProcessAlive} from '../../src/ready.js'
import {StubTestbed, startStub, type StubOptions} from '../helpers/stub-server.js'

const fakeScript = fileURLToPath(new URL('../helpers/fake-testbed.mjs', import.meta.url))
const cleanups: Array<() => Promise<void> | void> = []
const envKeys = [
  'BILIMUSIC_PLUGIN_TESTBED',
  'BILIMUSIC_PLUGIN_TESTBED_DATA_DIR',
  'BILIMUSIC_PLUGIN_TESTBED_CONTRACT',
  'BILIMUSIC_PLUGIN_TESTBED_OFFLINE',
  'BILIMUSIC_PLUGIN_TESTBED_PARENT_PID',
  'BILIMUSIC_PLUGIN_TESTBED_READY_FILE',
  'FAKE_TESTBED_MARKER',
  'FAKE_TESTBED_MODE',
  'FAKE_TESTBED_EXIT_CODE',
  'FAKE_TESTBED_WS',
  'FAKE_TESTBED_TOKEN_FILE',
  'FAKE_TESTBED_HOST_VERSION',
  'FAKE_TESTBED_OFFLINE',
  'FAKE_TESTBED_STAY',
  'FAKE_TESTBED_WATCH_HEALTH',
  'FAKE_TESTBED_EXIT_AFTER_READY',
  'FAKE_TESTBED_GRANDCHILD'
]
const savedEnv = new Map<string, string | undefined>()

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup()
    } catch {
      // Best-effort cleanup.
    }
  }
  for (const key of envKeys) {
    const previous = savedEnv.get(key)
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  }
  savedEnv.clear()
})

function setEnv(key: string, value: string | undefined): void {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key])
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'testbed-spawn-test-'))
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

interface LaunchMarker {
  pid: number
  grandchildPid?: number
  profile: string | undefined
  args: string[]
  env: {
    contract?: string
    readyFile?: string
    parentPid?: string
    offline?: string
    mode?: string
  }
}

async function readMarker(path: string): Promise<LaunchMarker> {
  return JSON.parse(await readFile(path, 'utf8')) as LaunchMarker
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function waitUntil(predicate: () => boolean, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise(resolve => {
      setTimeout(resolve, 25)
    })
  }
  return predicate()
}

function configureFake(overrides: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(overrides)) setEnv(key, value)
}

describe('testbed spawning and cleanup (contract)', {timeout: 15_000}, () => {
  it('spawns a testbed executable, isolates the profile and removes its temp workspace', async () => {
    const {stub, tokenFile} = await withStub({hostVersion: '3.1.4'})
    const markerDir = await tempDir()
    const markerPath = join(markerDir, 'launch.json')
    configureFake({
      FAKE_TESTBED_WS: stub.ws,
      FAKE_TESTBED_TOKEN_FILE: tokenFile,
      FAKE_TESTBED_HOST_VERSION: '3.1.4',
      FAKE_TESTBED_MARKER: markerPath,
      FAKE_TESTBED_WATCH_HEALTH: '1',
      FAKE_TESTBED_OFFLINE: '1'
    })
    // Stale host variables in the parent must not leak into the child.
    setEnv('BILIMUSIC_PLUGIN_TESTBED', '1')
    setEnv('BILIMUSIC_PLUGIN_TESTBED_DATA_DIR', join(markerDir, 'wrong-data'))
    setEnv('BILIMUSIC_PLUGIN_TESTBED_CONTRACT', 'wrong/contract')
    setEnv('BILIMUSIC_PLUGIN_TESTBED_OFFLINE', '0')
    const testbed = await createTestbed({
      env: {testbed: {command: process.execPath, args: [fakeScript]}, offline: true},
      readyTimeoutMs: 3000
    })
    cleanups.push(() => testbed.close())
    const marker = await readMarker(markerPath)
    const tempWorkspace = dirname(marker.env.readyFile ?? '')
    expect(marker.env.contract).toBe(TESTBED_CONTRACT)
    expect(marker.env.parentPid).toBe(String(process.pid))
    expect(marker.env.offline).toBe('1')
    expect(marker.env.mode).toBeUndefined()
    expect(marker.args.slice(-2)).toEqual(['--profile', marker.profile])
    expect(marker.profile).toBe(join(tempWorkspace, 'profile'))
    expect(await exists(join(marker.profile ?? '', 'profile-marker.txt'))).toBe(true)

    const session = await testbed.openSession({reset: false})
    expect(session.hello.hostVersion).toBe('3.1.4')
    await testbed.close()
    expect(await exists(tempWorkspace)).toBe(false)
    expect(await waitUntil(() => !isProcessAlive(marker.pid))).toBe(true)
  })

  it('keeps an explicit dataDir profile and spawn ignores the ready-file environment', async () => {
    const {stub, tokenFile} = await withStub()
    const dir = await tempDir()
    const dataDir = join(dir, 'kept-profile')
    const markerPath = join(dir, 'launch.json')
    configureFake({
      FAKE_TESTBED_WS: stub.ws,
      FAKE_TESTBED_TOKEN_FILE: tokenFile,
      FAKE_TESTBED_MARKER: markerPath,
      FAKE_TESTBED_WATCH_HEALTH: '1',
      FAKE_TESTBED_OFFLINE: undefined
    })
    const unrelatedReadyFile = join(dir, 'unrelated-ready.json')
    setEnv('BILIMUSIC_PLUGIN_TESTBED_READY_FILE', unrelatedReadyFile)
    const testbed = await createTestbed({
      env: {endpoint: 'spawn', testbed: {command: process.execPath, args: [fakeScript]}, dataDir, offline: true},
      readyTimeoutMs: 3000
    })
    cleanups.push(() => testbed.close())
    const marker = await readMarker(markerPath)
    const tempWorkspace = dirname(marker.env.readyFile ?? '')
    expect(marker.profile).toBe(resolve(dataDir))
    expect(marker.env.offline).toBe('1')
    expect(tempWorkspace).not.toBe(resolve(dataDir))
    const session = await testbed.openSession({reset: false})
    expect(session.sessionId).toBe(stub.hello.sessionId)
    await testbed.close()
    expect(await exists(join(dataDir, 'profile-marker.txt'))).toBe(true)
    expect(await exists(tempWorkspace)).toBe(false)
  })

  it('reports launch failures, invalid ready files and ready timeouts without leaving processes', async () => {
    const dir = await tempDir()
    await expectCode(createTestbed({env: {dataDir: dir}}), 'testbed_unavailable')
    const directoryError = await expectCode(createTestbed({env: {testbed: dir}}), 'testbed_unavailable')
    expect(directoryError.message).toContain('D-38')

    const markerPath = join(dir, 'early.json')
    configureFake({FAKE_TESTBED_MODE: 'exit-early', FAKE_TESTBED_EXIT_CODE: '3', FAKE_TESTBED_MARKER: markerPath})
    const early = await expectCode(
      createTestbed({env: {testbed: {command: process.execPath, args: [fakeScript]}}}),
      'spawn_failed'
    )
    expect(early.details).toEqual({exitCode: 3})
    const earlyMarker = await readMarker(markerPath)
    expect(await exists(dirname(earlyMarker.env.readyFile ?? ''))).toBe(false)

    const timeoutMarkerPath = join(dir, 'timeout.json')
    configureFake({
      FAKE_TESTBED_MODE: 'timeout',
      FAKE_TESTBED_MARKER: timeoutMarkerPath,
      FAKE_TESTBED_EXIT_CODE: undefined
    })
    await expectCode(
      createTestbed({
        env: {testbed: {command: process.execPath, args: [fakeScript]}},
        readyTimeoutMs: 250
      }),
      'ready_timeout'
    )
    const timeoutMarker = await readMarker(timeoutMarkerPath)
    expect(await exists(dirname(timeoutMarker.env.readyFile ?? ''))).toBe(false)
    expect(await waitUntil(() => !isProcessAlive(timeoutMarker.pid))).toBe(true)

    const invalidMarkerPath = join(dir, 'invalid.json')
    configureFake({
      FAKE_TESTBED_MODE: 'invalid-ready',
      FAKE_TESTBED_MARKER: invalidMarkerPath,
      FAKE_TESTBED_STAY: '1'
    })
    await expectCode(
      createTestbed({env: {testbed: {command: process.execPath, args: [fakeScript]}}}),
      'invalid_ready_file'
    )
    const invalidMarker = await readMarker(invalidMarkerPath)
    expect(await exists(dirname(invalidMarker.env.readyFile ?? ''))).toBe(false)
    expect(await waitUntil(() => !isProcessAlive(invalidMarker.pid))).toBe(true)
  })

  it('terminates the spawned process tree when closing without an open session', async () => {
    const {stub, tokenFile} = await withStub()
    const dir = await tempDir()
    const markerPath = join(dir, 'tree.json')
    configureFake({
      FAKE_TESTBED_WS: stub.ws,
      FAKE_TESTBED_TOKEN_FILE: tokenFile,
      FAKE_TESTBED_MARKER: markerPath,
      FAKE_TESTBED_STAY: '1',
      FAKE_TESTBED_GRANDCHILD: '1'
    })
    const testbed = await createTestbed({
      env: {testbed: {command: process.execPath, args: [fakeScript]}},
      readyTimeoutMs: 3000
    })
    const marker = await readMarker(markerPath)
    expect(marker.grandchildPid).toBeTypeOf('number')
    const grandchildPid = marker.grandchildPid ?? 0
    expect(isProcessAlive(marker.pid)).toBe(true)
    expect(isProcessAlive(grandchildPid)).toBe(true)
    await testbed.close()
    expect(await exists(dirname(marker.env.readyFile ?? ''))).toBe(false)
    expect(await waitUntil(() => !isProcessAlive(marker.pid))).toBe(true)
    expect(await waitUntil(() => !isProcessAlive(grandchildPid))).toBe(true)
  })
})
