import {createHash} from 'node:crypto'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, it} from 'vitest'
import {TESTBED_CONTRACT, isTestbedError, type ReadyRecord, type TestbedError} from '../../src/index.js'
import {defineE2eEnvironmentConfig, isAndroidEnvironment} from '../../src/index.js'
import type {E2eEnvironment, AndroidE2eEnvironment, AndroidEnvironmentOptions} from '../../src/environment.js'
import type {AndroidRuntime} from '../../src/hosts/android/runtime.js'
import {resolveAdbExecutable} from '../../src/hosts/android/adb.js'
import {selectAndroidDevice} from '../../src/hosts/android/device.js'
import {AndroidHostAdapter} from '../../src/hosts/android/host.js'
import {exitRecordOwnedBy, parseLaunchFailureRecord} from '../../src/hosts/android/files.js'
import {createForward, rewriteForwardedWs} from '../../src/hosts/android/forward.js'
import {createTestbedWithAdapters} from '../../src/testbed.js'
import {StubTestbed, startStub, type StubHandler, type StubOptions} from '../helpers/stub-server.js'
import {createFakeAndroid, type FakeAndroidState} from '../helpers/fake-android.js'

const cleanups: Array<() => unknown> = []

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
  const dir = await mkdtemp(join(tmpdir(), 'testbed-android-test-'))
  cleanups.push(() => rm(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 50}))
  return dir
}

function expectSyncCode(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (error) {
    expect(isTestbedError(error)).toBe(true)
    if (!isTestbedError(error)) throw error
    expect(error.code).toBe(code)
    return
  }
  throw new Error(`expected TestbedError ${code}`)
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

function minimalReady(overrides: Partial<ReadyRecord> = {}): string {
  const record: ReadyRecord = {
    contract: TESTBED_CONTRACT,
    instanceId: 'android-instance',
    pid: 1234,
    port: 4567,
    url: 'http://127.0.0.1:4567',
    ws: 'ws://127.0.0.1:4567/session',
    tokenFile: 'run/control.token',
    identifier: 'app.bilimusic.mobile.testbed.v1',
    dataDir: 'bilimusic-testbed/profiles/profile',
    hostVersion: '1.2.3',
    hostApiVersion: 2,
    platform: 'android',
    frontend: {kind: 'none', capabilities: []},
    capabilities: {
      executablePlugins: false,
      blob: false,
      mcp: false,
      eval: false,
      audit: false,
      frontendCdp: false
    },
    environment: {offline: true},
    ...overrides
  }
  return JSON.stringify(record)
}

function androidReady(launchId: string | undefined, overrides: Partial<ReadyRecord> = {}): string {
  return minimalReady({...overrides, ...(launchId === undefined ? {} : {launchId})})
}

function parseJsonObject(text: string | undefined): Record<string, unknown> {
  const parsed = JSON.parse(text ?? '{}') as unknown
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('expected a JSON object')
  }
  return parsed as Record<string, unknown>
}

interface ApkFixture {
  path: string
  sidecarPath: string
  sidecar: {
    applicationId: string
    versionName: string
    versionCode: number
    hostVersion: string
    hostApiVersion: number
    contract: string
    sha256: string
  }
}

async function writeApk(
  overrides: Partial<ApkFixture['sidecar']> = {},
  options: {sidecarName?: string; omitSidecar?: boolean; bytes?: Buffer; rawSidecar?: string} = {}
): Promise<ApkFixture> {
  const dir = await tempDir()
  const path = join(dir, 'app-debug.apk')
  const bytes = options.bytes ?? Buffer.from('fake-testbed-apk')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const sidecar = {
    applicationId: 'app.bilimusic.mobile.testbed.v1',
    versionName: '1.2.3',
    versionCode: 1,
    hostVersion: '1.2.3',
    hostApiVersion: 2,
    contract: TESTBED_CONTRACT,
    sha256,
    ...overrides
  }
  await writeFile(path, bytes)
  const sidecarPath = join(dir, options.sidecarName ?? 'app-debug.apk.sidecar.json')
  if (options.omitSidecar !== true) {
    await writeFile(sidecarPath, options.rawSidecar ?? JSON.stringify(sidecar), 'utf8')
  }
  return {path, sidecarPath, sidecar}
}

function androidEnv(
  android: Partial<AndroidEnvironmentOptions> = {},
  extra: Partial<AndroidE2eEnvironment> = {}
): AndroidE2eEnvironment {
  return defineE2eEnvironmentConfig({
    offline: true,
    endpoint: {
      android: {
        device: {serial: 'emulator-5554'},
        ...android
      }
    },
    ...extra
  })
}

function adapterFor(runtime: AndroidRuntime): AndroidHostAdapter {
  return new AndroidHostAdapter(runtime)
}

async function prepareWithFake(
  runtime: AndroidRuntime,
  env: E2eEnvironment,
  readyTimeoutMs = 500
): Promise<Awaited<ReturnType<AndroidHostAdapter['prepare']>>> {
  return adapterFor(runtime).prepare({env, readyTimeoutMs, requestTimeoutMs: 1000})
}

function expectNoDestructiveCalls(state: FakeAndroidState): void {
  for (const call of state.calls) {
    const joined = call.args.join(' ')
    expect(joined).not.toMatch(/\buninstall\b/u)
    expect(joined).not.toMatch(/\bclear\b/u)
  }
}

interface StubAndroidSetup {
  stub: StubTestbed
  runtime: AndroidRuntime
  state: FakeAndroidState
  packageName: string
}

async function setupStubAndroid(
  options: {
    stub?: StubOptions
    fake?: NonNullable<Parameters<typeof createFakeAndroid>[0]>
    envExtra?: Partial<AndroidE2eEnvironment>
    android?: Partial<AndroidEnvironmentOptions>
    pkg?: string
    withApk?: boolean
    exitCode?: number
    exitReason?: string
    shutdownRecord?: boolean
  } = {}
): Promise<StubAndroidSetup & {env: AndroidE2eEnvironment; apk?: ApkFixture}> {
  const pkg = options.pkg ?? 'app.bilimusic.mobile.testbed.v1'
  const stub = await startStub({
    hostVersion: '1.2.3',
    platform: 'android',
    hostApiVersion: 2,
    ...options.stub
  })
  cleanups.push(() => stub.stop())
  const apk = options.withApk === false ? undefined : await writeApk({applicationId: pkg})
  const {runtime, state} = createFakeAndroid({
    installed: {
      [pkg]: {versionName: '1.2.3', versionCode: 1, debuggable: true}
    },
    pids: {[pkg]: [100]},
    readyText: launchId =>
      minimalReady({
        ...stub.readyRecord(),
        identifier: pkg,
        pid: 100,
        platform: 'android',
        tokenFile: 'run/control.token',
        ...(launchId === undefined ? {} : {launchId})
      }),
    tokenText: () => stub.token,
    forwardPorts: {[`tcp:${String(stub.port)}`]: stub.port, tcp: 0},
    ...options.fake
  })
  if (options.shutdownRecord !== false) {
    const code = options.exitCode ?? 0
    const reason = options.exitReason ?? 'shutdown'
    const handler: StubHandler = () => {
      state.exitRecordText = () =>
        JSON.stringify({
          contract: TESTBED_CONTRACT,
          instanceId: stub.instanceId,
          code,
          reason,
          at: '2026-12-29T12:00:00Z',
          ...(state.latestLaunchId === undefined ? {} : {launchId: state.latestLaunchId})
        })
      state.pids = {}
      return {result: {ok: true}}
    }
    stub.setHandler('shutdown', handler)
  }
  const env = androidEnv(
    {
      ...(apk === undefined ? {} : {apk: {path: apk.path}}),
      ...options.android
    },
    {
      hostVersion: '1.2.3',
      ...options.envExtra
    }
  )
  return {stub, runtime, state, packageName: pkg, env, ...(apk === undefined ? {} : {apk})}
}

