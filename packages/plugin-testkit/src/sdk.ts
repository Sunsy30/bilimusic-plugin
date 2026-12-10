import {PluginError} from '@bilimusic/plugin-sdk'
import type {
  CapabilityReason,
  Json,
  LogEntry,
  PermissionName,
  Sdk,
  SettingField,
  SettingsSnapshot,
  SettingValue,
  StoragePartition
} from '@bilimusic/plugin-sdk'
import type {MockMcp} from './mcp.js'
import {isPermissionName} from './permissions.js'
import {refreshCapabilities, type MockState} from './state.js'

/** SDK object returned by the testkit; `mcp` is the MCP-03 stand-in. */
export interface MockSdk extends Sdk {
  readonly mcp: MockMcp
}

const PAGE_SIZE = 100

function unsupportedNamespace(name: string): object {
  return new Proxy(
    {},
    {
      get: (_target, property: string | symbol) => {
        if (property === 'then') return undefined
        return (): never => {
          throw new PluginError(
            'unsupported',
            `${name}.${String(property)} is not available in @bilimusic/plugin-testkit`
          )
        }
      }
    }
  )
}

function snapshot(state: MockState): SettingsSnapshot {
  return {
    version: state.settings.version,
    revision: `s${String(state.settings.revision)}`,
    values: {...state.settings.values}
  }
}

function checkSetting(field: SettingField, value: SettingValue): void {
  if (field.type === 'boolean' && typeof value !== 'boolean') {
    throw new PluginError('invalid_argument', `setting ${field.key} must be a boolean`, {field: field.key})
  }
  if (field.type === 'enum' && (typeof value !== 'string' || !field.values.includes(value))) {
    throw new PluginError('invalid_argument', `setting ${field.key} must be one of ${field.values.join(', ')}`, {
      field: field.key
    })
  }
  if (
    field.type === 'integer' &&
    (typeof value !== 'number' || !Number.isInteger(value) || value < field.min || value > field.max)
  ) {
    throw new PluginError(
      'invalid_argument',
      `setting ${field.key} must be an integer in [${String(field.min)}, ${String(field.max)}]`,
      {
        field: field.key
      }
    )
  }
  if (field.type === 'string' && (typeof value !== 'string' || value.length > field.maxLength)) {
    throw new PluginError(
      'invalid_argument',
      `setting ${field.key} must be a string of at most ${String(field.maxLength)} characters`,
      {
        field: field.key
      }
    )
  }
}

function notifySettings(state: MockState): void {
  const current = snapshot(state)
  for (const listener of state.settingsListeners) {
    const result = listener(current)
    if (result instanceof Promise) result.catch(() => undefined)
  }
}

/**
 * Builds a mock `Sdk` from the host state. Namespaces without an in-memory
 * implementation throw `unsupported` on any access.
 *
 * @param state - Host state created by `createMockState`.
 * @returns SDK object assignable to `Sdk`, with the MCP stand-in attached.
 */
