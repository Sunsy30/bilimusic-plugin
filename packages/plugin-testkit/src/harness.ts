import {PluginError} from '@bilimusic/plugin-sdk'
import type {ActivationContext, Json, LogEntry, PermissionName} from '@bilimusic/plugin-sdk'
import type {MockBlobApi} from './blob-api.js'
import type {MockBlob} from './blob.js'
import type {MockMcp, MockToolDescriptor} from './mcp.js'
import {isPermissionName} from './permissions.js'
import {createMockSdk, type MockSdk} from './sdk.js'
import {createMockState, refreshCapabilities, type MockState, type MockStateOptions} from './state.js'
import type {MockStorage} from './storage.js'

/** Options for {@link createTestkit}; the same host knobs as `createMockState`. */
export type TestkitOptions = MockStateOptions

/** Activation callback with the mock SDK, so `sdk.mcp` is typed. */
export type TestkitActivate = (sdk: MockSdk, context: ActivationContext) => void | Promise<void>

/** Lifecycle and assertion surface for one plugin under test. */
export interface Testkit {
  readonly pluginId: string
  readonly sdk: MockSdk
  readonly content: MockSdk['content']
  readonly mcp: MockMcp
  readonly storage: MockStorage
  /** Legacy positional blob helper; plugins should use `sdk.blob`. */
  readonly blob: MockBlob
  /** Same instance as `sdk.blob`, for direct assertions. */
  readonly blobApi: MockBlobApi
  readonly logs: readonly LogEntry[]
  readonly permissions: ReadonlySet<PermissionName>
  /** Tool descriptors currently registered, namespaced by plugin id. */
  readonly toolNames: readonly string[]
  readonly active: boolean
  activate(activate: TestkitActivate, context?: ActivationContext): Promise<void>
  deactivate(): Promise<void>
  /** Deactivates and permanently closes the testkit. */
  close(): Promise<void>
  callTool(name: string, args?: Json): Promise<Json>
  grant(name: PermissionName): void
  revoke(name: PermissionName): void
}

function assertActive(state: MockState): void {
  if (state.deactivated) throw new PluginError('invalid_argument', 'testkit has been closed')
}

/**
 * Creates a mock host and SDK for lifecycle tests: activate, register tools,
 * call them, then deactivate. Deactivation disposes every registration the
 * plugin made through the mock SDK.
 *
 * @param options - Plugin identity, permissions, settings and clock.
 * @returns Testkit bound to a fresh in-memory host.
 */
export function createTestkit(options: TestkitOptions): Testkit {
  const state: MockState = createMockState(options)
  const sdk = createMockSdk(state)
  let active = false

  async function runDisposers(): Promise<void> {
    const pending = state.disposers.splice(0)
    for (const dispose of pending.reverse()) await dispose()
    sdk.content.clear()
    sdk.blob.releaseTransient()
    state.settingsListeners.clear()
  }

  return {
    pluginId: state.pluginId,
    sdk,
    content: sdk.content,
    mcp: sdk.mcp,
    storage: state.storage,
    blob: state.blob,
    blobApi: state.blobApi,
    get logs(): readonly LogEntry[] {
      return state.logs
    },
    get permissions(): ReadonlySet<PermissionName> {
      return state.permissions
    },
    get toolNames(): readonly string[] {
      return sdk.mcp.listTools().map((tool: MockToolDescriptor) => tool.name)
    },
    get active(): boolean {
      return active
    },

    async activate(activate: TestkitActivate, context?: ActivationContext): Promise<void> {
      assertActive(state)
      if (active) throw new PluginError('conflict', 'testkit is already active')
      active = true
      try {
        await activate(sdk, context ?? {reason: 'command'})
      } catch (error) {
        active = false
        await runDisposers()
        throw error
      }
    },

    async deactivate(): Promise<void> {
      assertActive(state)
      active = false
      await runDisposers()
    },

    async close(): Promise<void> {
      if (state.deactivated) return
      active = false
      state.deactivated = true
      await runDisposers()
    },

    callTool(name: string, args: Json = null): Promise<Json> {
      assertActive(state)
      if (!active) throw new PluginError('invalid_argument', 'testkit is not active', {field: 'tool'})
      return sdk.mcp.callTool(name, args)
    },

    grant(name: PermissionName): void {
      assertActive(state)
      if (!isPermissionName(name))
        throw new PluginError('invalid_argument', `unknown permission: ${String(name)}`, {field: 'name'})
      if (!state.declared.has(name)) {
        throw new PluginError('invalid_argument', `permission not declared in the manifest: ${name}`, {field: 'name'})
      }
      state.permissions.add(name)
      refreshCapabilities(state)
      state.events.emit('permissionChanged', {name, granted: true, available: true})
    },

    revoke(name: PermissionName): void {
      assertActive(state)
      if (state.permissions.delete(name)) sdk.content.clear()
      if (name === 'storage.blob') sdk.blob.releaseTransient()
      refreshCapabilities(state)
      sdk.mcp.prune()
      state.events.emit('permissionChanged', {name, granted: false, available: true})
    }
  }
}
