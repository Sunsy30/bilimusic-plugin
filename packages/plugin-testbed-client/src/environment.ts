import type {CdpEnvironmentOptions} from './cdp/types.js'
import type {EndpointOption, TestbedLaunchSpec} from './types.js'

/** Vite/dev reload options shared with the host build layer. */
export interface ReloadOptions {
  /** Optional reload debounce in milliseconds. */
  debounceMs?: number
  /** Additional host build layer fields are preserved verbatim. */
  [key: string]: unknown
}

/** Environment fields shared by local and Android testbeds. */
export interface E2eEnvironmentBase {
  /** Assert the testbed reports this outbound-network mode. */
  offline?: boolean
  /** Assert the testbed reports this package cache directory. */
  cacheDir?: string
  /** Assert the testbed reports this package cache byte budget. */
  cacheMaxBytes?: number
  /** Assert the testbed reports exactly this host version. */
  hostVersion?: string
  /** Frontend CDP enablement and default target selector. */
  cdp?: CdpEnvironmentOptions
  /** Vite dev/watch flag; ignored by `createTestbed`. */
  watch?: boolean
  /** Vite dev reload options; ignored by `createTestbed`. */
  reload?: ReloadOptions
}

/**
 * Connection and process environment for a local testbed.
 *
 * `watch`, `reload`, `cdp` and other e2e config fields are accepted for
 * compatibility with the host build layer.
 */
export interface LocalE2eEnvironment extends E2eEnvironmentBase {
  /** Endpoint selection; explicit `createTestbed({endpoint})` takes precedence. */
  endpoint?: EndpointOption
  /** Executable path or launch spec for self-started testbed processes. */
  testbed?: string | TestbedLaunchSpec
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

/** Client-facing local environment shape kept for backwards compatibility. */
export type TestbedEnv = LocalE2eEnvironment

/** Android device selector for the testbed environment orchestrator. */
export type AndroidDeviceOption = 'auto' | {serial: string} | {avd: string; cold?: boolean; keepRunning?: boolean}

/** Local testbed APK passed to the Android orchestrator. */
export interface AndroidApkOptions {
  /** Path to the testbed APK on the development machine. */
  path: string
  /** Expected testbed version (sidecar hostVersion or versionName). */
  version?: string
  /** Expected APK sha256 hex digest. */
  sha256?: string
}

/** Android testbed profile mode. */
export type AndroidProfileOptions = {mode: 'ephemeral'} | {mode: 'named'; name: string}

/** Android testbed orchestration options. */
export interface AndroidEnvironmentOptions {
  /** Device selector; `'auto'` accepts only a single authorized device. */
  device?: AndroidDeviceOption
  /** Explicit adb path; defaults to `ANDROID_HOME`/`ANDROID_SDK_ROOT`/PATH lookup. */
  adb?: string
  /** Custom application id override; defaults to the APK sidecar applicationId. */
  package?: string
  /** Local APK source used for version checks and optional auto-install. */
  apk?: AndroidApkOptions
  /** Install the APK when needed; defaults to true when `apk` is configured. */
  autoInstall?: boolean
  /** Testbed profile mode; defaults to ephemeral. */
  profile?: AndroidProfileOptions
  /** Idle timeout passed to the host bootstrap in milliseconds. */
  idleTimeoutMs?: number
}

/** Android environment branch of {@link E2eEnvironment}. */
export interface AndroidE2eEnvironment extends E2eEnvironmentBase {
  /** Android platform endpoint options. */
  endpoint: {android: AndroidEnvironmentOptions}
  /** Android environments launch the testbed package; local launch specs are not accepted. */
  testbed?: never
}

/** Discriminated E2E environment configuration shared with the host build layer. */
export type E2eEnvironment = LocalE2eEnvironment | AndroidE2eEnvironment

/** Identity helper and single authoring entry point for E2E environment configs. */
export function defineE2eEnvironmentConfig<Config extends E2eEnvironment>(config: Config): Config {
  return config
}

/** Returns whether an environment selects the Android testbed endpoint. */
export function isAndroidEnvironment(env: E2eEnvironment): env is AndroidE2eEnvironment {
  const endpoint = (env as {endpoint?: unknown}).endpoint
  return typeof endpoint === 'object' && endpoint !== null && 'android' in endpoint
}

/** Returns whether an unknown value looks like an Android environment config. */
export function hasAndroidEndpoint(value: unknown): value is AndroidE2eEnvironment {
  if (typeof value !== 'object' || value === null) return false
  const endpoint = (value as {endpoint?: unknown}).endpoint
  return typeof endpoint === 'object' && endpoint !== null && 'android' in endpoint
}
