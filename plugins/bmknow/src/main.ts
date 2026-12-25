import type {Sdk} from '@bilimusic/plugin-sdk'
import {createReindexGate} from './index/serving.ts'
import {sdkCodeOf} from './index/storage.ts'
import {createSettings, type SettingsActions} from './settings/editor.ts'
import {loadSources} from './sources/store.ts'
import {registerKnowledgeTools} from './tools/register.ts'

/**
 * Whether the host currently serves MCP. Host builds that gate the service off
 * omit `mcp.serve` from capabilities or report `available: false`; registration
 * on such a host would reject activation, so the settings page must still load.
 */
async function canServeMcp(
  sdk: Sdk,
  capabilities: Awaited<ReturnType<Sdk['host']['getInfo']>>['capabilities']
): Promise<boolean> {
  const capability = capabilities['mcp.serve']
  return capability?.available === true && capability.granted
}

/**
 * Whether a persisted source configuration exists and is intact. A damaged
 * configuration is reported and treated as absent so the base tools still
 * register; one bad entry must not disable knowledge search and read.
 */
async function hasSourceConfig(sdk: Sdk): Promise<boolean> {
  try {
    const loaded = await loadSources(sdk.storage)
    if (loaded.problems.length > 0) {
      await sdk.diagnostics
        .log('warning', 'sources.config_invalid', {problemCount: loaded.problems.length})
        .catch(() => undefined)
      return false
    }
    return loaded.revision !== null
  } catch (error) {
    await sdk.diagnostics
      .log('warning', 'sources.config_unreadable', {code: sdkCodeOf(error) ?? 'unknown'})
      .catch(() => undefined)
    return false
  }
}

/**
 * bmknow activation entry. The settings page is a standard view; its validation
 * and persistence run here so the view stays a pure component tree. Search,
 * read, context and status are registered as MCP tools when the host serves
 * MCP; the source tools join them only after a valid source configuration has
 * been saved.
 */
export async function activate(sdk: Sdk): Promise<void> {
  const info = await sdk.host.getInfo()
  const lifecycle = createReindexGate()
  const settings = createSettings({
    storage: sdk.storage,
    blob: sdk.blob,
    files: sdk.files,
    platform: info.platform,
    lifecycle,
    diagnostics: sdk.diagnostics
  })
  sdk.views.handle<SettingsActions>('settings', settings)
  sdk.views.on('opened', async event => {
    if (event.value.id !== 'settings') return
    const state = await settings.load()
    await sdk.views.post(event.value.instance, 'state', state)
  })
  const sources = await hasSourceConfig(sdk)
  if (!(await canServeMcp(sdk, info.capabilities))) return
  await registerKnowledgeTools(sdk, {sources, lifecycle})
}
