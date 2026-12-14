import {PluginError} from '@bilimusic/plugin-sdk'
import type {Json, PermissionName, ToolCallContext} from '@bilimusic/plugin-sdk'
import {isToolName} from './ids.js'
import {assertGranted, isPermissionName} from './permissions.js'

/** Tool risk levels from D-31. */
export type ToolRisk = 'read' | 'write' | 'destructive' | 'external'

/** Confirmation policy from D-31. */
export type ToolConfirm = 'never' | 'always' | 'risk'

/** Tool descriptor accepted by `sdk.mcp.registerTool` (D-31 shape). */
export interface MockToolDescriptor {
  name: string
  title?: string
  description: string
  inputSchema: Record<string, Json>
  outputSchema?: Record<string, Json>
  risk: ToolRisk
  confirm: ToolConfirm
  requiredPermissions?: PermissionName[]
}

/** Handler invoked by `callTool`. */
export type MockToolHandler = (args: Json, context: ToolCallContext) => Json | Promise<Json>

/** Handle returned by `registerTool`; disposing removes the tool. */
export interface MockToolRegistration {
  readonly name: string
  readonly tool: string
  dispose(): Promise<void>
}

/** In-memory registry implementing the SDK 1.7.0 `sdk.mcp` surface. */
export interface MockMcp {
  registerTool(descriptor: MockToolDescriptor, handler: MockToolHandler): Promise<MockToolRegistration>
  unregisterTool(name: string): Promise<void>
  /**
   * Drops every tool when `mcp.serve` is no longer granted, and otherwise the
   * tools whose required permissions are no longer granted. The real host
   * unregisters an instance's tools when a permission is revoked; tools are not
   * restored by a later grant, the plugin has to register them again.
   */
  prune(): void
  listTools(): readonly MockToolDescriptor[]
  callTool(name: string, args?: Json): Promise<Json>
  has(name: string): boolean
  readonly size: number
}

const RISKS: ReadonlySet<string> = new Set(['read', 'write', 'destructive', 'external'])
const CONFIRMS: ReadonlySet<string> = new Set(['never', 'always', 'risk'])
function compareToolNames(left: MockToolDescriptor, right: MockToolDescriptor): number {
  if (left.name < right.name) return -1
  if (left.name > right.name) return 1
  return 0
}

/**
 * Validates a tool descriptor against D-31: namespaced name, non-empty
 * description, object schema, known risk/confirm values and known permissions.
 *
 * @param descriptor - Descriptor to validate.
 * @param pluginId - Plugin id that owns the tool name prefix.
 */
export function validateToolDescriptor(descriptor: MockToolDescriptor, pluginId: string): void {
  if (typeof descriptor.name !== 'string' || !isToolName(descriptor.name)) {
    throw new PluginError('invalid_argument', 'tool name must be <pluginId>.<tool> in lowercase', {field: 'name'})
  }
  if (!descriptor.name.startsWith(`${pluginId}.`)) {
    throw new PluginError('invalid_argument', `tool name must start with ${pluginId}.`, {field: 'name'})
  }
  if (typeof descriptor.description !== 'string' || descriptor.description.trim().length === 0) {
    throw new PluginError('invalid_argument', 'tool description must not be empty', {field: 'description'})
  }
  const schema: unknown = descriptor.inputSchema
  if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) {
    throw new PluginError('invalid_argument', 'tool inputSchema must be an object', {field: 'inputSchema'})
  }
  if (!RISKS.has(descriptor.risk)) {
    throw new PluginError('invalid_argument', `unknown tool risk: ${String(descriptor.risk)}`, {field: 'risk'})
  }
  if (!CONFIRMS.has(descriptor.confirm)) {
    throw new PluginError('invalid_argument', `unknown tool confirm policy: ${String(descriptor.confirm)}`, {
      field: 'confirm'
    })
  }
  for (const name of descriptor.requiredPermissions ?? []) {
    if (!isPermissionName(name))
      throw new PluginError('invalid_argument', `unknown permission: ${String(name)}`, {field: 'requiredPermissions'})
  }
}

/**
 * Creates the mock MCP registry used by plugins under test.
 *
 * @param options - Plugin id and a getter for its current permission set.
 * @returns Registry that validates names, descriptors and required permissions.
 */
export function createMockMcp(options: {pluginId: string; granted: () => ReadonlySet<PermissionName>}): MockMcp {
  const tools = new Map<string, ToolRecord>()
  type ToolRecord = {descriptor: MockToolDescriptor; handler: MockToolHandler}
  const visibleRecords = (): Array<[string, ToolRecord]> => {
    const granted = options.granted()
    if (!granted.has('mcp.serve')) return []
    return [...tools.entries()].filter(([, record]) =>
      (record.descriptor.requiredPermissions ?? []).every(name => granted.has(name))
    )
  }
  return {
    registerTool(descriptor: MockToolDescriptor, handler: MockToolHandler): Promise<MockToolRegistration> {
      return Promise.resolve().then(() => {
        validateToolDescriptor(descriptor, options.pluginId)
        assertGranted(['mcp.serve'], options.granted())
        assertGranted(descriptor.requiredPermissions ?? [], options.granted())
        if (tools.has(descriptor.name)) {
          throw new PluginError('conflict', `tool already registered: ${descriptor.name}`, {field: 'name'})
        }
        const record = {descriptor, handler}
        tools.set(descriptor.name, record)
        return {
          name: descriptor.name,
          tool: descriptor.name,
          dispose: (): Promise<void> => {
            if (tools.get(descriptor.name) === record) tools.delete(descriptor.name)
            return Promise.resolve()
          }
        }
      })
    },

    unregisterTool(name: string): Promise<void> {
      try {
        assertGranted(['mcp.serve'], options.granted())
        tools.delete(name)
        return Promise.resolve()
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)))
      }
    },

    prune(): void {
      const granted = options.granted()
      if (!granted.has('mcp.serve')) {
        tools.clear()
        return
      }
      for (const [name, record] of tools) {
        if (!(record.descriptor.requiredPermissions ?? []).every(permission => granted.has(permission))) {
          tools.delete(name)
        }
      }
    },

    listTools(): readonly MockToolDescriptor[] {
      const granted = options.granted()
      if (!granted.has('mcp.serve')) return []
      return [...tools.values()]
        .map(record => record.descriptor)
        .filter(descriptor => (descriptor.requiredPermissions ?? []).every(name => granted.has(name)))
        .sort(compareToolNames)
    },

    callTool(name: string, args: Json = null): Promise<Json> {
      return Promise.resolve().then(() => {
        if (!options.granted().has('mcp.serve')) {
          throw new PluginError('not_found', `unknown tool: ${name}`, {field: 'name'})
        }
        const record = tools.get(name)
        if (record === undefined) throw new PluginError('not_found', `unknown tool: ${name}`, {field: 'name'})
        assertGranted(record.descriptor.requiredPermissions ?? [], options.granted())
        return record.handler(args, {name})
      })
    },

    has(name: string): boolean {
      return visibleRecords().some(([candidate]) => candidate === name)
    },

    get size(): number {
      return visibleRecords().length
    }
  }
}
