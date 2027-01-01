import type {HelloMessage, Raw} from './contract.js'
import {MAX_SHUTDOWN_CODE} from './contract.js'
import type {ControlConnection} from './connection.js'
import type {LocalPluginConfig} from './config.js'
import {TestbedError} from './errors.js'
import {buildEvalRequest, parseEvalResult} from './eval.js'
import type {ResolvedEvalConfig} from './eval.js'
import {
  parseActivationResult,
  parseInstallPreview,
  parseInstallResult,
  parseReloadResult,
  parseTestbedState,
  parseUninstallResult,
  prepareInstall,
  preparePatchInstall
} from './install.js'
import type {PreparedInstall, PreparedPatch} from './install.js'
import {loadTargetPackage} from './local-packages.js'
import type {LocalPackageResolver} from './local-packages.js'
import type {
  ActivationResult,
  EvalOptions,
  InstallOptions,
  InstallPreview,
  InstallResult,
  PatchInstallOptions,
  ReloadResult,
  TestbedState,
  UninstallResult
} from './types.js'
import {assertPluginId, isRecord} from './validate.js'

function collectResetIds(state: unknown): string[] {
  if (!isRecord(state) || !Array.isArray(state.installed) || !Array.isArray(state.active)) {
    throw new TestbedError('protocol_error', 'testbed returned an invalid state summary')
  }
  const ids = new Set<string>()
  for (const entry of state.installed) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || entry.id.length === 0) {
      throw new TestbedError('protocol_error', 'testbed state contains an invalid installed entry')
    }
    ids.add(entry.id)
  }
  for (const id of state.active) {
    if (typeof id !== 'string' || id.length === 0) {
      throw new TestbedError('protocol_error', 'testbed state contains an invalid active entry')
    }
    ids.add(id)
  }
  return [...ids].sort((left, right) => left.localeCompare(right))
}

/**
 * Removes every installed or active plugin and clears their private data.
 * Package cache contents are left untouched.
 */
export async function resetTestbedState(connection: ControlConnection, timeoutMs: number): Promise<void> {
  const state = await connection.request<unknown>('state', {}, timeoutMs)
  const ids = collectResetIds(state)
  for (const id of ids) {
    try {
      const result = await connection.request<unknown>('uninstall', {id, retainPrivate: false}, timeoutMs)
      if (!isRecord(result) || result.ok !== true) {
        throw new TestbedError('protocol_error', 'testbed returned an invalid uninstall result')
      }
    } catch (error) {
      if (error instanceof TestbedError && error.code === 'not_installed') continue
      throw error
    }
  }
}

function validateUninstallOptions(options: unknown): {retainPrivate?: boolean} {
  if (options === undefined) return {}
  if (!isRecord(options)) throw new TestbedError('invalid_argument', 'uninstall options must be an object')
  for (const key of Object.keys(options)) {
    if (key !== 'retainPrivate') {
      throw new TestbedError('invalid_argument', `uninstall options has an unknown field: ${key}`)
    }
  }
  if (options.retainPrivate !== undefined && typeof options.retainPrivate !== 'boolean') {
    throw new TestbedError('invalid_argument', 'uninstall retainPrivate must be a boolean')
  }
  return options.retainPrivate === undefined ? {} : {retainPrivate: options.retainPrivate}
}

/** Options passed from the owning testbed into a session. */
export interface SessionInit {
  connection: ControlConnection
  hello: HelloMessage
  evalConfig: ResolvedEvalConfig
  targetPath: string
  rootDir: string
  resolver: LocalPackageResolver
  resetOnExit: boolean
  requestTimeoutMs: number
  onClosed?: () => void
}

