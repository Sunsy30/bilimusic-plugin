import {readdir, readFile, stat} from 'node:fs/promises'
import {basename, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import type {ThemeDocument} from '@bilimusic/plugin-sdk/theme'
import {validateThemeDocument} from '@bilimusic/plugin-sdk/theme'
import type {ActivationEvent, CommandContribution, PluginConfiguration} from '../contract.js'
import {validateCommandContribution} from '../command.js'
import {validateConfiguration} from '../configuration.js'
import {fail} from '../errors.js'
import {defineActivationEvents} from '../event.js'
import type {IconThemeDocument} from '../icon-theme.js'
import {validateIconThemeDocument} from '../icon-theme.js'
import {
  assertKnownKeys,
  assertUnique,
  expectEnum,
  expectLocalId,
  expectRecord,
  expectString,
  wrapError
} from '../validation.js'

export interface DiscoveredView {
  id: string
  title: string
  entry: string
  presentation: 'page' | 'panel' | 'dialog'
}

export interface DiscoveredTheme {
  id: string
  title: string
  document: ThemeDocument
}

export interface DiscoveredIconTheme {
  id: string
  title: string
  document: IconThemeDocument
}

export interface DiscoveredCommand {
  id: string
  /** Absolute module path used by virtual:bmplugin/commands. */
  file: string
  manifest: CommandContribution
}

export interface DiscoveredContributions {
  views: DiscoveredView[]
  themes: DiscoveredTheme[]
  iconThemes: DiscoveredIconTheme[]
  commands: DiscoveredCommand[]
  activationEvents?: ActivationEvent[]
  configuration?: PluginConfiguration
}

export interface DiscoveryOptions {
  projectDir: string
  views?: string
  themes?: string
  icons?: string
  commands?: string
  activation?: string
  configuration?: string
}

const defaults = {
  views: 'src/views',
  themes: 'src/themes',
  icons: 'src/icons',
  commands: 'src/commands',
  activation: 'src/activation.ts',
  configuration: 'src/configuration.ts'
}

const ignoredConventionFile = /\.(?:test|spec|test-d|d)\.ts$/

function projectPath(projectDir: string, path: string): string {
  return isAbsolute(path) ? path : resolve(projectDir, path)
}

function labelFor(projectDir: string, file: string): string {
  return relative(projectDir, file).split(sep).join('/')
}

async function readdirOrEmpty(directory: string) {
  try {
    return await readdir(directory, {withFileTypes: true})
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function loadDefault(file: string, label: string): Promise<unknown> {
  const url = pathToFileURL(file)
  try {
    url.searchParams.set('v', String((await stat(file)).mtimeMs))
    const module = (await import(url.href)) as {default?: unknown}
    if (!Object.hasOwn(module, 'default')) fail(`${label} must have a default export`)
    return module.default
  } catch (error) {
    throw wrapError(error, `Failed to load ${label}`)
  }
}

function decodeEntities(value: string): string {
  const named: Readonly<Record<string, string>> = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&#39;': "'",
    '&apos;': "'",
    '&nbsp;': ' '
  }
  return value.replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);|&#(?:x[\da-f]+|\d+);/gi, entity => {
    const namedValue = named[entity]
    if (namedValue !== undefined) return namedValue
    const hex = /^&#x([\da-f]+);$/i.exec(entity)
    const decimal = /^&#(\d+);$/.exec(entity)
    let code = Number.NaN
    if (hex !== null) code = Number.parseInt(hex[1] as string, 16)
    else if (decimal !== null) code = Number.parseInt(decimal[1] as string, 10)
    return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : entity
  })
}

async function readHtmlTitle(file: string): Promise<string | undefined> {
  let html: string
  try {
    html = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') fail(`Missing view entry: ${file}`)
    throw error
  }
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  if (!match) return undefined
  const title = decodeEntities(match[1] as string)
    .replace(/\s+/g, ' ')
    .trim()
  return title.length > 0 ? title : undefined
}

async function collectViewConfigs(directory: string, found: string[]): Promise<void> {
  const entries = (await readdirOrEmpty(directory)).sort((left, right) => left.name.localeCompare(right.name))
  if (entries.some(entry => entry.isFile() && entry.name === 'view.config.ts'))
    found.push(join(directory, 'view.config.ts'))
  for (const entry of entries) {
    if (
      !entry.isDirectory() ||
      entry.name.startsWith('.') ||
      entry.name.startsWith('_') ||
      entry.name === 'node_modules'
    )
      continue
    await collectViewConfigs(join(directory, entry.name), found)
  }
}

async function discoverViews(projectDir: string, viewsRoot: string): Promise<DiscoveredView[]> {
  const configs: string[] = []
  await collectViewConfigs(viewsRoot, configs)
  const views: DiscoveredView[] = []
  for (const file of configs) {
    const label = labelFor(projectDir, file)
    const value = await loadDefault(file, label)
    const definition = expectRecord(value, label)
    assertKnownKeys(definition, ['kind', 'id', 'title', 'presentation'], label)
    expectEnum(definition.kind, ['view'] as const, `${label}.kind`)
    if (definition.id !== undefined) expectLocalId(definition.id, `${label}.id`)
    if (definition.title !== undefined) expectString(definition.title, `${label}.title`, 160)
    if (definition.presentation !== undefined) {
      expectEnum(definition.presentation, ['page', 'panel', 'dialog'] as const, `${label}.presentation`)
    }
    const directory = dirname(file)
    const relativeDirectory = relative(viewsRoot, directory)
    if (relativeDirectory.length === 0) fail(`${label} must live inside its own view directory`)
    const id = definition.id === undefined ? basename(directory) : expectLocalId(definition.id, `${label}.id`)
    const html = await readHtmlTitle(join(directory, 'index.html'))
    const title = definition.title === undefined ? (html ?? id) : expectString(definition.title, `${label}.title`, 160)
    const presentation =
      definition.presentation === undefined
        ? 'page'
        : expectEnum(definition.presentation, ['page', 'panel', 'dialog'] as const, `${label}.presentation`)
    views.push({
      id,
      title,
      entry: `views/${relativeDirectory.split(sep).join('/')}/index.html`,
      presentation
    })
  }
  assertUnique(
    views.map(view => view.id),
    'views'
  )
  return views.sort((left, right) => left.entry.localeCompare(right.entry))
}

