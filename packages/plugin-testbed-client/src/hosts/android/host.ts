import {randomBytes} from 'node:crypto'
import {resolveAndroidCdpConfig} from '../../cdp/cdp.js'
import type {CdpConfig} from '../../cdp/types.js'
import {validateHelloEnvironment} from '../../connection.js'
import type {AndroidProfileMarker, ExitRecord, HelloMessage, ReadyRecord} from '../../contract.js'
import {TESTBED_CONTRACT} from '../../contract.js'
import {hasAndroidEndpoint} from '../../environment.js'
import type {
  AndroidApkOptions,
  AndroidDeviceOption,
  AndroidE2eEnvironment,
  AndroidEnvironmentOptions,
  E2eEnvironment
} from '../../environment.js'
import type {HostAdapter, HostPrepareContext, HostRuntime} from '../types.js'
import {TestbedError} from '../../errors.js'
import {parseReadyRecord} from '../../ready.js'
import type {TestbedCloseResult} from '../../types.js'
import {isRecord} from '../../validate.js'
import {isValidAndroidPackage, prepareAndroidPackage, type PreparedAndroidPackage} from './apk.js'
import {resolveAdbExecutable, readRunAsFile, removeRunAsPath, runAdb, runAdbShell, writeRunAsFile} from './adb.js'
import type {AdbTool} from './adb.js'
import {assertLaunchSucceeded, buildAndroidBootstrap, buildLaunchCommand, resolveLaunchComponent} from './bootstrap.js'
import type {AndroidBootstrapOptions} from './bootstrap.js'
import {normalizeAndroidBootstrapOptions} from './bootstrap.js'
import {selectAndroidDevice} from './device.js'
import type {SelectedDevice} from './device.js'
import {
  bootstrapFileRelative,
  exitRecordOwnedBy,
  launchFailureFileRelative,
  parseExitRecord,
  parseLaunchFailureRecord,
  parseProfileMarker,
  profileMarkerMatches,
  resolveAndroidProfilePaths
} from './files.js'
import type {AndroidProfilePaths} from './files.js'
import {createForward, rewriteForwardedWs} from './forward.js'
import {defaultAndroidRuntime} from './runtime.js'
import type {AndroidRuntime} from './runtime.js'

const READY_POLL_INTERVAL_MS = 100
const EXIT_POLL_INTERVAL_MS = 100
const CLOSE_EXIT_RECORD_TIMEOUT_MS = 3000
const CDP_TIMEOUT_MS = 10_000
const DEVICE_BOOT_TIMEOUT_MS = 120_000

interface NormalizedAndroidOptions {
  android: AndroidEnvironmentOptions
  device: AndroidDeviceOption
  adbExecutable: string
  profile: AndroidProfilePaths
  bootstrap: AndroidBootstrapOptions
  apk?: AndroidApkOptions
  packageName?: string
}

interface TrackedForward {
  localPort: number
  remote: string
  remove(): Promise<void>
}

class AndroidResources {
  readonly forwards = new Map<number, TrackedForward>()
  /** True only after this task's launchId was reported by a validated ready record. */
  ownedInstance = false
  /** Ready record accepted for this launch, retained for cleanup ownership checks. */
  connectedReady?: ReadyRecord
  private cleanupPromise: Promise<unknown[]> | undefined

  constructor(
    readonly adb: AdbTool,
    readonly device: SelectedDevice,
    readonly packageName: string,
    readonly profile: AndroidProfilePaths,
    readonly launchId: string
  ) {}

  async addForward(remote: string): Promise<TrackedForward> {
    const handle = await createForward(this.adb, this.device.serial, remote)
    const tracked: TrackedForward = {
      localPort: handle.localPort,
      remote,
      remove: async (): Promise<void> => {
        try {
          await handle.remove()
        } finally {
          this.forwards.delete(handle.localPort)
        }
      }
    }
    this.forwards.set(tracked.localPort, tracked)
    return tracked
  }

  async removeForward(localPort: number): Promise<void> {
    const tracked = this.forwards.get(localPort)
    if (tracked !== undefined) await tracked.remove()
  }

