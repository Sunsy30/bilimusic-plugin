import type {PermissionName} from '@bilimusic/plugin-sdk/permissions'
import type {
  ActivationEvent,
  CommandContribution,
  IconThemeContribution,
  PermissionRequest,
  Platform,
  PluginConfiguration,
  ProviderDeclaration,
  SettingContribution,
  SlotContribution,
  ThemeContribution,
  ViewContribution
} from './contract.js'
import {ACTIVATION_EVENTS, DEFAULT_MIN_APP_VERSION, LIMITS, PLACEMENTS} from './contract.js'
import {validateConfiguration} from './configuration.js'
import {fail} from './errors.js'
import {normalizePermissionRequests} from './permission.js'
import {expectPlatformList} from './platform.js'
import {
  assertKnownKeys,
  assertUnique,
  expectArray,
  expectBoolean,
  expectEnum,
  expectLocalId,
  expectPluginId,
  expectRecord,
  expectString,
  expectStringArray,
  expectVersion,
  isRecord
} from './validation.js'

export type PluginCategory = 'recommendation' | 'hot-search' | 'theme' | 'tool' | 'provider'

export const PLUGIN_CATEGORIES: readonly PluginCategory[] = [
  'recommendation',
  'hot-search',
  'theme',
  'tool',
  'provider'
]

export interface ContributesConfig {
  commands?: readonly CommandContribution[]
  views?: readonly ViewContribution[]
  slots?: readonly SlotContribution[]
  settings?: readonly SettingContribution[]
  configuration?: PluginConfiguration
  deviceLayout?: {safeArea: {title: string}}
  themes?: readonly ThemeContribution[]
  iconThemes?: readonly IconThemeContribution[]
  activationEvents?: readonly ActivationEvent[]
}

export interface ManifestConfig {
  id?: string
  platforms?: readonly Platform[]
  hostApiVersion?: 1 | 2
  minAppVersion?: string
  minWebView?: Partial<Record<Platform, string>>
  permissions?: readonly (PermissionName | PermissionRequest)[]
  providers?: readonly ProviderDeclaration[]
  contributes?: ContributesConfig
  version?: never
  entry?: never
  format?: never
  dependencies?: never
}

export interface DependencyEntry {
  range: string
  optional?: boolean
  platforms?: readonly Platform[]
  path?: string
  fallbackPath?: string
}

export type DependencyValue = string | DependencyEntry

/**
 * Marketplace metadata. Inference happens in `vite-bmplugin publish`, never in
 * `vite build`; omitted fields resolve as config value -> package.json -> error
 * (keywords become [] when absent). Resolved values still follow registry rules.
 */
export interface MarketplaceMetadata {
  /** Display name. Defaults to package.json.name; both missing is a publish error. Max 120 chars; @scope/name is allowed. */
  name?: string
  /** Marketplace description. Defaults to package.json.description; both missing is a publish error. Max 1000 chars. */
  description?: string
  /**
   * Category: recommendation / hot-search / theme / tool / provider.
   * package.json has no equivalent, so it is required; missing is a publish error.
   */
  category: PluginCategory
  /**
   * Keywords. Defaults to package.json.keywords; both missing resolves to [].
   * At most 20 entries, each at most 80 chars.
   */
  keywords?: readonly string[]
  /**
   * Source repository. Defaults to package.json.repository (string or repository.url):
   * git+, ssh://, git://, git@host:owner/repo.git and github:/gitlab:/bitbucket: shorthands
   * normalize to https; remove #fragment first, then a trailing / and .git. Only github.com
   * supports repository.directory, appended as /tree/HEAD/<directory> with each segment
   * URL-encoded and a leading ./ removed; other hosts with a directory are a publish error.
   * Missing in both places is a publish error. The result must pass validateHttps (<=400 bytes).
   */
  repository?: string
  /**
   * Support / issue URL. Defaults to package.json.bugs.url (or string bugs), then homepage;
   * both normalize before comparing with repository, and an equal value is not a source.
   * Still missing is a publish error. package.json.bugs that fails normalization is an error,
   * never a silent fallback. The result must pass validateHttps (<=400 bytes).
   */
  supportUrl?: string
}

export interface PublishConfig {
  registryRepo?: string
  releaseRepo?: string
  tag?: string
  changelog?: readonly string[]
  beforePublish?: () => void | Promise<void>
  dryRun?: boolean
  ghPath?: string
}

