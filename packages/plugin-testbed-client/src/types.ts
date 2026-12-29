/** Explicit WebSocket endpoint with an optional token file. */
export interface WebSocketEndpoint {
  /** Loopback WebSocket URL of an already running testbed session endpoint. */
  ws: string
  /** Token file written by the testbed; omitted means connect without a token. */
  tokenFile?: string
}

/** Explicit ready-record endpoint. */
export interface ReadyFileEndpoint {
  /** Path to the testbed ready JSON file. */
  readyFile: string
}

/** Endpoint selector for {@link TestbedEnv.endpoint} and `createTestbed`. */
export type EndpointOption = 'auto' | 'spawn' | WebSocketEndpoint | ReadyFileEndpoint

/** Testbed launch specification used when the client starts a testbed itself. */
export interface TestbedLaunchSpec {
  /** Executable path to launch. */
  command: string
  /** Extra arguments passed before the client-owned profile arguments. */
  args?: readonly string[]
}

/**
 * Connection and process environment for a testbed.
 *
 * `watch`, `reload`, `cdp` and other `e2eEnvironment` fields are ignored here.
 */
export interface TestbedEnv {
  /** Endpoint selection; explicit `createTestbed({endpoint})` takes precedence. */
  endpoint?: EndpointOption
  /** Executable path or launch spec for self-started testbed processes. */
  testbed?: string | TestbedLaunchSpec
  /** Assert the testbed reports this outbound-network mode. */
  offline?: boolean
  /** Assert the testbed reports this package cache directory. */
  cacheDir?: string
  /** Assert the testbed reports this package cache byte budget. */
  cacheMaxBytes?: number
  /** Assert the testbed reports exactly this host version. */
  hostVersion?: string
  /** Instance selector for run-directory discovery. */
  instanceId?: string
  /**
   * Temporary discovery root containing `instances/*.json`.
   * Temporary until the host writes instance records; see README.
   */
  runDir?: string
  /**
   * Temporary data root containing `run/instances/*.json`.
   * Temporary until the host writes instance records; see README.
   */
  dataDir?: string
}

/** Evaluation configuration defaults. */
export interface EvalConfig {
  /** Maximum depth kept in an eval result; integer >= 2. */
  maxDepth?: number
  /** Maximum serialized UTF-8 byte length of the eval result. */
  maxLength?: number
}

/** Options for {@link Testbed.openSession}. */
export interface SessionOptions {
  /** Override the target plugin project root. */
  target?: string
  /** Override the project root used to resolve the target. */
  root?: string
  /** Override eval defaults for this session. */
  evalConfig?: EvalConfig
  /** Reset mode applied on entry, exit, both or neither; defaults to `'both'`. */
  reset?: 'enter' | 'exit' | 'both' | false
}

/** Options for `createTestbed`. */
export interface TestbedOptions {
  /** Connection and process environment; usually an `e2e.config` default export. */
  env?: TestbedEnv
  /** Explicit endpoint selector overriding `env.endpoint`. */
  endpoint?: EndpointOption
  /** Default target for sessions. */
  target?: string
  /** Default project root for sessions. */
  root?: string
  /** Default eval configuration for sessions. */
  evalConfig?: EvalConfig
  /** Timeout in milliseconds for waiting for a ready record (default 30000). */
  readyTimeoutMs?: number
  /** Timeout in milliseconds for a control request (default 30000). */
  requestTimeoutMs?: number
  /** Timeout in milliseconds for answering resolvePackage (default 30000). */
  resolveTimeoutMs?: number
}

/** Result of a successful `openSession` reset/uninstall operation. */
export interface UninstallResult {
  ok: true
  id: string
}

/** Testbed state summary returned by `state`. */
export interface TestbedState {
  catalog: {
    revision: string
    expiresAt: string
    expired: boolean
  } | null
  installed: readonly InstalledPluginState[]
  active: readonly string[]
  mcp: unknown
}

/** Installed plugin summary inside {@link TestbedState}. */
export interface InstalledPluginState {
  id: string
  version: string
  enabled: boolean
  trusted: boolean
  compatible: boolean
  revoked: boolean
  grants: readonly Grant[]
  permissions: readonly unknown[]
}

/** A permission grant on a package. */
export interface Grant {
  name: string
  scope?: unknown
}