  cleanup(): Promise<unknown[]> {
    this.cleanupPromise ??= this.performCleanup()
    return this.cleanupPromise
  }

  private async performCleanup(): Promise<unknown[]> {
    const errors: unknown[] = []
    for (const forward of [...this.forwards.values()]) {
      try {
        await forward.remove()
      } catch (error) {
        errors.push(error)
      }
    }
    // Instance ownership must be re-confirmed against the profile marker, the
    // profile's ready record and live process ids before stopping the package or
    // deleting the profile directory.
    const ownership = await inspectCleanupOwnership(this).catch(() => undefined)
    if (ownership !== undefined) await this.stopOwnedInstance(errors, ownership)
    await stopEmulator(this.adb, this.device, errors)
    return errors
  }

  private async stopOwnedInstance(errors: unknown[], ownership: CleanupOwnership): Promise<void> {
    if (ownership.ownedProcessAlive) {
      try {
        const result = await runAdbShell(this.adb, this.device.serial, `am force-stop ${this.packageName}`, 5000)
        if (result.exitCode !== 0) {
          errors.push(new TestbedError('adb_unavailable', 'adb could not stop the Android testbed package'))
        }
      } catch (error) {
        errors.push(error)
      }
    }
    if (this.profile.mode !== 'ephemeral') return
    // A running package process that is not this launch's pid belongs to another
    // instance (for example a dual-task second launch); leave it and this profile alone.
    if (ownership.packageProcessRunning && !ownership.ownedProcessAlive) return
    try {
      await removeRunAsPath(this.adb, this.device.serial, this.packageName, this.profile.rootRelative)
    } catch (error) {
      errors.push(error)
    }
  }
}

interface CleanupOwnership {
  ownedProcessAlive: boolean
  packageProcessRunning: boolean
}

/**
 * Re-checks that the connected instance still belongs to this launch before
 * cleanup: the profile marker must match, the profile's own ready record must
 * still report this launchId and the connected instanceId, and the live pids
 * must include the connected ready pid whenever the package has a live process.
 * A live process with a different pid belongs to another instance and blocks
 * both force-stop and profile deletion.
 */
async function inspectCleanupOwnership(resources: AndroidResources): Promise<CleanupOwnership | undefined> {
  const connected = resources.connectedReady
  if (!resources.ownedInstance || connected === undefined) return undefined
  if (!(await verifyProfileMarker(resources))) return undefined
  const readyText = await readRunAsFile(
    resources.adb,
    resources.device.serial,
    resources.packageName,
    resources.profile.readyRelative
  )
  if (readyText === undefined) return undefined
  let current: ReadyRecord
  try {
    current = parseReadyRecord(readyText)
  } catch {
    return undefined
  }
  if (current.launchId !== resources.launchId || current.instanceId !== connected.instanceId) return undefined
  const pids = await discoverProcessPids(resources.adb, resources.device.serial, resources.packageName)
  return {
    ownedProcessAlive: pids.includes(connected.pid),
    packageProcessRunning: pids.length > 0
  }
}

async function readProfileMarker(resources: AndroidResources): Promise<AndroidProfileMarker | undefined> {
  const text = await readRunAsFile(
    resources.adb,
    resources.device.serial,
    resources.packageName,
    resources.profile.markerRelative
  )
  if (text === undefined) return undefined
  return parseProfileMarker(text)
}

async function ensureProfileMarker(resources: AndroidResources, createdAt: string): Promise<void> {
  let existing: AndroidProfileMarker | undefined
  try {
    existing = await readProfileMarker(resources)
  } catch {
    throw new TestbedError('launch_failed', 'Android testbed profile marker is invalid', {
      details: {diagnostic: 'profile_owner_mismatch'}
    })
  }
  if (existing !== undefined) {
    if (!profileMarkerMatches(existing, resources.profile, resources.packageName)) {
      throw new TestbedError('launch_failed', 'Android testbed profile belongs to another owner', {
        details: {diagnostic: 'profile_owner_mismatch'}
      })
    }
    return
  }
  const marker: AndroidProfileMarker = {
    contract: TESTBED_CONTRACT,
    profileId: resources.profile.id,
    applicationId: resources.packageName,
    mode: resources.profile.mode,
    createdAt
  }
  await writeRunAsFile(
    resources.adb,
    resources.device.serial,
    resources.packageName,
    resources.profile.markerRelative,
    JSON.stringify(marker)
  )
}

