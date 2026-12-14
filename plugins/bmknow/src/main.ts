import type {Sdk} from '@bilimusic/plugin-sdk'
import {createSettings, type SettingsActions} from './settings/editor.ts'
import {registerKnowledgeTools} from './tools/register.ts'

/**
 * bmknow activation entry. The settings page is a standard view; its validation
 * runs here so the view stays a pure component tree. Search and read are
 * registered as MCP tools; the source tools wait for persisted source config.
 */
export async function activate(sdk: Sdk): Promise<void> {
  sdk.views.handle<SettingsActions>('settings', createSettings())
  await registerKnowledgeTools(sdk)
}
