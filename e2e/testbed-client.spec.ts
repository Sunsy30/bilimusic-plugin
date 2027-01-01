import {createHash} from 'node:crypto'
import {access, readFile, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'
import {
  createTestbed,
  defineE2eEnvironmentConfig,
  isHiddenDeep,
  isTestbedError,
  TESTBED_CONTRACT,
  type Raw,
  type Session,
  type TestbedError
} from '../packages/plugin-testbed-client/src/index.js'
import {AndroidHostAdapter} from '../packages/plugin-testbed-client/src/hosts/android/host.js'
import {isProcessAlive} from '../packages/plugin-testbed-client/src/ready.js'
import {createTestbedWithAdapters} from '../packages/plugin-testbed-client/src/testbed.js'
import {applyResult, openStubClient} from '../packages/plugin-testbed-client/test/helpers/client.js'
import {createFakeAndroid} from '../packages/plugin-testbed-client/test/helpers/fake-android.js'
import {
  makeTempDir,
  pluginBytes,
  removeDir,
  writeConfigModule,
  writePluginBuild,
  writePluginDir
} from '../packages/plugin-testbed-client/test/helpers/fixtures.js'
import {
  startStub,
  type StubHandler,
  type StubTestbed
} from '../packages/plugin-testbed-client/test/helpers/stub-server.js'

const fakeScript = fileURLToPath(
  new URL('../packages/plugin-testbed-client/test/helpers/fake-testbed.mjs', import.meta.url)
)
const realTestbedBin = process.env.BILIMUSIC_TESTBED_BIN
const cleanups: Array<() => unknown> = []
const fakeTestbedEnvPrefix = 'FAKE_TESTBED_'
const savedEnv = new Map<string, string | undefined>()
let inheritedFakeTestbedEnv: Array<[string, string]> = []

beforeEach(() => {
  savedEnv.clear()
  inheritedFakeTestbedEnv = []
  // The fake testbed child inherits process.env, so every FAKE_TESTBED_*
  // variable from the outer shell must be hidden and restored afterwards.
  for (const key of Object.keys(process.env)) {
    if (!key.startsWith(fakeTestbedEnvPrefix)) continue
    const value = process.env[key]
    if (value !== undefined) inheritedFakeTestbedEnv.push([key, value])
    delete process.env[key]
  }
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup()
    } catch {
      // Best-effort cleanup.
    }
  }
  for (const [key, previous] of savedEnv) {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  }
  for (const key of Object.keys(process.env)) {
    if (key.startsWith(fakeTestbedEnvPrefix)) delete process.env[key]
  }
  for (const [key, value] of inheritedFakeTestbedEnv) process.env[key] = value
  savedEnv.clear()
  inheritedFakeTestbedEnv = []
})

async function tempDir(prefix = 'testbed-client-e2e-'): Promise<string> {
  const dir = await makeTempDir(prefix)
  cleanups.push(() => removeDir(dir))
  return dir
}

function setEnv(key: string, value: string | undefined): void {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key])
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