export function createMockSdk(state: MockState): MockSdk {
  const host = {
    getInfo: (): Promise<{
      platform: MockState['platform']
      appVersion: string
      hostApiVersion: number
      locale: string
      capabilities: Partial<Record<PermissionName, {granted: boolean; available: boolean; reason?: CapabilityReason}>>
      limits: Record<string, number>
    }> =>
      Promise.resolve({
        platform: state.platform,
        appVersion: state.appVersion,
        hostApiVersion: state.hostApiVersion,
        locale: state.locale,
        capabilities: Object.fromEntries(state.capabilities),
        limits: {...state.limits}
      }),
    requestPermission: (name: PermissionName): Promise<'granted' | 'denied'> => {
      if (!isPermissionName(name)) {
        throw new PluginError('invalid_argument', `unknown permission: ${String(name)}`, {field: 'name'})
      }
      // The real host only grants permissions the manifest declared.
      if (!state.declared.has(name)) return Promise.resolve('denied')
      state.permissions.add(name)
      refreshCapabilities(state)
      state.events.emit('permissionChanged', {name, granted: true, available: true})
      return Promise.resolve('granted')
    },
    on: (name: string, handler: Parameters<Sdk['host']['on']>[1]): (() => void) => {
      const cleanup = state.events.on(name as 'permissionChanged', handler)
      state.disposers.push(cleanup)
      return cleanup
    }
  }

  const commands = {
    bind(id: string, handler: Parameters<Sdk['commands']['bind']>[1]): () => void {
      state.commands.set(id, handler)
      const cleanup = (): void => {
        if (state.commands.get(id) === handler) state.commands.delete(id)
      }
      state.disposers.push(cleanup)
      return cleanup
    },
    execute: (id: string, args?: Json): Promise<Json> => {
      const handler = state.commands.get(id)
      if (handler === undefined) throw new PluginError('not_found', `unknown command: ${id}`, {field: 'id'})
      return Promise.resolve(handler(args ?? null, {trigger: 'programmatic'})).then(result => result ?? null)
    }
  }

  const settings = {
    read: (): Promise<SettingsSnapshot> => Promise.resolve(snapshot(state)),
    update: (input: {expectedRevision: string; patch: Record<string, SettingValue>}): Promise<SettingsSnapshot> => {
      if (input.expectedRevision !== `s${String(state.settings.revision)}`) {
        throw new PluginError('conflict', 'settings revision changed', {field: 'expectedRevision'})
      }
      for (const [key, value] of Object.entries(input.patch)) {
        const field = state.settings.fields.find(candidate => candidate.key === key)
        if (field === undefined) throw new PluginError('invalid_argument', `unknown setting: ${key}`, {field: key})
        checkSetting(field, value)
      }
      Object.assign(state.settings.values, input.patch)
      state.settings.revision += 1
      notifySettings(state)
      return Promise.resolve(snapshot(state))
    },
    on: (name: string, handler: Parameters<Sdk['settings']['on']>[1]): (() => void) => {
      if (name !== 'changed')
        throw new PluginError('invalid_argument', `unknown settings event: ${name}`, {field: 'name'})
      const listener = (value: SettingsSnapshot): void => {
        const result = handler({sequence: 0, atMs: state.now(), value})
        if (result instanceof Promise) result.catch(() => undefined)
      }
      state.settingsListeners.add(listener)
      const cleanup = (): void => {
        state.settingsListeners.delete(listener)
      }
      state.disposers.push(cleanup)
      return cleanup
    },
    onChanged: (handler: (snapshot: SettingsSnapshot) => void | Promise<void>): (() => void) => {
      state.settingsListeners.add(handler)
      const cleanup = (): void => {
        state.settingsListeners.delete(handler)
      }
      state.disposers.push(cleanup)
      return cleanup
    }
  }

  const diagnostics = {
    log: (level: LogEntry['level'], event: string, fields?: Record<string, Json>): Promise<void> => {
      state.logs.push({level, event, ...(fields === undefined ? {} : {fields}), atMs: state.now()})
      return Promise.resolve()
    },
    readOwn: (cursor?: string): Promise<{items: LogEntry[]; next?: string; revision: string}> => {
      const start = cursor === undefined ? 0 : Number(cursor)
      const items = state.logs.slice(start, start + PAGE_SIZE)
      const nextIndex = start + PAGE_SIZE
      return Promise.resolve({
        items,
        ...(nextIndex < state.logs.length ? {next: String(nextIndex)} : {}),
        revision: `l${String(state.logs.length)}`
      })
    }
  }

  const mcp: MockMcp = {
    registerTool: (descriptor, handler) =>
      state.mcp.registerTool(descriptor, handler).then(registration => {
        state.disposers.push(() => registration.dispose())
        return registration
      }),
    listTools: () => state.mcp.listTools(),
    callTool: (name, args) => state.mcp.callTool(name, args),
    has: name => state.mcp.has(name),
    get size(): number {
      return state.mcp.size
    }
  }

  const sdk = {
    host,
    commands,
    settings,
    diagnostics,
    storage: state.storage as Sdk['storage'],
    mcp,
    views: unsupportedNamespace('views'),
    workspace: unsupportedNamespace('workspace'),
    notifications: unsupportedNamespace('notifications'),
    player: unsupportedNamespace('player'),
    catalog: unsupportedNamespace('catalog'),
    library: unsupportedNamespace('library'),
    metadata: unsupportedNamespace('metadata'),
    lyrics: unsupportedNamespace('lyrics'),
    chapters: unsupportedNamespace('chapters'),
    statistics: unsupportedNamespace('statistics'),
    downloads: unsupportedNamespace('downloads'),
    files: unsupportedNamespace('files'),
    clipboard: unsupportedNamespace('clipboard'),
    audio: unsupportedNamespace('audio'),
    http: unsupportedNamespace('http'),
    accounts: unsupportedNamespace('accounts'),
    tasks: unsupportedNamespace('tasks'),
    extensions: unsupportedNamespace('extensions')
  } as unknown as MockSdk
  return sdk
}

/** Re-exported for implementations that only need the storage partition type. */
export type {StoragePartition}