describe('Android e2e environment configuration', () => {
  it('supports the discriminated environment union and identity helper', () => {
    const local = defineE2eEnvironmentConfig({offline: true, testbed: 'fake'})
    const android = defineE2eEnvironmentConfig({
      offline: true,
      endpoint: {android: {device: {serial: 'serial-1'}}}
    })
    expect(isAndroidEnvironment(local)).toBe(false)
    expect(isAndroidEnvironment(android)).toBe(true)
    expect(android.endpoint.android.device).toEqual({serial: 'serial-1'})
  })

  it('rejects invalid Android option shapes before invoking adb', async () => {
    const {runtime, state} = createFakeAndroid()
    const cases: E2eEnvironment[] = [
      {...androidEnv(), offline: false},
      {...androidEnv(), testbed: 'should-not-be-used'} as unknown as E2eEnvironment,
      androidEnv({device: {avd: '', cold: true}}),
      androidEnv({device: {serial: ''}}),
      androidEnv({device: {serial: 'a', avd: 'b'} as never}),
      androidEnv({adb: '   '}),
      androidEnv({package: 'bad package!'}),
      androidEnv({autoInstall: 'yes' as never}),
      androidEnv({profile: {mode: 'named', name: '../escape'}}),
      androidEnv({profile: {mode: 'other'} as never}),
      androidEnv({idleTimeoutMs: 0}),
      androidEnv({apk: {path: ''}})
    ]
    for (const env of cases) {
      await expectCode(prepareWithFake(runtime, env), 'invalid_argument')
    }
    await expectCode(
      createTestbedWithAdapters(
        {env: androidEnv(), endpoint: {ws: 'ws://127.0.0.1:1234/session'}},
        {
          android: adapterFor(runtime)
        }
      ),
      'invalid_argument'
    )
    expect(state.calls).toHaveLength(0)
  })

  it('resolves adb executable from explicit config, SDK roots and PATH', () => {
    expect(resolveAdbExecutable('custom-adb')).toBe('custom-adb')
    expectSyncCode(() => resolveAdbExecutable(''), 'invalid_argument')
    const suffix = process.platform === 'win32' ? 'adb.exe' : 'adb'
    expect(resolveAdbExecutable(undefined, {ANDROID_HOME: '/sdk-home'})).toBe(
      join('/sdk-home', 'platform-tools', suffix)
    )
    expect(resolveAdbExecutable(undefined, {ANDROID_SDK_ROOT: '/sdk-root'})).toBe(
      join('/sdk-root', 'platform-tools', suffix)
    )
    expect(resolveAdbExecutable(undefined, {})).toBe('adb')
  })
})

describe('Android device selection', () => {
  it('selects a unique online device for auto and reports authorization/offline/ambiguity errors', async () => {
    const unique = createFakeAndroid({devices: [{serial: 'serial-1', state: 'device'}]})
    expect(await selectAndroidDevice({executable: 'adb', runtime: unique.runtime}, 'auto')).toEqual({
      serial: 'serial-1',
      emulatorStarted: false,
      keepRunning: false
    })
    const two = createFakeAndroid({
      devices: [
        {serial: 'a', state: 'device'},
        {serial: 'b', state: 'device'}
      ]
    })
    await expectCode(selectAndroidDevice({executable: 'adb', runtime: two.runtime}, 'auto'), 'device_ambiguous')
    const none = createFakeAndroid({devices: []})
    await expectCode(selectAndroidDevice({executable: 'adb', runtime: none.runtime}, 'auto'), 'device_not_found')
    const unauthorized = createFakeAndroid({devices: [{serial: 'u', state: 'unauthorized'}]})
    await expectCode(
      selectAndroidDevice({executable: 'adb', runtime: unauthorized.runtime}, 'auto'),
      'device_unauthorized'
    )
    const offline = createFakeAndroid({devices: [{serial: 'o', state: 'offline'}]})
    await expectCode(selectAndroidDevice({executable: 'adb', runtime: offline.runtime}, 'auto'), 'device_offline')
  })

  it('selects an explicit serial and validates its state', async () => {
    const {runtime} = createFakeAndroid({
      devices: [
        {serial: 'a', state: 'device'},
        {serial: 'b', state: 'unauthorized'}
      ]
    })
    expect(await selectAndroidDevice({executable: 'adb', runtime}, {serial: 'a'})).toEqual({
      serial: 'a',
      emulatorStarted: false,
      keepRunning: false
    })
    await expectCode(selectAndroidDevice({executable: 'adb', runtime}, {serial: 'b'}), 'device_unauthorized')
    await expectCode(selectAndroidDevice({executable: 'adb', runtime}, {serial: 'missing'}), 'device_not_found')
  })

  it('starts a configured AVD, honors cold and keepRunning, and stops it on timeout', async () => {
    const cold = createFakeAndroid({devices: []})
    const selected = await selectAndroidDevice(
      {executable: 'adb', runtime: cold.runtime},
      {avd: 'Pixel_Test', cold: true, keepRunning: true},
      1000
    )
    expect(selected.emulatorStarted).toBe(true)
    expect(selected.keepRunning).toBe(true)
    expect(selected.serial).toBe('emulator-5554')
    expect(cold.state.spawnCalls).toHaveLength(1)
    expect(cold.state.spawnCalls[0]?.args).toEqual(['-avd', 'Pixel_Test', '-no-snapshot-load'])

    const slowBoot = createFakeAndroid({devices: [], bootCompleted: false})
    await expectCode(
      selectAndroidDevice({executable: 'adb', runtime: slowBoot.runtime}, {avd: 'Pixel_Test'}, 250),
      'launch_failed'
    )
    expect(slowBoot.state.emulatorHandleStops).toBe(1)
    expect(slowBoot.state.emulatorStopCalls).toBe(0)
  })

  it('reuses an already running matching AVD without spawning another emulator', async () => {
    const existing = createFakeAndroid({
      devices: [{serial: 'emulator-5554', state: 'device', avd: 'Pixel_Test'}]
    })
    const selected = await selectAndroidDevice(
      {executable: 'adb', runtime: existing.runtime},
      {avd: 'Pixel_Test', keepRunning: true},
      1000
    )
    expect(selected).toMatchObject({serial: 'emulator-5554', emulatorStarted: false, keepRunning: true})
    expect(existing.state.spawnCalls).toHaveLength(0)
  })
})

