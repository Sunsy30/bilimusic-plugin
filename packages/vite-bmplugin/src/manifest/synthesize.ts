import type {
  ActivationEvent,
  CommandContribution,
  IconThemeContribution,
  PermissionRequest,
  Platform,
  PluginConfiguration,
  PluginDependency,
  PluginManifest,
  ProviderDeclaration,
  SettingContribution,
  SlotContribution,
  ThemeContribution,
  ViewContribution
} from '../contract.js'
import {DEFAULT_MIN_APP_VERSION, DESKTOP_PLATFORMS, LIMITS, PACKAGE_FORMAT, PLUGIN_PLATFORMS} from '../contract.js'
import type {BmpluginConfig} from '../config.js'
import {fail} from '../errors.js'
import {normalizePermissionRequests} from '../permission.js'
import type {DiscoveredContributions} from './discover.js'
import {assertUnique, expectPluginId, expectRecord, expectString, expectVersion, isPluginId} from '../validation.js'

export interface SynthesizeInput {
  packageJson: unknown
  config: BmpluginConfig
  contributions: DiscoveredContributions
  entrySourceExists: boolean
}

function packageVersion(value: unknown): string {
  const packageJson = expectRecord(value, 'package.json')
  return expectVersion(packageJson.version, 'package.json.version')
}

function packageName(value: unknown): string | undefined {
  const packageJson = expectRecord(value, 'package.json')
  if (packageJson.name === undefined) return undefined
  return expectString(packageJson.name, 'package.json.name', 214)
}

function mergeById<T extends {id: string}>(
  generated: readonly T[],
  explicit: readonly T[] | undefined,
  label: string,
  limit: number
): T[] {
  const explicitById = new Map<string, T>()
  for (const item of explicit ?? []) {
    if (explicitById.has(item.id)) fail(`${label} contains duplicate id: ${item.id}`)
    explicitById.set(item.id, item)
  }
  const generatedIds = new Set<string>()
  const merged: T[] = []
  for (const item of generated) {
    if (generatedIds.has(item.id)) fail(`${label} generated duplicate id: ${item.id}`)
    generatedIds.add(item.id)
    merged.push(explicitById.get(item.id) ?? item)
    explicitById.delete(item.id)
  }
  for (const item of explicit ?? []) {
    const remaining = explicitById.get(item.id)
    if (remaining !== undefined) merged.push(remaining)
  }
  if (merged.length > limit) fail(`${label} supports at most ${limit} entries`)
  return merged
}

function mergeConfiguration(
  generated: PluginConfiguration | undefined,
  explicit: PluginConfiguration | undefined
): PluginConfiguration | undefined {
  if (generated === undefined) return explicit
  if (explicit === undefined) return generated
  const fields = new Map(generated.fields.map(field => [field.key, field]))
  for (const field of explicit.fields) fields.set(field.key, field)
  return {settingsVersion: explicit.settingsVersion, fields: [...fields.values()]}
}

function mergeActivationEvents(
  generated: ActivationEvent[] | undefined,
  explicit: readonly ActivationEvent[] | undefined
): ActivationEvent[] {
  const events = explicit === undefined ? (generated ?? []) : [...explicit]
  if (events.length > LIMITS.activationEvents)
    fail(`activationEvents supports at most ${LIMITS.activationEvents} entries`)
  assertUnique(events, 'activationEvents')
  return events
}

function versionParts(version: string): number[] {
  return version.split('.').map(part => Number.parseInt(part, 10))
}

function versionAtLeast(version: string, minimum: string): boolean {
  const left = versionParts(version)
  const right = versionParts(minimum)
  for (let index = 0; index < 3; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference > 0
  }
  return true
}

