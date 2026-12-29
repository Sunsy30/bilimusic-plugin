import type {CdpConfig} from '../cdp/types.js'
import type {HelloMessage} from '../contract.js'
import type {E2eEnvironment} from '../environment.js'
import type {Session} from '../session.js'
import type {EndpointOption, TestbedCloseResult} from '../types.js'

/** Supported host runtime families behind the shared testbed API. */
export type HostKind = 'local' | 'android'

/** Inputs used by a host adapter to prepare a testbed runtime. */
export interface HostPrepareContext {
  env: E2eEnvironment
  endpoint?: EndpointOption
  readyTimeoutMs: number
  requestTimeoutMs: number
}

/** Prepared runtime consumed by {@link Testbed} regardless of host platform. */
export interface HostRuntime {
  readonly kind: HostKind
  readonly owned: boolean
  readonly ws: string
  readToken(): Promise<string | undefined>
  validateHello(hello: HelloMessage): void
  resolveCdp(hello: HelloMessage): Promise<CdpConfig>
  /** Shutdown/cleanup owned resources; omitted for attached runtimes. */
  closeOwned?(sessions: readonly Session[]): Promise<TestbedCloseResult>
  /** Best-effort cleanup used when preparation or connection fails. */
  dispose(): Promise<void>
}

/** Platform adapter unifying local and Android testbed orchestration. */
export interface HostAdapter {
  readonly kind: HostKind
  prepare(context: HostPrepareContext): Promise<HostRuntime>
}
