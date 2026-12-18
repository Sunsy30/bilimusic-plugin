import {readdir, readFile, stat} from 'node:fs/promises'
import type {EncodedSourceMap} from '@jridgewell/gen-mapping'
import {basename, dirname, extname, isAbsolute, join, relative, resolve, sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import type {ThemeDocument} from '@bilimusic/plugin-sdk/theme'
import {validateThemeDocument} from '@bilimusic/plugin-sdk/theme'
import type {
  ActivationEvent,
  CommandContribution,
  PluginConfiguration,
  StandardViewContribution,
  ViewContribution
} from '../contract.js'
import {normalizeIconReference, validateCommandContribution} from '../command.js'
import {validateConfiguration} from '../configuration.js'
import {fail} from '../errors.js'
import {defineActivationEvents} from '../event.js'
import type {IconThemeDocument} from '../icon-theme.js'
import {validateIconThemeDocument} from '../icon-theme.js'
import {normalizeStandardComponents, type HostComponentName} from '../standard/components.js'
import {extractStandardView, standardModuleDependencies} from '../standard/extract.js'
import type {StandardViewMetadata} from '../standard/extract.js'
import {isFlatStandardModule, isStandardModule} from '../standard/paths.js'
import {
  assertKnownKeys,
  assertUnique,
  expectEnum,
  expectLocalId,
  expectRecord,
  expectString,
  wrapError
} from '../validation.js'

export interface StandardPage {
  id: string
  /** Package path of the compiled standard UI module, e.g. `code/views/home/ui.js`. */
  uiEntry: string
  /** Absolute path of the merged `ui.*` source module. */
  source: string
  /** Runtime module produced by the static extractor. */
  runtime: string
  /** Maps the runtime module back to its merged source module. */
  runtimeMap: EncodedSourceMap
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
  views: ViewContribution[]
  standardPages: StandardPage[]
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
const viewConfigKeys = [
  'kind',
  'id',
  'title',
  'presentation',
  'renderer',
  'skeleton',
  'icon',
  'registration',
  'components',
  'fallback'
] as const

interface ViewConfig {
  id?: string
  title?: string
  presentation?: 'page' | 'panel' | 'dialog'
  renderer?: 'standard' | 'webview'
  skeleton?: 'list' | 'detail' | 'grid'
  icon?: ReturnType<typeof normalizeIconReference>
  registration?: string
  components?: boolean | HostComponentName[]
  fallback?: string
}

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

async function loadViewConfig(file: string, label: string): Promise<ViewConfig> {
  const value = await loadDefault(file, label)
  const definition = expectRecord(value, label)
  assertKnownKeys(definition, viewConfigKeys, label)
  expectEnum(definition.kind, ['view'] as const, `${label}.kind`)
  const config: ViewConfig = {}
  if (definition.id !== undefined) config.id = expectLocalId(definition.id, `${label}.id`)
  if (definition.title !== undefined) config.title = expectString(definition.title, `${label}.title`, 160)
  if (definition.presentation !== undefined)
    config.presentation = expectEnum(
      definition.presentation,
      ['page', 'panel', 'dialog'] as const,
      `${label}.presentation`
    )
  if (definition.renderer !== undefined)
    config.renderer = expectEnum(definition.renderer, ['standard', 'webview'] as const, `${label}.renderer`)
  if (definition.skeleton !== undefined)
    config.skeleton = expectEnum(definition.skeleton, ['list', 'detail', 'grid'] as const, `${label}.skeleton`)
  if (definition.icon !== undefined) config.icon = normalizeIconReference(definition.icon, `${label}.icon`)
  if (definition.registration !== undefined)
    config.registration = expectLocalId(definition.registration, `${label}.registration`)
  if (definition.components !== undefined) {
    config.components =
      typeof definition.components === 'boolean'
        ? definition.components
        : normalizeStandardComponents(definition.components, `${label}.components`)
  }
  if (definition.fallback !== undefined) config.fallback = expectLocalId(definition.fallback, `${label}.fallback`)
  return config
}

function assertNoStandardFields(config: ViewConfig, label: string): void {
  if (config.registration !== undefined || config.components !== undefined || config.fallback !== undefined)
    fail(`${label} sets standard-only fields but the view is a webview; move them to the standard view`)
}

interface StandardCandidate {
  file: string
  label: string
  idFallback: string
  uiEntry: (id: string) => string
  config?: ViewConfig
}

const standardComponentExtensions = ['.tsx', '.ts', '.jsx', '.js'] as const

function isStandardComponentModule(file: string): boolean {
  return /\.[cm]?[jt]sx?$/iu.test(file)
}

async function isFile(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isFile()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function resolveStandardImport(
  projectDir: string,
  fromFile: string,
  specifier: string
): Promise<string | undefined> {
  const query = specifier.search(/[?#]/u)
  const clean = query === -1 ? specifier : specifier.slice(0, query)
  const base = resolve(dirname(fromFile), clean)
  const rel = relative(projectDir, base)
  if (rel.startsWith('..') || isAbsolute(rel)) return undefined
  const extension = extname(base)
  const candidates: string[] = []
  if (extension.length > 0) candidates.push(base)
  if (extension === '.js' || extension === '.jsx' || extension === '.mjs') {
    const stem = base.slice(0, -extension.length)
    for (const candidateExtension of standardComponentExtensions) candidates.push(stem + candidateExtension)
    if (extension === '.js') candidates.push(stem + '.mjs')
  }
  if (extension.length === 0) {
    for (const candidateExtension of standardComponentExtensions) candidates.push(base + candidateExtension)
  }
  for (const candidateExtension of standardComponentExtensions) {
    candidates.push(join(base, 'index' + candidateExtension))
  }
  for (const candidate of [...new Set(candidates)]) {
    if (await isFile(candidate)) return candidate
  }
  return undefined
}

interface StandardModuleTask {
  file: string
  source: string
  label: string
}

async function enqueueImportedStandardModules(
  projectDir: string,
  task: StandardModuleTask,
  specifiers: readonly string[],
  visited: ReadonlySet<string>,
  pending: StandardModuleTask[]
): Promise<void> {
  for (const specifier of specifiers) {
    const target = await resolveStandardImport(projectDir, task.file, specifier)
    if (target === undefined)
      fail(task.label + ": cannot resolve local import '" + specifier + "' while collecting standard UI components")
    if (!isStandardComponentModule(target)) continue
    const targetKey = resolve(target)
    if (visited.has(targetKey)) continue
    const source = await readFile(target, 'utf8')
    pending.push({file: target, source, label: labelFor(projectDir, target)})
  }
}

async function collectImportedStandardComponents(
  projectDir: string,
  file: string,
  runtime: string,
  label: string
): Promise<string[]> {
  const components = new Set<string>()
  const visited = new Set<string>()
  const pending: StandardModuleTask[] = [{file, source: runtime, label}]
  while (pending.length > 0) {
    const current = pending.shift()
    if (current === undefined) break
    const key = resolve(current.file)
    if (visited.has(key)) continue
    visited.add(key)
    const dependencies = standardModuleDependencies(current.file, current.source, current.label)
    for (const component of dependencies.components) components.add(component)
    await enqueueImportedStandardModules(projectDir, current, dependencies.imports, visited, pending)
  }
  return [...components]
}

async function resolveStandardComponents(
  projectDir: string,
  file: string,
  runtime: string,
  label: string,
  configured: ViewConfig['components'],
  metadata: StandardViewMetadata
): Promise<HostComponentName[] | undefined> {
  const auto =
    (configured === undefined || configured === true) &&
    metadata.components === undefined &&
    metadata.autoComponents === true
  if (auto) {
    const discoveredComponents = await collectImportedStandardComponents(projectDir, file, runtime, label)
    if (discoveredComponents.length === 0)
      fail(`${label}: no host components were discovered automatically; set components: false or list them explicitly`)
    return normalizeStandardComponents(discoveredComponents, `${label}.components`)
  }
  const manualComponents: string[] = []
  if (Array.isArray(configured)) manualComponents.push(...configured)
  if (metadata.components !== undefined) manualComponents.push(...metadata.components)
  const unique = [...new Set(manualComponents)]
  return unique.length > 0 ? normalizeStandardComponents(unique, `${label}.components`) : undefined
}

async function addStandardView(
  projectDir: string,
  candidate: StandardCandidate,
  views: ViewContribution[],
  pages: StandardPage[]
): Promise<void> {
  const {file, label, config} = candidate
  const source = await readFile(file, 'utf8')
  const {metadata, runtime, runtimeMap} = extractStandardView(file, source, label)
  const id = config?.id ?? metadata.id ?? candidate.idFallback
  const title = config?.title ?? metadata.title ?? id
  const presentation = config?.presentation ?? metadata.presentation ?? 'page'
  const registration = config?.registration ?? metadata.registration ?? id
  const components = await resolveStandardComponents(projectDir, file, runtime, label, config?.components, metadata)
  const uiEntry = candidate.uiEntry(id)
  const view: StandardViewContribution = {
    id,
    title,
    presentation,
    renderer: 'standard',
    registration,
    uiEntry
  }
  if (components !== undefined) view.components = components
  const skeleton = config?.skeleton ?? metadata.skeleton
  if (skeleton !== undefined) view.skeleton = skeleton
  const icon = config?.icon ?? metadata.icon
  if (icon !== undefined) view.icon = icon
  const fallback = config?.fallback ?? metadata.fallback
  if (fallback !== undefined) view.fallback = fallback
  views.push(view)
  pages.push({id, uiEntry, source: file, runtime, runtimeMap})
}

async function addWebView(
  directory: string,
  relativeDirectory: string,
  config: ViewConfig | undefined,
  displayLabel: string,
  views: ViewContribution[]
): Promise<void> {
  if (relativeDirectory.length === 0) fail('index.html must live inside its own view directory')
  if (config?.renderer === 'standard')
    fail(`${displayLabel} declares renderer 'standard' but contains index.html; use defineWebView`)
  assertNoStandardFields(config ?? {}, displayLabel)
  const id = config?.id ?? basename(directory)
  const htmlTitle = await readHtmlTitle(join(directory, 'index.html'))
  // `renderer: 'webview'` is the manifest default; omitting it keeps the
  // entry compatible with hosts that predate the explicit renderer field.
  const view: ViewContribution = {
    id,
    title: config?.title ?? htmlTitle ?? id,
    presentation: config?.presentation ?? 'page',
    entry: `views/${relativeDirectory.split(sep).join('/')}/index.html`
  }
  if (config?.skeleton !== undefined) view.skeleton = config.skeleton
  if (config?.icon !== undefined) view.icon = config.icon
  views.push(view)
}

async function addDirectoryStandardView(
  projectDir: string,
  directory: string,
  relativeDirectory: string,
  config: ViewConfig | undefined,
  uiFiles: readonly string[],
  displayLabel: string,
  views: ViewContribution[],
  pages: StandardPage[]
): Promise<void> {
  if (uiFiles.length > 1)
    fail(`${displayLabel} has multiple standard UI modules (${uiFiles.join(', ')}); keep exactly one`)
  if (relativeDirectory.length === 0)
    fail(
      `${displayLabel} cannot contain ${uiFiles[0]} at the root; use src/views/<id>/ui.* or a flat src/views/<id>.tsx`
    )
  if (config?.renderer === 'webview')
    fail(`${displayLabel} declares renderer 'webview' but contains ${uiFiles[0]}; use defineStandardView`)
  const uiEntry = `code/${relativeDirectory.split(sep).join('/')}/ui.js`
  await addStandardView(
    projectDir,
    {
      file: join(directory, uiFiles[0] as string),
      label: labelFor(projectDir, join(directory, uiFiles[0] as string)),
      idFallback: basename(directory),
      uiEntry: () => uiEntry,
      ...(config === undefined ? {} : {config})
    },
    views,
    pages
  )
}

async function addFlatStandardViews(
  projectDir: string,
  directory: string,
  files: readonly string[],
  views: ViewContribution[],
  pages: StandardPage[]
): Promise<void> {
  for (const name of files) {
    if (name === 'view.config.ts' || isStandardModule(name) || !isFlatStandardModule(name)) continue
    const idFallback = name.slice(0, name.lastIndexOf('.'))
    await addStandardView(
      projectDir,
      {
        file: join(directory, name),
        label: labelFor(projectDir, join(directory, name)),
        idFallback,
        uiEntry: id => `code/${id}/ui.js`
      },
      views,
      pages
    )
  }
}

function isViewDirectory(entry: {name: string; isDirectory(): boolean}): boolean {
  return (
    entry.isDirectory() && !entry.name.startsWith('.') && !entry.name.startsWith('_') && entry.name !== 'node_modules'
  )
}

function failMissingViewEntry(config: ViewConfig, directory: string, displayLabel: string): never {
  if (config.renderer === 'standard') fail(`${displayLabel} declares renderer 'standard' but has no ui.* module`)
  fail(`Missing view entry: ${join(directory, 'index.html')}`)
}

async function scanViewDirectory(
  projectDir: string,
  directory: string,
  relativeDirectory: string,
  views: ViewContribution[],
  pages: StandardPage[]
): Promise<void> {
  const entries = await readdirOrEmpty(directory)
  const files = entries
    .filter(entry => entry.isFile())
    .map(entry => entry.name)
    .sort((left, right) => left.localeCompare(right))
  const label = labelFor(projectDir, directory)
  const configFile = files.includes('view.config.ts') ? join(directory, 'view.config.ts') : undefined
  const config =
    configFile === undefined ? undefined : await loadViewConfig(configFile, labelFor(projectDir, configFile))
  const html = files.includes('index.html')
  const uiFiles = files.filter(name => isStandardModule(name))
  const displayLabel = label.length === 0 ? 'views root' : label

  if (html && uiFiles.length > 0)
    fail(`${displayLabel} contains both index.html and ${uiFiles.join(', ')}; keep exactly one renderer`)

  if (html) {
    await addWebView(directory, relativeDirectory, config, displayLabel, views)
  } else if (uiFiles.length > 0) {
    await addDirectoryStandardView(
      projectDir,
      directory,
      relativeDirectory,
      config,
      uiFiles,
      displayLabel,
      views,
      pages
    )
  } else if (config !== undefined) {
    failMissingViewEntry(config, directory, displayLabel)
  }

  if (relativeDirectory.length === 0) await addFlatStandardViews(projectDir, directory, files, views, pages)

  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (!isViewDirectory(entry)) continue
    await scanViewDirectory(
      projectDir,
      join(directory, entry.name),
      relativeDirectory.length === 0 ? entry.name : `${relativeDirectory}/${entry.name}`,
      views,
      pages
    )
  }
}

async function discoverViews(
  projectDir: string,
  viewsRoot: string
): Promise<{views: ViewContribution[]; pages: StandardPage[]}> {
  const views: ViewContribution[] = []
  const pages: StandardPage[] = []
  await scanViewDirectory(projectDir, viewsRoot, '', views, pages)
  assertUnique(
    views.map(view => view.id),
    'views'
  )
  assertUnique(
    pages.map(page => page.uiEntry),
    'standard view uiEntry'
  )
  const sortKey = (view: ViewContribution): string => (view.renderer === 'standard' ? view.uiEntry : view.entry)
  views.sort((left, right) => sortKey(left).localeCompare(sortKey(right)))
  return {views, pages}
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
  const [viewContributions, themes, iconThemes, commands, activationEvents, configuration] = await Promise.all([
    discoverViews(projectDir, roots.views),
    discoverThemes(projectDir, roots.themes),
    discoverIconThemes(projectDir, roots.icons),
    discoverCommands(projectDir, roots.commands),
    discoverActivationEvents(projectDir, roots.activation),
    discoverConfiguration(projectDir, roots.configuration)
  ])
  const contributions: DiscoveredContributions = {
    views: viewContributions.views,
    standardPages: viewContributions.pages,
    themes,
    iconThemes,
    commands
  }
  if (activationEvents !== undefined) contributions.activationEvents = activationEvents
  if (configuration !== undefined) contributions.configuration = configuration
  return contributions
}
