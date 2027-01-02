import {expect} from 'vitest'
import {
  isTestbedError,
  type ActivationResult,
  type EvalOptions,
  type HelloMessage,
  type InstallOptions,
  type InstallPreview,
  type InstallResult,
  type PatchInstallOptions,
  type Raw,
  type Session,
  type TestbedError,
  type TestbedState,
  type UninstallResult
} from '../../packages/plugin-testbed-client/src/index.js'
import {sanitizeArtifactValue} from './artifacts.js'
import type {ArtifactRecorder} from './artifacts.js'
import type {ProbePluginProject} from './plugin-project.js'

/** Contract citation for the dedicated reload method and its legacy deactivate + activate fallback. */
export const RELOAD_CONTRACT_BASIS =
  'plan/04 §3.4 reload {id?} only deactivates/activates and rebuilds the backend context; equivalent to deactivate + activate. Host slice testbed-reload-method implements the dedicated reload control method (omitted id resolves the active install target); older hosts without it return unsupported_capability and the E2E driver records a downgrade gap.'

/** Contract citation for patchInstall direct-dependency updates. */
export const PATCH_INSTALL_CONTRACT_BASIS =
  'plan/04 §3.4 patchInstall {override, remove, localOverrides?, grants?}: changes only direct dependencies of the current install target; target is forbidden in override/remove/localOverrides, omitted direct dependencies are removed, and there is no target or preview field.'

/** Contract citation for updating the target plugin under development. */
export const PLUGIN_UPDATE_CONTRACT_BASIS =
  'plan/04 §3.4 (revised by host-dev-1, journal #1463): the target plugin version is updated by re-running install with the rebuilt local package (target in localOverrides, host selects the new version by range *). patchInstall has no target field, excludes the target from override/remove/localOverrides, and only changes direct dependencies; there is no update/rollback method.'

/** Expression evaluated against the probe plugin entry namespace. */
export const BUSINESS_PROBE_EXPRESSION = 'plugin.businessProbe()'

/** Reads a positive integer environment override, falling back on invalid values. */
export function envPositiveInteger(name: string, fallback: number): number {
  const raw = process.env[name]?.trim()
  if (raw === undefined || raw.length === 0) return fallback
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed <= 0) return fallback
  return parsed
}

/** Reads a non-negative integer environment override, falling back on invalid values. */
export function envNonNegativeInteger(name: string, fallback: number): number {
  const raw = process.env[name]?.trim()
  if (raw === undefined || raw.length === 0) return fallback
  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 0) return fallback
  return parsed
}

function pollTimeoutMs(): number {
  return envPositiveInteger('BILIMUSIC_E2E_POLL_TIMEOUT_MS', 10_000)
}

function pollIntervalMs(): number {
  const interval = envPositiveInteger('BILIMUSIC_E2E_POLL_INTERVAL_MS', 100)
  return Math.min(interval, pollTimeoutMs())
}

function summarizeState(state: TestbedState): Record<string, unknown> {
  return {
    catalog: state.catalog === null ? null : {expired: state.catalog.expired, revision: state.catalog.revision},
    installed: state.installed.map(item => ({
      id: item.id,
      version: item.version,
      enabled: item.enabled,
      trusted: item.trusted,
      compatible: item.compatible,
      revoked: item.revoked
    })),
    active: state.active
  }
}

function summarizeInstall(result: InstallResult | InstallPreview): Record<string, unknown> {
  const base: Record<string, unknown> = {
    id: result.plan.id,
    packages: result.plan.packages.map(item => ({
      id: item.id,
      version: item.version,
      alreadyActive: item.alreadyActive
    }))
  }
  if ('changed' in result) {
    return {
      ...base,
      changed: result.changed,
      resolved: result.resolved,
      snapshot: summarizeState(result.snapshot)
    }
  }
  return base
}

function summarizeActivation(result: ActivationResult): ActivationResult {
  return {ok: result.ok, id: result.id, active: result.active}
}

/** Result of the reload step, including whether the dedicated host method was available. */
export interface ReloadResult {
  mode: 'reload' | 'downgrade-deactivate-activate'
  id: string
  contractBasis: string
  response?: unknown
  deactivate?: ActivationResult
  activate?: ActivationResult
  afterDeactivate?: {version: string | undefined; enabled: boolean | undefined; active: boolean}
}