export interface BmpluginConfig {
  manifest: ManifestConfig
  dependencies?: Readonly<Record<string, DependencyValue>>
  fallbackPaths?: readonly string[]
  marketplace?: Partial<MarketplaceMetadata>
  publish?: PublishConfig
}

const manifestKeys = [
  'id',
  'platforms',
  'hostApiVersion',
  'minAppVersion',
  'minWebView',
  'permissions',
  'providers',
  'contributes',
  'version',
  'entry',
  'format',
  'dependencies'
] as const

function normalizeCommand(value: unknown, label: string): CommandContribution {
  const command = expectRecord(value, label)
  assertKnownKeys(command, ['id', 'title', 'description', 'icon', 'shortcut', 'placements'], label)
  const contribution: CommandContribution = {
    id: expectLocalId(command.id, `${label}.id`),
    title: expectString(command.title, `${label}.title`, 160)
  }
  if (command.description !== undefined)
    contribution.description = expectString(command.description, `${label}.description`, 512)
  if (command.icon !== undefined) contribution.icon = expectString(command.icon, `${label}.icon`, 512)
  if (command.shortcut !== undefined) contribution.shortcut = expectString(command.shortcut, `${label}.shortcut`, 64)
  if (command.placements !== undefined) {
    contribution.placements = expectArray(command.placements, `${label}.placements`).map((placement, index) =>
      expectEnum(placement, PLACEMENTS, `${label}.placements[${index}]`)
    )
  }
  return contribution
}

function normalizeView(value: unknown, label: string): ViewContribution {
  const view = expectRecord(value, label)
  assertKnownKeys(view, ['id', 'title', 'entry', 'presentation'], label)
  return {
    id: expectLocalId(view.id, `${label}.id`),
    title: expectString(view.title, `${label}.title`, 160),
    entry: expectString(view.entry, `${label}.entry`, 512),
    presentation: expectEnum(view.presentation, ['page', 'panel', 'dialog'] as const, `${label}.presentation`)
  }
}

function normalizeTitledEntry(value: unknown, label: string): ThemeContribution {
  const entry = expectRecord(value, label)
  assertKnownKeys(entry, ['id', 'title', 'entry'], label)
  return {
    id: expectLocalId(entry.id, `${label}.id`),
    title: expectString(entry.title, `${label}.title`, 160),
    entry: expectString(entry.entry, `${label}.entry`, 512)
  }
}

const SLOT_PLACEMENTS = ['explore.cards', 'explore.rankings'] as const
type SlotPlacement = (typeof SLOT_PLACEMENTS)[number]
const SLOT_TEMPLATES = ['card', 'rankedList'] as const
type SlotTemplate = (typeof SLOT_TEMPLATES)[number]
const SLOT_TEMPLATE_BY_PLACEMENT: Record<SlotPlacement, SlotTemplate> = {
  'explore.cards': 'card',
  'explore.rankings': 'rankedList'
}

function normalizeSlot(value: unknown, label: string): SlotContribution {
  const slot = expectRecord(value, label)
  assertKnownKeys(slot, ['id', 'title', 'placement', 'template', 'command', 'tabLabel'], label)
  expectLocalId(slot.id, `${label}.id`)
  expectString(slot.title, `${label}.title`, 160)
  const placement = expectEnum(slot.placement, SLOT_PLACEMENTS, `${label}.placement`)
  const template = expectEnum(slot.template, SLOT_TEMPLATES, `${label}.template`)
  const expectedTemplate = SLOT_TEMPLATE_BY_PLACEMENT[placement]
  if (template !== expectedTemplate) {
    fail(`${label}.template must be '${expectedTemplate}' when ${label}.placement is '${placement}'`)
  }
  if (slot.command !== undefined) expectLocalId(slot.command, `${label}.command`)
  if (slot.tabLabel !== undefined) {
    if (template !== 'rankedList') fail(`${label}.tabLabel is only allowed with template 'rankedList'`)
    expectString(slot.tabLabel, `${label}.tabLabel`, 80)
  }
  return slot as unknown as SlotContribution
}

