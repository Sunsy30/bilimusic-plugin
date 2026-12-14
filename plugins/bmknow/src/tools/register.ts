import type {Json, Sdk} from '@bilimusic/plugin-sdk'
import {assertToolCatalog, KNOWLEDGE_TOOLS} from './catalog.ts'
import {readTool, READ_TOOL} from './read.ts'
import {searchTool, SEARCH_TOOL} from './search.ts'

/**
 * Tools whose handlers only need the SDK storage namespaces. The source tools
 * stay out until source configuration is persisted; registering them with an
 * empty list would advertise a feature the plugin cannot serve yet.
 */
export const REGISTERED_TOOLS = [SEARCH_TOOL, READ_TOOL] as const

type ToolHandler = (sdk: Sdk, args: Json) => Promise<Json>

const HANDLERS: Readonly<Record<string, ToolHandler>> = {
  [SEARCH_TOOL.name]: (sdk, args) => searchTool({blob: sdk.blob, storage: sdk.storage}, args),
  [READ_TOOL.name]: (sdk, args) => readTool({blob: sdk.blob, storage: sdk.storage}, args)
}

/**
 * Registers the read-only tools that are ready at activation. The host maps
 * its `mcp.registerTool` command to this registry and disposes every
 * registration when the plugin deactivates. A rejected registration is logged
 * and the remaining tools are still attempted: MCP is optional, so losing a
 * tool must not take the settings page and index down with it.
 *
 * @param sdk - Activated plugin SDK; `mcp.serve` must be granted.
 */
export async function registerKnowledgeTools(sdk: Sdk): Promise<void> {
  assertToolCatalog(KNOWLEDGE_TOOLS)
  for (const tool of REGISTERED_TOOLS) {
    const handler = HANDLERS[tool.name]
    if (handler === undefined) throw new Error(`missing handler for ${tool.name}`)
    try {
      await sdk.mcp.registerTool(tool, args => handler(sdk, args))
    } catch (error) {
      await sdk.diagnostics
        .log('warning', 'mcp.tool.registration_failed', {
          tool: tool.name,
          message: error instanceof Error ? error.message : String(error)
        })
        .catch(() => undefined)
    }
  }
}
