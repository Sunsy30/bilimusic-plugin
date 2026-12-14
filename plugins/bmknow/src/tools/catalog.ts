import {PLUGIN_ID} from '../plugin.ts'
import {CONTEXT_TOOL} from './context.ts'
import type {ToolDescriptor} from './descriptor.ts'
import {READ_TOOL} from './read.ts'
import {SEARCH_TOOL} from './search.ts'
import {SOURCE_TOOLS} from './sources.ts'
import {STATUS_TOOL} from './status.ts'

/**
 * Every read-only bmknow tool. `register.ts` selects the subset that can run
 * with the configured storage; the rest stays in the catalog for later wiring.
 */
export const KNOWLEDGE_TOOLS: readonly ToolDescriptor[] = [
  ...SOURCE_TOOLS,
  SEARCH_TOOL,
  READ_TOOL,
  CONTEXT_TOOL,
  STATUS_TOOL
]

/**
 * Rejects duplicate or misnamespaced tool names before registration.
 *
 * @param tools - Descriptors to check; defaults to {@link KNOWLEDGE_TOOLS}.
 */
export function assertToolCatalog(tools: readonly ToolDescriptor[] = KNOWLEDGE_TOOLS): void {
  const seen = new Set<string>()
  for (const tool of tools) {
    if (!tool.name.startsWith(`${PLUGIN_ID}.`)) {
      throw new Error(`tool name must start with ${PLUGIN_ID}.: ${tool.name}`)
    }
    if (seen.has(tool.name)) throw new Error(`duplicate tool name: ${tool.name}`)
    seen.add(tool.name)
  }
}