describe('Android APK and package preparation', () => {
  it('validates sidecar metadata, digest and configured versions', async () => {
    const missingApk = await tempDir()
    const missingEnv = androidEnv({apk: {path: join(missingApk, 'missing.apk')}})
    const missingRuntime = createFakeAndroid()
    await expectCode(prepareWithFake(missingRuntime.runtime, missingEnv), 'testbed_apk_missing')

    const noSidecar = await writeApk({}, {omitSidecar: true})
    await expectCode(
      prepareWithFake(createFakeAndroid().runtime, androidEnv({apk: {path: noSidecar.path}})),
      'testbed_apk_missing'
    )

    const badJson = await writeApk({}, {rawSidecar: '{nope'})
    await expectCode(
      prepareWithFake(createFakeAndroid().runtime, androidEnv({apk: {path: badJson.path}})),
      'invalid_argument'
    )

    const wrongContract = await writeApk({contract: 'bilimusic.plugin-testbed/9'})
    await expectCode(
      prepareWithFake(createFakeAndroid().runtime, androidEnv({apk: {path: wrongContract.path}})),
      'contract_mismatch'
    )

    const wrongSha = await writeApk({sha256: '0'.repeat(64)})
    await expectCode(
      prepareWithFake(createFakeAndroid().runtime, androidEnv({apk: {path: wrongSha.path}})),
      'apk_signature_mismatch'
    )

    const good = await writeApk()
    await expectCode(
      prepareWithFake(createFakeAndroid().runtime, androidEnv({apk: {path: good.path, sha256: 'f'.repeat(64)}})),
      'apk_signature_mismatch'
    )
    await expectCode(
      prepareWithFake(createFakeAndroid().runtime, androidEnv({apk: {path: good.path, version: '9.9.9'}})),
      'testbed_version_mismatch'
    )
    await expectCode(
      prepareWithFake(createFakeAndroid().runtime, androidEnv({apk: {path: good.path}}, {hostVersion: '9.9.9'})),
      'testbed_version_mismatch'
    )
    await expectCode(
      prepareWithFake(
        createFakeAndroid().runtime,
        androidEnv({apk: {path: good.path}, package: 'app.bilimusic.mobile.testbed.v2'})
      ),
      'invalid_argument'
    )
  })

  it('supports the fallback <apk>.json sidecar name', async () => {
    const apk = await writeApk({}, {sidecarName: 'app-debug.apk.json'})
    const {runtime, state} = createFakeAndroid({
      installed: {[apk.sidecar.applicationId]: {versionName: '1.2.3', versionCode: 1}},
      readyText: launchId => androidReady(launchId, {identifier: apk.sidecar.applicationId}),
      pids: {}
    })
    const host = await prepareWithFake(runtime, androidEnv({apk: {path: apk.path}}))
    expect(host.kind).toBe('android')
    await host.dispose()
    expect(state.installed[apk.sidecar.applicationId]).toBeDefined()
  })

  it('installs the APK when missing or mismatched and reads it back as debuggable', async () => {
    const pkg = 'app.bilimusic.mobile.testbed.v1'
    const apk = await writeApk({applicationId: pkg})
    const {runtime, state} = createFakeAndroid({
      installed: {},
      readyText: launchId => androidReady(launchId, {identifier: pkg}),
      pids: {}
    })
    state.onInstall = () => {
      state.installed[pkg] = {versionName: '1.2.3', versionCode: 1, debuggable: true}
    }
    const host = await prepareWithFake(runtime, androidEnv({apk: {path: apk.path}}))
    expect(host.owned).toBe(true)
    expect(state.calls.some(call => call.args.join(' ') === `-s emulator-5554 install -r ${apk.path}`)).toBe(true)
    expect(state.calls.some(call => call.args.join(' ').includes('am start'))).toBe(true)
    expectNoDestructiveCalls(state)
    await host.dispose()
  })

  it('matches installed packages by sidecar versionName and versionCode when hostVersion differs', async () => {
    const pkg = 'app.bilimusic.mobile.testbed.v7'
    const apk = await writeApk({
      applicationId: pkg,
      versionName: '1.2.3-android',
      versionCode: 7,
      hostVersion: '1.2.3'
    })
    const env = androidEnv({apk: {path: apk.path}}, {hostVersion: '1.2.3'})
    const preinstalled = createFakeAndroid({
      installed: {[pkg]: {versionName: '1.2.3-android', versionCode: 7, debuggable: true}},
      readyText: launchId => androidReady(launchId, {identifier: pkg, hostVersion: '1.2.3'}),
      pids: {}
    })
    const host = await prepareWithFake(preinstalled.runtime, env)
    expect(preinstalled.state.calls.some(call => call.args.includes('install'))).toBe(false)
    await host.dispose()

    const fresh = createFakeAndroid({
      installed: {},
      readyText: launchId => androidReady(launchId, {identifier: pkg, hostVersion: '1.2.3'}),
      pids: {}
    })
    fresh.state.onInstall = () => {
      fresh.state.installed[pkg] = {versionName: '1.2.3-android', versionCode: 7, debuggable: true}
    }
    const installed = await prepareWithFake(fresh.runtime, env)
    expect(fresh.state.calls.some(call => call.args.includes('install'))).toBe(true)
    expect(installed.owned).toBe(true)
    await installed.dispose()
  })

  it('does not install when autoInstall is false and reports missing or mismatched packages', async () => {
    const pkg = 'app.bilimusic.mobile.testbed.v1'
    const apk = await writeApk({applicationId: pkg})
    const missing = createFakeAndroid({installed: {}})
    await expectCode(
      prepareWithFake(missing.runtime, androidEnv({apk: {path: apk.path}, autoInstall: false})),
      'testbed_not_installed'
    )
    expect(missing.state.calls.some(call => call.args.includes('install'))).toBe(false)

    const old = createFakeAndroid({
      installed: {[pkg]: {versionName: '1.2.2', versionCode: 0, debuggable: true}}
    })
    await expectCode(
      prepareWithFake(old.runtime, androidEnv({apk: {path: apk.path}, autoInstall: false})),
      'testbed_version_mismatch'
    )
    expect(old.state.calls.some(call => call.args.includes('install'))).toBe(false)

    old.state.onInstall = () => {
      old.state.installed[pkg] = {versionName: '1.2.3', versionCode: 1, debuggable: true}
    }
    old.state.readyText = launchId => androidReady(launchId, {identifier: pkg})
    old.state.pids = {}
    const host = await prepareWithFake(old.runtime, androidEnv({apk: {path: apk.path}}))
    expect(old.state.calls.some(call => call.args.includes('install'))).toBe(true)
    await host.dispose()
  })

  it('rejects non-debuggable packages and classifies install failures', async () => {
    const pkg = 'app.bilimusic.mobile.testbed.v1'
    const apk = await writeApk({applicationId: pkg})
    const nonDebug = createFakeAndroid({
      installed: {[pkg]: {versionName: '1.2.3', versionCode: 1, debuggable: false}}
    })
    await expectCode(prepareWithFake(nonDebug.runtime, androidEnv({apk: {path: apk.path}})), 'testbed_not_debuggable')
    expect(nonDebug.state.calls.some(call => call.args.includes('install'))).toBe(false)

    const generic = createFakeAndroid({
      installed: {},
      installResult: {stdout: 'Failure [INSTALL_FAILED_INTERNAL_ERROR]\n', stderr: '', exitCode: 1}
    })
    await expectCode(prepareWithFake(generic.runtime, androidEnv({apk: {path: apk.path}})), 'apk_install_failed')

    const signature = createFakeAndroid({
      installed: {},
      installResult: {
        stdout: 'Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match previously installed version]\n',
        stderr: '',
        exitCode: 1
      }
    })
    await expectCode(prepareWithFake(signature.runtime, androidEnv({apk: {path: apk.path}})), 'apk_signature_mismatch')
  })

  it('discovers installed versioned packages and supports multi-version coexistence without cleanup', async () => {
    const v1 = 'app.bilimusic.mobile.testbed.v1'
    const v2 = 'app.bilimusic.mobile.testbed.v2'
    const apk = await writeApk({
      applicationId: v2,
      versionName: '2.0.0',
      versionCode: 2,
      hostVersion: '2.0.0'
    })
    const {runtime, state} = createFakeAndroid({
      installed: {[v1]: {versionName: '1.0.0', versionCode: 1, debuggable: true}},
      readyText: launchId => androidReady(launchId, {identifier: v2, hostVersion: '2.0.0'}),
      pids: {}
    })
    state.onInstall = () => {
      state.installed[v2] = {versionName: '2.0.0', versionCode: 2, debuggable: true}
    }
    const host = await prepareWithFake(runtime, androidEnv({apk: {path: apk.path}}, {hostVersion: '2.0.0'}))
    expect(state.installed[v1]).toBeDefined()
    expect(state.installed[v2]).toBeDefined()
    expect(state.calls.some(call => call.args.join(' ').includes(`am start -W -n ${v2}/`))).toBe(true)
    expectNoDestructiveCalls(state)
    await host.dispose()
    expect(state.installed[v1]).toBeDefined()

    const discovery = createFakeAndroid({
      installed: {
        [v1]: {versionName: '1.0.0', versionCode: 1, debuggable: true},
        [v2]: {versionName: '2.0.0', versionCode: 2, debuggable: true}
      },
      readyText: launchId => androidReady(launchId, {identifier: v2, hostVersion: '2.0.0'}),
      pids: {}
    })
    const discovered = await prepareWithFake(
      discovery.runtime,
      androidEnv({device: {serial: 'emulator-5554'}}, {hostVersion: '2.0.0'})
    )
    expect(discovery.state.calls.some(call => call.args.join(' ').includes(`am start -W -n ${v2}/`))).toBe(true)
    await discovered.dispose()

    const ambiguous = createFakeAndroid({
      installed: {
        [v1]: {versionName: '1.0.0', versionCode: 1, debuggable: true},
        [v2]: {versionName: '2.0.0', versionCode: 2, debuggable: true}
      }
    })
    await expectCode(
      prepareWithFake(ambiguous.runtime, androidEnv({device: {serial: 'emulator-5554'}})),
      'instance_ambiguous'
    )

    const none = createFakeAndroid({installed: {}})
    await expectCode(prepareWithFake(none.runtime, androidEnv()), 'testbed_not_installed')

    const selected = createFakeAndroid({
      installed: {[v1]: {versionName: '1.0.0', versionCode: 1, debuggable: true}},
      readyText: launchId => androidReady(launchId, {identifier: v1, hostVersion: '1.0.0'}),
      pids: {}
    })
    const hostByPackage = await prepareWithFake(selected.runtime, androidEnv({package: v1}, {hostVersion: '1.0.0'}))
    expect(selected.state.calls.some(call => call.args.join(' ').includes(`am start -W -n ${v1}/`))).toBe(true)
    await hostByPackage.dispose()
  })

  it('reports launch failures and ready record version/platform mismatches', async () => {
    const pkg = 'app.bilimusic.mobile.testbed.v1'
    const launchFailure = createFakeAndroid({
      installed: {[pkg]: {versionName: '1.2.3', versionCode: 1}},
      launchResult: {stdout: 'Error: Activity class {x} does not exist.\n', stderr: '', exitCode: 0},
      pids: {}
    })
    const apk = await writeApk({applicationId: pkg})
    await expectCode(prepareWithFake(launchFailure.runtime, androidEnv({apk: {path: apk.path}})), 'launch_failed')

    const wrongPlatform = createFakeAndroid({
      installed: {[pkg]: {versionName: '1.2.3', versionCode: 1}},
      readyText: launchId => androidReady(launchId, {identifier: pkg, platform: 'windows'}),
      pids: {}
    })
    await expectCode(
      prepareWithFake(wrongPlatform.runtime, androidEnv({apk: {path: apk.path}})),
      'testbed_version_mismatch'
    )

    const wrongVersion = createFakeAndroid({
      installed: {[pkg]: {versionName: '1.2.3', versionCode: 1}},
      readyText: launchId => androidReady(launchId, {identifier: pkg, hostVersion: '1.2.4'}),
      pids: {}
    })
    await expectCode(
      prepareWithFake(wrongVersion.runtime, androidEnv({apk: {path: apk.path}})),
      'testbed_version_mismatch'
    )

    const wrongApi = createFakeAndroid({
      installed: {[pkg]: {versionName: '1.2.3', versionCode: 1}},
      readyText: launchId => androidReady(launchId, {identifier: pkg, hostApiVersion: 3}),
      pids: {}
    })
    await expectCode(prepareWithFake(wrongApi.runtime, androidEnv({apk: {path: apk.path}})), 'testbed_version_mismatch')

    const invalidReady = createFakeAndroid({
      installed: {[pkg]: {versionName: '1.2.3', versionCode: 1}},
      readyText: () => '{not-json',
      pids: {}
    })
    await expectCode(prepareWithFake(invalidReady.runtime, androidEnv({apk: {path: apk.path}})), 'invalid_ready_file')
  })
})