async function verifyProfileMarker(resources: AndroidResources): Promise<boolean> {
  try {
    const marker = await readProfileMarker(resources)
    return marker !== undefined && profileMarkerMatches(marker, resources.profile, resources.packageName)
  } catch {
    return false
  }
}

async function stopEmulator(adb: AdbTool, device: SelectedDevice, errors: unknown[]): Promise<void> {
  if (!device.emulatorStarted || device.keepRunning) return
  try {
    await runAdb(adb, ['emu', 'kill'], {serial: device.serial, timeoutMs: 5000})
  } catch (error) {
    errors.push(error)
  }
  if (device.emulator !== undefined) {
    try {
      await device.emulator.stop()
    } catch (error) {
      errors.push(error)
    }
  }
}

function normalizeSerialDevice(value: Record<string, unknown>): AndroidDeviceOption {
  if (typeof value.serial !== 'string' || value.serial.trim().length === 0) {
    throw new TestbedError('invalid_argument', 'Android device serial must be a non-empty string')
  }
  return {serial: value.serial}
}

function normalizeAvdDevice(value: Record<string, unknown>): AndroidDeviceOption {
  if (typeof value.avd !== 'string' || value.avd.trim().length === 0) {
    throw new TestbedError('invalid_argument', 'Android AVD name must be a non-empty string')
  }
  if (value.cold !== undefined && typeof value.cold !== 'boolean') {
    throw new TestbedError('invalid_argument', 'Android AVD cold option must be a boolean')
  }
  if (value.keepRunning !== undefined && typeof value.keepRunning !== 'boolean') {
    throw new TestbedError('invalid_argument', 'Android AVD keepRunning option must be a boolean')
  }
  return {
    avd: value.avd,
    ...(value.cold === undefined ? {} : {cold: value.cold}),
    ...(value.keepRunning === undefined ? {} : {keepRunning: value.keepRunning})
  }
}

function normalizeDeviceOption(value: unknown): {option: AndroidDeviceOption} {
  if (value === undefined || value === 'auto') return {option: 'auto'}
  if (!isRecord(value)) {
    throw new TestbedError('invalid_argument', 'Android device option must be "auto" or an object')
  }
  const hasSerial = 'serial' in value
  const hasAvd = 'avd' in value
  if (hasSerial && hasAvd) {
    throw new TestbedError('invalid_argument', 'Android device option cannot set both serial and avd')
  }
  if (hasSerial) return {option: normalizeSerialDevice(value)}
  if (hasAvd) return {option: normalizeAvdDevice(value)}
  throw new TestbedError('invalid_argument', 'Android device option must set serial or avd')
}

function normalizeApkOption(value: unknown): AndroidApkOptions | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) {
    throw new TestbedError('invalid_argument', 'Android apk option must be an object')
  }
  if (typeof value.path !== 'string' || value.path.trim().length === 0) {
    throw new TestbedError('invalid_argument', 'Android apk path must be a non-empty string')
  }
  if (value.version !== undefined && (typeof value.version !== 'string' || value.version.length === 0)) {
    throw new TestbedError('invalid_argument', 'Android apk version must be a non-empty string')
  }
  if (value.sha256 !== undefined && (typeof value.sha256 !== 'string' || value.sha256.length === 0)) {
    throw new TestbedError('invalid_argument', 'Android apk sha256 must be a non-empty string')
  }
  return {
    path: value.path,
    ...(value.version === undefined ? {} : {version: value.version}),
    ...(value.sha256 === undefined ? {} : {sha256: value.sha256})
  }
}
function validateAndroidEnvironment(env: E2eEnvironment): AndroidE2eEnvironment {
  if (!isRecord(env) || !hasAndroidEndpoint(env)) {
    throw new TestbedError('invalid_argument', 'Android host requires an Android environment')
  }
  if (env.testbed !== undefined) {
    throw new TestbedError('invalid_argument', 'Android environments cannot set env.testbed')
  }
  if (env.offline !== undefined && typeof env.offline !== 'boolean') {
    throw new TestbedError('invalid_argument', 'offline must be a boolean')
  }
  if (env.offline === false) {
    throw new TestbedError('invalid_argument', 'Android testbed only supports offline mode')
  }
  if (!isRecord(env.endpoint.android)) {
    throw new TestbedError('invalid_argument', 'endpoint.android must be an object')
  }
  if (env.cdp !== undefined) {
    if (!isRecord(env.cdp)) {
      throw new TestbedError('invalid_argument', 'env.cdp must be an object')
    }
    if (env.cdp.enabled !== undefined && typeof env.cdp.enabled !== 'boolean') {
      throw new TestbedError('invalid_argument', 'env.cdp.enabled must be a boolean')
    }
  }
  return env
}

