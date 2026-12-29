import {resolve} from 'node:path'
import {connectCdp} from './cdp/cdp.js'
import type {CdpConfig, CdpConnectOptions, CdpSession} from './cdp/types.js'
import {DEFAULT_READY_TIMEOUT_MS, DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_RESOLVE_TIMEOUT_MS} from './contract.js'
import type {HelloMessage} from './contract.js'
import {openControlConnection} from './connection.js'
import type {ControlConnection} from './connection.js'
import {isAndroidEnvironment} from './environment.js'
import type {E2eEnvironment} from './environment.js'
import {normalizeEvalConfig, resolveEvalConfig} from './eval.js'
import {TestbedError} from './errors.js'
import {AndroidHostAdapter} from './hosts/android/host.js'
import {localHostAdapter} from './hosts/local.js'
import type {HostAdapter, HostRuntime} from './hosts/types.js'
import {LocalPackageResolver} from './local-packages.js'
import {Session, resetTestbedState} from './session.js'
import type {EvalConfig, SessionOptions, TestbedCloseResult, TestbedOptions} from './types.js'

function validateTimeout(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new TestbedError('invalid_argument', `${name} must be a positive finite number`)
  }
  return value
}

function normalizePath(path: string, base: string): string {
  const resolved = resolve(base, path)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

type ResetMode = 'enter' | 'exit' | 'both' | 'none'

function validateResetOption(reset: SessionOptions['reset']): ResetMode {
  if (reset === undefined) return 'both'
  if (reset === false) return 'none'
  if (reset === 'enter' || reset === 'exit' || reset === 'both') return reset
  throw new TestbedError('invalid_argument', 'reset must be "enter", "exit", "both" or false')
}

function targetChanged(
  defaultRoot: string | undefined,
  defaultTarget: string | undefined,
  sessionRoot: string | undefined,
  sessionTarget: string | undefined
): boolean {
  const cwd = process.cwd()
  const baseRoot = resolve(cwd, defaultRoot ?? '.')
  const baseTarget = normalizePath(defaultTarget ?? '.', baseRoot)
  const nextRoot = sessionRoot === undefined ? baseRoot : resolve(cwd, sessionRoot)
  const nextTarget = normalizePath(sessionTarget ?? defaultTarget ?? '.', nextRoot)
  const rootChanged = sessionRoot !== undefined && normalizePath(sessionRoot, cwd) !== normalizePath(baseRoot, cwd)
  return rootChanged || nextTarget !== baseTarget
}

interface TestbedInit {
  env: E2eEnvironment
  host: HostRuntime
  target?: string
  root?: string
  evalConfig?: EvalConfig
  readyTimeoutMs: number
  requestTimeoutMs: number
  resolveTimeoutMs: number
}

/**
 * A connected testbed instance.
 *
 * Use {@link createTestbed} to create one. Closing an attached testbed only
 * closes the session; closing a self-started or Android testbed also shuts
 * down and cleans up its process/package, forwards and temporary profile.
 */
export class Testbed {
  private readonly env: E2eEnvironment
  private readonly host: HostRuntime
  private readonly target: string | undefined
  private readonly root: string | undefined
  private readonly evalConfig: EvalConfig | undefined
  private readonly readyTimeoutMs: number
  private readonly requestTimeoutMs: number
  private readonly resolveTimeoutMs: number
  private readonly sessions = new Set<Session>()
  private readonly cdpConfigs = new Set<CdpConfig>()
  private readonly cdpSessions = new Set<CdpSession>()
  private latestHello: HelloMessage | undefined
  private closed = false
  private closing: Promise<TestbedCloseResult> | undefined

  /** CDP configuration and connection helpers for this testbed. */
  readonly cdp: {
    /** Discovers local CDP endpoints and targets. */
    config: () => Promise<CdpConfig>
    /** Selects a target and connects through Playwright or a custom connector. */
    connect: (options?: CdpConnectOptions) => Promise<CdpSession>
  }

  /** @internal Use {@link createTestbed} instead of constructing this class. */
  constructor(init: TestbedInit) {
    this.env = init.env
    this.host = init.host
    this.target = init.target
    this.root = init.root
    this.evalConfig = init.evalConfig === undefined ? undefined : normalizeEvalConfig(init.evalConfig)
    this.readyTimeoutMs = init.readyTimeoutMs
    this.requestTimeoutMs = init.requestTimeoutMs
    this.resolveTimeoutMs = init.resolveTimeoutMs
    this.cdp = {
      config: () => this.buildCdpConfig(),
      connect: options => this.connectCdpSession(options)
    }
  }

  /** Opens a control session, validating target/root reset rules and running resets. */
  async openSession(options: SessionOptions = {}): Promise<Session> {
    if (this.closed) throw new TestbedError('connection_closed', 'testbed is closed')
    const reset = validateResetOption(options.reset)
    if (targetChanged(this.root, this.target, options.root, options.target) && reset !== 'enter' && reset !== 'both') {
      throw new TestbedError('target_change_requires_reset', 'changing target or root requires reset "enter" or "both"')
    }
    const sessionEval =
      options.evalConfig === undefined ? undefined : normalizeEvalConfig(options.evalConfig, 'session evalConfig')
    const resolvedEval = resolveEvalConfig(this.evalConfig, sessionEval)
    const cwd = process.cwd()
    const rootDir = options.root === undefined ? resolve(cwd, this.root ?? '.') : resolve(cwd, options.root)
    const targetPath = resolve(rootDir, options.target ?? this.target ?? '.')
    const token = await this.host.readToken()
    const resolver = new LocalPackageResolver()
    const connection = await openControlConnection({
      ws: this.host.ws,
      ...(token === undefined ? {} : {token}),
      timeoutMs: this.requestTimeoutMs,
      resolveTimeoutMs: this.resolveTimeoutMs,
      resolvePackage: params => resolver.handle(params)
    })
    let hello: HelloMessage
    try {
      hello = await connection.waitForHello(this.requestTimeoutMs)
      this.host.validateHello(hello)
      this.latestHello = hello
    } catch (error) {
      await connection.close()
      throw error
    }
    if (reset === 'enter' || reset === 'both') {
      try {
        await resetTestbedState(connection, this.requestTimeoutMs)
      } catch (error) {
        await connection.close()
        throw error
      }
    }
    const session = new Session({
      connection,
      hello,
      evalConfig: resolvedEval,
      targetPath,
      rootDir,
      resolver,
      resetOnExit: reset === 'exit' || reset === 'both',
      requestTimeoutMs: this.requestTimeoutMs,
      onClosed: () => {
        this.sessions.delete(session)
      }
    })
    this.sessions.add(session)
    return session
  }

  /** Closes sessions/CDP resources and observes or cleans up the owned testbed. */
  close(): Promise<TestbedCloseResult> {
    this.closing ??= this.performClose()
    return this.closing
  }

  /** Closes the testbed when leaving an `await using` scope. */
  async [Symbol.asyncDispose](): Promise<void> {
    await this.close()
  }

  private async buildCdpConfig(): Promise<CdpConfig> {
    if (this.closed) throw new TestbedError('connection_closed', 'testbed is closed')
    if (this.env.cdp?.enabled === false) {
      throw new TestbedError('cdp_unavailable', 'CDP is disabled by env.cdp.enabled')
    }
    const hello = await this.ensureHello()
    const config = await this.host.resolveCdp(hello)
    return this.trackConfig(config)
  }

  private async connectCdpSession(options: CdpConnectOptions = {}): Promise<CdpSession> {
    const config = await this.buildCdpConfig()
    try {
      const session = await connectCdp(config, options, this.env.cdp?.target)
      return this.trackCdpSession(session)
    } catch (error) {
      await config.close().catch(() => undefined)
      throw error
    }
  }

  private trackConfig(config: CdpConfig): CdpConfig {
    const closeOriginal = config.close.bind(config)
    const tracked: CdpConfig = {
      ...config,
      close: async (): Promise<void> => {
        try {
          await closeOriginal()
        } finally {
          this.cdpConfigs.delete(tracked)
        }
      }
    }
    this.cdpConfigs.add(tracked)
    return tracked
  }

  private trackCdpSession(session: CdpSession): CdpSession {
    const tracked: CdpSession = {
      page: session.page,
      ...(session.browser === undefined ? {} : {browser: session.browser}),
      target: session.target,
      config: session.config,
      close: async (): Promise<void> => {
        try {
          await session.close()
        } finally {
          this.cdpSessions.delete(tracked)
        }
      }
    }
    this.cdpSessions.add(tracked)
    return tracked
  }

  private async ensureHello(): Promise<HelloMessage> {
    if (this.latestHello !== undefined) return this.latestHello
    if (this.closed) throw new TestbedError('connection_closed', 'testbed is closed')
    const token = await this.host.readToken()
    let connection: ControlConnection | undefined
    try {
      connection = await openControlConnection({
        ws: this.host.ws,
        ...(token === undefined ? {} : {token}),
        timeoutMs: this.requestTimeoutMs,
        resolveTimeoutMs: this.resolveTimeoutMs
      })
      const hello = await connection.waitForHello(this.requestTimeoutMs)
      this.host.validateHello(hello)
      this.latestHello = hello
      return hello
    } finally {
      if (connection !== undefined) await connection.close().catch(() => undefined)
    }
  }

  private async performClose(): Promise<TestbedCloseResult> {
    if (this.closed) return {observed: 'none'}
    this.closed = true
    let firstError: unknown
    for (const cdpSession of [...this.cdpSessions]) {
      try {
        await cdpSession.close()
      } catch (error) {
        firstError ??= error
      }
    }
    this.cdpSessions.clear()
    for (const config of [...this.cdpConfigs]) {
      try {
        await config.close()
      } catch (error) {
        firstError ??= error
      }
    }
    this.cdpConfigs.clear()
    const sessions = [...this.sessions]
    let result: TestbedCloseResult | undefined
    if (this.host.closeOwned !== undefined) {
      try {
        result = await this.host.closeOwned(sessions)
      } catch (error) {
        firstError ??= error
      }
    }
    try {
      await this.host.dispose()
    } catch (error) {
      firstError ??= error
    }
    const sessionError = await this.closeSessions(sessions)
    firstError ??= sessionError
    this.sessions.clear()
    if (firstError !== undefined) {
      throw firstError instanceof Error ? firstError : new TestbedError('internal_error', 'closing testbed failed')
    }
    return result ?? {observed: 'none'}
  }

  private async closeSessions(sessions: Session[]): Promise<unknown> {
    let firstError: unknown
    for (const session of sessions) {
      try {
        await session.close()
      } catch (error) {
        firstError ??= error
      }
    }
    return firstError
  }

  /** @internal Expose configured timeout defaults to session helpers. */
  get timeouts(): {
    readyTimeoutMs: number
    requestTimeoutMs: number
    resolveTimeoutMs: number
  } {
    return {
      readyTimeoutMs: this.readyTimeoutMs,
      requestTimeoutMs: this.requestTimeoutMs,
      resolveTimeoutMs: this.resolveTimeoutMs
    }
  }
}

interface HostAdapters {
  local: HostAdapter
  android: HostAdapter
}

const defaultHostAdapters: HostAdapters = {
  local: localHostAdapter,
  android: new AndroidHostAdapter()
}

function selectAdapter(env: E2eEnvironment, adapters: HostAdapters): HostAdapter {
  if (env && typeof env === 'object' && isAndroidEnvironment(env)) return adapters.android
  return adapters.local
}

/** Creates a testbed driver using the default local/Android host adapters. */
export async function createTestbed(options: TestbedOptions = {}): Promise<Testbed> {
  return createTestbedWithAdapters(options, defaultHostAdapters)
}

/**
 * Creates a testbed driver with injected host adapters.
 *
 * @internal Intended for contract tests that need a fake Android runtime.
 */
export async function createTestbedWithAdapters(
  options: TestbedOptions = {},
  adapters: Partial<HostAdapters> = {}
): Promise<Testbed> {
  const readyTimeoutMs = validateTimeout(options.readyTimeoutMs, DEFAULT_READY_TIMEOUT_MS, 'readyTimeoutMs')
  const requestTimeoutMs = validateTimeout(options.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS, 'requestTimeoutMs')
  const resolveTimeoutMs = validateTimeout(options.resolveTimeoutMs, DEFAULT_RESOLVE_TIMEOUT_MS, 'resolveTimeoutMs')
  const env: E2eEnvironment = options.env ?? {}
  const evalConfig =
    options.evalConfig === undefined ? undefined : normalizeEvalConfig(options.evalConfig, 'testbed evalConfig')
  const selected: HostAdapters = {
    local: adapters.local ?? defaultHostAdapters.local,
    android: adapters.android ?? defaultHostAdapters.android
  }
  const adapter = selectAdapter(env, selected)
  const host = await adapter.prepare({
    env,
    ...(options.endpoint === undefined ? {} : {endpoint: options.endpoint}),
    readyTimeoutMs,
    requestTimeoutMs
  })
  return new Testbed({
    env,
    host,
    ...(options.target === undefined ? {} : {target: options.target}),
    ...(options.root === undefined ? {} : {root: options.root}),
    ...(evalConfig === undefined ? {} : {evalConfig}),
    readyTimeoutMs,
    requestTimeoutMs,
    resolveTimeoutMs
  })
}
