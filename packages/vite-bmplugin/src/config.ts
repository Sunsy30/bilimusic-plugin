import {isPackagePath} from '@bilimusic/plugin-sdk/contract'
import {normalizeIcon, normalizeIconReference} from './command.js'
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
  StandardViewContribution,
  ThemeContribution,
  ViewContribution
} from './contract.js'
import {ACTIVATION_EVENTS, DEFAULT_MIN_APP_VERSION, LIMITS, PLACEMENTS} from './contract.js'
import {validateConfiguration} from './configuration.js'
import {fail} from './errors.js'
import {normalizePermissionRequests} from './permission.js'
import {normalizeStandardComponents} from './standard/components.js'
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
  expectUiEntry,
  expectVersion,
  isRecord
} from './validation.js'

/**
 * Marketplace category. Categories are fixed by the registry; a plugin must
 * choose one because package.json has no equivalent field.
 */
export type PluginCategory = 'recommendation' | 'hot-search' | 'theme' | 'tool' | 'provider'

/** All valid marketplace categories, in registry order. */
export const PLUGIN_CATEGORIES: readonly PluginCategory[] = [
  'recommendation',
  'hot-search',
  'theme',
  'tool',
  'provider'
]

/**
 * Manifest contributions. Convention discoveries merge into this object using
 * these rules:
 *
 * - `commands`, `views`, `themes` and `iconThemes` merge by id: an explicit
 *   entry with the same id replaces the discovered entry, and entries with new
 *   ids are appended.
 * - `configuration.fields` merge by key; an explicit field with the same key
 *   replaces the discovered field.
 * - `activationEvents` is authoritative when present: the explicit list
 *   replaces `src/activation.ts` wholesale instead of extending it.
 * - `icons`, `slots`, `settings` and `deviceLayout` have no convention file and
 *   are explicit only.
 */
export interface ContributesConfig {
  /** Explicit commands, merged by id with `src/commands/*.ts` discoveries. */
  commands?: readonly CommandContribution[]
  /** Explicit views, merged by id with `view.config.ts` discoveries. */
  views?: readonly ViewContribution[]
  /** Package icons resolved in the current plugin only. */
  icons?: readonly import('./contract.js').IconDeclaration[]
  /** Explore slot contributions. Slots have no convention file and are explicit only. */
  slots?: readonly SlotContribution[]
  /** Legacy SDK 1 settings entries; SDK 2 plugins should use `configuration`. */
  settings?: readonly SettingContribution[]
  /** Typed settings contribution from `defineConfiguration`, merged by field key. */
  configuration?: PluginConfiguration
  /**
   * Device layout hints. Requires `hostApiVersion: 2`; the title labels the
   * safe area on devices that reserve one.
   */
  deviceLayout?: {
    /** Safe-area metadata for devices that reserve part of the display. */
    safeArea: {
      /** Label shown for the reserved area. */
      title: string
    }
  }
  /** Explicit color themes, merged by id with `src/themes/*.ts` discoveries. */
  themes?: readonly ThemeContribution[]
  /** Explicit icon themes, merged by id with `src/icons/*.ts` discoveries. */
  iconThemes?: readonly IconThemeContribution[]
  /**
   * Activation events. An explicit list replaces discovered events wholesale;
   * write every event in `src/activation.ts` to extend it.
   */
  activationEvents?: readonly ActivationEvent[]
}

/**
 * Manifest fields owned by the author. Values derived from package.json or the
 * build (`version`, `entry`, `format`, `dependencies`) are rejected here so
 * the package has a single source for each field.
 */
export interface ManifestConfig {
  /**
   * Plugin id in `author.tool` form. Defaults to `package.json.name` only when
   * that name already matches; an `@scope/name` must set the id explicitly.
   */
  id?: string
  /**
   * Platforms the plugin supports. When omitted, a plugin with an entry,
   * views, commands, activation events, configuration or providers defaults to
   * the desktop platforms; a plugin with only themes and/or icon themes
   * defaults to every platform.
   * @default desktop platforms for code plugins, every platform for pure theme plugins
   */
  platforms?: readonly Platform[]
  /**
   * Host SDK generation. Must be `2` when the plugin uses `dependencies`,
   * `providers`, `configuration`, or `deviceLayout`.
   * @default 2
   */
  hostApiVersion?: 1 | 2
  /**
   * Minimum host application version. Defaults to a conservative value from
   * the capability table; `deviceLayout` requires `0.5.2` or newer.
   * @default '0.5.2'
   */
  minAppVersion?: string
  /** Minimum WebView version per platform. Explicit only; build targets do not infer it. */
  minWebView?: Partial<Record<Platform, string>>
  /** Permissions shown in the consent UI. Explicit only; never inferred from code. */
  permissions?: readonly (PermissionName | PermissionRequest)[]
  /** Capability providers exported by the plugin. Explicit only. */
  providers?: readonly ProviderDeclaration[]
  /** Contribution overrides merged with convention discoveries. */
  contributes?: ContributesConfig
  /** Forbidden: read from `package.json.version`. */
  version?: never
  /** Forbidden: derived from the `entry` option and always `code/main.js`. */
  entry?: never
  /** Forbidden: fixed to the package format. */
  format?: never
  /** Forbidden: plugin dependencies belong at the top level of this config. */
  dependencies?: never
}

