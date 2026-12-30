/** Testbed contract version implemented by this client. */
export const TESTBED_CONTRACT = 'bilimusic.plugin-testbed/1'

/** Single WebSocket frame and transfer limit (8 MiB). */
export const FRAME_LIMIT = 8 * 1024 * 1024

/** Default timeout for waiting for a testbed ready record. */
export const DEFAULT_READY_TIMEOUT_MS = 30_000

/** Default timeout for a control request. */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000

/** Default timeout for answering a server-initiated resolvePackage request. */
export const DEFAULT_RESOLVE_TIMEOUT_MS = 30_000

/** Protocol version carried in every control envelope. */
export const PROTOCOL_VERSION = 1

/** Maximum exit code accepted by the shutdown request (inclusive). */
export const MAX_SHUTDOWN_CODE = 125

/** A JSON-serializable raw value returned by testbed eval. */
export type Raw = string | number | boolean | null | Raw[] | {[key: string]: Raw}

/** Environment switch for eval hidden-depth restoration. */
export const HIDE_DEEP: unique symbol = Symbol('bilimusic.plugin-testbed-client.hideDeep')

/** Reason a nested container was replaced by a hidden marker. */
export type HiddenDeepReason = 'maxDepth'

/**
 * Marker object substituted at truncated eval paths.
 *
 * Only `path`, `reason`, `toJSON`, `toString` and {@link HIDE_DEEP} can be
 * read without throwing; every other property read raises a local
 * `hide_deep_access` error.
 */
export interface HiddenDeep {
  readonly [HIDE_DEEP]: true
  readonly path: string
  readonly reason: HiddenDeepReason
  toJSON(): '<hideDeep>'
  toString(): '<hideDeep>'
}

/** Capabilities reported in the testbed hello message. */
export interface TestbedCapabilities {
  executablePlugins: boolean
  blob: boolean
  mcp: boolean
  eval: boolean
  audit: boolean
  frontendCdp: boolean
  [key: string]: boolean
}

/** Frontend debugging descriptor reported in the testbed hello message. */
export interface TestbedFrontend {
  kind: string
  url?: string
  transport?: 'direct' | 'adb-webview'
  capabilities: readonly string[]
  [key: string]: unknown
}

/** Environment descriptor reported in the testbed hello message. */
export interface TestbedEnvironment {
  offline: boolean
  cacheDir?: string
  cacheMaxBytes?: number
  capabilities?: readonly string[]
  [key: string]: unknown
}

/** First message sent by the testbed on a control session. */
export interface HelloMessage {
  type: 'hello'
  contract: string
  hostVersion: string
  platform?: string
  capabilities: TestbedCapabilities
  frontend: TestbedFrontend
  environment: TestbedEnvironment
  sessionId: string
}

/** Wire error payload from the testbed error envelope. */
export interface WireErrorPayload {
  code: string
  message: string
  details?: unknown
}

/** Control request envelope sent by the client. */
export interface RequestEnvelope {
  v: number
  id: string
  method: string
  params?: unknown
}

/** Success response envelope from the testbed. */
export interface ResultEnvelope {
  v: number
  id: string | number | null
  result: unknown
}

/** Error response envelope from the testbed. */
export interface ErrorEnvelope {
  v: number
  id?: string | number | null
  error: WireErrorPayload
}

/** Server-initiated resolvePackage request params. */
export interface ResolvePackageParams {
  id: string
  range: string
  platform: string
  source: 'override' | 'fallback'
}

/** Parsed ready record written by a testbed process. */
export interface ReadyRecord {
  contract: string
  instanceId: string
  pid: number
  port: number
  url: string
  ws: string
  tokenFile: string
  identifier: string
  dataDir: string
  hostVersion: string
  hostApiVersion?: number
  platform: string
  frontend: TestbedFrontend
  capabilities: TestbedCapabilities
  environment: TestbedEnvironment
  /** One-time launch request id reported by hosts that support launch ownership (Android). */
  launchId?: string
}

/** Exit record written atomically to `<profile>/run/exit.json`. */
export interface ExitRecord {
  contract: string
  instanceId: string
  code: number
  reason: string
  at: string
  /** Owner launch request id; hosts that support launch ownership write it. */
  launchId?: string
  [key: string]: unknown
}

export const LAUNCH_FAILURE_REASONS = [
  'lock_busy',
  'bootstrap_invalid',
  'bootstrap_expired',
  'bootstrap_consumed',
  'startup_failed'
] as const

/** Reasons an Android host reports a per-request launch failure. */
export type LaunchFailureReason = (typeof LAUNCH_FAILURE_REASONS)[number]

/**
 * Client-side diagnostics reported in `launch_failed` details. Kept separate
 * from the host launch-failure vocabulary, which is restricted to
 * `LaunchFailureReason` values from per-request failure records.
 */
export type AndroidLaunchDiagnostic = 'profile_owner_mismatch'

/**
 * Per-request launch failure record written atomically to
 * `<profile>/run/launches/<launchId>.json` before the host holds an instance.
 */
export interface LaunchFailureRecord {
  contract: string
  launchId: string
  ok: false
  code: number
  reason: LaunchFailureReason
  at: string
}

/** Profile ownership marker written to `<profile>/marker.json`. */
export interface AndroidProfileMarker {
  contract: string
  profileId: string
  applicationId: string
  mode: string
  createdAt: string
}