/** Isolated plugin state projection used by locator-style polling assertions. */
export interface PluginStateProjection {
  installed: boolean
  id?: string
  version?: string
  enabled?: boolean
  trusted?: boolean
  compatible?: boolean
  revoked?: boolean
  active: boolean
}

function projectPluginState(state: TestbedState, id: string): PluginStateProjection {
  const entry = state.installed.find(item => item.id === id)
  const active = state.active.includes(id)
  if (entry === undefined) return {installed: false, active}
  return {
    installed: true,
    id: entry.id,
    version: entry.version,
    enabled: entry.enabled,
    trusted: entry.trusted,
    compatible: entry.compatible,
    revoked: entry.revoked,
    active
  }
}

function requestRaw<T>(session: Session, method: string, params: Record<string, unknown> = {}): Promise<T> {
  const internal = session as unknown as {request<T>(method: string, params?: unknown): Promise<T>}
  return internal.request<T>(method, params)
}

/**
 * Traced wrapper around a testbed {@link Session}.
 *
 * The driver adds high-level contract steps and artifact tracing while tests
 * still use the public client API shapes.
 */
export class TestbedSessionDriver {
  readonly session: Session
  readonly artifacts: ArtifactRecorder

  constructor(session: Session, artifacts: ArtifactRecorder) {
    this.session = session
    this.artifacts = artifacts
  }

  /** Hello message reported by the opened session. */
  get hello(): Readonly<HelloMessage> {
    return this.session.hello
  }

  /** Returns testbed state without tracing (used by polling locators). */
  peekState(): Promise<TestbedState> {
    return this.session.state()
  }

  /** Traced state request. */
  state(): Promise<TestbedState> {
    return this.artifacts.step('state', () => this.session.state(), {summarize: summarizeState})
  }

  /** Runs an install preview without applying it. */
  previewInstall(options: Omit<InstallOptions, 'preview'> = {}): Promise<InstallPreview> {
    return this.artifacts.step('install.preview', () => this.session.install({...options, preview: true}), {
      details: options,
      summarize: summarizeInstall
    })
  }

  /** Applies an install of the current target build. */
  install(options: Omit<InstallOptions, 'preview'> = {}): Promise<InstallResult> {
    return this.artifacts.step('install', () => this.session.install({...options, preview: false}), {
      details: options,
      summarize: summarizeInstall
    })
  }

  /** Patches direct dependencies of the current install target without reinstalling the target. */
  patchInstall(options: PatchInstallOptions = {}): Promise<InstallResult> {
    return this.artifacts.step('install.patch', () => this.session.patchInstall(options), {
      details: options,
      summarize: summarizeInstall
    })
  }

  /**
   * Updates the target plugin under development by writing a new version and
   * re-running install. See {@link PLUGIN_UPDATE_CONTRACT_BASIS}.
   */
  updateTarget(project: ProbePluginProject, version: string): Promise<InstallResult> {
    return this.artifacts.step(
      `install.update ${version}`,
      async () => {
        await project.writeBuild(version)
        this.artifacts.event('plugin.build', {id: project.id, version})
        return this.session.install({})
      },
      {
        details: {id: project.id, version, contractBasis: PLUGIN_UPDATE_CONTRACT_BASIS},
        summarize: summarizeInstall
      }
    )
  }

  /** Activates an installed plugin. */
  activate(id: string): Promise<ActivationResult> {
    return this.artifacts.step('activate', () => this.session.activate(id), {
      details: {id},
      summarize: summarizeActivation
    })
  }

  /** Deactivates an installed plugin. */
  deactivate(id: string): Promise<ActivationResult> {
    return this.artifacts.step('deactivate', () => this.session.deactivate(id), {
      details: {id},
      summarize: summarizeActivation
    })
  }