function expectCode(promise: Promise<unknown>, code: string): Promise<TestbedError> {
  return promise.then(
    () => {
      throw new Error(`expected TestbedError ${code}`)
    },
    (error: unknown) => {
      expect(isTestbedError(error)).toBe(true)
      if (!isTestbedError(error)) throw error
      expect(error.code).toBe(code)
      return error
    }
  )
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

function parseJson(path: string): Promise<Record<string, unknown>> {
  return readFile(path, 'utf8').then(text => JSON.parse(text) as Record<string, unknown>)
}

function markerWorkspace(marker: Record<string, unknown>): string {
  const env = marker.env
  if (typeof env !== 'object' || env === null) return ''
  const readyFile = (env as Record<string, unknown>).readyFile
  return typeof readyFile === 'string' ? dirname(readyFile) : ''
}

describe('testbed client full-chain e2e over the stub wire', () => {
  it('auth-token-rotation / busy-single-session / shutdown-exit-code', async () => {
    const client = await openStubClient({
      testbed: {env: {offline: true}},
      stub: {hostVersion: '2.0.0', sessionId: 'e2e-session'}
    })
    try {
      const first = client.session
      if (first === undefined) throw new Error('missing session')
      expect(first.sessionId).toBe('e2e-session')
      await first.close()
      const rotated = await readFile(client.tokenFile, 'utf8')
      expect(rotated).toBe(client.stub.token)

      const rivalDir = await tempDir()
      const rivalTokenFile = join(rivalDir, 'rival.token')
      await writeFile(rivalTokenFile, rotated, 'utf8')
      const second = await client.testbed.openSession({reset: false})
      expect(client.stub.handshakeCount).toBe(2)
      const rival = await createTestbed({
        endpoint: {ws: client.stub.ws, tokenFile: rivalTokenFile},
        env: {offline: true}
      })
      cleanups.push(() => rival.close())
      await expectCode(rival.openSession({reset: false}), 'busy')

      await expectCode(second.shutdown(126), 'invalid_argument')
      await expectCode(second.shutdown(-1), 'invalid_argument')
      await second.shutdown(7)
      expect(client.stub.activeConnection?.requests.at(-1)).toMatchObject({
        method: 'shutdown',
        params: {code: 7}
      })
      expect(second.isClosed).toBe(true)
      await expectCode(second.shutdown(0), 'session_closed')
    } finally {
      await client.close()
    }
  })

  it('resolve-package-adjacent-binary / install-idempotent-changed-false / state-after-revoke', async () => {
    const root = await tempDir()
    const projectDir = join(root, 'project')
    const localDir = join(root, 'local-pkg')
    await writePluginBuild(projectDir, {id: 'demo.target', version: '2.0.0'}, 'production')
    await writePluginDir(localDir, {id: 'demo.local', version: '0.3.2'})
    await writeConfigModule(root, 'bmplugin.config.mjs', {
      dependencies: {'demo.local': {range: '^0.3.0', path: './local-pkg'}}
    })
    const expectedLocal = Buffer.from(pluginBytes({id: 'demo.local', version: '0.3.2'}))
    const revokedState = {
      catalog: null,
      installed: [
        {
          id: 'demo.target',
          version: '2.0.0',
          enabled: false,
          trusted: false,
          compatible: true,
          revoked: true,
          grants: [],
          permissions: []
        }
      ],
      active: [],
      mcp: null
    }
    const resolutions: Array<{id: string; header: Record<string, unknown>; binary?: Buffer}> = []
    const client = await openStubClient({
      testbed: {root, target: projectDir, resolveTimeoutMs: 2000},
      stub: {
        handlers: {
          install: async (params, connection) => {
            const ids = (params as {localOverrides?: string[]}).localOverrides ?? []
            for (const id of ids) {
              const resolved = await connection.requestResolve({
                id,
                range: id === 'demo.target' ? '*' : '^0.3.0',
                platform: 'windows',
                source: 'override'
              })
              const next = connection.messages[resolved.index + 1]
              resolutions.push({
                id,
                header: resolved.reply.result as Record<string, unknown>,
                ...(next?.type === 'binary' ? {binary: next.data} : {})
              })
            }
            return {
              result: applyResult({
                changed: false,
                snapshot: revokedState,
                resolved: {'demo.target': '2.0.0'},
                granted: {}
              })
            }
          },
          state: () => ({result: revokedState})
        }
      }
    })
    cleanups.push(() => client.close())
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    const outcome = await session.install({preview: false})
    expect(outcome.changed).toBe(false)
    expect(outcome.snapshot.installed[0]).toMatchObject({id: 'demo.target', revoked: true})
    const local = resolutions.find(entry => entry.id === 'demo.local')
    expect(local?.header).toMatchObject({id: 'demo.local', version: '0.3.2', size: expectedLocal.length})
    expect(local?.binary?.equals(expectedLocal)).toBe(true)
    expect(resolutions.find(entry => entry.id === 'demo.target')?.binary?.length).toBeGreaterThan(0)
    expect(await session.state()).toMatchObject({installed: [{id: 'demo.target', revoked: true}]})
  })

  it('eval-hide-deep-oracle / eval-result-too-large', async () => {
    const hideDeep = ['/a/b']
    const value = {a: {b: null}, keep: 'ok'}
    const exact = Buffer.byteLength(JSON.stringify({value, hideDeep}), 'utf8')
    const client = await openStubClient({
      testbed: {evalConfig: {maxDepth: 4, maxLength: exact}},
      stub: {capabilities: {eval: true}, handlers: {eval: () => ({result: {value, hideDeep}})}}
    })
    cleanups.push(() => client.close())
    const session = client.session
    if (session === undefined) throw new Error('missing session')
    const result = await session.eval('expr')
    const sentinel = ((result as Record<string, Raw>).a as Record<string, Raw>).b
    if (!isHiddenDeep(sentinel)) throw new Error('expected hidden-deep sentinel')
    expect(sentinel.path).toBe('/a/b')
    expect(JSON.stringify(sentinel)).toBe('"<hideDeep>"')
    await expect(session.eval('expr', {maxLength: exact - 1})).rejects.toMatchObject({
      code: 'eval_result_too_large',
      details: {estimatedLength: exact, maxLength: exact - 1}
    })
  })
})

describe('testbed client full-chain e2e over a spawned process', {timeout: 20_000}, () => {
  async function withStub(hostVersion: string): Promise<{stub: StubTestbed; tokenFile: string}> {
    const dir = await tempDir()
    const tokenFile = join(dir, 'control.token')
    const stub = await startStub({tokenFile, hostVersion})
    cleanups.push(() => stub.stop())
    return {stub, tokenFile}
  }

  it('spawn-ready-timeout-cleanup: spawns, connects over the ready file and cleans up', async () => {
    const {stub, tokenFile} = await withStub('3.1.4')
    const markerDir = await tempDir()
    const markerPath = join(markerDir, 'launch.json')
    setEnv('FAKE_TESTBED_WS', stub.ws)
    setEnv('FAKE_TESTBED_TOKEN_FILE', tokenFile)
    setEnv('FAKE_TESTBED_HOST_VERSION', '3.1.4')
    setEnv('FAKE_TESTBED_MARKER', markerPath)
    setEnv('FAKE_TESTBED_WATCH_HEALTH', '1')
    setEnv('FAKE_TESTBED_OFFLINE', '1')
    setEnv('FAKE_TESTBED_MODE', undefined)
    const testbed = await createTestbed({
      env: {testbed: {command: process.execPath, args: [fakeScript]}, offline: true},
      readyTimeoutMs: 3000
    })
    const marker = await parseJson(markerPath)
    const workspace = markerWorkspace(marker)
    const pid = Number(marker.pid)
    const session = await testbed.openSession({reset: false})
    expect(session.hello.hostVersion).toBe('3.1.4')
    expect((await session.state()).installed).toEqual([])
    await testbed.close()
    expect(await exists(workspace)).toBe(false)
    expect(await waitUntil(() => !isProcessAlive(pid))).toBe(true)
  })

  it('spawn-ready-timeout-cleanup: reports ready timeout and terminates the spawned process tree', async () => {
    const {stub} = await withStub('3.1.4')
    const markerDir = await tempDir()
    const markerPath = join(markerDir, 'timeout.json')
    setEnv('FAKE_TESTBED_WS', stub.ws)
    setEnv('FAKE_TESTBED_MARKER', markerPath)
    setEnv('FAKE_TESTBED_MODE', 'timeout')
    await expectCode(
      createTestbed({
        env: {testbed: {command: process.execPath, args: [fakeScript]}, offline: true},
        readyTimeoutMs: 300
      }),
      'ready_timeout'
    )
    const marker = await parseJson(markerPath)
    expect(await exists(markerWorkspace(marker))).toBe(false)
    expect(await waitUntil(() => !isProcessAlive(Number(marker.pid)))).toBe(true)
  })
})

describe('testbed client full-chain e2e over fake adb', {timeout: 20_000}, () => {
  function androidReady(stub: StubTestbed, launchId: string, instanceId: string, identifier: string): string {
    return JSON.stringify({
      ...stub.readyRecord(),
      identifier,
      pid: 100,
      instanceId,
      launchId,
      tokenFile: 'run/control.token'
    })
  }

  it('launch-single-instance-dual-task: a second launch fails with lock_busy without touching task A', async () => {
    const pkg = 'app.bilimusic.mobile.testbed.v1'
    const dir = await tempDir()
    const apkPath = join(dir, 'app-debug.apk')
    const apkBytes = Buffer.from('fake-testbed-apk-e2e')
    await writeFile(apkPath, apkBytes)
    await writeFile(
      `${apkPath}.sidecar.json`,
      JSON.stringify({
        applicationId: pkg,
        versionName: '1.2.3',
        versionCode: 1,
        hostVersion: '1.2.3',
        hostApiVersion: 2,
        contract: TESTBED_CONTRACT,
        sha256: createHash('sha256').update(apkBytes).digest('hex')
      })
    )
    const stub = await startStub({hostVersion: '1.2.3', platform: 'android', hostApiVersion: 2})
    cleanups.push(() => stub.stop())
    const {runtime, state} = createFakeAndroid({
      installed: {[pkg]: {versionName: '1.2.3', versionCode: 1, debuggable: true}},
      pids: {[pkg]: [100]},
      readyText: () => undefined,
      tokenText: () => stub.token,
      forwardPorts: {[`tcp:${String(stub.port)}`]: stub.port, tcp: 0}
    })
    let active: {launchId: string; instanceId: string; root: string} | undefined
    state.onBootstrapLaunch = launch => {
      const root = (launch.bootstrapPath ?? '').replace(/\/run\/bootstrap\/[^/]+$/u, '')
      if (active === undefined) {
        active = {launchId: launch.launchId, instanceId: 'dual-instance-a', root}
        state.files.set(`${root}/run/ready.json`, androidReady(stub, launch.launchId, active.instanceId, pkg))
        return
      }
      state.files.set(
        `${root}/run/launches/${launch.launchId}.json`,
        JSON.stringify({
          contract: TESTBED_CONTRACT,
          launchId: launch.launchId,
          ok: false,
          code: 5,
          reason: 'lock_busy',
          at: '2026-12-30T12:00:01Z'
        })
      )
    }
    const shutdown: StubHandler = () => {
      const current = active
      if (current === undefined) return {error: {code: 'internal_error', message: 'no active instance'}}
      state.files.set(
        `${current.root}/run/exit.json`,
        JSON.stringify({
          contract: TESTBED_CONTRACT,
          instanceId: current.instanceId,
          launchId: current.launchId,
          code: 0,
          reason: 'shutdown',
          at: '2026-12-30T12:00:02Z'
        })
      )
      state.pids = {}
      return {result: {ok: true}}
    }
    stub.setHandler('shutdown', shutdown)
    const env = defineE2eEnvironmentConfig({
      offline: true,
      hostVersion: '1.2.3',
      endpoint: {android: {device: {serial: 'emulator-5554'}, apk: {path: apkPath}}}
    })
    const adapters = {android: new AndroidHostAdapter(runtime)}
    const taskA = await createTestbedWithAdapters({env, readyTimeoutMs: 1000}, adapters)
    cleanups.push(() => taskA.close())
    const sessionA = await taskA.openSession({reset: false})
    expect((await sessionA.state()).installed).toEqual([])
    const error = await expectCode(
      createTestbedWithAdapters({env, readyTimeoutMs: 1000}, {android: new AndroidHostAdapter(runtime)}),
      'launch_failed'
    )
    expect(error.details).toMatchObject({reason: 'lock_busy', code: 5})
    expect(state.launchIds).toHaveLength(2)
    expect(state.forceStopped).toEqual([])
    expect(state.removedPaths).toEqual([])
    expect(state.pids[pkg]).toEqual([100])
    const rootA = active?.root ?? ''
    expect(state.files.has(`${rootA}/run/exit.json`)).toBe(false)
    expect((await sessionA.state()).active).toEqual([])
    const closeResult = await taskA.close()
    expect(closeResult).toEqual({observed: 'record', code: 0, reason: 'shutdown'})
    expect(state.removedPaths).toEqual([rootA])
    expect(state.forceStopped).toEqual([])
  })
})

function rawControl<T = unknown>(session: Session, method: string, params: Record<string, unknown> = {}): Promise<T> {
  // catalog.* has no public client wrapper yet (outside M-DEV-01's API scope).
  // The real-host E2E reaches the same control request method to cover the host
  // methods the client does not expose as a dedicated helper.
  const internal = session as unknown as {request<T>(method: string, params?: unknown): Promise<T>}
  return internal.request<T>(method, params)
}

describe('real testbed host e2e (gap when BILIMUSIC_TESTBED_BIN is unset)', {timeout: 120_000}, () => {
  const configured = realTestbedBin !== undefined && realTestbedBin.trim().length > 0
  const testbedBinary = (): string => {
    const value = realTestbedBin?.trim() ?? ''
    if (value.length === 0) throw new Error('BILIMUSIC_TESTBED_BIN is required for real-host E2E')
    return value
  }

  it.skipIf(!configured)(
    'auth-token-rotation / shutdown-exit-code: attaches, rotates the token, and exits cleanly',
    async () => {
      const testbed = await createTestbed({
        env: {testbed: testbedBinary(), offline: true},
        readyTimeoutMs: 30_000,
        requestTimeoutMs: 30_000
      })
      cleanups.push(() => testbed.close())
      const first = await testbed.openSession({reset: false})
      expect(first.hello.contract).toBe(TESTBED_CONTRACT)
      expect(first.hello.hostVersion.length).toBeGreaterThan(0)
      expect(first.hello.environment.offline).toBe(true)
      expect(first.hello.capabilities).toEqual({
        executablePlugins: false,
        blob: false,
        mcp: false,
        eval: false,
        audit: false,
        frontendCdp: false
      })
      expect(Array.isArray((await first.state()).installed)).toBe(true)

      await first.close()
      const second = await testbed.openSession({reset: false})
      expect(second.hello.contract).toBe(TESTBED_CONTRACT)
      await expectCode(second.shutdown(126), 'invalid_argument')
      await expectCode(second.shutdown(-1), 'invalid_argument')

      const closed = await testbed.close()
      expect(closed).toEqual({observed: 'process', code: 0})
    }
  )

  it.skipIf(!configured)(
    'resolve-package-adjacent-binary / state / install-idempotent-changed-false / activate / deactivate / catalog.* / uninstall',
    async () => {
      const root = await tempDir('testbed-real-host-')
      const projectDir = join(root, 'project')
      const localDir = join(root, 'local-pkg')
      await writePluginBuild(
        projectDir,
        {
          id: 'demo.target',
          version: '2.0.0',
          manifest: {dependencies: [{id: 'demo.local', range: '^0.3.2'}]}
        },
        'production'
      )
      await writePluginDir(localDir, {id: 'demo.local', version: '0.3.2'})
      await writeConfigModule(root, 'bmplugin.config.mjs', {
        dependencies: {'demo.local': {range: '^0.3.2', path: './local-pkg'}}
      })

      const testbed = await createTestbed({
        env: {testbed: testbedBinary(), offline: true},
        target: projectDir,
        root,
        readyTimeoutMs: 30_000,
        requestTimeoutMs: 30_000,
        resolveTimeoutMs: 10_000
      })
      cleanups.push(() => testbed.close())
      const session = await testbed.openSession({reset: false})
      expect(session.hello.contract).toBe(TESTBED_CONTRACT)
      expect(await session.state()).toMatchObject({catalog: null, installed: [], active: []})

      const preview = await session.install({preview: true})
      expect(preview.plan).toBeDefined()
      expect(await session.state()).toMatchObject({installed: [], active: []})

      const installed = await session.install({preview: false})
      expect(installed.changed).toBe(true)
      expect(installed.resolved).toEqual({'demo.local': '0.3.2', 'demo.target': '2.0.0'})
      expect(installed.snapshot.installed.map(item => item.id).sort((a, b) => a.localeCompare(b))).toEqual([
        'demo.local',
        'demo.target'
      ])
      const repeated = await session.install({preview: false})
      expect(repeated.changed).toBe(false)
      expect((await session.state()).installed.map(item => item.id).sort((a, b) => a.localeCompare(b))).toEqual([
        'demo.local',
        'demo.target'
      ])

      const activated = await session.activate('demo.target')
      expect(activated).toEqual({ok: true, id: 'demo.target', active: true})
      expect((await session.state()).installed.find(item => item.id === 'demo.target')).toMatchObject({
        enabled: true
      })
      const deactivated = await session.deactivate('demo.target')
      expect(deactivated).toEqual({ok: true, id: 'demo.target', active: false})
      expect((await session.state()).installed.find(item => item.id === 'demo.target')).toMatchObject({
        enabled: false
      })

      const revoked = await rawControl<Record<string, unknown>>(session, 'catalog.revoke', {
        id: 'demo.target',
        version: '2.0.0'
      })
      expect(revoked).toMatchObject({ok: true, id: 'demo.target', version: '2.0.0'})
      expect((await session.state()).installed.find(item => item.id === 'demo.target')).toMatchObject({
        revoked: true
      })

      const expired = await rawControl<Record<string, unknown>>(session, 'catalog.expire', {})
      expect(expired).toMatchObject({ok: true})
      expect((await session.state()).catalog?.expired).toBe(true)

      expect(await session.uninstall('demo.target')).toEqual({ok: true, id: 'demo.target'})
      expect(await session.uninstall('demo.local')).toEqual({ok: true, id: 'demo.local'})
      expect(await session.state()).toMatchObject({installed: [], active: []})
    }
  )
})