function normalizeDependencies(config: BmpluginConfig, id: string, platforms: readonly Platform[]): PluginDependency[] {
  const entries = Object.entries(config.dependencies ?? {})
  if (entries.length > LIMITS.dependencies) fail(`dependencies supports at most ${LIMITS.dependencies} entries`)
  const dependencies = entries.map(([dependencyId, value]): PluginDependency => {
    expectPluginId(dependencyId, `dependencies key ${dependencyId}`)
    if (dependencyId === id) fail(`dependencies must not contain the plugin itself: ${id}`)
    if (typeof value === 'string') {
      if (value.length === 0) fail(`dependencies.${dependencyId} must not be empty`)
      return {id: dependencyId, range: value}
    }
    const entry: PluginDependency = {id: dependencyId, range: value.range}
    if (value.optional !== undefined) entry.optional = value.optional
    if (value.platforms !== undefined) {
      for (const platform of value.platforms)
        if (!platforms.includes(platform))
          fail(`dependencies.${dependencyId}.platforms targets an undeclared platform: ${platform}`)
      entry.platforms = [...value.platforms]
    }
    return entry
  })
  return dependencies.sort((left, right) => left.id.localeCompare(right.id))
}

function defaultPlatforms(
  entry: string | null,
  contributions: DiscoveredContributions,
  configuration: PluginConfiguration | undefined,
  providers: readonly ProviderDeclaration[]
): Platform[] {
  const code =
    entry !== null ||
    contributions.views.length > 0 ||
    contributions.commands.length > 0 ||
    contributions.activationEvents !== undefined ||
    configuration !== undefined ||
    providers.length > 0
  if (!code && (contributions.themes.length > 0 || contributions.iconThemes.length > 0)) return [...PLUGIN_PLATFORMS]
  return [...DESKTOP_PLATFORMS]
}

/**
 * Slots are metadata: the host renders them from the command set this plugin
 * ships. A slot whose command is missing from the merged contributions would
 * build successfully and then fail when the host installs the package.
 */
function assertSlots(slots: readonly SlotContribution[], commands: readonly CommandContribution[]): void {
  const commandIds = new Set(commands.map(command => command.id))
  const slotIndexes = new Map<string, number>()
  for (const [index, slot] of slots.entries()) {
    const duplicate = slotIndexes.get(slot.id)
    if (duplicate !== undefined) {
      fail(`contributes.slots[${index}].id duplicates contributes.slots[${duplicate}].id: ${slot.id}`)
    }
    slotIndexes.set(slot.id, index)
    if (slot.command !== undefined && !commandIds.has(slot.command)) {
      fail(`contributes.slots[${index}].command must reference a command of this plugin: ${slot.command}`)
    }
  }
}

function buildContributes(
  config: BmpluginConfig,
  contributions: DiscoveredContributions,
  providers: readonly ProviderDeclaration[]
): PluginManifest['contributes'] {
  const explicit = config.manifest.contributes
  const generatedThemes: ThemeContribution[] = contributions.themes.map(theme => ({
    id: theme.id,
    title: theme.title,
    entry: `themes/${theme.id}.json`
  }))
  const generatedIconThemes: IconThemeContribution[] = contributions.iconThemes.map(theme => ({
    id: theme.id,
    title: theme.title,
    entry: `icons/${theme.id}.json`
  }))
  const commands = mergeById<CommandContribution>(
    contributions.commands.map(command => command.manifest),
    explicit?.commands,
    'contributes.commands',
    LIMITS.commands
  )
  const views = mergeById<ViewContribution>(contributions.views, explicit?.views, 'contributes.views', LIMITS.views)
  const themes = mergeById<ThemeContribution>(generatedThemes, explicit?.themes, 'contributes.themes', LIMITS.themes)
  const iconThemes = mergeById<IconThemeContribution>(
    generatedIconThemes,
    explicit?.iconThemes,
    'contributes.iconThemes',
    LIMITS.iconThemes
  )
  const slots: SlotContribution[] = explicit?.slots === undefined ? [] : [...explicit.slots]
  if (slots.length > LIMITS.slots) fail(`contributes.slots supports at most ${LIMITS.slots} entries`)
  assertSlots(slots, commands)
  const settings: SettingContribution[] = explicit?.settings === undefined ? [] : [...explicit.settings]
  const configuration = mergeConfiguration(contributions.configuration, explicit?.configuration)
  const activationEvents = mergeActivationEvents(contributions.activationEvents, explicit?.activationEvents)

  const contributes: NonNullable<PluginManifest['contributes']> = {}
  if (commands.length > 0) contributes.commands = commands
  if (views.length > 0) contributes.views = views
  if (explicit?.icons?.length) contributes.icons = [...explicit.icons]
  if (slots.length > 0) contributes.slots = slots
  if (settings.length > 0) contributes.settings = settings
  if (configuration !== undefined) contributes.configuration = configuration
  if (explicit?.deviceLayout !== undefined)
    contributes.deviceLayout = {safeArea: {title: explicit.deviceLayout.safeArea.title}}
  if (providers.length > 0) contributes.providers = [...providers]
  if (themes.length > 0) contributes.themes = themes
  if (iconThemes.length > 0) contributes.iconThemes = iconThemes
  if (activationEvents.length > 0) contributes.activationEvents = activationEvents
  return Object.keys(contributes).length > 0 ? contributes : undefined
}