  /**
   * Reloads a plugin without reinstalling it.
   *
   * Uses the dedicated `reload` control method when the host supports it. When
   * `id` is omitted the host resolves the active install target; the returned
   * result carries that resolved id. Older hosts return `unsupported_capability`;
   * for an explicit id the driver records an explicit downgrade gap and performs
   * the contract-equivalent `deactivate` + `activate` pair, asserting the
   * intermediate deactivated state where possible.
   */
  reload(id?: string): Promise<ReloadResult> {
    const details =
      id === undefined ? {contractBasis: RELOAD_CONTRACT_BASIS} : {id, contractBasis: RELOAD_CONTRACT_BASIS}
    return this.artifacts.step(
      'reload',
      async (): Promise<ReloadResult> => {
        try {
          const response = await this.session.reload(id)
          return {mode: 'reload', id: response.id, contractBasis: RELOAD_CONTRACT_BASIS, response}
        } catch (error) {
          if (!isTestbedError(error) || error.code !== 'unsupported_capability') throw error
          if (id === undefined) throw error
          this.artifacts.gap(
            'reload-dedicated-method',
            'host returned unsupported_capability for reload; downgraded to contract-equivalent deactivate + activate because the host lacks the dedicated reload method'
          )
          const deactivated = await this.session.deactivate(id)
          const middle = await this.session.state()
          const entry = middle.installed.find(item => item.id === id)
          const activated = await this.session.activate(id)
          return {
            mode: 'downgrade-deactivate-activate',
            id,
            contractBasis: RELOAD_CONTRACT_BASIS,
            deactivate: summarizeActivation(deactivated),
            activate: summarizeActivation(activated),
            afterDeactivate: {
              version: entry?.version,
              enabled: entry?.enabled,
              active: middle.active.includes(id)
            }
          }
        }
      },
      {
        details,
        summarize: result => ({
          mode: result.mode,
          id: result.id,
          ...(result.response === undefined ? {} : {response: result.response}),
          ...(result.afterDeactivate === undefined ? {} : {afterDeactivate: result.afterDeactivate})
        })
      }
    )
  }

  /** Uninstalls a plugin. */
  uninstall(id: string, options?: {retainPrivate?: boolean}): Promise<UninstallResult> {
    return this.artifacts.step('uninstall', () => this.session.uninstall(id, options), {
      details: {id, ...(options === undefined ? {} : {options})}
    })
  }

  /** Evaluates an expression in the target plugin context. */
  eval<ValueType extends Raw = Raw>(expression: string, options?: EvalOptions): Promise<ValueType> {
    return this.artifacts.step('eval', () => this.session.eval<ValueType>(expression, options), {
      details: {expression, ...(options === undefined ? {} : {options})},
      summarize: value => value
    })
  }

  /** Sends a raw control request without a dedicated client wrapper (for example catalog.*). */
  control<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.artifacts.step(`control.${method}`, () => requestRaw<T>(this.session, method, params), {
      details: params,
      summarize: result => result
    })
  }

  /** Expects an operation to reject with a {@link TestbedError} and records the code. */
  async expectTestbedError(name: string, run: () => Promise<unknown>): Promise<TestbedError> {
    let observed: {code: string; message: string} | undefined
    return this.artifacts.assertion(
      name,
      async () => {
        try {
          const value = await run()
          throw new Error(`expected TestbedError but resolved: ${JSON.stringify(sanitizeArtifactValue(value))}`)
        } catch (error) {
          if (!isTestbedError(error)) throw error
          observed = {code: error.code, message: error.message}
          return error
        }
      },
      () => observed
    )
  }
}

/**
 * Polling locator for one plugin's installed/active state.
 *
 * Mirrors Playwright's auto-waiting locator assertions: probes state until the
 * expected projection matches or the poll timeout expires, then reports the
 * last observed projection in the failure/artifact trace.
 */
export class PluginStateLocator {
  private readonly driver: TestbedSessionDriver
  readonly id: string

  constructor(driver: TestbedSessionDriver, id: string) {
    this.driver = driver
    this.id = id
  }

  /** Waits until the plugin is installed with the expected version/state fields. */
  async toBeInstalled(expected: {version: string; enabled?: boolean; active?: boolean}): Promise<void> {
    const wanted: Record<string, unknown> = {installed: true, id: this.id, version: expected.version}
    if (expected.enabled !== undefined) wanted.enabled = expected.enabled
    if (expected.active !== undefined) wanted.active = expected.active
    let last: PluginStateProjection | undefined
    await this.driver.artifacts.assertion(
      `expect(${this.id}).toBeInstalled(${JSON.stringify(expected)})`,
      async () => {
        await expect
          .poll(
            async () => {
              const state = await this.driver.peekState()
              last = projectPluginState(state, this.id)
              return last
            },
            {timeout: pollTimeoutMs(), interval: pollIntervalMs()}
          )
          .toMatchObject(wanted)
      },
      () => last
    )
  }

