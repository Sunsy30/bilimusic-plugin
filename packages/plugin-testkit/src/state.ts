import {PluginError} from '@bilimusic/plugin-sdk'
import type {
  CapabilityReason,
  PluginManifest,
  LogEntry,
  PermissionName,
  PermissionRequest,
  Platform,
  SettingField,
  SettingsSnapshot,
  SettingValue
} from '@bilimusic/plugin-sdk'
import {createMockBlob, type MockBlob} from './blob.js'
import {createMockBlobApi, type MockBlobApi} from './blob-api.js'
import {EventBus} from './events.js'
import {createMockMcp, type MockMcp} from './mcp.js'
import {validatePermissionRequests} from './permissions.js'
import {createMockStorage, type MockStorage} from './storage.js'

/** Capability entry returned by `host.getInfo()`. */
export interface MockCapability {
  granted: boolean
  available: boolean
  reason?: CapabilityReason
}

/** Options shared by `createTestkit` and the lower-level factory. */
export interface MockStateOptions {
  /** Plugin id; tool names must use it as their prefix. */
  pluginId: string
  /** Permissions the manifest declares. */
  permissions?: readonly PermissionRequest[]
  contributes?: PluginManifest['contributes']
  /** Overrides the granted set; defaults to every declared permission. */
  grantedPermissions?: readonly PermissionName[]
  /** Declared permissions whose capability the host reports as unavailable. */
  unavailablePermissions?: readonly PermissionName[]
  platform?: Platform
  appVersion?: string
  hostApiVersion?: number
  locale?: string
  limits?: Record<string, number>
  /** Settings fields and initial values. */
  settings?: {version?: number; fields?: readonly SettingField[]; values?: Readonly<Record<string, SettingValue>>}
  /** Optional search fixture used only when a matching row is selected. */
  match?: (
    input: Extract<import('@bilimusic/plugin-sdk').ContentPlayback, {kind: 'match'}>
  ) => Promise<string | undefined>
  /** Mock clock; defaults to `Date.now`. */
  now?: () => number
}

/** Internal state shared by the mock SDK, harness and assertions. */
export interface MockState {
  readonly pluginId: string
  readonly platform: Platform
  readonly appVersion: string
  readonly hostApiVersion: number
  readonly locale: string
  readonly limits: Record<string, number>
  /** Permissions declared by the manifest; only these can ever be granted. */
  readonly declared: ReadonlySet<PermissionName>
  readonly permissions: Set<PermissionName>
  readonly capabilities: Map<PermissionName, MockCapability>
  readonly logs: LogEntry[]
  readonly contributes?: PluginManifest['contributes']
  readonly scopes: Map<PermissionName, PermissionRequest['scope']>
  readonly settings: {
    version: number
    revision: number
    fields: SettingField[]
    values: Record<string, SettingValue>
  }
  readonly storage: MockStorage
  /** Legacy positional blob helper; independent from `blobApi`. */
  readonly blob: MockBlob
  /** SDK-shaped `sdk.blob` mock backed by its own store. */
  readonly blobApi: MockBlobApi
  mcp: MockMcp
  readonly events: EventBus<{
    permissionChanged: {name: PermissionName; granted: boolean; available: boolean; reason?: CapabilityReason}
  }>
  readonly settingsListeners: Set<(snapshot: SettingsSnapshot) => void | Promise<void>>
  readonly disposers: Array<() => void | Promise<void>>
  readonly match?: NonNullable<MockStateOptions['match']>
  readonly now: () => number
  deactivated: boolean
}

const DEFAULT_PLATFORM: Platform = 'windows'

/**
 * Builds the mutable host state behind a testkit instance.
 *
 * @param options - Plugin identity, permissions, settings and clock.
 * @returns State with in-memory storage, blob and tool registry.
 */
export function createMockState(options: MockStateOptions): MockState {
  const now = options.now ?? Date.now
  const declaredNames = validatePermissionRequests(options.permissions ?? [])
  const declared = new Set<PermissionName>(declaredNames)
  const permissions = new Set<PermissionName>(options.grantedPermissions ?? declaredNames)
  for (const name of permissions) {
    if (!declared.has(name)) {
      throw new PluginError('invalid_argument', `permission not declared in the manifest: ${name}`, {
        field: 'grantedPermissions'
      })
    }
  }
  const unavailable = new Set(options.unavailablePermissions ?? [])
  for (const name of unavailable) {
    if (!declared.has(name)) {
      throw new PluginError('invalid_argument', `permission not declared in the manifest: ${name}`, {
        field: 'unavailablePermissions'
      })
    }
  }
  const capabilities = new Map<PermissionName, MockCapability>()
  for (const name of declared) {
    const granted = permissions.has(name)
    const available = !unavailable.has(name)
    capabilities.set(name, {
      granted,
      available,
      ...(available ? {} : {reason: 'implementation_missing' as const})
    })
  }
  const fields = [...(options.settings?.fields ?? [])]
  const values: Record<string, SettingValue> = {}
  for (const field of fields) values[field.key] = field.default
  Object.assign(values, options.settings?.values ?? {})
  const events = new EventBus<{
    permissionChanged: {name: PermissionName; granted: boolean; available: boolean; reason?: CapabilityReason}
  }>(now)
  const mcp = createMockMcp({pluginId: options.pluginId, granted: () => permissions})
  const disposers: Array<() => void | Promise<void>> = []
  const state: MockState = {
    pluginId: options.pluginId,
    platform: options.platform ?? DEFAULT_PLATFORM,
    appVersion: options.appVersion ?? '0.0.0-test',
    hostApiVersion: options.hostApiVersion ?? 2,
    locale: options.locale ?? 'zh-CN',
    limits: {...options.limits},
    declared,
    permissions,
    capabilities,
    logs: [],
    contributes: options.contributes,
    scopes: new Map(options.permissions?.map(p => [p.name, p.scope])),
    settings: {version: options.settings?.version ?? 1, revision: 0, fields, values},
    storage: createMockStorage(),
    blob: createMockBlob(now),
    blobApi: createMockBlobApi({now, disposers, granted: () => permissions.has('storage.blob')}),
    events,
    settingsListeners: new Set(),
    mcp,
    disposers,
    now,
    match: options.match,
    deactivated: false
  }
  return state
}

/** Syncs `capabilities` with the current permission set. */
export function refreshCapabilities(state: MockState): void {
  for (const [name, capability] of state.capabilities) {
    const granted = state.permissions.has(name)
    state.capabilities.set(name, {...capability, granted})
  }
}