/**
 * One plugin dependency. Keys of the dependency map are plugin ids, not npm
 * package names; `path` and `fallbackPath` are client-only and are stripped
 * before the dependency is written to the manifest.
 */
export interface DependencyEntry {
  /** Semver range satisfied by the dependency. */
  range: string
  /**
   * Makes a missing `path` skip this dependency instead of failing. Range
   * mismatches, wrong ids, and corrupt packages remain hard errors.
   * @default false
   */
  optional?: boolean
  /** Platforms on which the dependency is required. */
  platforms?: readonly Platform[]
  /**
   * Hard local override. Tried before caches and registries; once it matches,
   * no registry lookup happens. Missing, invalid, or out-of-range packages
   * are errors rather than a fallback.
   */
  path?: string
  /**
   * Entry-level fallback used only when no cache or registry release matches.
   * Incompatible candidates are skipped.
   */
  fallbackPath?: string
}

/** A dependency range string or its structured form. */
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

/**
 * Per-command publish settings. These values decide where and how a release is
 * published; only `changelog` becomes part of the registry record.
 */
export interface PublishConfig {
  /**
   * Repository that receives the registry pull request.
   * @default the shared registry repository
   */
  registryRepo?: string
  /**
   * Repository that hosts release assets.
   * @default derived from the git origin
   */
  releaseRepo?: string
  /**
   * Release tag.
   * @default 'plugin-<id>-v<version>'
   */
  tag?: string
  /** Changelog lines for this version; history stays in the registry. */
  changelog?: readonly string[]
  /** Hook run before publishing. The default runs no tests or commands. */
  beforePublish?: () => void | Promise<void>
  /**
   * Computes the release without publishing.
   * @default false
   */
  dryRun?: boolean
  /**
   * Path to the GitHub CLI executable.
   * @default 'gh'
   */
  ghPath?: string
}

/**
 * Contents of `bmplugin.config.ts`, the single place for plugin-domain
 * configuration that does not fit in `vite.config.ts`.
 */