function normalizeAndroidOptions(env: E2eEnvironment): NormalizedAndroidOptions {
  const androidEnv = validateAndroidEnvironment(env)
  const options = androidEnv.endpoint.android
  const device = normalizeDeviceOption(options.device).option
  const adbExecutable = resolveAdbExecutable(options.adb)
  if (options.package !== undefined && !isValidAndroidPackage(options.package)) {
    throw new TestbedError('invalid_argument', 'Android package override is not a valid package name')
  }
  const apk = normalizeApkOption(options.apk)
  if (options.autoInstall !== undefined && typeof options.autoInstall !== 'boolean') {
    throw new TestbedError('invalid_argument', 'Android autoInstall must be a boolean')
  }
  if (options.profile !== undefined && !isRecord(options.profile)) {
    throw new TestbedError('invalid_argument', 'Android profile must be an object')
  }
  const profile = resolveAndroidProfilePaths(options.profile)
  const cdp = androidEnv.cdp?.enabled ?? true
  const bootstrap = normalizeAndroidBootstrapOptions({
    cdp,
    ...(options.idleTimeoutMs === undefined ? {} : {idleTimeoutMs: options.idleTimeoutMs})
  })
  return {
    android: options,
    device,
    adbExecutable,
    profile,
    bootstrap,
    ...(apk === undefined ? {} : {apk}),
    ...(options.package === undefined ? {} : {packageName: options.package})
  }
}
function validateAndroidReady(
  ready: ReadyRecord,
  prepared: PreparedAndroidPackage,
  expectedHostVersion: string | undefined
): void {
  if (ready.platform !== 'android') {
    throw new TestbedError('testbed_version_mismatch', 'Android ready record does not report platform android', {
      details: {field: 'platform', expected: 'android', actual: ready.platform ?? null}
    })
  }
  if (typeof ready.identifier !== 'string' || ready.identifier.length === 0) {
    throw new TestbedError('invalid_ready_file', 'Android ready record is missing identifier')
  }
  if (ready.identifier !== prepared.packageName) {
    throw new TestbedError(
      'testbed_version_mismatch',
      'Android ready record identifier does not match the runtime applicationId',
      {details: {field: 'identifier', expected: prepared.packageName, actual: ready.identifier}}
    )
  }
  if (typeof ready.port !== 'number' || !Number.isInteger(ready.port) || ready.port < 1 || ready.port > 65535) {
    throw new TestbedError('invalid_ready_file', 'testbed ready record port is invalid')
  }
  const expectedVersion = expectedHostVersion ?? prepared.hostVersion
  if (ready.hostVersion !== expectedVersion) {
    throw new TestbedError('testbed_version_mismatch', 'Android ready record hostVersion does not match', {
      details: {expected: expectedVersion, actual: ready.hostVersion}
    })
  }
  if (
    prepared.hostApiVersion !== undefined &&
    ready.hostApiVersion !== undefined &&
    ready.hostApiVersion !== prepared.hostApiVersion
  ) {
    throw new TestbedError('testbed_version_mismatch', 'Android ready record hostApiVersion does not match', {
      details: {expected: prepared.hostApiVersion, actual: ready.hostApiVersion}
    })
  }
}