/** An active testbed control session. */
export class Session {
  /** Session identifier reported by the testbed hello message. */
  readonly sessionId: string
  /** Read-only hello metadata reported by the testbed. */
  readonly hello: Readonly<HelloMessage>
  private readonly connection: ControlConnection
  private readonly evalConfig: ResolvedEvalConfig
  private readonly targetPath: string
  private readonly rootDir: string
  private readonly resolver: LocalPackageResolver
  private readonly resetOnExit: boolean
  private readonly requestTimeoutMs: number
  private readonly onClosed: (() => void) | undefined
  private readonly unsubscribeClose: () => void
  private closed = false
  private notified = false
  private skipExitReset = false
  private closePromise: Promise<void> | undefined
  private currentConfig: LocalPluginConfig | undefined

  constructor(init: SessionInit) {
    this.connection = init.connection
    this.hello = init.hello
    this.sessionId = init.hello.sessionId
    this.evalConfig = init.evalConfig
    this.targetPath = init.targetPath
    this.rootDir = init.rootDir
    this.resolver = init.resolver
    this.resetOnExit = init.resetOnExit
    this.requestTimeoutMs = init.requestTimeoutMs
    this.onClosed = init.onClosed
    this.unsubscribeClose = this.connection.onClose(() => {
      this.markClosed()
    })
  }

  /** Whether the session transport is closed. */
  get isClosed(): boolean {
    return this.closed
  }

  /** Closes the session, running the exit reset when configured. */
  close(): Promise<void> {
    this.closePromise ??= this.performClose()
    return this.closePromise
  }