async function conventionFiles(directory: string): Promise<string[]> {
  const entries = await readdirOrEmpty(directory)
  return entries
    .filter(
      entry =>
        entry.isFile() &&
        entry.name.endsWith('.ts') &&
        !ignoredConventionFile.test(entry.name) &&
        !entry.name.startsWith('_')
    )
    .map(entry => entry.name)
    .sort((left, right) => left.localeCompare(right))
}

async function discoverThemes(projectDir: string, themesRoot: string): Promise<DiscoveredTheme[]> {
  const themes: DiscoveredTheme[] = []
  for (const name of await conventionFiles(themesRoot)) {
    const file = join(themesRoot, name)
    const label = labelFor(projectDir, file)
    const id = expectLocalId(name.slice(0, -'.ts'.length), `${label} file name`)
    const value = await loadDefault(file, label)
    const definition = expectRecord(value, label)
    assertKnownKeys(definition, ['kind', 'title', 'light', 'dark', 'fonts', 'icons', 'backgrounds'], label)
    expectEnum(definition.kind, ['theme'] as const, `${label}.kind`)
    const title = expectString(definition.title, `${label}.title`, 160)
    themes.push({
      id,
      title,
      document: validateThemeDocument({
        light: definition.light,
        dark: definition.dark,
        fonts: definition.fonts,
        icons: definition.icons,
        backgrounds: definition.backgrounds
      })
    })
  }
  return themes
}

async function discoverIconThemes(projectDir: string, iconsRoot: string): Promise<DiscoveredIconTheme[]> {
  const iconThemes: DiscoveredIconTheme[] = []
  for (const name of await conventionFiles(iconsRoot)) {
    const file = join(iconsRoot, name)
    const label = labelFor(projectDir, file)
    const id = expectLocalId(name.slice(0, -'.ts'.length), `${label} file name`)
    const value = await loadDefault(file, label)
    const definition = expectRecord(value, label)
    assertKnownKeys(definition, ['kind', 'title', 'format', 'defaults', 'icons'], label)
    expectEnum(definition.kind, ['icon-theme'] as const, `${label}.kind`)
    const title = expectString(definition.title, `${label}.title`, 160)
    iconThemes.push({
      id,
      title,
      document: validateIconThemeDocument(
        {format: definition.format, defaults: definition.defaults, icons: definition.icons},
        label
      )
    })
  }
  return iconThemes
}

async function discoverCommands(projectDir: string, commandsRoot: string): Promise<DiscoveredCommand[]> {
  const commands: DiscoveredCommand[] = []
  for (const name of await conventionFiles(commandsRoot)) {
    const file = join(commandsRoot, name)
    const label = labelFor(projectDir, file)
    const id = expectLocalId(name.slice(0, -'.ts'.length), `${label} file name`)
    const value = await loadDefault(file, label)
    const definition = expectRecord(value, label)
    assertKnownKeys(definition, ['kind', 'manifest', 'handler'], label)
    expectEnum(definition.kind, ['command'] as const, `${label}.kind`)
    if (typeof definition.handler !== 'function') fail(`${label}.handler must be a function`)
    const manifest = validateCommandContribution(definition.manifest, `${label}.manifest`)
    commands.push({id, file, manifest: {...manifest, id, title: manifest.title ?? id}})
  }
  return commands
}

async function discoverActivationEvents(projectDir: string, file: string): Promise<ActivationEvent[] | undefined> {
  if (!(await exists(file))) return undefined
  const label = labelFor(projectDir, file)
  return [...defineActivationEvents((await loadDefault(file, label)) as ActivationEvent[])]
}

async function discoverConfiguration(projectDir: string, file: string): Promise<PluginConfiguration | undefined> {
  if (!(await exists(file))) return undefined
  const label = labelFor(projectDir, file)
  return validateConfiguration(await loadDefault(file, label), label)
}

export async function discoverContributions(options: DiscoveryOptions): Promise<DiscoveredContributions> {
  const projectDir = resolve(options.projectDir)
  const roots = {
    views: projectPath(projectDir, options.views ?? defaults.views),
    themes: projectPath(projectDir, options.themes ?? defaults.themes),
    icons: projectPath(projectDir, options.icons ?? defaults.icons),
    commands: projectPath(projectDir, options.commands ?? defaults.commands),
    activation: projectPath(projectDir, options.activation ?? defaults.activation),
    configuration: projectPath(projectDir, options.configuration ?? defaults.configuration)
  }
  const [views, themes, iconThemes, commands, activationEvents, configuration] = await Promise.all([
    discoverViews(projectDir, roots.views),
    discoverThemes(projectDir, roots.themes),
    discoverIconThemes(projectDir, roots.icons),
    discoverCommands(projectDir, roots.commands),
    discoverActivationEvents(projectDir, roots.activation),
    discoverConfiguration(projectDir, roots.configuration)
  ])
  const contributions: DiscoveredContributions = {views, themes, iconThemes, commands}
  if (activationEvents !== undefined) contributions.activationEvents = activationEvents
  if (configuration !== undefined) contributions.configuration = configuration
  return contributions
}