async function waitForAndroidReady(
  resources: AndroidResources,
  prepared: PreparedAndroidPackage,
  expectedHostVersion: string | undefined,
  readyTimeoutMs: number
): Promise<ReadyRecord> {
  const {adb, device, packageName, profile, launchId} = resources
  const runtime = adb.runtime
  const deadline = runtime.now() + readyTimeoutMs
  for (;;) {
    const failureText = await readRunAsFile(
      adb,
      device.serial,
      packageName,
      launchFailureFileRelative(profile, launchId)
    )
    if (failureText !== undefined) {
      const failure = parseLaunchFailureRecord(failureText, launchId)
      throw new TestbedError('launch_failed', 'Android testbed launch failed', {
        details: {reason: failure.reason, code: failure.code, launchId}
      })
    }
    const text = await readRunAsFile(adb, device.serial, packageName, profile.readyRelative)
    if (text !== undefined) {
      const ready = parseReadyRecord(text)
      // Only a ready record for this exact launchId can be adopted. Android hosts
      // must report it; records without it or with another id belong to another
      // request and are ignored while polling continues (fail-closed).
      if (ready.launchId === launchId) {
        validateAndroidReady(ready, prepared, expectedHostVersion)
        if (!(await verifyProfileMarker(resources))) {
          throw new TestbedError('launch_failed', 'Android testbed profile marker does not match', {
            details: {diagnostic: 'profile_owner_mismatch', launchId}
          })
        }
        resources.ownedInstance = true
        resources.connectedReady = ready
        return ready
      }
    }
    if (runtime.now() >= deadline) {
      throw new TestbedError('ready_timeout', 'timed out waiting for the Android testbed ready record')
    }
    await runtime.sleep(READY_POLL_INTERVAL_MS)
  }
}

async function launchAndroidTestbed(resources: AndroidResources, launchId: string): Promise<void> {
  const {adb, device, packageName} = resources
  const runShell = (command: string): Promise<{stdout: string; exitCode: number}> =>
    runAdbShell(adb, device.serial, command, 10_000)
  const component = await resolveLaunchComponent(runShell, packageName)
  const result = await runAdbShell(adb, device.serial, buildLaunchCommand(component, launchId), 15_000)
  assertLaunchSucceeded(result)
}

async function readExitOnce(resources: AndroidResources, ready: ReadyRecord): Promise<ExitRecord | undefined> {
  const text = await readRunAsFile(
    resources.adb,
    resources.device.serial,
    resources.packageName,
    resources.profile.exitRelative
  )
  if (text === undefined) return undefined
  const record = parseExitRecord(text)
  if (!exitRecordOwnedBy(record, ready.instanceId, ready.launchId)) return undefined
  return record
}

async function waitForExitRecord(
  resources: AndroidResources,
  ready: ReadyRecord,
  timeoutMs: number
): Promise<ExitRecord | undefined> {
  const runtime = resources.adb.runtime
  const deadline = runtime.now() + timeoutMs
  for (;;) {
    const record = await readExitOnce(resources, ready)
    if (record !== undefined) return record
    if (runtime.now() >= deadline) return undefined
    await runtime.sleep(EXIT_POLL_INTERVAL_MS)
  }
}

function parsePids(output: string): number[] {
  const pids: number[] = []
  for (const token of output.split(/\s+/u)) {
    if (!/^\d+$/u.test(token)) continue
    const pid = Number(token)
    if (Number.isInteger(pid) && pid > 0) pids.push(pid)
  }
  return pids
}

async function pidof(adb: AdbTool, serial: string, name: string): Promise<number[]> {
  const result = await runAdbShell(adb, serial, `pidof ${name}`, 3000)
  if (result.exitCode !== 0) return []
  return parsePids(result.stdout)
}

