import {resolve} from 'node:path'
import {DEFAULT_READY_TIMEOUT_MS, DEFAULT_REQUEST_TIMEOUT_MS, DEFAULT_RESOLVE_TIMEOUT_MS} from './contract.js'
import type {HelloMessage} from './contract.js'
import {openControlConnection, validateHelloEnvironment} from './connection.js'
import {resolveEndpoint} from './endpoint.js'
import type {ResolvedEndpoint} from './endpoint.js'
import {normalizeEvalConfig, resolveEvalConfig} from './eval.js'
import {TestbedError} from './errors.js'
import {LocalPackageResolver} from './local-packages.js'
import {readTokenFile} from './ready.js'
import {Session, resetTestbedState} from './session.js'
import {spawnTestbed} from './spawn.js'
import type {SpawnedTestbed} from './spawn.js'
import type {EvalConfig, SessionOptions, TestbedEnv, TestbedOptions} from './types.js'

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
  env: TestbedEnv
  endpoint: ResolvedEndpoint
  spawned?: SpawnedTestbed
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
 * closes the session; closing a self-started testbed also shuts down and cleans
 * up the process and its temporary profile.
 */
export class Testbed {
  private readonly env: TestbedEnv
  private readonly endpoint: ResolvedEndpoint
  private readonly spawned: SpawnedTestbed | undefined
  private readonly target: string | undefined
  private readonly root: string | undefined
  private readonly evalConfig: EvalConfig | undefined
  private readonly readyTimeoutMs: number
  private readonly requestTimeoutMs: number
  private readonly resolveTimeoutMs: number
  private readonly sessions = new Set<Session>()
  private closed = false
  private closing: Promise<void> | undefined

  /** @internal Use {@link createTestbed} instead of constructing this class. */
  constructor(init: TestbedInit) {
    this.env = init.env
    this.endpoint = init.endpoint
    this.spawned = init.spawned
    this.target = init.target
    this.root = init.root
    this.evalConfig = init.evalConfig === undefined ? undefined : normalizeEvalConfig(init.evalConfig)
    this.readyTimeoutMs = init.readyTimeoutMs
    this.requestTimeoutMs = init.requestTimeoutMs
    this.resolveTimeoutMs = init.resolveTimeoutMs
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
    const ws = this.endpoint.ws
    if (ws === undefined) {
      throw new TestbedError('protocol_error', 'testbed endpoint is not resolved')
    }
    const token = this.endpoint.tokenFile === undefined ? undefined : await readTokenFile(this.endpoint.tokenFile)
    const resolver = new LocalPackageResolver()
    const connection = await openControlConnection({
      ws,
      ...(token === undefined ? {} : {token}),
      timeoutMs: this.requestTimeoutMs,
      resolveTimeoutMs: this.resolveTimeoutMs,
      resolvePackage: params => resolver.handle(params)
    })
    let hello: HelloMessage
    try {
      hello = await connection.waitForHello(this.requestTimeoutMs)
      validateHelloEnvironment(hello, this.env)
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

  /** Closes all sessions and, for an owned process, shuts it down and removes temporary files. */
  close(): Promise<void> {
    this.closing ??= this.performClose()
    return this.closing
  }

  /** Closes the testbed when leaving an `await using` scope. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close()
  }

  private async performClose(): Promise<void> {
    if (this.closed) return
    this.closed = true
    const sessions = [...this.sessions]
    if (this.spawned !== undefined) await this.closeSpawned(sessions, this.spawned)
    const firstError = await this.closeSessions(sessions)
    this.sessions.clear()
    if (firstError !== undefined) {
      throw firstError instanceof Error ? firstError : new TestbedError('internal_error', 'closing sessions failed')
    }
  }

  private async closeSpawned(sessions: Session[], spawned: SpawnedTestbed): Promise<void> {
    let requestedShutdown = false
    for (const session of sessions) {
      if (session.isClosed) continue
      try {
        await session.shutdown(0)
        requestedShutdown = true
      } catch {
        // Fall through to force cleanup below.
      }
    }
    if (requestedShutdown) await spawned.waitForExit(2000)
    await spawned.terminate()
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

/** Creates a testbed driver, discovering, attaching to, or spawning an instance. */
export async function createTestbed(options: TestbedOptions = {}): Promise<Testbed> {
  const readyTimeoutMs = validateTimeout(options.readyTimeoutMs, DEFAULT_READY_TIMEOUT_MS, 'readyTimeoutMs')
  const requestTimeoutMs = validateTimeout(options.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS, 'requestTimeoutMs')
  const resolveTimeoutMs = validateTimeout(options.resolveTimeoutMs, DEFAULT_RESOLVE_TIMEOUT_MS, 'resolveTimeoutMs')
  const env = options.env ?? {}
  const evalConfig =
    options.evalConfig === undefined ? undefined : normalizeEvalConfig(options.evalConfig, 'testbed evalConfig')
  let endpoint = await resolveEndpoint(env, options.endpoint)
  let spawned: SpawnedTestbed | undefined
  if (endpoint.mode === 'spawn') {
    spawned = await spawnTestbed(env, readyTimeoutMs)
    endpoint = {
      mode: 'attach',
      ws: spawned.record.ws,
      tokenFile: spawned.record.tokenFile,
      readyFile: spawned.readyFile,
      record: spawned.record
    }
  }
  return new Testbed({
    env,
    endpoint,
    ...(spawned === undefined ? {} : {spawned}),
    ...(options.target === undefined ? {} : {target: options.target}),
    ...(options.root === undefined ? {} : {root: options.root}),
    ...(evalConfig === undefined ? {} : {evalConfig}),
    readyTimeoutMs,
    requestTimeoutMs,
    resolveTimeoutMs
  })
}