function normalizeSetting(value: unknown, label: string): SettingContribution {
  const setting = expectRecord(value, label)
  assertKnownKeys(
    setting,
    ['id', 'title', 'type', 'default', 'description', 'min', 'max', 'maxLength', 'options'],
    label
  )
  expectLocalId(setting.id, `${label}.id`)
  expectString(setting.title, `${label}.title`, 160)
  expectEnum(setting.type, ['boolean', 'number', 'string', 'enum'] as const, `${label}.type`)
  if (!('default' in setting)) fail(`${label}.default is required`)
  if (setting.description !== undefined) expectString(setting.description, `${label}.description`, 512)
  for (const key of ['min', 'max', 'maxLength'] as const) {
    if (setting[key] !== undefined && (typeof setting[key] !== 'number' || !Number.isFinite(setting[key]))) {
      fail(`${label}.${key} must be a finite number`)
    }
  }
  if (setting.options !== undefined) expectStringArray(setting.options, `${label}.options`, 256)
  return setting as unknown as SettingContribution
}

function normalizeContributes(value: unknown, label: string): ContributesConfig {
  const contributes = expectRecord(value, label)
  assertKnownKeys(
    contributes,
    [
      'commands',
      'views',
      'slots',
      'settings',
      'configuration',
      'deviceLayout',
      'themes',
      'iconThemes',
      'activationEvents'
    ],
    label
  )
  const normalized: ContributesConfig = {}
  if (contributes.commands !== undefined) {
    normalized.commands = expectArray(contributes.commands, `${label}.commands`).map((item, index) =>
      normalizeCommand(item, `${label}.commands[${index}]`)
    )
  }
  if (contributes.views !== undefined) {
    normalized.views = expectArray(contributes.views, `${label}.views`).map((item, index) =>
      normalizeView(item, `${label}.views[${index}]`)
    )
  }
  if (contributes.slots !== undefined) {
    normalized.slots = expectArray(contributes.slots, `${label}.slots`).map((item, index) =>
      normalizeSlot(item, `${label}.slots[${index}]`)
    )
  }
  if (contributes.settings !== undefined) {
    normalized.settings = expectArray(contributes.settings, `${label}.settings`).map((item, index) =>
      normalizeSetting(item, `${label}.settings[${index}]`)
    )
  }
  if (contributes.configuration !== undefined)
    normalized.configuration = validateConfiguration(contributes.configuration, `${label}.configuration`)
  if (contributes.deviceLayout !== undefined) {
    const deviceLayout = expectRecord(contributes.deviceLayout, `${label}.deviceLayout`)
    assertKnownKeys(deviceLayout, ['safeArea'], `${label}.deviceLayout`)
    const safeArea = expectRecord(deviceLayout.safeArea, `${label}.deviceLayout.safeArea`)
    assertKnownKeys(safeArea, ['title'], `${label}.deviceLayout.safeArea`)
    normalized.deviceLayout = {
      safeArea: {title: expectString(safeArea.title, `${label}.deviceLayout.safeArea.title`, 160)}
    }
  }
  if (contributes.themes !== undefined) {
    normalized.themes = expectArray(contributes.themes, `${label}.themes`).map((item, index) =>
      normalizeTitledEntry(item, `${label}.themes[${index}]`)
    )
  }
  if (contributes.iconThemes !== undefined) {
    normalized.iconThemes = expectArray(contributes.iconThemes, `${label}.iconThemes`).map((item, index) =>
      normalizeTitledEntry(item, `${label}.iconThemes[${index}]`)
    )
  }
  if (contributes.activationEvents !== undefined) {
    const events = expectArray(contributes.activationEvents, `${label}.activationEvents`).map((event, index) =>
      expectEnum(event, ACTIVATION_EVENTS, `${label}.activationEvents[${index}]`)
    )
    if (events.length > LIMITS.activationEvents)
      fail(`${label}.activationEvents supports at most ${LIMITS.activationEvents} entries`)
    assertUnique(events, `${label}.activationEvents`)
    normalized.activationEvents = events
  }
  return normalized
}

function normalizeProvider(value: unknown, label: string): ProviderDeclaration {
  const provider = expectRecord(value, label)
  assertKnownKeys(provider, ['id', 'title', 'contract', 'version'], label)
  const version = provider.version
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1 || version > 65_535) {
    fail(`${label}.version must be an integer between 1 and 65535`)
  }
  return {
    id: expectLocalId(provider.id, `${label}.id`),
    title: expectString(provider.title, `${label}.title`, 160),
    contract: expectString(provider.contract, `${label}.contract`, 128),
    version
  }
}

function normalizeHostApiVersion(value: unknown, label: string): 1 | 2 {
  if (value !== 1 && value !== 2) fail(`${label} must be 1 or 2`)
  return value
}