async function psPids(adb: AdbTool, serial: string, packageName: string): Promise<number[]> {
  const result = await runAdbShell(adb, serial, 'ps -A -o PID,NAME', 5000)
  if (result.exitCode !== 0) return []
  const pids: number[] = []
  const names = new Set([packageName, `${packageName}:plugin_renderer`])
  for (const line of result.stdout.split(/\r?\n/u)) {
    const tokens = line.trim().split(/\s+/u)
    const pidToken = tokens[0]
    const name = tokens[1]
    if (pidToken === undefined || name === undefined || !names.has(name)) continue
    if (/^\d+$/u.test(pidToken)) pids.push(Number(pidToken))
  }
  return pids
}

async function discoverProcessPids(adb: AdbTool, serial: string, packageName: string): Promise<number[]> {
  const pids = new Set<number>()
  let missing = false
  for (const name of [packageName, `${packageName}:plugin_renderer`]) {
    const found = await pidof(adb, serial, name)
    if (found.length === 0) missing = true
    for (const pid of found) pids.add(pid)
  }
  if (missing) {
    for (const pid of await psPids(adb, serial, packageName)) pids.add(pid)
  }
  return [...pids].sort((left, right) => left - right)
}

async function discoverAndroidCdp(resources: AndroidResources, hello: HelloMessage): Promise<CdpConfig> {
  if (hello.frontend.kind !== 'cdp' || hello.capabilities.frontendCdp !== true) {
    return resolveAndroidCdpConfig(hello, [], async () => {}, CDP_TIMEOUT_MS)
  }
  if ((hello.frontend.transport ?? 'direct') !== 'adb-webview') {
    return resolveAndroidCdpConfig(hello, [], async () => {}, CDP_TIMEOUT_MS)
  }
  const pids = await discoverProcessPids(resources.adb, resources.device.serial, resources.packageName)
  const created: number[] = []
  const endpoints: {url: string; pid: number; socket: string}[] = []
  for (const pid of pids) {
    const socket = `webview_devtools_remote_${pid}`
    try {
      const forward = await resources.addForward(`localabstract:${socket}`)
      created.push(forward.localPort)
      endpoints.push({url: `http://127.0.0.1:${forward.localPort}`, pid, socket})
    } catch (error) {
      if (error instanceof TestbedError && error.code === 'adb_unavailable') throw error
      // Stale sockets or forward failures must not hide other processes.
    }
  }
  if (endpoints.length === 0) {
    throw new TestbedError('cdp_unavailable', 'no Android WebView DevTools sockets were found', {
      details: {package: resources.packageName}
    })
  }
  const close = async (): Promise<void> => {
    let firstError: unknown
    for (const port of created) {
      try {
        await resources.removeForward(port)
      } catch (error) {
        firstError ??= error
      }
    }
    if (firstError instanceof Error) throw firstError
  }
  try {
    return await resolveAndroidCdpConfig(hello, endpoints, close, CDP_TIMEOUT_MS)
  } catch (error) {
    await close().catch(() => undefined)
    throw error
  }
}

