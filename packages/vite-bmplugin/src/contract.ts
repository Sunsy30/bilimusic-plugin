// The manifest contract is the SDK's data shape. The shared core forwards the
// same symbols as @bilimusic/plugin-tools/core; the adapter reads the published
// SDK so authors get one definition of platforms, permissions and contracts.
import type {
  ActivationEvent,
  Json,
  PermissionRequest,
  Placement,
  Platform,
  PluginConfiguration,
  PluginDependency,
  ProviderDeclaration,
  SettingField
} from '@bilimusic/plugin-sdk'
import type {PluginManifest as SdkPluginManifest} from '@bilimusic/plugin-sdk'
import {PACKAGE_FORMAT} from '@bilimusic/plugin-sdk/contract'

export {
  DESKTOP_PLATFORMS,
  HOST_CONTRACTS,
  PACKAGE_FORMAT,
  PLUGIN_PLATFORMS,
  PLUGIN_VIEW_TARGETS
} from '@bilimusic/plugin-sdk/contract'
export type {ContractName} from '@bilimusic/plugin-sdk/contract'
export type {
  ActivationEvent,
  Json,
  PermissionRequest,
  Placement,
  Platform,
  PluginConfiguration,
  PluginDependency,
  ProviderDeclaration,
  SettingField
}

type SdkContributes = NonNullable<SdkPluginManifest['contributes']>

export type SlotContribution = NonNullable<SdkContributes['slots']>[number]
export type SettingContribution = NonNullable<SdkContributes['settings']>[number]

export interface CommandContribution {
  id: string
  title: string
  description?: string
  icon?: string
  shortcut?: string
  placements?: Placement[]
}

export interface ViewContribution {
  id: string
  title: string
  entry: string
  presentation: 'page' | 'panel' | 'dialog'
}

export interface ThemeContribution {
  id: string
  title: string
  entry: string
}

export interface IconThemeContribution {
  id: string
  title: string
  entry: string
}

export interface DeviceLayoutContribution {
  safeArea: {title: string}
}

export interface PluginManifest {
  format: typeof PACKAGE_FORMAT
  id: string
  version: string
  hostApiVersion: 1 | 2
  minAppVersion: string
  platforms: Platform[]
  minWebView?: Partial<Record<Platform, string>>
  entry: string | null
  permissions: PermissionRequest[]
  dependencies?: PluginDependency[]
  contributes?: {
    commands?: CommandContribution[]
    views?: ViewContribution[]
    slots?: SlotContribution[]
    settings?: SettingContribution[]
    configuration?: PluginConfiguration
    deviceLayout?: DeviceLayoutContribution
    providers?: ProviderDeclaration[]
    themes?: ThemeContribution[]
    iconThemes?: IconThemeContribution[]
    activationEvents?: ActivationEvent[]
  }
}

export const ACTIVATION_EVENTS: readonly ActivationEvent[] = Object.freeze([
  'player.trackChanged',
  'library.changed',
  'accounts.connectionChanged',
  'workspace.visibilityChanged'
])

export const PLACEMENTS: readonly Placement[] = Object.freeze([
  'commandPalette',
  'player.toolbar',
  'track.context',
  'playlist.context',
  'plugin.tools'
])

export const DEFAULT_MIN_APP_VERSION = '0.5.2'

export const LIMITS = Object.freeze({
  views: 50,
  commands: 100,
  themes: 25,
  iconThemes: 25,
  slots: 50,
  activationEvents: 4,
  dependencies: 24,
  fallbackPaths: 16
})