  /** Waits until the installed plugin reports `version`. */
  async toHaveVersion(version: string): Promise<void> {
    await this.toBeInstalled({version})
  }

  /** Waits until the plugin's active flag matches `active`. */
  async toHaveActive(active: boolean): Promise<void> {
    let last: PluginStateProjection | undefined
    await this.driver.artifacts.assertion(
      `expect(${this.id}).toHaveActive(${String(active)})`,
      async () => {
        await expect
          .poll(
            async () => {
              const state = await this.driver.peekState()
              last = projectPluginState(state, this.id)
              return last
            },
            {timeout: pollTimeoutMs(), interval: pollIntervalMs()}
          )
          .toMatchObject({active})
      },
      () => last
    )
  }

  /** Waits until the plugin is absent from installed and active lists. */
  async toBeAbsent(): Promise<void> {
    let last: {versions: string[]; active: boolean} | undefined
    await this.driver.artifacts.assertion(
      `expect(${this.id}).toBeAbsent()`,
      async () => {
        await expect
          .poll(
            async () => {
              const state = await this.driver.peekState()
              last = {
                versions: state.installed.filter(item => item.id === this.id).map(item => item.version),
                active: state.active.includes(this.id)
              }
              return last
            },
            {timeout: pollTimeoutMs(), interval: pollIntervalMs()}
          )
          .toEqual({versions: [], active: false})
      },
      () => last
    )
  }
}

/** Polling locator for values evaluated in a plugin's QuickJS context. */
export class PluginEvalLocator {
  private readonly driver: TestbedSessionDriver
  private readonly expression: string
  private readonly options: EvalOptions | undefined

  constructor(driver: TestbedSessionDriver, expression: string, options?: EvalOptions) {
    this.driver = driver
    this.expression = expression
    this.options = options
  }

  /** Waits until the evaluated value deep-equals `expected`. */
  async toEqual(expected: unknown): Promise<unknown> {
    let last: unknown
    return this.driver.artifacts.assertion(
      `expect(eval ${this.expression}).toEqual(${JSON.stringify(sanitizeArtifactValue(expected))})`,
      async () => {
        await expect
          .poll(
            async () => {
              const value = await this.driver.session.eval(this.expression, this.options)
              last = value
              return value
            },
            {timeout: pollTimeoutMs(), interval: pollIntervalMs()}
          )
          .toEqual(expected)
        return last
      },
      () => last
    )
  }

  /** Expects one evaluation to reject with a specific TestbedError code. */
  async toRejectWithCode(code: string): Promise<TestbedError> {
    let observed: {code: string; message: string} | undefined
    return this.driver.artifacts.assertion(
      `expect(eval ${this.expression}).rejects(${code})`,
      async () => {
        try {
          const value = await this.driver.session.eval(this.expression, this.options)
          throw new Error(
            `expected eval to reject with ${code} but resolved: ${JSON.stringify(sanitizeArtifactValue(value))}`
          )
        } catch (error) {
          if (!isTestbedError(error)) throw error
          observed = {code: error.code, message: error.message}
          expect(error.code).toBe(code)
          return error
        }
      },
      () => observed
    )
  }
}

/** Creates a polling locator for one plugin's installed/active state. */
export function pluginState(driver: TestbedSessionDriver, id: string): PluginStateLocator {
  return new PluginStateLocator(driver, id)
}

/** Creates a polling locator for an expression evaluated in the plugin context. */
export function evalLocator(
  driver: TestbedSessionDriver,
  expression: string,
  options?: EvalOptions
): PluginEvalLocator {
  return new PluginEvalLocator(driver, expression, options)
}

/** Creates a polling locator for the probe plugin's business probe. */
export function businessProbe(driver: TestbedSessionDriver): PluginEvalLocator {
  return evalLocator(driver, BUSINESS_PROBE_EXPRESSION)
}