function normalizeMinWebView(value: unknown, label: string): Partial<Record<Platform, string>> {
  const minWebView = expectRecord(value, label)
  const platforms: Partial<Record<Platform, string>> = {}
  for (const [platform, version] of Object.entries(minWebView)) {
    expectEnum(platform, ['macos', 'windows', 'linux', 'ios', 'android', 'car', 'harmony'] as const, `${label} key`)
    platforms[platform as Platform] = expectString(version, `${label}.${platform}`, 64)
  }
  return platforms
}

function assertDerivedManifestFieldsAbsent(manifest: Record<string, unknown>, label: string): void {
  if ('version' in manifest) fail(`${label}.version is read from package.json; remove it from bmplugin.config.ts`)
  if ('entry' in manifest) fail(`${label}.entry is derived from the entry option; remove it from bmplugin.config.ts`)
  if ('format' in manifest) fail(`${label}.format is fixed to the package format; remove it from bmplugin.config.ts`)
  if ('dependencies' in manifest) fail(`${label}.dependencies belongs at the top level of bmplugin.config.ts`)
}

function normalizeManifest(value: unknown, label = 'bmplugin config manifest'): ManifestConfig {
  const manifest = expectRecord(value, label)
  assertKnownKeys(manifest, manifestKeys, label)
  assertDerivedManifestFieldsAbsent(manifest, label)

  const normalized: ManifestConfig = {}
  if (manifest.id !== undefined) normalized.id = expectPluginId(manifest.id, `${label}.id`)
  if (manifest.platforms !== undefined)
    normalized.platforms = expectPlatformList(manifest.platforms, `${label}.platforms`)
  if (manifest.hostApiVersion !== undefined)
    normalized.hostApiVersion = normalizeHostApiVersion(manifest.hostApiVersion, `${label}.hostApiVersion`)
  if (manifest.minAppVersion !== undefined)
    normalized.minAppVersion = expectVersion(manifest.minAppVersion, `${label}.minAppVersion`)
  if (manifest.minWebView !== undefined)
    normalized.minWebView = normalizeMinWebView(manifest.minWebView, `${label}.minWebView`)
  if (manifest.permissions !== undefined)
    normalized.permissions = normalizePermissionRequests(manifest.permissions, `${label}.permissions`)
  if (manifest.providers !== undefined) {
    normalized.providers = expectArray(manifest.providers, `${label}.providers`).map((item, index) =>
      normalizeProvider(item, `${label}.providers[${index}]`)
    )
  }
  if (manifest.contributes !== undefined)
    normalized.contributes = normalizeContributes(manifest.contributes, `${label}.contributes`)
  return normalized
}

function normalizeDependencies(value: unknown, label = 'dependencies'): Readonly<Record<string, DependencyValue>> {
  const dependencies = expectRecord(value, label)
  const entries = Object.entries(dependencies)
  if (entries.length > LIMITS.dependencies) fail(`${label} supports at most ${LIMITS.dependencies} entries`)
  const normalized: Record<string, DependencyValue> = {}
  for (const [id, dependency] of entries) {
    expectPluginId(id, `${label} key`)
    if (typeof dependency === 'string') {
      normalized[id] = expectString(dependency, `${label}.${id}`, 160)
      continue
    }
    const entry = expectRecord(dependency, `${label}.${id}`)
    assertKnownKeys(entry, ['range', 'optional', 'platforms', 'path', 'fallbackPath'], `${label}.${id}`)
    const result: DependencyEntry = {range: expectString(entry.range, `${label}.${id}.range`, 160)}
    if (entry.optional !== undefined) result.optional = expectBoolean(entry.optional, `${label}.${id}.optional`)
    if (entry.platforms !== undefined)
      result.platforms = expectPlatformList(entry.platforms, `${label}.${id}.platforms`)
    if (entry.path !== undefined) result.path = expectString(entry.path, `${label}.${id}.path`, 1024)
    if (entry.fallbackPath !== undefined)
      result.fallbackPath = expectString(entry.fallbackPath, `${label}.${id}.fallbackPath`, 1024)
    normalized[id] = result
  }
  return normalized
}

function normalizeFallbackPaths(value: unknown, label = 'fallbackPaths'): string[] {
  const paths = expectStringArray(value, label, 1024)
  if (paths.length > LIMITS.fallbackPaths) fail(`${label} supports at most ${LIMITS.fallbackPaths} entries`)
  assertUnique(paths, label)
  return paths
}

