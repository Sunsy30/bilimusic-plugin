/** Selector used to choose a CDP target for {@link CdpSession}. */
export interface CdpTargetSelector {
  /** Plugin id or label matched against target id, title and URL. */
  plugin?: string
  /** Exact or regular-expression match against the target URL. */
  url?: string | RegExp
  /** Exact or regular-expression match against the target title. */
  title?: string | RegExp
  /** Exact match against the CDP target id. */
  id?: string
  /** Zero-based index into the discovered target list. */
  index?: number
  /** Custom predicate matched against each target. */
  predicate?: (target: CdpTarget) => boolean
}

/** CDP environment options shared by local and Android environments. */
export interface CdpEnvironmentOptions {
  /** Whether the testbed should enable frontend CDP; defaults to true on Android. */
  enabled?: boolean
  /** Default target selector used by `testbed.cdp.connect()`. */
  target?: CdpTargetSelector
}

/** One CDP target returned by a DevTools HTTP endpoint. */
export interface CdpTarget {
  id: string
  type?: string
  title?: string
  url?: string
  webSocketDebuggerUrl?: string
  description?: string
  /** Local CDP HTTP base URL that exposes this target. */
  endpointUrl: string
  /** Device process id when discovered through an Android WebView socket. */
  pid?: number
  /** Abstract Android DevTools socket name (`webview_devtools_remote_<pid>`). */
  socket?: string
  [key: string]: unknown
}

/** One local CDP endpoint exposed by an adapter. */
export interface CdpEndpoint {
  /** Local HTTP base URL of the DevTools endpoint. */
  url: string
  pid?: number
  socket?: string
}

/** Frontend transport reported by the testbed hello message. */
export type CdpTransport = 'direct' | 'adb-webview'

/** Resolved local CDP endpoint information. */
export interface CdpConfig {
  /** Primary local CDP HTTP base URL. */
  url: string
  /** All local endpoints backing the discovered targets. */
  endpoints: readonly CdpEndpoint[]
  /** Targets discovered from every endpoint. */
  targets: readonly CdpTarget[]
  /** Frontend capabilities reported by the testbed. */
  capabilities: readonly string[]
  /** Frontend transport reported by the testbed. */
  transport: CdpTransport
  /** Release forwards created for this configuration. */
  close(): Promise<void>
}

/** Minimal connection shape returned by a CDP connector. */
export interface CdpConnection {
  /** Playwright Page or other connector-specific page handle. */
  page: unknown
  /** Optional browser or connector-specific root handle. */
  browser?: unknown
  /** Optional connection cleanup; `testbed.cdp.connect()` closes it on `close()`. */
  close?: () => Promise<void> | void
}

/** Custom connector injected into `testbed.cdp.connect()`. */
export type CdpConnector = (url: string, target: CdpTarget) => Promise<CdpConnection> | CdpConnection

/** Options for `testbed.cdp.connect()`. */
export interface CdpConnectOptions {
  /** Selector overriding `env.cdp.target` and the default target rule. */
  target?: CdpTargetSelector
  /** Custom connector replacing the lazy `playwright-core` default. */
  connector?: CdpConnector
  /** Timeout for the CDP connection (default 10000ms). */
  timeoutMs?: number
}

/** Connected CDP session returned by `testbed.cdp.connect()`. */
export interface CdpSession {
  /** Selected page handle (a Playwright Page with the default connector). */
  page: unknown
  /** Browser handle when the connector exposes one. */
  browser?: unknown
  /** Target selected by the configured selector. */
  target: CdpTarget
  /** Configuration snapshot used to establish the connection. */
  config: CdpConfig
  /** Close the connector and release forwards owned by this connection. */
  close(): Promise<void>
}