function resolveId(configuredId: string | undefined, name: string | undefined): string {
  if (configuredId !== undefined) return expectPluginId(configuredId, 'manifest.id')
  if (name === undefined || !isPluginId(name)) {
    fail('package.json.name is not a plugin id; set manifest.id in bmplugin.config.ts')
  }
  return expectPluginId(name, 'package.json.name')
}

function assertPermissionPlatforms(permissions: readonly PermissionRequest[], platforms: readonly Platform[]): void {
  for (const request of permissions) {
    for (const platform of request.platforms ?? []) {
      if (!platforms.includes(platform)) fail(`Permission ${request.name} targets an undeclared platform: ${platform}`)
    }
  }
}

function resolveHostApiVersion(hostApiVersion: 1 | 2 | undefined, needsV2: boolean): 1 | 2 {
  const resolved = hostApiVersion ?? 2
  if (needsV2 && resolved !== 2)
    fail('hostApiVersion must be 2 when the manifest declares dependencies, providers, configuration or deviceLayout')
  return resolved
}

export function synthesizeManifest(input: SynthesizeInput): PluginManifest {
  const version = packageVersion(input.packageJson)
  const id = resolveId(input.config.manifest.id, packageName(input.packageJson))
  const entry = input.entrySourceExists ? 'code/main.js' : null
  const providers = input.config.manifest.providers === undefined ? [] : [...input.config.manifest.providers]
  const permissions: PermissionRequest[] =
    input.config.manifest.permissions === undefined
      ? []
      : normalizePermissionRequests(input.config.manifest.permissions, 'manifest.permissions')
  const configuration = mergeConfiguration(
    input.contributions.configuration,
    input.config.manifest.contributes?.configuration
  )
  const contributes = buildContributes(input.config, input.contributions, providers)
  const platforms =
    input.config.manifest.platforms === undefined
      ? defaultPlatforms(entry, input.contributions, configuration, providers)
      : [...input.config.manifest.platforms]
  if (platforms.length === 0) fail('manifest.platforms must not be empty')
  assertUnique(platforms, 'manifest.platforms')
  const requiresEntry =
    (contributes?.views?.length ?? 0) > 0 ||
    (contributes?.commands?.length ?? 0) > 0 ||
    (contributes?.slots?.length ?? 0) > 0 ||
    (contributes?.activationEvents?.length ?? 0) > 0 ||
    providers.length > 0
  if (requiresEntry && entry === null)
    fail('This plugin has executable contributions but no entry module; add src/main.ts or set entry in vite.config.ts')
  assertPermissionPlatforms(permissions, platforms)
  const dependencies = normalizeDependencies(input.config, id, platforms)
  const hostApiVersion = resolveHostApiVersion(
    input.config.manifest.hostApiVersion,
    dependencies.length > 0 ||
      providers.length > 0 ||
      configuration !== undefined ||
      contributes?.deviceLayout !== undefined
  )
  const minAppVersion = input.config.manifest.minAppVersion ?? DEFAULT_MIN_APP_VERSION
  if (contributes?.deviceLayout !== undefined && !versionAtLeast(minAppVersion, '0.5.2'))
    fail('deviceLayout requires minAppVersion 0.5.2 or newer')
  const manifest: PluginManifest = {
    format: PACKAGE_FORMAT,
    id,
    version,
    hostApiVersion,
    minAppVersion,
    platforms,
    entry,
    permissions
  }
  if (input.config.manifest.minWebView !== undefined) manifest.minWebView = {...input.config.manifest.minWebView}
  if (dependencies.length > 0) manifest.dependencies = dependencies
  if (contributes !== undefined) manifest.contributes = contributes
  return manifest
}