it('resolves the MAIN/LAUNCHER component and launches it with am start -W without assuming .MainActivity', async () => {
  const pkg = 'app.bilimusic.mobile.testbed.v70000'
  const apk = await writeApk({applicationId: pkg})
  const {runtime, state} = createFakeAndroid({
    installed: {[pkg]: {versionName: '1.2.3', versionCode: 1, debuggable: true}},
    readyText: launchId => androidReady(launchId, {identifier: pkg}),
    pids: {[pkg]: [100]}
  })
  const host = await prepareWithFake(runtime, androidEnv({apk: {path: apk.path}}))
  const resolveCall = state.calls.find(call => call.args.join(' ').includes('cmd package resolve-activity'))
  expect(resolveCall?.args.at(-1)).toBe(
    `cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER ${pkg}`
  )
  const launchCall = state.calls.find(call => call.args.join(' ').includes('am start '))
  const launchCommand = launchCall?.args.at(-1) ?? ''
  const expectedComponent = `${pkg}/app.bilimusic.mobile.MainActivity`
  const launchMatch = /^am start -W -n (\S+) --es bilimusic\.plugin\.testbed\.launchId '([0-9a-f]{32})'$/u.exec(
    launchCommand
  )
  expect(launchMatch?.[1]).toBe(expectedComponent)
  expect(launchMatch?.[2]).toMatch(/^[0-9a-f]{32}$/u)
  expect(state.calls.some(call => call.args.join(' ').includes('/.MainActivity'))).toBe(false)
  await host.dispose()
})

