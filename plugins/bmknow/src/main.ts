import type {Sdk} from '@bilimusic/plugin-sdk'
import {createSettings, type SettingsActions} from './settings/editor.ts'

/**
 * bmknow activation entry. The settings page is a standard view; its validation
 * runs here so the view stays a pure component tree.
 */
export function activate(sdk: Sdk): void {
  sdk.views.handle<SettingsActions>('settings', createSettings())
}
