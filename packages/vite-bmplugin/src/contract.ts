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

/** One Explore slot contribution, as defined by the host SDK manifest. */
export type SlotContribution = NonNullable<SdkContributes['slots']>[number]
/** One legacy SDK 1 settings contribution, as defined by the host SDK manifest. */
export type SettingContribution = NonNullable<SdkContributes['settings']>[number]

/** A command entry in the generated manifest. */
export interface CommandContribution {
  /** Command id, unique within the plugin. */
  id: string
  /** Display title. */
  title: string
  /** Optional description shown in the command palette. */
  description?: string
  /** Icon slot name or package-relative icon path. */
  icon?: string | import('@bilimusic/plugin-sdk').IconReference
  /** Default keyboard shortcut. */
  shortcut?: string
  /** Places where the host exposes the command. */
  placements?: Placement[]
}

/** A view entry in the generated manifest. */
export type ViewContribution = NonNullable<SdkContributes['views']>[number]
/** A standard (Preact-rendered) view entry in the generated manifest. */
export type StandardViewContribution = Extract<ViewContribution, {renderer: 'standard'}>
/** A signed package vector document and its local name. */
export type IconDeclaration = NonNullable<SdkContributes['icons']>[number]

/** A color theme entry in the generated manifest. */
export interface ThemeContribution {
  /** Theme id, derived from the module file name. */
  id: string
  /** Display title. */
  title: string
  /** Package-relative JSON entry, `themes/<id>.json`. */
  entry: string
}

/** An icon theme entry in the generated manifest. */
export interface IconThemeContribution {
  /** Icon theme id, derived from the module file name. */
  id: string
  /** Display title. */
  title: string
  /** Package-relative JSON entry, `icons/<id>.json`. */
  entry: string
}

/** Layout metadata for devices that reserve a safe area. */
export interface DeviceLayoutContribution {
  /** Reserved display area. */
  safeArea: {
    /** Label for the area, for example a car display's status strip. */
    title: string
  }
}

/**
 * Manifest written to `manifest.json` inside the built package. Authors never
 * declare this shape directly; the synthesizer derives it from package.json,
 * convention modules, and {@link ManifestConfig}.
 */
export interface PluginManifest {
  /** Package format marker. Always {@link PACKAGE_FORMAT}. */
  format: typeof PACKAGE_FORMAT
  /** Plugin id. */
  id: string
  /** Semver version read from `package.json.version`. */
  version: string
  /** Host SDK generation the plugin targets. */
  hostApiVersion: 1 | 2
  /** Minimum host application version. */
  minAppVersion: string
  /** Platforms the plugin supports. */
  platforms: Platform[]
  /** Minimum WebView version per platform, when declared. */
  minWebView?: Partial<Record<Platform, string>>
  /** Package-relative backend entry, or `null` for a manifest-only plugin. */
  entry: string | null
  /** Permissions the plugin requests. */
  permissions: PermissionRequest[]
  /** Direct plugin dependencies, without client-only paths. */
  dependencies?: PluginDependency[]
  /** Discovered and explicit contributions, after merging. */
  contributes?: {
    /** Command entries. */
    commands?: CommandContribution[]
    /** View entries. */
    views?: ViewContribution[]
    /** Local icon resources. */
    icons?: IconDeclaration[]
    /** Explore slot entries. */
    slots?: SlotContribution[]
    /** Legacy settings entries. */
    settings?: SettingContribution[]
    /** Typed settings contribution. */
    configuration?: PluginConfiguration
    /** Device layout hints. */
    deviceLayout?: DeviceLayoutContribution
    /** Capability providers. */
    providers?: ProviderDeclaration[]
    /** Color theme entries. */
    themes?: ThemeContribution[]
    /** Icon theme entries. */
    iconThemes?: IconThemeContribution[]
    /** Activation events. */
    activationEvents?: ActivationEvent[]
  }
}

/** Activation events accepted by `defineActivationEvents`, in contract order. */
export const ACTIVATION_EVENTS: readonly ActivationEvent[] = Object.freeze([
  'player.trackChanged',
  'library.changed',
  'accounts.connectionChanged',
  'workspace.visibilityChanged'
])

/** Command placements accepted by `defineCommand`, in contract order. */
export const PLACEMENTS: readonly Placement[] = Object.freeze([
  'commandPalette',
  'player.toolbar',
  'track.context',
  'playlist.context',
  'plugin.tools'
])

/** Conservative `minAppVersion` used when a plugin does not declare one. */
export const DEFAULT_MIN_APP_VERSION = '0.5.2'

/** Contract limits applied while discovering and merging contributions. */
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