function createRuntime(
  env: E2eEnvironment,
  resources: AndroidResources,
  prepared: PreparedAndroidPackage,
  ready: ReadyRecord,
  ws: string
): HostRuntime {
  return {
    kind: 'android',
    owned: true,
    ws,
    async readToken(): Promise<string | undefined> {
      const text = await readRunAsFile(
        resources.adb,
        resources.device.serial,
        resources.packageName,
        resources.profile.tokenRelative
      )
      if (text === undefined) {
        throw new TestbedError('auth_token_unavailable', 'testbed control token could not be read')
      }
      const token = text.trim()
      if (token.length === 0) {
        throw new TestbedError('auth_token_unavailable', 'testbed control token file is empty')
      }
      return token
    },
    validateHello(hello: HelloMessage): void {
      validateHelloEnvironment(hello, env)
      if (hello.hostVersion !== prepared.hostVersion) {
        throw new TestbedError('testbed_version_mismatch', 'hello hostVersion does not match the Android testbed', {
          details: {expected: prepared.hostVersion, actual: hello.hostVersion}
        })
      }
      const hostApiVersion = (hello as {hostApiVersion?: unknown}).hostApiVersion
      if (
        prepared.hostApiVersion !== undefined &&
        hostApiVersion !== undefined &&
        hostApiVersion !== prepared.hostApiVersion
      ) {
        throw new TestbedError('testbed_version_mismatch', 'hello hostApiVersion does not match the Android testbed', {
          details: {expected: prepared.hostApiVersion, actual: hostApiVersion}
        })
      }
    },
    resolveCdp(hello: HelloMessage): Promise<CdpConfig> {
      return discoverAndroidCdp(resources, hello)
    },
    async closeOwned(sessions): Promise<TestbedCloseResult> {
      let hadOpenSession = false
      let shutdownAccepted = false
      for (const session of sessions) {
        if (session.isClosed) continue
        hadOpenSession = true
        try {
          await session.shutdown(0)
          shutdownAccepted = true
        } catch {
          // Observe the exit record or report terminated_without_record below.
        }
      }
      const record =
        hadOpenSession || shutdownAccepted
          ? await waitForExitRecord(resources, ready, CLOSE_EXIT_RECORD_TIMEOUT_MS)
          : await readExitOnce(resources, ready)
      const errors = await resources.cleanup()
      if (record !== undefined) {
        if (errors.length > 0) throw errors[0]
        return {observed: 'record', code: record.code, reason: record.reason}
      }
      if (hadOpenSession) {
        throw new TestbedError('terminated_without_record', 'Android testbed terminated without writing an exit record')
      }
      if (errors.length > 0) throw errors[0]
      return {observed: 'none'}
    },
    async dispose(): Promise<void> {
      await resources.cleanup()
    }
  }
}

/** Host adapter that prepares Android devices, packages, forwards, and cleanup. */
export class AndroidHostAdapter implements HostAdapter {
  readonly kind = 'android' as const

  constructor(private readonly providedRuntime?: AndroidRuntime) {}

  async prepare(context: HostPrepareContext): Promise<HostRuntime> {
    if (context.endpoint !== undefined) {
      throw new TestbedError('invalid_argument', 'explicit endpoint is only supported for local environments')
    }
    const normalized = normalizeAndroidOptions(context.env)
    const runtime = this.providedRuntime ?? defaultAndroidRuntime()
    const adb: AdbTool = {executable: normalized.adbExecutable, runtime}
    let device: SelectedDevice | undefined
    let resources: AndroidResources | undefined
    try {
      device = await selectAndroidDevice(adb, normalized.device, DEVICE_BOOT_TIMEOUT_MS)
      const androidOptions: AndroidEnvironmentOptions = {
        ...normalized.android,
        ...(normalized.apk === undefined ? {} : {apk: normalized.apk}),
        ...(normalized.packageName === undefined ? {} : {package: normalized.packageName})
      }
      const prepared = await prepareAndroidPackage(adb, device.serial, androidOptions, context.env.hostVersion)
      const launchId = randomBytes(16).toString('hex')
      const createdAt = new Date(runtime.now()).toISOString()
      resources = new AndroidResources(adb, device, prepared.packageName, normalized.profile, launchId)
      await ensureProfileMarker(resources, createdAt)
      const bootstrap = buildAndroidBootstrap(normalized.profile.id, {
        ...normalized.bootstrap,
        launchId,
        createdAt
      })
      await writeRunAsFile(
        adb,
        device.serial,
        prepared.packageName,
        bootstrapFileRelative(normalized.profile, launchId),
        JSON.stringify(bootstrap)
      )
      await launchAndroidTestbed(resources, launchId)
      const ready = await waitForAndroidReady(resources, prepared, context.env.hostVersion, context.readyTimeoutMs)
      const controlForward = await resources.addForward(`tcp:${ready.port}`)
      const ws = rewriteForwardedWs(ready.ws, controlForward.localPort)
      return createRuntime(context.env, resources, prepared, ready, ws)
    } catch (error) {
      if (resources !== undefined) {
        await resources.cleanup()
      } else if (device !== undefined) {
        const errors: unknown[] = []
        await stopEmulator(adb, device, errors)
      }
      throw error
    }
  }
}