function normalizeKeywords(value: unknown, label: string): string[] {
  return expectArray(value, label).map((item, index) => expectString(item, `${label}[${index}]`, 80))
}

function normalizeMarketplace(value: unknown, label = 'marketplace'): Partial<MarketplaceMetadata> {
  const marketplace = expectRecord(value, label)
  assertKnownKeys(marketplace, ['name', 'description', 'category', 'keywords', 'repository', 'supportUrl'], label)
  const normalized: Partial<MarketplaceMetadata> = {}
  if (marketplace.category !== undefined)
    normalized.category = expectEnum(marketplace.category, PLUGIN_CATEGORIES, `${label}.category`)
  if (marketplace.name !== undefined) normalized.name = expectString(marketplace.name, `${label}.name`, 120)
  if (marketplace.description !== undefined)
    normalized.description = expectString(marketplace.description, `${label}.description`, 1000)
  if (marketplace.keywords !== undefined) {
    const keywords = normalizeKeywords(marketplace.keywords, `${label}.keywords`)
    if (keywords.length > 20) fail(`${label}.keywords supports at most 20 entries`)
    normalized.keywords = keywords
  }
  if (marketplace.repository !== undefined)
    normalized.repository = expectString(marketplace.repository, `${label}.repository`, 400)
  if (marketplace.supportUrl !== undefined)
    normalized.supportUrl = expectString(marketplace.supportUrl, `${label}.supportUrl`, 400)
  return normalized
}

function normalizePublish(value: unknown, label = 'publish'): PublishConfig {
  const publish = expectRecord(value, label)
  assertKnownKeys(
    publish,
    ['registryRepo', 'releaseRepo', 'tag', 'changelog', 'beforePublish', 'dryRun', 'ghPath'],
    label
  )
  const normalized: PublishConfig = {}
  if (publish.registryRepo !== undefined)
    normalized.registryRepo = expectString(publish.registryRepo, `${label}.registryRepo`, 256)
  if (publish.releaseRepo !== undefined)
    normalized.releaseRepo = expectString(publish.releaseRepo, `${label}.releaseRepo`, 256)
  if (publish.tag !== undefined) normalized.tag = expectString(publish.tag, `${label}.tag`, 256)
  if (publish.changelog !== undefined)
    normalized.changelog = expectStringArray(publish.changelog, `${label}.changelog`, 4096)
  if (publish.beforePublish !== undefined) {
    if (typeof publish.beforePublish !== 'function') fail(`${label}.beforePublish must be a function`)
    normalized.beforePublish = publish.beforePublish as () => void | Promise<void>
  }
  if (publish.dryRun !== undefined) normalized.dryRun = expectBoolean(publish.dryRun, `${label}.dryRun`)
  if (publish.ghPath !== undefined) normalized.ghPath = expectString(publish.ghPath, `${label}.ghPath`, 1024)
  return normalized
}

function deepFreeze<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) return value
  seen.add(value)
  for (const item of Object.values(value)) deepFreeze(item, seen)
  return Object.freeze(value)
}

export function normalizeBmpluginConfig(value: unknown, label = 'bmplugin config'): BmpluginConfig {
  const config = expectRecord(value, label)
  assertKnownKeys(config, ['manifest', 'dependencies', 'fallbackPaths', 'marketplace', 'publish'], label)
  if (config.manifest === undefined) fail(`${label}.manifest is required`)
  const normalized: BmpluginConfig = {manifest: normalizeManifest(config.manifest, `${label}.manifest`)}
  if (config.dependencies !== undefined)
    normalized.dependencies = normalizeDependencies(config.dependencies, `${label}.dependencies`)
  if (config.fallbackPaths !== undefined)
    normalized.fallbackPaths = normalizeFallbackPaths(config.fallbackPaths, `${label}.fallbackPaths`)
  if (config.marketplace !== undefined)
    normalized.marketplace = normalizeMarketplace(config.marketplace, `${label}.marketplace`)
  if (config.publish !== undefined) normalized.publish = normalizePublish(config.publish, `${label}.publish`)
  return deepFreeze(normalized)
}

export function defineBmpluginConfig<const Config extends BmpluginConfig & {marketplace: MarketplaceMetadata}>(
  config: Config
): Readonly<Config> {
  if (!isRecord(config)) fail('bmplugin config must be an object')
  normalizeBmpluginConfig(config)
  return deepFreeze(config)
}

export {DEFAULT_MIN_APP_VERSION}
