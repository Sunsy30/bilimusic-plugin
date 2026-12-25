import type {Json, Sdk} from '@bilimusic/plugin-sdk'
import {assertToolCatalog, KNOWLEDGE_TOOLS} from './catalog.ts'
import type {ReindexGate} from '../index/serving.ts'
import {sdkCodeOf} from '../index/storage.ts'
import {contextTool, CONTEXT_TOOL} from './context.ts'
import type {ToolDescriptor} from './descriptor.ts'
import {readTool, READ_TOOL} from './read.ts'
import {searchTool, SEARCH_TOOL} from './search.ts'
import {statusTool, STATUS_TOOL} from './status.ts'
import {DESCRIBE_SOURCE_TOOL, describeSourceTool, LIST_SOURCES_TOOL, listSourcesTool} from './sources.ts'

/**
 * Tools whose handlers only need the SDK storage namespaces and a committed
 * index. The source tools are added only when activation found a persisted
 * configuration; registering them before that would advertise a feature the
 * plugin cannot serve.
 */
export const REGISTERED_TOOLS = [SEARCH_TOOL, READ_TOOL, CONTEXT_TOOL, STATUS_TOOL] as const

/** Source tools, registered together when {@link registerKnowledgeTools} is
 * told that a configuration exists. */
export const SOURCE_REGISTRATIONS = [LIST_SOURCES_TOOL, DESCRIBE_SOURCE_TOOL] as const

type ToolHandler = (sdk: Sdk, args: Json, lifecycle?: ReindexGate) => Promise<Json>

const HANDLERS: Readonly<Record<string, ToolHandler>> = {
  [SEARCH_TOOL.name]: (sdk, args, lifecycle) =>
    searchTool({blob: sdk.blob, storage: sdk.storage, ...(lifecycle === undefined ? {} : {lifecycle})}, args),
  [READ_TOOL.name]: (sdk, args) => readTool({blob: sdk.blob, storage: sdk.storage}, args),
  [CONTEXT_TOOL.name]: (sdk, args) => contextTool({blob: sdk.blob, storage: sdk.storage}, args),
  [STATUS_TOOL.name]: (sdk, args) => statusTool({blob: sdk.blob, storage: sdk.storage}, args),
  [LIST_SOURCES_TOOL.name]: sdk => listSourcesTool(sdk.storage),
  [DESCRIBE_SOURCE_TOOL.name]: (sdk, args) => describeSourceTool(sdk.storage, args)
}

/**
 * Registers the read-only tools that are ready at activation. The host maps
 * its `mcp.registerTool` command to this registry and disposes every
 * registration when the plugin deactivates. A rejected registration is logged
 * and the remaining tools are still attempted: MCP is optional, so losing a
 * tool must not take the settings page and index down with it.
 *
 * @param sdk - Activated plugin SDK; `mcp.serve` must be granted.
 * @param options - `sources: true` registers the persisted-source tools too;
 *   `lifecycle` lets pause/serve-old rebuilds coordinate with search.
 */
export async function registerKnowledgeTools(
  sdk: Sdk,
  options: {sources?: boolean; lifecycle?: ReindexGate} = {}
): Promise<void> {
  assertToolCatalog(KNOWLEDGE_TOOLS)
  const tools: readonly ToolDescriptor[] = options.sources
    ? [...REGISTERED_TOOLS, ...SOURCE_REGISTRATIONS]
    : REGISTERED_TOOLS
  for (const tool of tools) {
    const handler = HANDLERS[tool.name]
    if (handler === undefined) throw new Error(`missing handler for ${tool.name}`)
    try {
      await sdk.mcp.registerTool(tool, args => handler(sdk, args, options.lifecycle))
    } catch (error) {
      await sdk.diagnostics
        .log('warning', 'mcp.tool.registration_failed', {
          tool: tool.name,
          code: sdkCodeOf(error) ?? 'unknown'
        })
        .catch(() => undefined)
    }
  }
}