it('fails launch resolution with an actionable error and never falls back to .MainActivity', async () => {
  const pkg = 'app.bilimusic.mobile.testbed.v1'
  const apk = await writeApk({applicationId: pkg})
  for (const resolveActivityResult of [
    {stdout: 'priority=0\nNo activity found\n', stderr: '', exitCode: 1},
    {stdout: 'priority=0\nother.package/app.bilimusic.mobile.MainActivity\n', stderr: '', exitCode: 0},
    {
      stdout: 'priority=0\n' + pkg + '/app.bilimusic.mobile.MainActivity\n' + pkg + '/app.bilimusic.mobile.Other\n',
      stderr: '',
      exitCode: 0
    }
  ]) {
    const {runtime, state} = createFakeAndroid({
      installed: {[pkg]: {versionName: '1.2.3', versionCode: 1, debuggable: true}},
      readyText: launchId => androidReady(launchId, {identifier: pkg}),
      pids: {[pkg]: [100]},
      resolveActivityResult
    })
    const error = await expectCode(prepareWithFake(runtime, androidEnv({apk: {path: apk.path}})), 'launch_failed')
    expect(error.message).toContain('android.intent.action.MAIN')
    expect(error.message).toContain('android.intent.category.LAUNCHER')
    expect(error.details).toMatchObject({diagnostic: 'resolve_activity_failed', package: pkg})
    expect(state.calls.some(call => call.args.join(' ').includes('am start '))).toBe(false)
    expect(state.calls.some(call => call.args.join(' ').includes('/.MainActivity'))).toBe(false)
    expect(state.forceStopped).toEqual([])
    expect(state.removedPaths).toEqual([])
  }
})

it('validates ready.identifier against the runtime versioned applicationId', async () => {
  const pkg = 'app.bilimusic.mobile.testbed.v70000'
  const apk = await writeApk({applicationId: pkg})
  const mismatched = createFakeAndroid({
    installed: {[pkg]: {versionName: '1.2.3', versionCode: 1, debuggable: true}},
    readyText: launchId => androidReady(launchId, {identifier: 'app.bilimusic.mobile.testbed'}),
    pids: {[pkg]: [100]}
  })
  const mismatchError = await expectCode(
    prepareWithFake(mismatched.runtime, androidEnv({apk: {path: apk.path}})),
    'testbed_version_mismatch'
  )
  expect(mismatchError.details).toMatchObject({
    field: 'identifier',
    expected: pkg,
    actual: 'app.bilimusic.mobile.testbed'
  })

  const missing = createFakeAndroid({
    installed: {[pkg]: {versionName: '1.2.3', versionCode: 1, debuggable: true}},
    readyText: launchId => {
      const record = JSON.parse(androidReady(launchId, {identifier: pkg})) as Record<string, unknown>
      delete record.identifier
      return JSON.stringify(record)
    },
    pids: {[pkg]: [100]}
  })
  await expectCode(prepareWithFake(missing.runtime, androidEnv({apk: {path: apk.path}})), 'invalid_ready_file')
})

describe('Android adb forward helpers', () => {
  it('allocates tcp:0, falls back to a free local port, and removes forwards', async () => {
    const fallback = createFakeAndroid({failZeroForward: true})
    const adb = {executable: 'adb', runtime: fallback.runtime}
    const forward = await createForward(adb, 'serial-1', 'tcp:4567')
    const expectedPort = 18080
    expect(forward.localPort).toBe(expectedPort)
    expect(
      fallback.state.calls.some(
        call => call.args.join(' ') === `-s serial-1 forward tcp:${String(expectedPort)} tcp:4567`
      )
    ).toBe(true)
    await forward.remove()
    expect(fallback.state.removedForwards).toEqual([expectedPort])

    const failing = createFakeAndroid({failZeroForward: true, failFallbackForward: true})
    await expectCode(
      createForward({executable: 'adb', runtime: failing.runtime}, 'serial-1', 'tcp:4567'),
      'forward_failed'
    )
    expect(rewriteForwardedWs('ws://127.0.0.1:4567/session', 9999)).toBe('ws://127.0.0.1:9999/session')
  })
})

