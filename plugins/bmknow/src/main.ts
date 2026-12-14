import type {Sdk} from '@bilimusic/plugin-sdk'
import {createSettings, type SettingsActions} from './settings/editor.ts'
import {registerKnowledgeTools} from './tools/register.ts'

/**
 * Whether the host currently serves MCP. Host builds that gate the service off
 * omit `mcp.serve` from capabilities or report `available: false`; registration
 * on such a host would reject activation, so the settings page must still load.
 */
async function canServeMcp(sdk: Sdk): Promise<boolean> {
  const {capabilities} = await sdk.host.getInfo()
  const capability = capabilities['mcp.serve']
  return capability?.available === true && capability.granted
}

/**
 * bmknow activation entry. The settings page is a standard view; its validation
 * runs here so the view stays a pure component tree. Search and read are
 * registered as MCP tools when the host serves MCP; the source tools wait for
 * persisted source config.
 */
export async function activate(sdk: Sdk): Promise<void> {
  sdk.views.handle<SettingsActions>('settings', createSettings())
  if (await canServeMcp(sdk)) await registerKnowledgeTools(sdk)
}