export interface BmpluginConfig {
  /** Manifest fields merged with convention discoveries at build time. */
  manifest: ManifestConfig
  /**
   * Direct plugin dependencies keyed by plugin id. Written to the manifest
   * without `path` and `fallbackPath`.
   */
  dependencies?: Readonly<Record<string, DependencyValue>>
  /**
   * Ordered roots scanned when a client test cannot resolve a dependency from
   * caches or the registry. Client-only; never written to the package.
   */
  fallbackPaths?: readonly string[]
  /** Marketplace metadata. Required in practice because `category` has no default. */
  marketplace?: Partial<MarketplaceMetadata>
  /** Publish command settings. Not part of the built package. */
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
  if (command.icon !== undefined) contribution.icon = normalizeIcon(command.icon, `${label}.icon`)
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
  const shared = ['id', 'title', 'presentation', 'renderer', 'skeleton', 'icon']
  const renderer =
    view.renderer === undefined
      ? undefined
      : expectEnum(view.renderer, ['standard', 'webview'] as const, `${label}.renderer`)
  assertKnownKeys(
    view,
    renderer === 'standard' ? [...shared, 'registration', 'uiEntry', 'components', 'fallback'] : [...shared, 'entry'],
    label
  )
  const common: Pick<ViewContribution, 'id' | 'title' | 'presentation' | 'skeleton' | 'icon'> = {
    id: expectLocalId(view.id, `${label}.id`),
    title: expectString(view.title, `${label}.title`, 160),
    presentation: expectEnum(view.presentation, ['page', 'panel', 'dialog'] as const, `${label}.presentation`)
  }
  if (view.skeleton !== undefined)
    common.skeleton = expectEnum(view.skeleton, ['list', 'detail', 'grid'] as const, `${label}.skeleton`)
  if (view.icon !== undefined) common.icon = normalizeIconReference(view.icon, `${label}.icon`)
  if (renderer !== 'standard') {
    if (!isPackagePath(view.entry) || !/^views\/.+\.html$/u.test(view.entry))
      fail(`${label}.entry must be views/<name>.html`)
    return {...common, entry: view.entry, ...(renderer && {renderer})}
  }
  const result: StandardViewContribution = {
    ...common,
    renderer,
    registration:
      view.registration === undefined
        ? expectLocalId(view.id, `${label}.id`)
        : expectLocalId(view.registration, `${label}.registration`),
    uiEntry: expectUiEntry(view.uiEntry, `${label}.uiEntry`)
  }
  if (view.fallback !== undefined) result.fallback = expectLocalId(view.fallback, `${label}.fallback`)
  if (view.components !== undefined) {
    const path = `${label}.components`
    result.components = normalizeStandardComponents(view.components, path)
  }
  return result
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
  assertKnownKeys(slot, ['id', 'title', 'placement', 'template', 'command', 'tabLabel', 'icon'], label)
  const common: Pick<SlotContribution, 'id' | 'title' | 'command' | 'icon'> = {
    id: expectLocalId(slot.id, `${label}.id`),
    title: expectString(slot.title, `${label}.title`, 160)
  }
  const placement = expectEnum(slot.placement, SLOT_PLACEMENTS, `${label}.placement`)
  const template = expectEnum(slot.template, SLOT_TEMPLATES, `${label}.template`)
  const expectedTemplate = SLOT_TEMPLATE_BY_PLACEMENT[placement]
  if (template !== expectedTemplate) {
    fail(`${label}.template must be '${expectedTemplate}' when ${label}.placement is '${placement}'`)
  }
  if (slot.command !== undefined) common.command = expectLocalId(slot.command, `${label}.command`)
  if (slot.icon !== undefined) common.icon = normalizeIconReference(slot.icon, `${label}.icon`)
  if (placement === 'explore.cards') {
    if (slot.tabLabel !== undefined) fail(`${label}.tabLabel is only allowed with template 'rankedList'`)
    return {...common, placement, template: 'card'}
  }
  const result: SlotContribution = {...common, placement, template: 'rankedList'}
  if (slot.tabLabel !== undefined) result.tabLabel = expectString(slot.tabLabel, `${label}.tabLabel`, 80)
  return result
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
      'icons',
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
  if (contributes.icons !== undefined)
    normalized.icons = expectArray(contributes.icons, `${label}.icons`).map((value, index) => {
      const path = `${label}.icons[${index}]`
      const icon = expectRecord(value, path)
      assertKnownKeys(icon, ['id', 'entry', 'name'], path)
      const id = expectLocalId(icon.id, `${path}.id`)
      if (!isPackagePath(icon.entry) || !/^icons\/.+\.json$/u.test(icon.entry))
        fail(`${path}.entry must be icons/<name>.json`)
      return {id, entry: icon.entry, name: expectLocalId(icon.name, `${path}.name`)}
    })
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

/**
 * Validates and normalizes an untrusted configuration object, applying the
 * documented defaults and freezing the result. Unknown keys and invalid field
 * values are rejected instead of ignored.
 *
 * @param value - Raw object, usually the default export of `bmplugin.config.ts`.
 * @param label - Path shown in error messages. Defaults to `bmplugin config`.
 * @returns A deeply frozen {@link BmpluginConfig}.
 * @throws BmpluginError when the object is malformed or a field is invalid.
 */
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

/**
 * Defines the default export of `bmplugin.config.ts`. The helper validates the
 * object eagerly and freezes it so later mutation cannot change the build or
 * publish result; `marketplace` is required because its `category` has no
 * package.json fallback.
 *
 * @example
 * ```ts
 * import {defineBmpluginConfig} from '@bilimusic/vite-bmplugin/config'
 *
 * export default defineBmpluginConfig({
 *   manifest: {id: 'com.example.now-playing', permissions: ['player.read']},
 *   marketplace: {category: 'tool', keywords: ['player']}
 * })
 * ```
 *
 * @throws BmpluginError when the configuration is invalid.
 * @see {@link https://github.com/Sunsy30/bilimusic-plugin/blob/main/packages/vite-bmplugin/README.md | Adapter README}
 */
export function defineBmpluginConfig<const Config extends BmpluginConfig & {marketplace: MarketplaceMetadata}>(
  config: Config
): Readonly<Config> {
  if (!isRecord(config)) fail('bmplugin config must be an object')
  normalizeBmpluginConfig(config)
  return deepFreeze(config)
}

export {DEFAULT_MIN_APP_VERSION}