describe('Android lifecycle and cleanup over fake adb', () => {
  it('launches, waits for ready, reads tokens per session, and records shutdown exit', async () => {
    const setup = await setupStubAndroid()
    const testbed = await createTestbedWithAdapters(
      {env: setup.env, readyTimeoutMs: 1000},
      {android: adapterFor(setup.runtime)}
    )
    cleanups.push(() => testbed.close())
    const launchCall = setup.state.calls.find(call => call.args.join(' ').includes('am start'))
    expect(launchCall).toBeDefined()
    const launchCommand = launchCall?.args.at(-1) ?? ''
    expect(launchCommand).not.toContain('bilimusic.plugin.testbed.bootstrap')
    const launchMatch = /--es bilimusic\.plugin\.testbed\.launchId '([0-9a-f]{32})'$/u.exec(launchCommand)
    expect(launchMatch).not.toBeNull()
    const launchId = launchMatch?.[1] ?? ''
    expect(setup.state.launchIds).toEqual([launchId])
    const bootstrapPath = setup.state.writtenPaths.find(path => path.endsWith(`/run/bootstrap/${launchId}.json`))
    expect(bootstrapPath).toBeDefined()
    const bootstrap = parseJsonObject(bootstrapPath === undefined ? undefined : setup.state.files.get(bootstrapPath))
    expect(bootstrap).toMatchObject({
      contract: TESTBED_CONTRACT,
      launchId,
      offline: true,
      cdp: true,
      idleTimeoutMs: 60_000
    })
    expect(String(bootstrap.profile)).toMatch(/^profiles\/ephemeral-[0-9a-f]{16}$/u)
    expect(typeof bootstrap.createdAt).toBe('string')
    const markerPath = [...setup.state.files.keys()].find(path => path.endsWith('/marker.json'))
    const marker = parseJsonObject(markerPath === undefined ? undefined : setup.state.files.get(markerPath))
    expect(marker).toMatchObject({contract: TESTBED_CONTRACT, applicationId: setup.packageName, mode: 'ephemeral'})
    expect(String(marker.profileId)).toMatch(/^ephemeral-[0-9a-f]{16}$/u)
    const readyCall = setup.state.calls.find(call => call.args.join(' ').includes('/run/ready.json'))
    expect(readyCall).toBeDefined()

    const session = await testbed.openSession({reset: false})
    expect(session.sessionId).toBe(setup.stub.hello.sessionId)
    expect(setup.state.calls.some(call => call.args.join(' ').includes('/run/control.token'))).toBe(true)
    await session.close()
    await testbed.openSession({reset: false})
    expect(setup.stub.handshakeCount).toBe(2)

    const result = await testbed.close()
    expect(result).toEqual({observed: 'record', code: 0, reason: 'shutdown'})
    expect(setup.state.removedForwards).toContain(setup.stub.port)
    const removedProfile = setup.state.removedPaths.find(path => path.includes('bilimusic-testbed/profiles/ephemeral-'))
    expect(removedProfile).toBeDefined()
    expect(setup.state.forceStopped).toEqual([])
    expectNoDestructiveCalls(setup.state)
  })

  it('keeps a named profile and stops a client-started AVD unless keepRunning is set', async () => {
    const setup = await setupStubAndroid({
      android: {device: {avd: 'Pixel_Test'}, profile: {mode: 'named', name: 'persist-one'}},
      fake: {devices: [], pids: {}},
      envExtra: {offline: true}
    })
    const testbed = await createTestbedWithAdapters(
      {env: setup.env, readyTimeoutMs: 1000},
      {android: adapterFor(setup.runtime)}
    )
    cleanups.push(() => testbed.close())
    expect(setup.state.spawnCalls).toHaveLength(1)
    expect(setup.state.calls.some(call => call.args.join(' ').includes('/profiles/persist-one/run/ready.json'))).toBe(
      true
    )
    await testbed.openSession({reset: false})
    const result = await testbed.close()
    expect(result).toMatchObject({observed: 'record', reason: 'shutdown'})
    expect(setup.state.removedPaths).toEqual([])
    expect(setup.state.emulatorStopCalls).toBe(1)
    expect(setup.state.emulatorHandleStops).toBe(1)

    const kept = await setupStubAndroid({
      android: {device: {avd: 'Pixel_Test', keepRunning: true}},
      fake: {devices: [], pids: {}},
      envExtra: {offline: true}
    })
    const keptTestbed = await createTestbedWithAdapters(
      {env: kept.env, readyTimeoutMs: 1000},
      {android: adapterFor(kept.runtime)}
    )
    cleanups.push(() => keptTestbed.close())
    await keptTestbed.openSession({reset: false})
    await keptTestbed.close()
    expect(kept.state.emulatorStopCalls).toBe(0)
    expect(kept.state.emulatorHandleStops).toBe(0)
  })

  it('stops the AVD after ready timeout but sends no force-stop or profile delete without confirmed ownership', async () => {
    const setup = await setupStubAndroid({
      fake: {
        readyText: () => undefined,
        pids: {'app.bilimusic.mobile.testbed.v1': [100]},
        devices: [],
        installed: {'app.bilimusic.mobile.testbed.v1': {versionName: '1.2.3', versionCode: 1}}
      },
      android: {device: {avd: 'Pixel_Test'}}
    })
    const error = await expectCode(
      createTestbedWithAdapters({env: setup.env, readyTimeoutMs: 250}, {android: adapterFor(setup.runtime)}),
      'ready_timeout'
    )
    expect(error.code).toBe('ready_timeout')
    expect(setup.state.forceStopped).toEqual([])
    expect(setup.state.removedPaths).toEqual([])
    expect(setup.state.emulatorStopCalls).toBe(1)
    expect(setup.state.emulatorHandleStops).toBe(1)
  })

  it('reports terminated_without_record after cleaning up when shutdown has no exit record', async () => {
    const setup = await setupStubAndroid({shutdownRecord: false})
    const testbed = await createTestbedWithAdapters(
      {env: setup.env, readyTimeoutMs: 1000},
      {android: adapterFor(setup.runtime)}
    )
    const session = await testbed.openSession({reset: false})
    await session.close()
    const reopened = await testbed.openSession({reset: false})
    expect(reopened.isClosed).toBe(false)
    const error = await expectCode(testbed.close(), 'terminated_without_record')
    expect(error.code).toBe('terminated_without_record')
    expect(setup.state.removedForwards).toContain(setup.stub.port)
    expect(setup.state.removedPaths.some(path => path.includes('bilimusic-testbed/profiles/ephemeral-'))).toBe(true)
  })

  it('reads the control token through run-as and reports missing tokens', async () => {
    const setup = await setupStubAndroid()
    setup.state.tokenText = () => undefined
    const testbed = await createTestbedWithAdapters(
      {env: setup.env, readyTimeoutMs: 1000},
      {android: adapterFor(setup.runtime)}
    )
    cleanups.push(() => testbed.close())
    await expectCode(testbed.openSession({reset: false}), 'auth_token_unavailable')
  })

  it('validates hello platform, offline and version before opening a session', async () => {
    const badPlatform = await setupStubAndroid({stub: {platform: undefined}})
    const platformTestbed = await createTestbedWithAdapters(
      {env: badPlatform.env, readyTimeoutMs: 1000},
      {android: adapterFor(badPlatform.runtime)}
    )
    cleanups.push(() => platformTestbed.close())
    const platformError = await expectCode(platformTestbed.openSession({reset: false}), 'environment_mismatch')
    expect((platformError.details as {field?: string}).field).toBe('platform')

    const wrongHelloVersion = await setupStubAndroid({
      stub: {hostVersion: '1.2.4'},
      fake: {installed: {'app.bilimusic.mobile.testbed.v1': {versionName: '1.2.3', versionCode: 1}}}
    })
    // Keep the ready record at the sidecar version while the hello reports another version.
    wrongHelloVersion.state.readyText = launchId =>
      JSON.stringify({
        ...wrongHelloVersion.stub.readyRecord(),
        identifier: wrongHelloVersion.packageName,
        platform: 'android',
        hostVersion: '1.2.3',
        tokenFile: 'run/control.token',
        ...(launchId === undefined ? {} : {launchId})
      })
    const helloEnv: E2eEnvironment = {...wrongHelloVersion.env}
    delete (helloEnv as {hostVersion?: string}).hostVersion
    const helloTestbed = await createTestbedWithAdapters(
      {env: helloEnv, readyTimeoutMs: 1000},
      {android: adapterFor(wrongHelloVersion.runtime)}
    )
    cleanups.push(() => helloTestbed.close())
    await expectCode(helloTestbed.openSession({reset: false}), 'testbed_version_mismatch')
  })

  it('keeps the first session operable when a second launch fails with lock_busy (dual-task)', async () => {
    const setup = await setupStubAndroid({
      shutdownRecord: false,
      fake: {readyText: () => undefined, pids: {'app.bilimusic.mobile.testbed.v1': [100]}}
    })
    const stub = setup.stub
    let active: {launchId: string; instanceId: string; root: string} | undefined
    let writtenExit: string | undefined
    setup.state.onBootstrapLaunch = launch => {
      const root = (launch.bootstrapPath ?? '').replace(/\/run\/bootstrap\/[^/]+$/u, '')
      if (active === undefined) {
        active = {launchId: launch.launchId, instanceId: 'dual-instance-a', root}
        setup.state.files.set(
          `${root}/run/ready.json`,
          minimalReady({
            ...stub.readyRecord(),
            identifier: setup.packageName,
            platform: 'android',
            tokenFile: 'run/control.token',
            instanceId: active.instanceId,
            launchId: launch.launchId
          })
        )
        return
      }
      setup.state.files.set(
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
    stub.setHandler('shutdown', () => {
      const current = active
      if (current === undefined) return {error: {code: 'internal_error', message: 'no active instance'}}
      writtenExit = JSON.stringify({
        contract: TESTBED_CONTRACT,
        instanceId: current.instanceId,
        launchId: current.launchId,
        code: 0,
        reason: 'shutdown',
        at: '2026-12-30T12:00:02Z'
      })
      setup.state.files.set(`${current.root}/run/exit.json`, writtenExit)
      setup.state.pids = {}
      return {result: {ok: true}}
    })

    // Task A launches, owns its instance, and can talk to the testbed.
    const testbedA = await createTestbedWithAdapters(
      {env: setup.env, readyTimeoutMs: 1000},
      {android: adapterFor(setup.runtime)}
    )
    cleanups.push(() => testbedA.close())
    expect(active).toBeDefined()
    const launchA = active?.launchId ?? ''
    const rootA = active?.root ?? ''
    const sessionA = await testbedA.openSession({reset: false})
    expect((await sessionA.state()).installed).toEqual([])

    // Task B wakes the same package while A holds the single-instance lock.
    const error = await expectCode(
      createTestbedWithAdapters({env: setup.env, readyTimeoutMs: 1000}, {android: adapterFor(setup.runtime)}),
      'launch_failed'
    )
    expect(error.details).toMatchObject({reason: 'lock_busy', code: 5})
    expect(setup.state.launchIds).toHaveLength(2)
    const launchB = setup.state.launchIds[1] ?? ''
    expect(launchB).not.toBe(launchA)
    expect(setup.state.forceStopped).toEqual([])
    expect(setup.state.removedPaths).toEqual([])
    expect(setup.state.pids[setup.packageName]).toEqual([100])
    // B's failure is recorded per request; A's files stay intact.
    const failurePath = [...setup.state.files.keys()].find(key => key.endsWith(`/run/launches/${launchB}.json`))
    expect(failurePath).toBeDefined()
    expect(parseJsonObject(setup.state.files.get(`${rootA}/run/ready.json`))).toMatchObject({
      instanceId: 'dual-instance-a',
      launchId: launchA
    })
    expect(setup.state.files.has(`${rootA}/run/exit.json`)).toBe(false)

    // A's session remains operable after B failed.
    expect((await sessionA.state()).active).toEqual([])

    const resultA = await testbedA.close()
    expect(resultA).toEqual({observed: 'record', code: 0, reason: 'shutdown'})
    expect(parseJsonObject(writtenExit)).toMatchObject({instanceId: 'dual-instance-a', launchId: launchA})
    expect(setup.state.removedPaths).toEqual([rootA])
    expect(setup.state.forceStopped).toEqual([])
    expect([...setup.state.files.keys()].some(key => key.endsWith(`/run/bootstrap/${launchB}.json`))).toBe(true)
  })

  it('reports per-request launch failure records without touching packages or profiles', async () => {
    for (const failure of [
      {reason: 'bootstrap_invalid', code: 2},
      {reason: 'bootstrap_expired', code: 2},
      {reason: 'bootstrap_consumed', code: 2},
      {reason: 'startup_failed', code: 3}
    ]) {
      const setup = await setupStubAndroid({
        fake: {
          readyText: () => undefined,
          pids: {'app.bilimusic.mobile.testbed.v1': [100]},
          installed: {'app.bilimusic.mobile.testbed.v1': {versionName: '1.2.3', versionCode: 1}}
        }
      })
      setup.state.onBootstrapLaunch = launch => {
        const root = (launch.bootstrapPath ?? '').replace(/\/run\/bootstrap\/[^/]+$/u, '')
        setup.state.files.set(
          `${root}/run/launches/${launch.launchId}.json`,
          JSON.stringify({
            contract: TESTBED_CONTRACT,
            launchId: launch.launchId,
            ok: false,
            code: failure.code,
            reason: failure.reason,
            at: '2026-12-30T12:00:01Z'
          })
        )
      }
      const error = await expectCode(
        createTestbedWithAdapters({env: setup.env, readyTimeoutMs: 1000}, {android: adapterFor(setup.runtime)}),
        'launch_failed'
      )
      expect(error.details).toMatchObject({reason: failure.reason, code: failure.code})
      expect(setup.state.forceStopped).toEqual([])
      expect(setup.state.removedPaths).toEqual([])
      expect(setup.state.pids[setup.packageName]).toEqual([100])
    }
  })

  it('does not adopt a ready record that reports another launchId', async () => {
    const setup = await setupStubAndroid({
      fake: {
        readyText: () => undefined,
        pids: {'app.bilimusic.mobile.testbed.v1': [100]}
      }
    })
    setup.state.readyText = () =>
      JSON.stringify({
        ...setup.stub.readyRecord(),
        identifier: setup.packageName,
        platform: 'android',
        tokenFile: 'run/control.token',
        launchId: 'a'.repeat(32)
      })
    await expectCode(
      createTestbedWithAdapters({env: setup.env, readyTimeoutMs: 250}, {android: adapterFor(setup.runtime)}),
      'ready_timeout'
    )
    expect(setup.state.forceStopped).toEqual([])
    expect(setup.state.removedPaths).toEqual([])
  })

  it('re-validates the profile marker before force-stop and temp profile deletion', async () => {
    const setup = await setupStubAndroid({shutdownRecord: false})
    const testbed = await createTestbedWithAdapters(
      {env: setup.env, readyTimeoutMs: 1000},
      {android: adapterFor(setup.runtime)}
    )
    cleanups.push(() => testbed.close())
    await testbed.openSession({reset: false})
    const markerPath = [...setup.state.files.keys()].find(path => path.endsWith('/marker.json')) ?? ''
    const marker = parseJsonObject(setup.state.files.get(markerPath))
    setup.state.files.set(markerPath, JSON.stringify({...marker, profileId: 'another-profile'}))
    await expectCode(testbed.close(), 'terminated_without_record')
    expect(setup.state.forceStopped).toEqual([])
    expect(setup.state.removedPaths).toEqual([])
    expect(setup.state.pids[setup.packageName]).toEqual([100])
  })

  it('ignores exit records owned by another launch and never infers an exit code', async () => {
    const setup = await setupStubAndroid({shutdownRecord: false})
    const testbed = await createTestbedWithAdapters(
      {env: setup.env, readyTimeoutMs: 1000},
      {android: adapterFor(setup.runtime)}
    )
    cleanups.push(() => testbed.close())
    await testbed.openSession({reset: false})
    setup.stub.setHandler('shutdown', () => {
      setup.state.exitRecordText = () =>
        JSON.stringify({
          contract: TESTBED_CONTRACT,
          instanceId: setup.stub.instanceId,
          launchId: 'f'.repeat(32),
          code: 0,
          reason: 'shutdown',
          at: '2026-12-30T12:00:02Z'
        })
      return {result: {ok: true}}
    })
    await expectCode(testbed.close(), 'terminated_without_record')
    expect(setup.state.forceStopped).toEqual([setup.packageName])
    expect(setup.state.removedPaths.some(path => path.includes('bilimusic-testbed/profiles/ephemeral-'))).toBe(true)
  })

  it('fails closed on a ready record without launchId instead of adopting it', async () => {
    const setup = await setupStubAndroid({shutdownRecord: false})
    setup.state.readyText = () =>
      JSON.stringify({
        ...setup.stub.readyRecord(),
        identifier: setup.packageName,
        pid: 100,
        platform: 'android',
        tokenFile: 'run/control.token'
      })
    await expectCode(
      createTestbedWithAdapters({env: setup.env, readyTimeoutMs: 250}, {android: adapterFor(setup.runtime)}),
      'ready_timeout'
    )
    expect(setup.state.forceStopped).toEqual([])
    expect(setup.state.removedPaths).toEqual([])
    expect(setup.state.pids[setup.packageName]).toEqual([100])
  })

  it('reports client-side marker diagnostics outside the host launch-failure reasons', async () => {
    const setup = await setupStubAndroid({fake: {readyText: () => undefined}})
    setup.state.onBootstrapLaunch = () => {
      const markerPath = [...setup.state.files.keys()].find(path => path.endsWith('/marker.json'))
      if (markerPath === undefined) return
      const marker = parseJsonObject(setup.state.files.get(markerPath))
      setup.state.files.set(markerPath, JSON.stringify({...marker, profileId: 'another-profile'}))
      setup.state.readyText = launchId => androidReady(launchId, {pid: 100, instanceId: setup.stub.instanceId})
    }
    const error = await expectCode(
      createTestbedWithAdapters({env: setup.env, readyTimeoutMs: 1000}, {android: adapterFor(setup.runtime)}),
      'launch_failed'
    )
    const details = error.details as Record<string, unknown> | undefined
    expect(details).toMatchObject({diagnostic: 'profile_owner_mismatch'})
    expect(details === undefined ? 'missing' : 'reason' in details).toBe(false)
    expect(setup.state.forceStopped).toEqual([])
    expect(setup.state.removedPaths).toEqual([])
  })

  it('does not stop the package or delete a profile when another instance is running after this launch exited', async () => {
    const setup = await setupStubAndroid({shutdownRecord: false})
    const testbed = await createTestbedWithAdapters(
      {env: setup.env, readyTimeoutMs: 1000},
      {android: adapterFor(setup.runtime)}
    )
    cleanups.push(() => testbed.close())
    await testbed.openSession({reset: false})
    const launchA = setup.state.launchIds[0] ?? ''
    const markerPath = [...setup.state.files.keys()].find(path => path.endsWith('/marker.json')) ?? ''
    const rootA = markerPath.replace(/\/marker\.json$/u, '')
    setup.state.files.set(
      `${rootA}/run/ready.json`,
      androidReady(launchA, {pid: 100, instanceId: setup.stub.instanceId})
    )
    // A's instance exited without cleanup; B now runs the same package on a new
    // ephemeral profile with a different launchId and pid.
    const launchB = 'b'.repeat(32)
    const rootB = 'bilimusic-testbed/profiles/ephemeral-bbbbbbbbbbbbbbbb'
    setup.state.files.set(
      `${rootB}/marker.json`,
      JSON.stringify({
        contract: TESTBED_CONTRACT,
        profileId: 'ephemeral-bbbbbbbbbbbbbbbb',
        applicationId: setup.packageName,
        mode: 'ephemeral',
        createdAt: '2026-12-30T12:00:00Z'
      })
    )
    setup.state.files.set(`${rootB}/run/ready.json`, androidReady(launchB, {pid: 200, instanceId: 'dual-instance-b'}))
    setup.state.pids = {[setup.packageName]: [200]}
    await expectCode(testbed.close(), 'terminated_without_record')
    expect(setup.state.forceStopped).toEqual([])
    expect(setup.state.removedPaths).toEqual([])
    expect(setup.state.pids[setup.packageName]).toEqual([200])
    expect(setup.state.files.has(`${rootA}/run/ready.json`)).toBe(true)
    expect(setup.state.files.has(`${rootB}/marker.json`)).toBe(true)
    expect(setup.state.files.has(`${rootB}/run/ready.json`)).toBe(true)
  })

  it('does not stop or delete when the profile ready record no longer carries this launchId', async () => {
    const setup = await setupStubAndroid({shutdownRecord: false})
    const testbed = await createTestbedWithAdapters(
      {env: setup.env, readyTimeoutMs: 1000},
      {android: adapterFor(setup.runtime)}
    )
    cleanups.push(() => testbed.close())
    await testbed.openSession({reset: false})
    const markerPath = [...setup.state.files.keys()].find(path => path.endsWith('/marker.json')) ?? ''
    const root = markerPath.replace(/\/marker\.json$/u, '')
    setup.state.files.set(
      `${root}/run/ready.json`,
      androidReady('c'.repeat(32), {pid: 100, instanceId: setup.stub.instanceId})
    )
    await expectCode(testbed.close(), 'terminated_without_record')
    expect(setup.state.forceStopped).toEqual([])
    expect(setup.state.removedPaths).toEqual([])
    expect(setup.state.pids[setup.packageName]).toEqual([100])
  })

  it('keeps host launch-failure records and legacy exit ownership fail-closed', () => {
    const legacy = {
      contract: TESTBED_CONTRACT,
      instanceId: 'legacy-instance',
      code: 0,
      reason: 'shutdown',
      at: '2026-12-30T12:00:00Z'
    }
    expect(exitRecordOwnedBy(legacy, 'legacy-instance', undefined)).toBe(true)
    expect(exitRecordOwnedBy({...legacy, launchId: 'a'.repeat(32)}, 'legacy-instance', undefined)).toBe(false)
    expect(exitRecordOwnedBy(legacy, 'legacy-instance', 'a'.repeat(32))).toBe(false)
    expect(exitRecordOwnedBy({...legacy, launchId: 'a'.repeat(32)}, 'legacy-instance', 'a'.repeat(32))).toBe(true)
    const launchId = 'a'.repeat(32)
    expectSyncCode(
      () =>
        parseLaunchFailureRecord(
          JSON.stringify({
            contract: TESTBED_CONTRACT,
            launchId,
            ok: false,
            code: 2,
            reason: 'profile_owner_mismatch',
            at: '2026-12-30T12:00:00Z'
          }),
          launchId
        ),
      'protocol_error'
    )
  })
})