  /** Releases the session when leaving an `await using` scope. */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close()
  }

  /** Requests testbed shutdown and closes the session transport. */
  async shutdown(code?: number): Promise<void> {
    this.ensureOpen()
    if (code !== undefined && (!Number.isInteger(code) || code < 0 || code > MAX_SHUTDOWN_CODE)) {
      throw new TestbedError('invalid_argument', 'shutdown code must be an integer between 0 and 125')
    }
    if (this.closePromise !== undefined) {
      throw new TestbedError('session_closed', 'testbed session is closing')
    }
    this.skipExitReset = true
    let failure: unknown
    try {
      const result = await this.connection.request<unknown>(
        'shutdown',
        code === undefined ? {} : {code},
        this.requestTimeoutMs
      )
      if (!isRecord(result) || result.ok !== true) {
        throw new TestbedError('protocol_error', 'testbed returned an invalid shutdown result')
      }
    } catch (error) {
      failure = error
    }
    try {
      await this.connection.close()
    } catch {
      // The transport may already be closed after shutdown.
    }
    this.markClosed()
    if (failure !== undefined) {
      throw failure instanceof Error ? failure : new TestbedError('internal_error', 'shutdown failed')
    }
  }

  /** Returns the current testbed plugin state. */
  async state(): Promise<TestbedState> {
    this.ensureOpen()
    const result = await this.request<unknown>('state', {})
    return parseTestbedState(result)
  }

  /** Activates an installed plugin. */
  async activate(id: string): Promise<ActivationResult> {
    return this.setActive(id, true)
  }

  /** Deactivates an installed plugin. */
  async deactivate(id: string): Promise<ActivationResult> {
    return this.setActive(id, false)
  }

  /**
   * Reloads a plugin by deactivating and reactivating it in a fresh backend
   * context without reinstalling. Omitting `id` reloads the installed target.
   */
  async reload(id?: string): Promise<ReloadResult> {
    this.ensureOpen()
    const pluginId = id === undefined ? undefined : assertPluginId(id, 'id')
    const result = await this.request<unknown>('reload', pluginId === undefined ? {} : {id: pluginId})
    return parseReloadResult(result, pluginId)
  }

  /** Uninstalls an installed plugin, optionally retaining its private data. */
  async uninstall(id: string, options?: {retainPrivate?: boolean}): Promise<UninstallResult> {
    this.ensureOpen()
    const pluginId = assertPluginId(id, 'id')
    const normalized = validateUninstallOptions(options)
    const result = await this.request<unknown>('uninstall', {
      id: pluginId,
      ...normalized
    })
    return parseUninstallResult(result, pluginId)
  }

  /** Installs the target plugin and its dependency closure. */
  install(options: InstallOptions & {preview: true}): Promise<InstallPreview>
  install(options?: InstallOptions & {preview?: false}): Promise<InstallResult>
  install(options?: InstallOptions): Promise<InstallPreview | InstallResult>
  async install(options: InstallOptions = {}): Promise<InstallPreview | InstallResult> {
    this.ensureOpen()
    const target = await loadTargetPackage(this.targetPath, this.rootDir)
    const prepared = await prepareInstall({
      targetPath: this.targetPath,
      target,
      install: options
    })
    const preview = prepared.params.preview === true
    return this.sendInstall('install', prepared, preview)
  }

  /** Updates direct dependencies or removes installed plugins from the current plan. */
  async patchInstall(options: PatchInstallOptions = {}): Promise<InstallResult> {
    this.ensureOpen()
    const target = await loadTargetPackage(this.targetPath, this.rootDir)
    const prepared = await preparePatchInstall({
      targetPath: this.targetPath,
      target,
      patch: options,
      baseConfig: this.currentConfig
    })
    const result = await this.sendInstall('patchInstall', prepared, false)
    return result as InstallResult
  }

  /** Evaluates an expression in the target or selected plugin context. */
  async eval<ValueType extends Raw = Raw>(expression: string, options?: EvalOptions): Promise<ValueType> {
    this.ensureOpen()
    const request = buildEvalRequest(expression, options, this.evalConfig)
    const result = await this.request<unknown>('eval', request.wireParams)
    return parseEvalResult(result, request.config) as ValueType
  }

  /** Sends a control request on this session. */
  protected request<T>(method: string, params?: unknown): Promise<T> {
    if (this.closed) {
      return Promise.reject(new TestbedError('session_closed', 'testbed session is closed'))
    }
    return this.connection.request<T>(method, params ?? {}, this.requestTimeoutMs)
  }

  private ensureOpen(): void {
    if (this.closed) throw new TestbedError('session_closed', 'testbed session is closed')
  }

  private async setActive(id: string, active: boolean): Promise<ActivationResult> {
    this.ensureOpen()
    const pluginId = assertPluginId(id, 'id')
    const result = await this.request<unknown>(active ? 'activate' : 'deactivate', {id: pluginId})
    return parseActivationResult(result, pluginId, active)
  }

  private async sendInstall(
    method: 'install' | 'patchInstall',
    prepared: PreparedInstall | PreparedPatch,
    preview: boolean
  ): Promise<InstallPreview | InstallResult> {
    this.resolver.setContext(prepared.context)
    try {
      const result = await this.request<unknown>(method, prepared.params)
      if (preview) return parseInstallPreview(result)
      const parsed = parseInstallResult(result)
      this.currentConfig = prepared.config
      return parsed
    } finally {
      this.resolver.clearContext()
    }
  }

  private async performClose(): Promise<void> {
    if (this.closed) {
      this.markClosed()
      return
    }
    let resetError: TestbedError | undefined
    if (this.resetOnExit && !this.skipExitReset && this.connection.open) {
      try {
        await resetTestbedState(this.connection, this.requestTimeoutMs)
      } catch (error) {
        if (error instanceof TestbedError && error.code === 'connection_closed') {
          // The peer closed before the reset could complete.
        } else if (error instanceof TestbedError) {
          resetError = error
        } else {
          resetError = new TestbedError('internal_error', 'testbed reset failed unexpectedly')
        }
      }
    }
    try {
      await this.connection.close()
    } catch {
      // Closing is best effort once the transport is gone.
    }
    this.markClosed()
    if (resetError !== undefined) throw resetError
  }

  private markClosed(): void {
    this.closed = true
    this.resolver.clearContext()
    this.unsubscribeClose()
    if (!this.notified) {
      this.notified = true
      this.onClosed?.()
    }
  }
}
